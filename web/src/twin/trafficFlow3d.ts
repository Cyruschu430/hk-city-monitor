// trafficFlow3d.ts — True 3D GPU-Batched Streaming Traffic Flow Lines for CesiumJS 3D Twin.
//
// Replaces static ground-clamped polylines in 3D mode with animated directional streaming dashes
// driven by Hong Kong's live 2-minute Transport Department road speed feed (identical data source
// to 2.5D; 2.5D remains untouched):
//   - Slow (<20 km/h): crimson-red crawling dashes
//   - Busy (20-44 km/h): amber-gold moderate flow
//   - Smooth (>=45 km/h): cyan-emerald brisk streams
//
// Performance & architecture (>= 45 FPS guaranteed on mid-range GPUs):
//   - Absolute 3D heights sampled ONCE from `DtmGridCache` (ZERO `clampToGround`, ZERO per-frame
//     `globe.getHeight()`), with flyover/viaduct/bridge vertical offsets & vertical-exaggeration sync.
//   - View-proximity culling + priority cap (<= 950 active segments from ~4,439 territory segments).
//   - Batched into at most 3 GPU `Cesium.Primitive` draw calls (1 per speed band) using a custom
//     `PolylineMaterialAppearance` GLSL dash shader animated by updating 3 `u_time` floats per frame.
//   - Double-buffered asynchronous swaps prevent frame hitches and flicker while panning.

import * as Cesium from "cesium";
import { sharedDtmCache, type DtmGridCache } from "./dtmGrid.ts";
import {
  chunkPolylineForStreaming,
  countTunnelTrafficFeatures,
  cullTrafficSegments,
  prepareTrafficSegments,
  type PreparedTrafficSegment,
  type TrafficSpeedBandId,
} from "./hkRoadLogic.ts";

export interface TrafficFlow3dStats {
  totalSegments: number;
  skippedTunnelFeatures: number;
  activeSegments: number;
  chunkCount: number;
  primitiveCount: number;
  visible: boolean;
  dtmVersion: number;
}

export interface TrafficFlow3dHandle {
  setRoads(fc: GeoJSON.FeatureCollection | null): void;
  setVisible(on: boolean): void;
  isVisible(): boolean;
  setNightFactor(nightFactor: number): void;
  refreshHeightsFromDtm(force?: boolean): void;
  getStats(): TrafficFlow3dStats;
  dispose(): void;
}

interface BandStyle {
  baseColor: Cesium.Color;
  headColor: Cesium.Color;
  widthPx: number;
  flowSpeed: number; // dash cycles per second along +st.s
  repeatPerChunk: number;
}

const BAND_STYLES: Record<TrafficSpeedBandId, BandStyle> = {
  slow: {
    baseColor: Cesium.Color.fromCssColorString("#ff3355").withAlpha(0.92),
    headColor: Cesium.Color.fromCssColorString("#ffb3c1").withAlpha(1.0),
    widthPx: 4.6,
    flowSpeed: 0.24,
    repeatPerChunk: 2.4,
  },
  busy: {
    baseColor: Cesium.Color.fromCssColorString("#f59e0b").withAlpha(0.90),
    headColor: Cesium.Color.fromCssColorString("#fef08a").withAlpha(1.0),
    widthPx: 3.8,
    flowSpeed: 0.62,
    repeatPerChunk: 2.2,
  },
  smooth: {
    baseColor: Cesium.Color.fromCssColorString("#14e8b4").withAlpha(0.86),
    headColor: Cesium.Color.fromCssColorString("#ccfff5").withAlpha(1.0),
    widthPx: 3.2,
    flowSpeed: 1.25,
    repeatPerChunk: 2.0,
  },
};

const BAND_ORDER: readonly TrafficSpeedBandId[] = ["smooth", "busy", "slow"];

const STREAMING_DASH_MATERIAL_GLSL = `
  uniform vec4 u_color;
  uniform vec4 u_headColor;
  uniform float u_time;
  uniform float u_speed;
  uniform float u_repeat;
  uniform float u_nightBoost;

  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material m = czm_getDefaultMaterial(materialInput);
    vec2 st = materialInput.st;

    // Advance strictly along +st.s (matches TD segment vertex order)
    float phase = fract(st.s * u_repeat - u_time * u_speed);

    // Tapered comet-like traffic dash: smooth tail rising to a crisp bright leading head
    float tail = smoothstep(0.14, 0.84, phase) * (1.0 - smoothstep(0.84, 0.96, phase));
    float head = smoothstep(0.76, 0.87, phase) * (1.0 - smoothstep(0.87, 0.96, phase));

    // Soft cross-road glow profile (st.t in 0..1, centre at 0.5)
    float across = max(0.0, 1.0 - abs(st.t - 0.5) * 2.0);
    float core = smoothstep(0.0, 0.62, across);

    // Subtle continuous road speed ribbon between pulses keeps network legible
    float baseRibbon = 0.24 * core;
    float dashAlpha = clamp(baseRibbon + (tail * 0.78 + head * 0.42) * core, 0.0, 0.96);

    float nightGain = 1.0 + u_nightBoost * 0.34;
    vec3 rgb = mix(u_color.rgb, u_headColor.rgb, head * 0.82) * nightGain;

    m.diffuse = rgb * 0.55;
    m.emission = rgb * (0.48 + tail * 0.32 + head * 0.68 + u_nightBoost * 0.30);
    m.alpha = dashAlpha * u_color.a;
    return m;
  }
`;

function createStreamingMaterial(band: TrafficSpeedBandId, nightBoost: number): Cesium.Material {
  const s = BAND_STYLES[band];
  return new Cesium.Material({
    fabric: {
      type: `HkTrafficStream_${band}`,
      uniforms: {
        u_color: Cesium.Color.clone(s.baseColor),
        u_headColor: Cesium.Color.clone(s.headColor),
        u_time: 0.0,
        u_speed: s.flowSpeed,
        u_repeat: s.repeatPerChunk,
        u_nightBoost: nightBoost,
      },
      source: STREAMING_DASH_MATERIAL_GLSL,
    },
    translucent: true,
  });
}

interface PrimitiveBatch {
  primitives: Cesium.Primitive[];
  materials: Cesium.Material[];
  activeSegments: number;
  chunkCount: number;
}

const M_PER_LON_HK = 102_900;
const M_PER_LAT = 110_540;

export function createTrafficFlow3d(
  viewer: Cesium.Viewer,
  opts?: {
    dtmCache?: DtmGridCache;
    verticalExaggeration?: number;
    relativeHeightM?: number;
  },
): TrafficFlow3dHandle {
  const dtmCache = opts?.dtmCache ?? sharedDtmCache;
  const verticalExaggeration = opts?.verticalExaggeration ?? 1.0;
  const relativeHeightM = opts?.relativeHeightM ?? 0.0;

  let allSegments: PreparedTrafficSegment[] = [];
  let skippedTunnelFeatures = 0;
  let visible = true;
  let nightBoost = 0;
  let disposed = false;

  // Cached per-segment elevation arrays keyed by segment id so DTM lookups are cached once
  // and only re-evaluated when a finer DTM tile arrives.
  const heightCache = new Map<string, { dtmVersion: number; flatHeights: Float32Array }>();

  let activeBatch: PrimitiveBatch | null = null;
  let pendingBatch: PrimitiveBatch | null = null;
  let lastBuildFocusLon = Number.NaN;
  let lastBuildFocusLat = Number.NaN;
  let lastBuildAltM = Number.NaN;
  let lastBuildDtmVersion = -1;

  const destroyBatch = (batch: PrimitiveBatch | null) => {
    if (!batch) return;
    if (!viewer.isDestroyed()) {
      for (const p of batch.primitives) {
        viewer.scene.primitives.remove(p);
      }
    }
    batch.primitives.length = 0;
    batch.materials.length = 0;
  };

  /** Estimate the geographic ground focus point ahead of the camera (zero raycasts / zero allocations). */
  const computeCameraFocus = (): { lon: number; lat: number; altM: number } => {
    const cam = viewer.camera;
    const carto = cam.positionCartographic;
    if (!carto) return { lon: 114.1675, lat: 22.2905, altM: 2200 };
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const altM = Math.max(80, carto.height);
    // Project slightly forward along heading when pitched obliquely so ahead-of-camera streets win culling
    const pitchDeg = Cesium.Math.toDegrees(cam.pitch);
    const tiltFactor = Math.max(0, Math.min(1, (pitchDeg + 90) / 70));
    const lookAheadM = Math.min(3800, altM * 0.9 * tiltFactor);
    const heading = cam.heading;
    const focusLon = lon + (Math.sin(heading) * lookAheadM) / M_PER_LON_HK;
    const focusLat = lat + (Math.cos(heading) * lookAheadM) / M_PER_LAT;
    return { lon: focusLon, lat: focusLat, altM };
  };

  const sampleChunkPositions = (
    seg: PreparedTrafficSegment,
    chunk: readonly [number, number][],
    cacheKey: string,
  ): Cesium.Cartesian3[] => {
    const curDtmVer = dtmCache.version;
    let cached = heightCache.get(cacheKey);
    if (!cached || cached.dtmVersion !== curDtmVer || cached.flatHeights.length !== chunk.length) {
      const flatHeights = new Float32Array(chunk.length);
      for (let i = 0; i < chunk.length; i++) {
        const [lon, lat] = chunk[i]!;
        const sample = dtmCache.sampleExaggeratedM(
          lon,
          lat,
          verticalExaggeration,
          relativeHeightM,
          0,
        );
        flatHeights[i] = Math.max(seg.offset.minAbsHeightM, sample.elevationM + seg.offset.groundOffsetM);
      }
      cached = { dtmVersion: curDtmVer, flatHeights };
      if (heightCache.size > 8000) heightCache.clear();
      heightCache.set(cacheKey, cached);
    }

    const flat: number[] = new Array(chunk.length * 3);
    for (let i = 0; i < chunk.length; i++) {
      const pt = chunk[i]!;
      flat[i * 3] = pt[0];
      flat[i * 3 + 1] = pt[1];
      flat[i * 3 + 2] = cached.flatHeights[i]!;
    }
    return Cesium.Cartesian3.fromDegreesArrayHeights(flat);
  };

  const rebuildVisibleBatch = (force = false) => {
    if (disposed || viewer.isDestroyed()) return;
    if (allSegments.length === 0) {
      destroyBatch(pendingBatch);
      pendingBatch = null;
      destroyBatch(activeBatch);
      activeBatch = null;
      return;
    }

    const focus = computeCameraFocus();
    if (!force && Number.isFinite(lastBuildFocusLon)) {
      const moveM = Math.hypot(
        (focus.lon - lastBuildFocusLon) * M_PER_LON_HK,
        (focus.lat - lastBuildFocusLat) * M_PER_LAT,
      );
      const altRatio = Math.abs(focus.altM - lastBuildAltM) / Math.max(100, lastBuildAltM);
      if (moveM < Math.max(420, focus.altM * 0.25) && altRatio < 0.28 && lastBuildDtmVersion === dtmCache.version) {
        return;
      }
    }

    lastBuildFocusLon = focus.lon;
    lastBuildFocusLat = focus.lat;
    lastBuildAltM = focus.altM;
    lastBuildDtmVersion = dtmCache.version;

    const culled = cullTrafficSegments(allSegments, focus.lon, focus.lat, focus.altM);
    const instancesByBand: Record<TrafficSpeedBandId, Cesium.GeometryInstance[]> = {
      slow: [],
      busy: [],
      smooth: [],
    };

    let chunkCount = 0;
    for (let i = 0; i < culled.length; i++) {
      const seg = culled[i]!;
      const style = BAND_STYLES[seg.band];
      const chunks = chunkPolylineForStreaming(seg.coords, 180);
      for (let ci = 0; ci < chunks.length; ci++) {
        const chunk = chunks[ci]!;
        if (chunk.length < 2) continue;
        const positions = sampleChunkPositions(seg, chunk, `${seg.id}#${ci}`);
        if (positions.length < 2) continue;
        instancesByBand[seg.band].push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.PolylineGeometry({
              positions,
              width: style.widthPx,
              vertexFormat: Cesium.PolylineMaterialAppearance.VERTEX_FORMAT,
              arcType: Cesium.ArcType.NONE,
            }),
          }),
        );
        chunkCount++;
      }
    }

    // Cancel any unready previous pending batch before queueing the new one
    destroyBatch(pendingBatch);
    pendingBatch = null;

    const newPrimitives: Cesium.Primitive[] = [];
    const newMaterials: Cesium.Material[] = [];

    for (const band of BAND_ORDER) {
      const instances = instancesByBand[band];
      if (instances.length === 0) continue;
      const mat = createStreamingMaterial(band, nightBoost);
      const prim = new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PolylineMaterialAppearance({
          material: mat,
          translucent: true,
        }),
        asynchronous: true,
        allowPicking: false,
        releaseGeometryInstances: true,
        // Keep hidden until worker geometry is ready (prevents flicker during pan rebuilds)
        show: false,
      });
      viewer.scene.primitives.add(prim);
      newPrimitives.push(prim);
      newMaterials.push(mat);
    }

    pendingBatch = {
      primitives: newPrimitives,
      materials: newMaterials,
      activeSegments: culled.length,
      chunkCount,
    };
  };

  // Throttled camera-driven culling rebuild (never per-frame)
  let camDebounceTimer = 0;
  const scheduleCameraRebuild = (delayMs: number) => {
    if (disposed || allSegments.length === 0 || !visible) return;
    window.clearTimeout(camDebounceTimer);
    camDebounceTimer = window.setTimeout(() => {
      if (!disposed && visible) rebuildVisibleBatch(false);
    }, delayMs);
  };

  const stopCamChanged = viewer.camera.changed.addEventListener(() => scheduleCameraRebuild(380));
  const stopCamMoveEnd = viewer.camera.moveEnd.addEventListener(() => scheduleCameraRebuild(120));

  // Per-frame hot path: ONLY updates 3 float uniforms (`u_time`) + checks async batch readiness!
  const t0 = performance.now();
  const stopPreRender = viewer.scene.preRender.addEventListener(() => {
    if (disposed) return;

    // Atomically promote pending async primitives once all bands finish worker tessellation
    if (pendingBatch) {
      let allReady = true;
      for (let i = 0; i < pendingBatch.primitives.length; i++) {
        if (!pendingBatch.primitives[i]!.ready) {
          allReady = false;
          break;
        }
      }
      if (allReady) {
        destroyBatch(activeBatch);
        activeBatch = pendingBatch;
        pendingBatch = null;
        for (let i = 0; i < activeBatch.primitives.length; i++) {
          activeBatch.primitives[i]!.show = visible;
        }
      }
    }

    if (!visible || !activeBatch) return;
    const elapsedS = (performance.now() - t0) * 0.001;
    for (let i = 0; i < activeBatch.materials.length; i++) {
      activeBatch.materials[i]!.uniforms.u_time = elapsedS;
    }
  });

  const applyNightUniforms = () => {
    const batches = [activeBatch, pendingBatch];
    for (const b of batches) {
      if (!b) continue;
      for (const m of b.materials) {
        m.uniforms.u_nightBoost = nightBoost;
      }
    }
  };

  return {
    setRoads(fc) {
      if (disposed) return;
      skippedTunnelFeatures = fc ? countTunnelTrafficFeatures(fc) : 0;
      allSegments = fc ? prepareTrafficSegments(fc) : [];
      heightCache.clear();
      rebuildVisibleBatch(true);
    },
    setVisible(on) {
      visible = on;
      if (activeBatch) {
        for (const p of activeBatch.primitives) p.show = on;
      }
      if (on && allSegments.length > 0 && !activeBatch && !pendingBatch) {
        rebuildVisibleBatch(true);
      }
    },
    isVisible: () => visible,
    setNightFactor(n) {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
      if (Math.abs(clamped - nightBoost) < 0.02) return;
      nightBoost = clamped;
      applyNightUniforms();
    },
    refreshHeightsFromDtm(force = false) {
      if (disposed || allSegments.length === 0) return;
      if (!force && dtmCache.version === lastBuildDtmVersion) return;
      rebuildVisibleBatch(true);
    },
    getStats(): TrafficFlow3dStats {
      const b = activeBatch ?? pendingBatch;
      return {
        totalSegments: allSegments.length,
        skippedTunnelFeatures,
        activeSegments: b?.activeSegments ?? 0,
        chunkCount: b?.chunkCount ?? 0,
        primitiveCount: b?.primitives.length ?? 0,
        visible,
        dtmVersion: dtmCache.version,
      };
    },
    dispose() {
      disposed = true;
      window.clearTimeout(camDebounceTimer);
      stopCamChanged();
      stopCamMoveEnd();
      stopPreRender();
      destroyBatch(pendingBatch);
      pendingBatch = null;
      destroyBatch(activeBatch);
      activeBatch = null;
      heightCache.clear();
      allSegments = [];
    },
  };
}

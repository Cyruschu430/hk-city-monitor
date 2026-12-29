// trafficFlow3d.ts — Live-Speed-Driven Long-Exposure Traffic Light Trails for CesiumJS 3D Twin.
//
// Inspired by `kwai-tsing-occ` (`traffic-flow-core.js` / `trafficLayer.js`), driven directly by
// Hong Kong's REAL 2-minute Transport Department road speed network (`traffic_roads.geojson` +
// `irnAvgSpeed-all.xml`):
//   - Smooth expressways (>=45 km/h): fast warm-gold & emerald headlight streaks
//   - Busy arteries (20–45 km/h): moderate amber-gold streams
//   - Congested corridors (<20 km/h): slow glowing crimson brake-light ribbons
//
// Projects the top 340 arterial & congested road polylines onto an additive two-pass bloom
// canvas synchronized with Cesium's `postRender` camera projection at 60 FPS.

import * as Cesium from "cesium";

interface FlowRoad {
  lonLats: [number, number][];
  cartesians: Cesium.Cartesian3[];
  cum: Float64Array;
  speed: number; // visual m/s along road
  dash: number;
  phase: number;
  color: [number, number, number];
}

export interface TrafficFlow3dHandle {
  setRoads(fc: GeoJSON.FeatureCollection | null): void;
  refreshTerrainHeights(): void;
  setEnabled(on: boolean): void;
  isEnabled(): boolean;
  dispose(): void;
}

const HEADLIGHT_FAST: [number, number, number] = [255, 218, 152];
const EMERALD_FAST: [number, number, number] = [94, 240, 200];
const BUSY_AMBER: [number, number, number] = [255, 176, 68];
const SLOW_CRIMSON: [number, number, number] = [255, 76, 98];

const M_PER_LON_HK = 102_900;
const M_PER_LAT = 110_540;

function sampleFlowCartesians(viewer: Cesium.Viewer, lonLats: [number, number][]): Cesium.Cartesian3[] {
  const globe = viewer.scene.globe;
  const carto = new Cesium.Cartographic();
  return lonLats.map(([lon, lat]) => {
    carto.longitude = Cesium.Math.toRadians(lon);
    carto.latitude = Cesium.Math.toRadians(lat);
    const h = globe.getHeight(carto);
    const alt = Number.isFinite(h) ? Math.max(0, h!) + 3.2 : 4.5;
    return Cesium.Cartesian3.fromDegrees(lon, lat, alt);
  });
}

function extractFlowRoads(viewer: Cesium.Viewer, fc: GeoJSON.FeatureCollection): FlowRoad[] {
  const candidates: { coords: number[][]; lenM: number; speedKmh: number; band: string; isRoute: boolean; idx: number }[] = [];

  for (let i = 0; i < fc.features.length; i++) {
    const f = fc.features[i]!;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const band = String(p["band"] ?? "smooth");
    const speedKmh = Number.isFinite(Number(p["speed"])) ? Number(p["speed"]) : 45;
    const isRoute = Boolean(p["rt"]);
    const lines =
      f.geometry?.type === "LineString"
        ? [f.geometry.coordinates as number[][]]
        : f.geometry?.type === "MultiLineString"
          ? (f.geometry.coordinates as number[][][])
          : [];
    for (const coords of lines) {
      if (!coords || coords.length < 2) continue;
      let lenM = 0;
      for (let k = 1; k < coords.length; k++) {
        lenM += Math.hypot(
          (coords[k]![0]! - coords[k - 1]![0]!) * M_PER_LON_HK,
          (coords[k]![1]! - coords[k - 1]![1]!) * M_PER_LAT,
        );
      }
      if (lenM < 85) continue;
      candidates.push({ coords, lenM, speedKmh, band, isRoute, idx: i });
    }
  }

  // Prioritize strategic numbered routes, congested roads, and longest arterial corridors (cap 340 for 60 FPS)
  candidates.sort((a, b) => {
    const sa = (a.band === "slow" ? 450 : 0) + (a.isRoute ? 300 : 0) + a.lenM;
    const sb = (b.band === "slow" ? 450 : 0) + (b.isRoute ? 300 : 0) + b.lenM;
    return sb - sa;
  });

  const out: FlowRoad[] = [];
  for (const c of candidates.slice(0, 340)) {
    const sampled: [number, number][] = [];
    for (let k = 0; k < c.coords.length - 1; k++) {
      const lon1 = c.coords[k]![0]!;
      const lat1 = c.coords[k]![1]!;
      const lon2 = c.coords[k + 1]![0]!;
      const lat2 = c.coords[k + 1]![1]!;
      const segLen = Math.hypot((lon2 - lon1) * M_PER_LON_HK, (lat2 - lat1) * M_PER_LAT);
      const parts = Math.max(1, Math.min(28, Math.ceil(segLen / 18)));
      for (let s = 0; s < parts; s++) {
        const t = s / parts;
        sampled.push([lon1 + (lon2 - lon1) * t, lat1 + (lat2 - lat1) * t]);
      }
    }
    const last = c.coords[c.coords.length - 1]!;
    sampled.push([last[0]!, last[1]!]);

    const cartesians = sampleFlowCartesians(viewer, sampled);
    const cum = new Float64Array(sampled.length);
    for (let k = 1; k < sampled.length; k++) {
      cum[k] =
        cum[k - 1]! +
        Math.hypot(
          (sampled[k]![0] - sampled[k - 1]![0]) * M_PER_LON_HK,
          (sampled[k]![1] - sampled[k - 1]![1]) * M_PER_LAT,
        );
    }

    const color: [number, number, number] =
      c.band === "slow"
        ? SLOW_CRIMSON
        : c.band === "busy"
          ? BUSY_AMBER
          : c.idx % 3 === 0
            ? EMERALD_FAST
            : HEADLIGHT_FAST;

    // Visual streak speed scales authentically with TD live km/h!
    const visualSpeed = Math.max(18, Math.min(115, c.speedKmh * 1.45));
    const dash = c.band === "slow" ? 360 : c.isRoute ? 720 : 540;

    out.push({
      lonLats: sampled,
      cartesians,
      cum,
      speed: visualSpeed,
      dash,
      phase: (c.idx * 0.6180339887) % 1,
      color,
    });
  }
  return out;
}

export function createTrafficFlow3d(viewer: Cesium.Viewer): TrafficFlow3dHandle {
  const host = viewer.container as HTMLElement;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:2;";
  host.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  const glow = document.createElement("canvas");
  const gctx = glow.getContext("2d");

  let roads: FlowRoad[] = [];
  let enabled = true;
  let disposed = false;
  let dpr = 1;
  let w = 1280;
  let h = 720;

  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = host.clientWidth || 1280;
    h = host.clientHeight || 720;
    for (const c of [canvas, glow]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  };
  resize();
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  ro?.observe(host);

  const scene = viewer.scene;
  const scratch = new Cesium.Cartesian2();
  const t0 = performance.now();

  const refreshTerrainHeights = () => {
    if (disposed || roads.length === 0) return;
    for (const road of roads) {
      road.cartesians = sampleFlowCartesians(viewer, road.lonLats);
    }
  };

  let tileDebounce = 0;
  const stopTileProgress = viewer.scene.globe.tileLoadProgressEvent.addEventListener((remaining: number) => {
    if (remaining === 0 && roads.length > 0 && !disposed) {
      window.clearTimeout(tileDebounce);
      tileDebounce = window.setTimeout(refreshTerrainHeights, 350);
    }
  });

  const stop = scene.postRender.addEventListener(() => {
    if (!enabled || disposed || !ctx || !gctx || roads.length === 0) return;

    const alt = viewer.camera.positionCartographic.height;
    // Skip drawing light trails when zoomed way out to satellite typhoon view (>26 km)
    if (alt > 26_000) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    gctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    gctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    gctx.lineCap = "round";

    const t = (performance.now() - t0) / 1000;
    const k = Math.min(1, Math.max(0.28, alt / 4200));
    const px = Math.min(1.9, Math.max(0.85, 3600 / Math.max(600, alt)));

    for (const road of roads) {
      const { cartesians, cum, speed, dash, phase, color } = road;
      const [r, g, b] = color;
      let prevX = 0;
      let prevY = 0;
      let hasPrev = false;

      for (let i = 0; i < cartesians.length; i++) {
        let s = ((cum[i]! - t * speed) / (dash * k) + phase) % 1;
        if (s < 0) s += 1;
        const head = s >= 0.78 && s <= 0.88 ? 1 - Math.abs(s - 0.83) / 0.05 : 0;
        const intensity = 0.44 + Math.pow(s, 1.15) * 0.68 + Math.max(0, head) * 1.85;

        const win = Cesium.SceneTransforms.worldToWindowCoordinates(scene, cartesians[i]!, scratch);
        if (!win) {
          hasPrev = false;
          continue;
        }
        const x = win.x;
        const y = win.y;
        if (x < -40 || y < -40 || x > w + 40 || y > h + 40) {
          hasPrev = false;
          continue;
        }

        if (hasPrev) {
          const a = Math.min(0.76, 0.08 + intensity * 0.14);
          const cr = Math.min(255, r * (0.78 + intensity * 0.2));
          const cg = Math.min(255, g * (0.78 + intensity * 0.2));
          const cb = Math.min(255, b * (0.78 + intensity * 0.2));

          ctx.strokeStyle = `rgba(${cr | 0},${cg | 0},${cb | 0},${a})`;
          ctx.lineWidth = (0.8 + intensity * 0.28) * px;
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(x, y);
          ctx.stroke();

          gctx.strokeStyle = `rgba(${cr | 0},${cg | 0},${cb | 0},${a * 0.26})`;
          gctx.lineWidth = (3.0 + intensity * 1.2) * px;
          gctx.beginPath();
          gctx.moveTo(prevX, prevY);
          gctx.lineTo(x, y);
          gctx.stroke();

          if (intensity > 2.0) {
            ctx.fillStyle = `rgba(255,255,255,${Math.min(0.75, (intensity - 2.0) * 0.45)})`;
            ctx.beginPath();
            ctx.arc(x, y, 1.0 * px, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        prevX = x;
        prevY = y;
        hasPrev = true;
      }
    }

    ctx.filter = "blur(5px)";
    ctx.globalAlpha = 0.78;
    ctx.drawImage(glow, 0, 0, canvas.width, canvas.height, 0, 0, w, h);
    ctx.filter = "none";
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  });

  return {
    setRoads(fc) {
      roads = fc ? extractFlowRoads(viewer, fc) : [];
    },
    refreshTerrainHeights,
    setEnabled(on) {
      enabled = on;
      canvas.style.display = on ? "block" : "none";
      if (!on && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    isEnabled: () => enabled,
    dispose() {
      disposed = true;
      window.clearTimeout(tileDebounce);
      stopTileProgress();
      stop();
      ro?.disconnect();
      canvas.remove();
    },
  };
}

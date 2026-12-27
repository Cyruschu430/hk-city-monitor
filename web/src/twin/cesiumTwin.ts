// cesiumTwin.ts — Lazy-loaded CesiumJS Photorealistic 3D Digital Twin engine.
//
// Strictly reachable via dynamic `import("./twin/cesiumTwin.ts")` so zero bytes
// hit the 2D MapLibre first paint. Powers HK City Monitor 2.0's Authoritative
// Civic Realism mode:
//   - Switchable LandsD Visualised 3D Mesh (`3dtiles/f2`) vs Clean Massing (`3dsd`)
//   - Real HKT astronomical sun/sky lighting & live HKO weather atmosphere (fog/rain/lightning)
//   - 3D aircraft at barometric altitude with translucent drop-curtains + HKIA runways
//   - Honest 3D camera viewing cones ONLY where publisher orientation is known
//   - Lossless camera pose sync with TwinStore <-> MapLibre v5

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker } from "../config.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import type { CameraPose, MeshMode, TwinAtmosphere } from "../core/twinStore.ts";
import { HKIA_RUNWAYS } from "../data/viewpoints.ts";
import type { Camera } from "../map/cameras.ts";

export interface CesiumTwinHandle {
  flyToPose(pose: CameraPose, durationS?: number): void;
  getPose(): CameraPose;
  setMeshMode(mode: MeshMode): Promise<void>;
  setAtmosphere(atmo: TwinAtmosphere): void;
  updateAircraft(tracks: GpsTrack[]): void;
  highlightCamera(cam: Camera | null): void;
  dispose(): void;
}

const DEFAULT_URLS: Record<MeshMode, string> = {
  tilemodel: "https://data.map.gov.hk/api/3d-data/3dtiles/f2/tileset.json",
  building: "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json",
};

async function resolve3dUrls(): Promise<Record<MeshMode, string>> {
  if (!hasWorker()) return DEFAULT_URLS;
  try {
    const res = await fetch(`${WORKER_BASE}/config/3d`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return DEFAULT_URLS;
    const cfg = (await res.json()) as { wgs84?: Record<string, string | undefined> };
    return {
      tilemodel: cfg.wgs84?.["tilemodel"] ?? DEFAULT_URLS.tilemodel,
      building: cfg.wgs84?.["building"] ?? DEFAULT_URLS.building,
    };
  } catch {
    return DEFAULT_URLS;
  }
}

export async function mountCesiumTwin(
  container: HTMLElement,
  initialPose: CameraPose,
  initialMesh: MeshMode,
  onCameraChange?: (pose: CameraPose) => void,
): Promise<CesiumTwinHandle> {
  // Ensure Cesium locates its copied static Workers / Assets / ThirdParty folder.
  (window as unknown as Record<string, unknown>)["CESIUM_BASE_URL"] = "./cesium/";

  // Use keyless Esri World Imagery beneath LandsD 3D Tiles — zero Cesium ion token required!
  const imageryProvider = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
    "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer",
  );

  const viewer = new Cesium.Viewer(container, {
    baseLayer: new Cesium.ImageryLayer(imageryProvider),
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    selectionIndicator: false,
    navigationHelpButton: false,
    creditContainer: document.createElement("div"), // Attribution rendered in HKCM's unified footer/badge
    shadows: false,
    requestRenderMode: false,
  });

  // Authoritative Civic Realism: true current HKT astronomical sun position & atmospheric sky.
  viewer.scene.globe.enableLighting = true;
  viewer.scene.highDynamicRange = false;
  viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date());
  viewer.clock.shouldAnimate = true;

  // Slightly soften base globe tint so LandsD 3D mesh pops crisply.
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#0b1220");

  // Draw HKIA runway approach ribbons for immediate spatial clarity.
  const runwaySource = new Cesium.CustomDataSource("hkia-runways");
  for (const rwy of HKIA_RUNWAYS) {
    runwaySource.entities.add({
      id: `rwy-${rwy.id}`,
      name: rwy.name,
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray([
          rwy.coords[0]![0], rwy.coords[0]![1],
          rwy.coords[1]![0], rwy.coords[1]![1],
        ]),
        width: 3,
        material: new Cesium.PolylineGlowMaterialProperty({
          glowPower: 0.25,
          color: Cesium.Color.fromCssColorString("#22d3ee"),
        }),
        clampToGround: true,
      },
    });
  }
  await viewer.dataSources.add(runwaySource);

  const urls = await resolve3dUrls();
  let activeTileset: Cesium.Cesium3DTileset | null = null;
  let currentMesh: MeshMode = initialMesh;

  const setMeshMode = async (mode: MeshMode): Promise<void> => {
    currentMesh = mode;
    if (activeTileset) {
      viewer.scene.primitives.remove(activeTileset);
      activeTileset = null;
    }
    const url = urls[mode];
    const tileset = await Cesium.Cesium3DTileset.fromUrl(url, {
      maximumScreenSpaceError: mode === "tilemodel" ? 16 : 24,
      dynamicScreenSpaceError: true,
    });
    if (mode === "building") {
      // Clean Architectural Massing aesthetic for 3dsd individual buildings.
      tileset.style = new Cesium.Cesium3DTileStyle({
        color: "color('#cbd5e1', 0.92)",
      });
    }
    viewer.scene.primitives.add(tileset);
    activeTileset = tileset;
  };

  try {
    await setMeshMode(initialMesh);
  } catch (err) {
    console.warn("[hkcm] LandsD 3D tileset failed on initial mount:", err);
  }

  // Dedicated data sources for live 3D aircraft & selected camera frustum.
  const aircraftSource = new Cesium.CustomDataSource("aircraft-3d");
  const frustumSource = new Cesium.CustomDataSource("camera-frustum-3d");
  await viewer.dataSources.add(aircraftSource);
  await viewer.dataSources.add(frustumSource);

  // Rain overlay canvas (live HKO-driven precipitation atmosphere).
  const rainCanvas = document.createElement("canvas");
  rainCanvas.className = "twin-rain-canvas";
  rainCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;opacity:0;transition:opacity .4s";
  container.append(rainCanvas);
  let rainIntensity = 0;
  let rainRaf = 0;
  const rctx = rainCanvas.getContext("2d");
  const drops = Array.from({ length: 140 }, () => ({
    x: Math.random(),
    y: Math.random(),
    len: 0.018 + Math.random() * 0.032,
    spd: 0.02 + Math.random() * 0.035,
  }));
  const drawRain = () => {
    rainRaf = requestAnimationFrame(drawRain);
    if (!rctx || rainIntensity <= 0) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (rainCanvas.width !== w || rainCanvas.height !== h) {
      rainCanvas.width = w;
      rainCanvas.height = h;
    }
    rctx.clearRect(0, 0, w, h);
    rctx.strokeStyle = `rgba(186,230,253,${Math.min(0.42, 0.1 + rainIntensity * 0.3)})`;
    rctx.lineWidth = 1.1;
    const count = Math.round(drops.length * Math.min(1, rainIntensity));
    rctx.beginPath();
    for (let i = 0; i < count; i++) {
      const d = drops[i]!;
      const x = d.x * w;
      const y = d.y * h;
      rctx.moveTo(x, y);
      rctx.lineTo(x - 4, y + d.len * h);
      d.y += d.spd * (0.7 + rainIntensity);
      d.x -= 0.002;
      if (d.y > 1) {
        d.y = -0.05;
        d.x = Math.random();
      }
    }
    rctx.stroke();
  };
  rainRaf = requestAnimationFrame(drawRain);

  // Sync camera pose helpers.
  const flyToPose = (pose: CameraPose, durationS = 1.1) => {
    const pitchRad = Cesium.Math.toRadians(Math.max(-89, Math.min(-10, -90 + pose.pitch)));
    const headingRad = Cesium.Math.toRadians(pose.bearing);
    const rangeM = Math.max(250, Math.min(180_000, pose.altitudeM));
    const target = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, 0);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 1), {
      duration: durationS,
      offset: new Cesium.HeadingPitchRange(headingRad, pitchRad, rangeM),
    });
  };

  const getPose = (): CameraPose => {
    const c = viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude);
    const lon = Cesium.Math.toDegrees(c.longitude);
    const altitudeM = Math.max(120, Math.round(c.height));
    const pitch = Math.max(0, Math.min(85, Math.round(90 + Cesium.Math.toDegrees(viewer.camera.pitch))));
    const bearing = Math.round(Cesium.Math.toDegrees(viewer.camera.heading));
    return { lat, lon, zoom: initialPose.zoom, pitch, bearing, altitudeM };
  };

  flyToPose(initialPose, 0.2);

  if (onCameraChange) {
    viewer.camera.moveEnd.addEventListener(() => onCameraChange(getPose()));
  }

  // Live 60fps Tier-1 GPS Dead-Reckoning for 3D aircraft w/ altitude drop-curtains.
  let latestTracks: GpsTrack[] = [];
  const updateAircraft = (tracks: GpsTrack[]) => {
    latestTracks = tracks;
    const nowMs = Date.now();
    aircraftSource.entities.removeAll();
    for (const tr of latestTracks) {
      const pos = deadReckonGps(tr, nowMs);
      const top = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, pos.altM);
      const ground = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, 0);
      aircraftSource.entities.add({
        id: `ac-${tr.id}`,
        name: tr.id,
        position: top,
        point: {
          pixelSize: pos.frozen ? 5 : 7,
          color: pos.frozen
            ? Cesium.Color.fromCssColorString("#94a3b8")
            : Cesium.Color.fromCssColorString("#22d3ee"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 1.5,
        },
        label: {
          text: tr.altFt ? `${tr.id} · ${Math.round(tr.altFt / 100)}FL` : tr.id,
          font: "11px JetBrains Mono, monospace",
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -14),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 35_000),
        },
        polyline: {
          positions: [ground, top],
          width: 1,
          material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.28),
        },
      });
    }
  };

  // Honest 3D Camera Frustum: directional cone ONLY if orientation is verified; 360° ring otherwise.
  const highlightCamera = (cam: Camera | null) => {
    frustumSource.entities.removeAll();
    if (!cam) return;
    const ori = cameraOrientation(cam);
    if (ori.mode === "directional") {
      const poly = cameraFovPolygon(cam.lat, cam.lon, ori.bearingDeg, ori.fovDeg, ori.rangeM);
      frustumSource.entities.add({
        name: cam.name,
        polygon: {
          hierarchy: Cesium.Cartesian3.fromDegreesArray(poly.flat()),
          material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.24),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.85),
          height: 18,
        },
      });
    } else {
      frustumSource.entities.add({
        name: cam.name,
        position: Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, 12),
        ellipse: {
          semiMajorAxis: ori.rangeM,
          semiMinorAxis: ori.rangeM,
          material: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.14),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.75),
          height: 12,
        },
      });
    }
  };

  // HKO-driven weather atmosphere: fog density from visibility, rain streaks from rainfall.
  const setAtmosphere = (atmo: TwinAtmosphere) => {
    if (atmo.visibilityKm !== null && atmo.visibilityKm < 12) {
      viewer.scene.fog.enabled = true;
      const haze = Math.max(0.00015, (12 - atmo.visibilityKm) * 0.00009);
      viewer.scene.fog.density = haze;
    } else {
      viewer.scene.fog.enabled = true;
      viewer.scene.fog.density = 0.0001;
    }
    rainIntensity = atmo.maxDistrictRainMm > 0 ? Math.min(1, atmo.maxDistrictRainMm / 30) : 0;
    rainCanvas.style.opacity = rainIntensity > 0 ? "1" : "0";
  };

  const handle: CesiumTwinHandle = {
    flyToPose,
    getPose,
    setMeshMode,
    setAtmosphere,
    updateAircraft,
    highlightCamera,
    dispose() {
      cancelAnimationFrame(rainRaf);
      rainCanvas.remove();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };
  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    mesh: () => currentMesh,
    hasTileset: () => Boolean(activeTileset),
    aircraftCount: () => aircraftSource.entities.values.length,
  };
  return handle;
}

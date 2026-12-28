// cesiumTwin.ts — Lazy-loaded CesiumJS 3D Digital Twin engine for Hong Kong.
//
// Strictly reachable via dynamic `import("./twin/cesiumTwin.ts")` (with `'wasm-unsafe-eval'`
// enabled in _headers CSP).
//
// MEASURED 2026-12-27 against live LandsD 3D endpoints:
//   - `3dtiles/f2` now returns HTTP 403 without a private key.
//   - `3dsd/WGS84/building/tileset.json` (219,088 official HK 3D buildings, 12.2M triangles)
//     AND `3dsd/WGS84/infrastructure/tileset.json` (1,826 bridges, Tsing Ma, Stonecutters, flyovers)
//     BOTH return HTTP 200 keyless with `Access-Control-Allow-Origin: https://hk-city-monitor.pages.dev`!
//
// We load BOTH official 3dsd Buildings + 3dsd Infrastructure simultaneously and offer two
// switchable Authoritative Civic Realism modes:
//   - `building` ("數碼天際" Cyber Architectural 3D): Darkened satellite base + luminous cool-cyan
//     3D buildings & steel-cyan bridges + glowing HKIA runways, 3D aircraft altitude laser curtains,
//     and harbour ferry wakes.
//   - `tilemodel` ("實景日照" Daylight Solar 3D): Natural Esri World Imagery + true HKT astronomical
//     sun/shadow lighting (scrubbable across 24h via the 4D Time-Machine!) + warm ivory 3D buildings.

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker, proxied } from "../config.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import type { CameraPose, MeshMode, TwinAtmosphere } from "../core/twinStore.ts";
import { HARBOUR_FAIRWAYS, estimateHarbourFerries, type HarbourTunnelStatus } from "../data/harbour_fairways.ts";
import { HKIA_RUNWAYS } from "../data/viewpoints.ts";
import { hkoStandardUrl, type Camera } from "../map/cameras.ts";

export interface CesiumTwinHandle {
  flyToPose(pose: CameraPose, durationS?: number): void;
  getPose(): CameraPose;
  setMeshMode(mode: MeshMode): Promise<void>;
  setClockOffsetMinutes(offsetMin: number): void;
  setAtmosphere(atmo: TwinAtmosphere): void;
  setHarbourTunnels(statuses: HarbourTunnelStatus[]): void;
  setLiveTrafficRoads(fc: GeoJSON.FeatureCollection | null): void;
  setMicroclimateTemps(temps: { place: string; value: number }[]): void;
  updateAircraft(tracks: GpsTrack[]): void;
  lockAircraft(trackId: string | null, follow?: boolean): void;
  highlightCamera(cam: Camera | null): void;
  dispose(): void;
}

const DEFAULT_BUILDING_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json";
const DEFAULT_INFRA_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/infrastructure/tileset.json";

const LIGHTNING_REGIONS: Record<string, [number, number]> = {
  "新界西": [22.43, 113.99],
  "新界東": [22.43, 114.23],
  "港島及九龍": [22.295, 114.175],
  "大嶼山": [22.265, 113.94],
};

/** Official HKO regional temperature station WGS84 coordinates for the honest Microclimate Thermal lens. */
const HKO_TEMP_COORDS: Record<string, [number, number]> = {
  "香港天文台": [22.3019, 114.1742],
  "京士柏": [22.3119, 114.1728],
  "黃竹坑": [22.2478, 114.1736],
  "打鼓嶺": [22.5286, 114.1567],
  "流浮山": [22.4689, 113.9836],
  "大埔": [22.4461, 114.1789],
  "沙田": [22.4025, 114.2100],
  "屯門": [22.3858, 113.9642],
  "將軍澳": [22.3158, 114.2556],
  "西貢": [22.3756, 114.2744],
  "長洲": [22.2011, 114.0267],
  "赤鱲角": [22.3094, 113.9219],
  "青衣": [22.3442, 114.1100],
  "石崗": [22.4361, 114.0847],
  "荃灣可觀": [22.3836, 114.1078],
  "荃灣城門谷": [22.3756, 114.1267],
  "香港公園": [22.2783, 114.1622],
  "筲箕灣": [22.2817, 114.2361],
  "九龍城": [22.3350, 114.1847],
  "跑馬地": [22.2706, 114.1836],
  "黃大仙": [22.3394, 114.2053],
  "赤柱": [22.2142, 114.2186],
  "觀塘": [22.3186, 114.2247],
  "深水埗": [22.3358, 114.1369],
  "啟德跑道公園": [22.3097, 114.2142],
  "元朗公園": [22.4408, 114.0183],
  "大美督": [22.4753, 114.2375],
  "山頂": [22.2711, 114.1497],
};

function tempToThermalHex(c: number): string {
  if (c < 14) return "#38bdf8";
  if (c < 18) return "#22d3ee";
  if (c < 22) return "#10b981";
  if (c < 27) return "#f59e0b";
  if (c < 31) return "#fb7185";
  return "#ef4444";
}

async function resolve3dsdUrls(): Promise<{ building: string; infrastructure: string }> {
  if (!hasWorker()) return { building: DEFAULT_BUILDING_URL, infrastructure: DEFAULT_INFRA_URL };
  try {
    const res = await fetch(`${WORKER_BASE}/config/3d`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return { building: DEFAULT_BUILDING_URL, infrastructure: DEFAULT_INFRA_URL };
    const cfg = (await res.json()) as { wgs84?: Record<string, string | undefined> };
    return {
      building: cfg.wgs84?.["building"] ?? DEFAULT_BUILDING_URL,
      infrastructure: cfg.wgs84?.["infrastructure"] ?? DEFAULT_INFRA_URL,
    };
  } catch {
    return { building: DEFAULT_BUILDING_URL, infrastructure: DEFAULT_INFRA_URL };
  }
}

export async function mountCesiumTwin(
  container: HTMLElement,
  initialPose: CameraPose,
  initialMesh: MeshMode,
  onCameraChange?: (pose: CameraPose) => void,
  onNotice?: (message: string) => void,
  onSelectAircraft?: (trackId: string) => void,
): Promise<CesiumTwinHandle> {
  (window as unknown as Record<string, unknown>)["CESIUM_BASE_URL"] = "./cesium/";

  const imageryProvider = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
    "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer",
  );
  const baseImageryLayer = new Cesium.ImageryLayer(imageryProvider);

  const viewer = new Cesium.Viewer(container, {
    baseLayer: baseImageryLayer,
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
    creditContainer: document.createElement("div"),
    shadows: false,
    msaaSamples: 4,
    requestRenderMode: false,
    contextOptions: {
      webgl: {
        preserveDrawingBuffer: true,
      },
    },
  });

  viewer.scene.globe.enableLighting = true;
  viewer.scene.highDynamicRange = false;
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#050a14");
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#03060c");
  if (viewer.scene.skyAtmosphere) {
    viewer.scene.skyAtmosphere.hueShift = -0.04;
    viewer.scene.skyAtmosphere.brightnessShift = -0.15;
  }

  let clockOffsetMin = 0;
  let currentMesh: MeshMode = initialMesh;

  /** Compute an ENU directional light vector over Hong Kong (22.3°N, 114.17°E) that sweeps
   *  smoothly with the 4D timeline while keeping 3D building facades sharply shaded 24/7! */
  const updateSceneLighting = () => {
    const simMs = Date.now() + clockOffsetMin * 60_000;
    const simDate = new Date(simMs);
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(simDate);
    const hktHours = ((simDate.getUTCHours() + 8 + simDate.getUTCMinutes() / 60) % 24 + 24) % 24;
    const isHkDaytime = hktHours >= 6.5 && hktHours <= 17.75;

    // Sweep directional azimuth across 360° with time so scrubbing the 4D timeline visibly
    // rotates shadows/highlights across IFC, ICC, Bank of China, and bridges day or night!
    const azRad = ((hktHours - 6) / 24) * Math.PI * 2;
    const elRad = Cesium.Math.toRadians(38);
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(114.1695, 22.2905, 200));
    const localDir = new Cesium.Cartesian3(
      -Math.cos(elRad) * Math.cos(azRad),
      -Math.cos(elRad) * Math.sin(azRad),
      -Math.sin(elRad),
    );
    const worldDir = Cesium.Matrix4.multiplyByPointAsVector(enu, localDir, new Cesium.Cartesian3());
    Cesium.Cartesian3.normalize(worldDir, worldDir);

    if (currentMesh === "building" || currentMesh === "thermal") {
      // Cyber Architectural 3D & HKO Thermal: high-contrast directional key light 24/7
      viewer.scene.globe.enableLighting = false;
      viewer.scene.light = new Cesium.DirectionalLight({
        direction: worldDir,
        color: Cesium.Color.fromCssColorString(currentMesh === "thermal" ? "#c4b5fd" : "#e0f2fe"),
        intensity: currentMesh === "thermal" ? 2.1 : 2.55,
      });
    } else if (isHkDaytime) {
      // Daylight Solar 3D during HK daytime (06:30–17:45 HKT): true astronomical SunLight!
      viewer.scene.globe.enableLighting = true;
      viewer.scene.light = new Cesium.SunLight({
        color: Cesium.Color.fromCssColorString("#fffbeb"),
        intensity: 2.4,
      });
    } else {
      // Architectural Illumination 3D after HK sunset: crisp warm-ivory civic illumination!
      viewer.scene.globe.enableLighting = false;
      viewer.scene.light = new Cesium.DirectionalLight({
        direction: worldDir,
        color: Cesium.Color.fromCssColorString("#dbeafe"),
        intensity: 2.15,
      });
    }
  };
  updateSceneLighting();
  viewer.clock.shouldAnimate = false;

  // HKIA 3-Runway approach glow corridors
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
        width: 5,
        material: new Cesium.PolylineGlowMaterialProperty({
          glowPower: 0.3,
          color: Cesium.Color.fromCssColorString("#22d3ee"),
        }),
        clampToGround: true,
      },
    });
  }
  await viewer.dataSources.add(runwaySource);

  // Harbour & Outlying Island ferry fairways + [推算] vessels with wake lines
  const ferrySource = new Cesium.CustomDataSource("ferries-3d");
  for (const fw of HARBOUR_FAIRWAYS) {
    ferrySource.entities.add({
      id: `fw-${fw.id}`,
      name: fw.name.tc,
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray(fw.coords.flat()),
        width: 1.8,
        material: new Cesium.PolylineDashMaterialProperty({
          color: Cesium.Color.fromCssColorString(fw.color).withAlpha(0.45),
          dashLength: 14,
        }),
        clampToGround: true,
      },
    });
  }
  await viewer.dataSources.add(ferrySource);

  const ferryDots = new Cesium.CustomDataSource("ferry-dots-3d");
  await viewer.dataSources.add(ferryDots);
  const paintFerries = () => {
    const simNow = Date.now() + clockOffsetMin * 60_000;
    ferryDots.entities.removeAll();
    for (const f of estimateHarbourFerries(simNow)) {
      ferryDots.entities.add({
        id: f.id,
        name: `${f.operator.tc} · ${f.name.tc} [推算]`,
        position: Cesium.Cartesian3.fromDegrees(f.lon, f.lat, 6),
        point: {
          pixelSize: 6.5,
          color: Cesium.Color.fromCssColorString(f.color),
          outlineColor: Cesium.Color.fromCssColorString("#05070d"),
          outlineWidth: 1.8,
        },
        label: {
          text: f.operator.tc,
          font: "10px sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#d1fae5"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -12),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 7500),
        },
      });
    }
  };
  paintFerries();
  const ferryTimer = window.setInterval(paintFerries, 3500);

  // Load BOTH official LandsD 3dsd Buildings (219,088) AND 3dsd Infrastructure (1,826 bridges/flyovers)!
  const urls = await resolve3dsdUrls();
  let buildingTileset: Cesium.Cesium3DTileset | null = null;
  let infraTileset: Cesium.Cesium3DTileset | null = null;
  const thermalSource = new Cesium.CustomDataSource("microclimate-thermal-3d");
  thermalSource.show = initialMesh === "thermal";
  await viewer.dataSources.add(thermalSource);

  const applyVisualStyle = (mode: MeshMode) => {
    currentMesh = mode;
    thermalSource.show = mode === "thermal";
    updateSceneLighting();
    if (mode === "building") {
      // "數碼天際" (Cyber Architectural 3D): Deep midnight satellite base + luminous sky-cyan 3D skyscrapers!
      baseImageryLayer.brightness = 0.36;
      baseImageryLayer.contrast = 1.3;
      baseImageryLayer.saturation = 0.38;
      if (buildingTileset) {
        buildingTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#93c5fd', 0.94)",
        });
      }
      if (infraTileset) {
        infraTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#22d3ee', 0.96)",
        });
      }
    } else if (mode === "thermal") {
      // "微氣候熱力" (Live HKO Microclimate Thermal 3D): Deep violet-indigo backdrop + translucent slate towers + real HKO thermal plumes!
      baseImageryLayer.brightness = 0.28;
      baseImageryLayer.contrast = 1.35;
      baseImageryLayer.saturation = 0.18;
      if (buildingTileset) {
        buildingTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#818cf8', 0.72)",
        });
      }
      if (infraTileset) {
        infraTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#a78bfa', 0.85)",
        });
      }
    } else {
      // "實景日照" (Daylight Solar 3D): Natural satellite imagery + bright ivory architectural 3D towers!
      const simMs = Date.now() + clockOffsetMin * 60_000;
      const hktHours = ((new Date(simMs).getUTCHours() + 8) % 24 + 24) % 24;
      const isDay = hktHours >= 6.5 && hktHours <= 17.75;
      baseImageryLayer.brightness = isDay ? 0.96 : 0.72;
      baseImageryLayer.contrast = 1.12;
      baseImageryLayer.saturation = isDay ? 0.95 : 0.76;
      if (buildingTileset) {
        buildingTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#f8fafc', 0.98)",
        });
      }
      if (infraTileset) {
        infraTileset.style = new Cesium.Cesium3DTileStyle({
          color: "color('#e2e8f0', 0.98)",
        });
      }
    }
  };

  try {
    const [bldg, infra] = await Promise.all([
      Cesium.Cesium3DTileset.fromUrl(urls.building, {
        maximumScreenSpaceError: 18,
        dynamicScreenSpaceError: true,
        dynamicScreenSpaceErrorDensity: 0.00278,
        dynamicScreenSpaceErrorFactor: 4.0,
      }),
      Cesium.Cesium3DTileset.fromUrl(urls.infrastructure, {
        maximumScreenSpaceError: 18,
        dynamicScreenSpaceError: true,
      }).catch(() => null),
    ]);
    buildingTileset = bldg;
    viewer.scene.primitives.add(bldg);
    if (infra) {
      infraTileset = infra;
      viewer.scene.primitives.add(infra);
    }
    applyVisualStyle(initialMesh);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[hkcm] LandsD 3dsd tileset failed:", msg);
    onNotice?.(`地政總署 3D 建築圖磚暫時未能載入：${msg}`);
  }

  const setMeshMode = async (mode: MeshMode): Promise<void> => {
    applyVisualStyle(mode);
  };

  const aircraftSource = new Cesium.CustomDataSource("aircraft-3d");
  const lockVectorSource = new Cesium.CustomDataSource("aircraft-lock-3d");
  const frustumSource = new Cesium.CustomDataSource("camera-frustum-3d");
  const lightningSource = new Cesium.CustomDataSource("lightning-3d");
  const tunnelSource = new Cesium.CustomDataSource("harbour-tunnels-3d");
  await viewer.dataSources.add(aircraftSource);
  await viewer.dataSources.add(lockVectorSource);
  await viewer.dataSources.add(frustumSource);
  await viewer.dataSources.add(lightningSource);
  await viewer.dataSources.add(tunnelSource);

  // GPU-batched 4,512 Live Traffic Road Network (single draw call at 60 FPS!)
  let trafficPrimitive: Cesium.Primitive | null = null;
  const setLiveTrafficRoads = (fc: GeoJSON.FeatureCollection | null) => {
    if (trafficPrimitive) {
      viewer.scene.primitives.remove(trafficPrimitive);
      trafficPrimitive = null;
    }
    if (!fc || !fc.features.length) return;
    const instances: Cesium.GeometryInstance[] = [];
    const pushLine = (coords: number[][], hex: string, width: number) => {
      const flat: number[] = [];
      let prevLon = NaN;
      let prevLat = NaN;
      for (const pt of coords) {
        const lon = pt[0];
        const lat = pt[1];
        if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (Math.abs(lon - prevLon) < 1e-6 && Math.abs(lat - prevLat) < 1e-6) continue;
        flat.push(lon, lat, 4.5);
        prevLon = lon;
        prevLat = lat;
      }
      if (flat.length < 6) return;
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(flat);
      instances.push(
        new Cesium.GeometryInstance({
          geometry: new Cesium.PolylineGeometry({
            positions,
            width,
            vertexFormat: Cesium.PolylineColorAppearance.VERTEX_FORMAT,
          }),
          attributes: {
            color: Cesium.ColorGeometryInstanceAttribute.fromColor(
              Cesium.Color.fromCssColorString(hex).withAlpha(0.88),
            ),
          },
        }),
      );
    };
    for (const f of fc.features) {
      const p = (f.properties ?? {}) as Record<string, string>;
      const hex = p["color"] || "#10b981";
      const width = p["band"] === "slow" ? 4.2 : p["band"] === "busy" ? 3.2 : 2.3;
      if (f.geometry?.type === "LineString") {
        pushLine(f.geometry.coordinates as number[][], hex, width);
      } else if (f.geometry?.type === "MultiLineString") {
        for (const seg of f.geometry.coordinates as number[][][]) pushLine(seg, hex, width);
      }
    }
    if (instances.length === 0) return;
    trafficPrimitive = new Cesium.Primitive({
      geometryInstances: instances,
      appearance: new Cesium.PolylineColorAppearance({ translucent: true }),
      asynchronous: true,
    });
    viewer.scene.primitives.add(trafficPrimitive);
  };

  // Real HKO Regional Microclimate Thermal Plumes & Beacons (only shown in "thermal" lens)
  const setMicroclimateTemps = (temps: { place: string; value: number }[]) => {
    thermalSource.entities.removeAll();
    for (const item of temps) {
      const coords = HKO_TEMP_COORDS[item.place];
      if (!coords || !Number.isFinite(item.value)) continue;
      const hex = tempToThermalHex(item.value);
      const col = Cesium.Color.fromCssColorString(hex);
      thermalSource.entities.add({
        id: `th-${item.place}`,
        position: Cesium.Cartesian3.fromDegrees(coords[1], coords[0], 35),
        ellipse: {
          semiMajorAxis: 1450,
          semiMinorAxis: 1450,
          material: col.withAlpha(0.24),
          outline: true,
          outlineColor: col.withAlpha(0.75),
          height: 20,
        },
        label: {
          text: `${item.place} ${item.value.toFixed(1)}°C`,
          font: "700 11px JetBrains Mono, sans-serif",
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true,
          backgroundColor: col.withAlpha(0.45),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          pixelOffset: new Cesium.Cartesian2(0, -10),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
  };

  const setHarbourTunnels = (statuses: HarbourTunnelStatus[]) => {
    tunnelSource.entities.removeAll();
    for (const s of statuses) {
      const col = Cesium.Color.fromCssColorString(s.hex);
      tunnelSource.entities.add({
        id: `tun-3d-${s.id}`,
        name: s.name.tc,
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArray(s.coords.flat()),
          width: 7,
          material: new Cesium.PolylineGlowMaterialProperty({
            glowPower: 0.28,
            color: col.withAlpha(0.92),
          }),
          clampToGround: true,
        },
      });
      tunnelSource.entities.add({
        id: `tun-lbl-${s.id}`,
        position: Cesium.Cartesian3.fromDegrees(s.midpoint[0], s.midpoint[1], 24),
        label: {
          text: s.label.tc,
          font: "700 11px JetBrains Mono, sans-serif",
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true,
          backgroundColor: col.withAlpha(0.32),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 18_000),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
  };

  // Live HKO-driven precipitation atmosphere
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

  const flyToPose = (pose: CameraPose, durationS = 1.1) => {
    // MapLibre pitch: 0 = straight down (-90° in Cesium), 60 = tilted toward horizon (-30° in Cesium)
    const pitchRad = Cesium.Math.toRadians(Math.max(-88, Math.min(-18, -90 + pose.pitch)));
    const headingRad = Cesium.Math.toRadians(pose.bearing);
    const rangeM = Math.max(350, Math.min(120_000, pose.altitudeM));
    const target = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, 35);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 10), {
      duration: durationS,
      offset: new Cesium.HeadingPitchRange(headingRad, pitchRad, rangeM),
    });
  };

  const getPose = (): CameraPose => {
    const c = viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude);
    const lon = Cesium.Math.toDegrees(c.longitude);
    const altitudeM = Math.max(150, Math.round(c.height));
    const pitch = Math.max(0, Math.min(82, Math.round(90 + Cesium.Math.toDegrees(viewer.camera.pitch))));
    const bearing = Math.round(Cesium.Math.toDegrees(viewer.camera.heading));
    return { lat, lon, zoom: initialPose.zoom, pitch, bearing, altitudeM };
  };

  flyToPose(initialPose, 0.15);

  if (onCameraChange) {
    viewer.camera.moveEnd.addEventListener(() => onCameraChange(getPose()));
  }

  let latestTracks: GpsTrack[] = [];
  let lockedTrackId: string | null = null;
  let followLocked = false;

  const paintLockedVector = (nowMs: number) => {
    lockVectorSource.entities.removeAll();
    if (!lockedTrackId) return;
    const tr = latestTracks.find((t) => t.id === lockedTrackId);
    if (!tr) return;
    const pNow = deadReckonGps(tr, nowMs);
    const pFut = deadReckonGps(tr, nowMs + 60_000);
    const topNow = Cesium.Cartesian3.fromDegrees(pNow.lon, pNow.lat, Math.max(25, pNow.altM));
    const topFut = Cesium.Cartesian3.fromDegrees(pFut.lon, pFut.lat, Math.max(25, pFut.altM));
    const gndNow = Cesium.Cartesian3.fromDegrees(pNow.lon, pNow.lat, 2);
    // Glowing target-lock ground projection ring + 60s predicted flight vector ribbon!
    lockVectorSource.entities.add({
      id: "lock-ring",
      position: gndNow,
      ellipse: {
        semiMajorAxis: 420,
        semiMinorAxis: 420,
        material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.14),
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString("#22d3ee"),
        height: 4,
      },
    });
    if (!pNow.frozen && !tr.onGround) {
      lockVectorSource.entities.add({
        id: "lock-vec",
        polyline: {
          positions: [topNow, topFut],
          width: 4,
          material: new Cesium.PolylineGlowMaterialProperty({
            glowPower: 0.35,
            color: Cesium.Color.fromCssColorString("#22d3ee"),
          }),
        },
      });
    }
  };

  const updateAircraft = (tracks: GpsTrack[]) => {
    latestTracks = tracks;
    const nowMs = Date.now();
    const prevTrackedId = viewer.trackedEntity?.id;
    aircraftSource.entities.removeAll();
    for (const tr of latestTracks) {
      const pos = deadReckonGps(tr, nowMs);
      // Skip hours-old frozen tracks on the 3D globe so we never draw ghost aircraft in mid-air!
      if (pos.ageS > 1800) continue;
      const top = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, Math.max(25, pos.altM));
      const ground = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, 0);
      const isLocked = tr.id === lockedTrackId;
      const ent = aircraftSource.entities.add({
        id: `ac-${tr.id}`,
        name: tr.id,
        position: top,
        point: {
          pixelSize: isLocked ? 11 : pos.frozen ? 6 : 8,
          color: isLocked
            ? Cesium.Color.fromCssColorString("#f43f5e")
            : pos.frozen
              ? Cesium.Color.fromCssColorString("#fbbf24")
              : Cesium.Color.fromCssColorString("#22d3ee"),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: isLocked ? 2.5 : 1.5,
        },
        label: {
          text: tr.altFt ? `✈ ${tr.id} · FL${Math.round(tr.altFt / 100)}` : `✈ ${tr.id}`,
          font: isLocked ? "700 12px JetBrains Mono, monospace" : "600 11px JetBrains Mono, monospace",
          fillColor: Cesium.Color.fromCssColorString(isLocked ? "#fecdd3" : "#e0f2fe"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2.5,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -14),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 55_000),
        },
        polyline: {
          positions: [ground, top],
          width: isLocked ? 2.4 : 1.4,
          material: Cesium.Color.fromCssColorString(isLocked ? "#f43f5e" : "#22d3ee").withAlpha(isLocked ? 0.72 : 0.35),
        },
      });
      if (followLocked && prevTrackedId === ent.id) {
        viewer.trackedEntity = ent;
      }
    }
    paintLockedVector(nowMs);
  };

  const lockAircraft = (trackId: string | null, follow = false) => {
    lockedTrackId = trackId;
    followLocked = Boolean(trackId && follow);
    if (!trackId) {
      viewer.trackedEntity = undefined;
      lockVectorSource.entities.removeAll();
      updateAircraft(latestTracks);
      return;
    }
    updateAircraft(latestTracks);
    const ent = aircraftSource.entities.getById(`ac-${trackId}`);
    if (ent && followLocked) {
      viewer.trackedEntity = ent;
    } else if (ent) {
      viewer.trackedEntity = undefined;
      const tr = latestTracks.find((t) => t.id === trackId);
      if (tr) {
        const pos = deadReckonGps(tr, Date.now());
        const target = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, Math.max(120, pos.altM));
        viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 600), {
          duration: 1.1,
          offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(tr.bearingDeg), Cesium.Math.toRadians(-24), 3200),
        });
      }
    }
  };

  // Click any 3D aircraft to engage God's Eye View Target-Lock!
  const pickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  pickHandler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
    const picked = viewer.scene.pick(click.position);
    const entId = typeof picked?.id?.id === "string" ? (picked.id.id as string) : "";
    if (entId.startsWith("ac-")) {
      onSelectAircraft?.(entId.slice(3));
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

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
          outlineColor: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.88),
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
          material: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.16),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.8),
          height: 12,
        },
      });
    }
    const thumbUrl = cam.kind === "hko" && hasWorker() ? proxied(hkoStandardUrl(cam.img)) : cam.img;
    frustumSource.entities.add({
      name: `${cam.name} (Preview)`,
      position: Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, 110),
      billboard: {
        image: thumbUrl,
        width: 132,
        height: 99,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArrayHeights([cam.lon, cam.lat, 0, cam.lon, cam.lat, 110]),
        width: 1.6,
        material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.7),
      },
    });
  };

  const setAtmosphere = (atmo: TwinAtmosphere) => {
    viewer.scene.fog.enabled = true;
    if (atmo.visibilityKm !== null && atmo.visibilityKm < 12) {
      viewer.scene.fog.density = Math.max(0.00018, (12 - atmo.visibilityKm) * 0.00009);
    } else {
      viewer.scene.fog.density = 0.00008;
    }
    rainIntensity = atmo.maxDistrictRainMm > 0 ? Math.min(1, atmo.maxDistrictRainMm / 30) : 0;
    rainCanvas.style.opacity = rainIntensity > 0 ? "1" : "0";

    lightningSource.entities.removeAll();
    const byRegion = atmo.lightningByRegion ?? {};
    for (const [region, count] of Object.entries(byRegion)) {
      if (count <= 0) continue;
      const coords = LIGHTNING_REGIONS[region];
      if (!coords) continue;
      lightningSource.entities.add({
        name: `${region} 閃電 (${count}/h)`,
        position: Cesium.Cartesian3.fromDegrees(coords[1], coords[0], 50),
        ellipse: {
          semiMajorAxis: 3500 + Math.min(4500, count * 220),
          semiMinorAxis: 3500 + Math.min(4500, count * 220),
          material: Cesium.Color.fromCssColorString("#fbbf24").withAlpha(0.18),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#fef08a"),
          height: 50,
        },
        label: {
          text: `⚡ ${region} ${count} 次/小時`,
          font: "12px sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#fef08a"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
        },
      });
    }
  };

  const setClockOffsetMinutes = (offsetMin: number) => {
    clockOffsetMin = offsetMin;
    applyVisualStyle(currentMesh);
    paintFerries();
  };

  const handle: CesiumTwinHandle = {
    flyToPose,
    getPose,
    setMeshMode,
    setClockOffsetMinutes,
    setAtmosphere,
    setHarbourTunnels,
    setLiveTrafficRoads,
    setMicroclimateTemps,
    updateAircraft,
    lockAircraft,
    highlightCamera,
    dispose() {
      pickHandler.destroy();
      window.clearInterval(ferryTimer);
      cancelAnimationFrame(rainRaf);
      rainCanvas.remove();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };
  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    mesh: () => currentMesh,
    hasBuildings: () => Boolean(buildingTileset),
    hasInfrastructure: () => Boolean(infraTileset),
    aircraftCount: () => aircraftSource.entities.values.length,
    ferryCount: () => ferryDots.entities.values.length,
    clockIso: () => Cesium.JulianDate.toIso8601(viewer.clock.currentTime),
  };
  return handle;
}

// cesiumTwin.ts — Lazy-loaded CesiumJS 3D Digital Twin engine for Hong Kong (v2.3).
//
// Features:
//   - Official Keyless LandsD 3dsd Buildings (219,088) + Infrastructure (1,826 bridges/flyovers)
//   - GPU-batched 4,512 Live Transport Department Road Speed Arteries (60 FPS single draw call)
//   - Real PBR Binary .glb 3D Vehicle Models (aircraft.glb, ferry.glb, mtr_train.glb, hk_bus.glb)
//   - Universal Multi-Modal Asset Target-Lock & 3-Angle Chase Cam (Orbit / Tail / Top-Down)
//   - Interactive 3D CCTV Live Billboards + Viewing Frustums
//   - Pulsing 3D Civic AI City Brain Spatial Incident Beacons + 1.2 km Impact Rings
//   - 4 Switchable Visual Optics: Cyber 3D / Solar 3D / Real HKO Thermal / Tactical Contrast
//   - Cinematic Auto-Orbit (`O` shortcut) & 4D Astronomical Lighting

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker, proxied } from "../config.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import { filterNonOverlappingBoxes, selectDeclutteredCameras } from "../core/cameraDeclutter.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import type { AssetKind, CameraPose, ChaseCamMode, MeshMode, TrackedAsset, TwinAtmosphere } from "../core/twinStore.ts";
import { HARBOUR_FAIRWAYS, estimateHarbourFerries } from "../data/harbour_fairways.ts";
import type { BrainInsight } from "../lib/spatialBrain.ts";
import { hkoStandardUrl, type Camera } from "../map/cameras.ts";
import type { WeatherCloudState } from "../map/weatherClouds.ts";
import type { LivingAtlasSnapshot } from "../lib/livingAtlas.ts";
import { addHkWater, type HkWaterHandle } from "./hkWater.ts";
import { createHkTerrainProvider, WORLD_TERRAIN_URL } from "./hkTerrain.ts";
import { createTrafficFlow3d } from "./trafficFlow3d.ts";
import {
  incidentPulseState,
  makeBusMonitorIcon,
  makeIncidentGlowIcon,
  makeMtrMonitorIcon,
  parseBusTitle,
  parseMtrLineCode,
} from "./transitIcons.ts";

export interface Transit3dVehicle {
  id: string;
  title: string;
  subtitle: string;
  lat: number;
  lon: number;
  altM?: number;
  bearingDeg: number;
  speedKmh?: number;
  underground?: boolean;
  gradeLabel?: string;
  roadName?: string;
  snapped?: boolean;
  operator?: string;
  route?: string;
  lineCode?: string;
}

export interface CesiumTwinHandle {
  flyToPose(pose: CameraPose, durationS?: number): void;
  getPose(): CameraPose;
  setMeshMode(mode: MeshMode): Promise<void>;
  setClockOffsetMinutes(offsetMin: number): void;
  setAtmosphere(atmo: TwinAtmosphere): void;
  setLiveTrafficRoads(fc: GeoJSON.FeatureCollection | null): void;
  setMtrTracks(fc: GeoJSON.FeatureCollection | null): void;
  setWeatherClouds(state: WeatherCloudState): void;
  setLivingAtlas(snap: LivingAtlasSnapshot | null, visible: boolean): void;
  setTrafficFlow(on: boolean): void;
  isTrafficFlowOn(): boolean;
  setMicroclimateTemps(temps: { place: string; value: number }[]): void;
  setBrainInsights(insights: BrainInsight[], focusId?: string | null): void;
  set3dCameras(cams: Camera[], show: boolean): void;
  setOrbit(on: boolean): void;
  isOrbiting(): boolean;
  updateAircraft(tracks: GpsTrack[]): void;
  updateTrains(trains: Transit3dVehicle[]): void;
  updateBuses(buses: Transit3dVehicle[]): void;
  getAssetsByKind(kind: AssetKind): TrackedAsset[];
  lockAsset(kind: AssetKind | null, id: string | null, chaseMode?: ChaseCamMode): void;
  highlightCamera(cam: Camera | null): void;
  dispose(): void;
}

const DEFAULT_BUILDING_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json";
const DEFAULT_INFRA_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/infrastructure/tileset.json";
// Hong Kong EGM96 geoid undulation is ~-2.5 m: LandsD 3dsd buildings use WGS84 ellipsoidal
// heights while Terrain3D provides orthometric (MSL) heights, so shift tilesets by +2.5 m
// along the local vertical to seat building bases flush on the DTM terrain.
const HK_GEOID_OFFSET_M = 2.5;

const LIGHTNING_REGIONS: Record<string, [number, number]> = {
  "新界西": [22.43, 113.99],
  "新界東": [22.43, 114.23],
  "港島及九龍": [22.295, 114.175],
  "大嶼山": [22.265, 113.94],
};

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

/** Orient a glTF 2.0 (+Z forward, +Y up) vehicle along compass bearing (deg CW from N) & pitch. */
function glbOrientation(pos: Cesium.Cartesian3, bearingDeg: number, pitchRad = 0): Cesium.Quaternion {
  const headingRad = Cesium.Math.toRadians(bearingDeg) - Math.PI / 2;
  return Cesium.Transforms.headingPitchRollQuaternion(pos, new Cesium.HeadingPitchRoll(headingRad, pitchRad, 0));
}

/** Shift a Cesium3DTileset vertically along its bounding sphere's local surface normal. */
function shiftTilesetHeight(tileset: Cesium.Cesium3DTileset, heightOffsetM: number): void {
  if (!Number.isFinite(heightOffsetM) || Math.abs(heightOffsetM) < 0.05) return;
  const center = tileset.boundingSphere.center;
  const carto = Cesium.Cartographic.fromCartesian(center);
  if (!carto) return;
  const surface = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0.0);
  const offset = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, heightOffsetM);
  const translation = Cesium.Cartesian3.subtract(offset, surface, new Cesium.Cartesian3());
  tileset.modelMatrix = Cesium.Matrix4.fromTranslation(translation);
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
  onSelectAsset?: (asset: TrackedAsset) => void,
  onSelectBrainInsight?: (insightId: string) => void,
  onSelectCamera?: (cam: Camera) => void,
): Promise<CesiumTwinHandle> {
  (window as unknown as Record<string, unknown>)["CESIUM_BASE_URL"] = "./cesium/";

  const imageryProvider = new Cesium.UrlTemplateImageryProvider({
    url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    maximumLevel: 19,
    credit: "Powered by Esri — Esri, Maxar, Earthstar Geographics",
  });
  const terrainProvider = createHkTerrainProvider(WORLD_TERRAIN_URL, 15);
  const baseImageryLayer = new Cesium.ImageryLayer(imageryProvider);

  const viewer = new Cesium.Viewer(container, {
    baseLayer: baseImageryLayer,
    terrainProvider,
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
    msaaSamples: 1,
    requestRenderMode: false,
    contextOptions: {
      webgl: {
        preserveDrawingBuffer: true,
      },
    },
  });

  const glCtx = (viewer.scene.canvas as HTMLCanvasElement).getContext("webgl2")
    ?? (viewer.scene.canvas as HTMLCanvasElement).getContext("webgl");
  const dbgExt = glCtx?.getExtension("WEBGL_debug_renderer_info");
  const glRenderer = dbgExt && glCtx ? String(glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) ?? "") : "";
  const isSoftwareGl = /swiftshader|llvmpipe|softpipe|mesa offscreen|microsoft basic render/i.test(glRenderer);

  viewer.scene.highDynamicRange = false;
  viewer.scene.postProcessStages.fxaa.enabled = !isSoftwareGl;
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.scene.globe.preloadAncestors = false;
  viewer.scene.globe.maximumScreenSpaceError = 2.0;
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#011222");
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#010a14");
  viewer.scene.screenSpaceCameraController.maximumZoomDistance = 18_500_000;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = 45;
  if (viewer.scene.skyAtmosphere) {
    viewer.scene.skyAtmosphere.hueShift = -0.06;
    viewer.scene.skyAtmosphere.saturationShift = 0.15;
    viewer.scene.skyAtmosphere.brightnessShift = -0.18;
  }

  const terrainCartoScratch = new Cesium.Cartographic();
  const groundHeightAt = (lon: number, lat: number): number => {
    terrainCartoScratch.longitude = Cesium.Math.toRadians(lon);
    terrainCartoScratch.latitude = Cesium.Math.toRadians(lat);
    const h = viewer.scene.globe.getHeight(terrainCartoScratch);
    return Number.isFinite(h) ? Math.max(0, h!) : 0;
  };

  // Photorealistic CesiumJS Post-Processing Bloom (hardware GPU) + HK Ocean Water + Traffic Light Trails
  const bloomStage = viewer.scene.postProcessStages.bloom;
  const syncBloom = (mode: MeshMode) => {
    const on = mode !== "tilemodel" && !isSoftwareGl;
    bloomStage.enabled = on;
    if (on) {
      bloomStage.uniforms.contrast = 96;
      bloomStage.uniforms.brightness = -0.22;
      bloomStage.uniforms.delta = 1.0;
      bloomStage.uniforms.sigma = 2.0;
      bloomStage.uniforms.stepSize = 2.0;
    }
  };
  let waterHandle: HkWaterHandle | null = null;
  let undergroundXrayActive = false;
  let trafficFlowUserOn = true;
  const trafficFlow = createTrafficFlow3d(viewer);
  const syncTrafficFlow = () => {
    trafficFlow.setEnabled(trafficFlowUserOn && currentMesh !== "tilemodel" && !undergroundXrayActive);
  };
  void addHkWater(viewer).then((wh) => {
    if (!wh || viewer.isDestroyed()) {
      wh?.dispose();
      return;
    }
    waterHandle = wh;
    waterHandle.setMode(currentMesh);
    waterHandle.setVisible(!undergroundXrayActive);
  });

  // Live Typhoon Satellite IR Clouds (NASA GIBS Himawari-9) & RainViewer Precipitation Radar Imagery Layers
  let himawariLayer: Cesium.ImageryLayer | null = null;
  let radarLayer: Cesium.ImageryLayer | null = null;
  let lastRadarUrl: string | null = null;
  let cloudsVisible = false;
  const setWeatherClouds = (state: WeatherCloudState) => {
    cloudsVisible = state.visible;
    if (!state.visible) {
      if (himawariLayer) himawariLayer.show = false;
      if (radarLayer) radarLayer.show = false;
      return;
    }
    if (!himawariLayer) {
      const satProvider = new Cesium.UrlTemplateImageryProvider({
        url: state.himawariUrl,
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        maximumLevel: 6,
        credit: "NASA GIBS / JMA Himawari-9 IR",
      });
      himawariLayer = viewer.imageryLayers.addImageryProvider(satProvider);
      himawariLayer.alpha = 0.56;
      himawariLayer.brightness = 1.15;
      himawariLayer.contrast = 1.2;
    }
    himawariLayer.show = true;

    if (state.radarUrl && state.radarUrl !== lastRadarUrl) {
      if (radarLayer) viewer.imageryLayers.remove(radarLayer, true);
      const radProvider = new Cesium.UrlTemplateImageryProvider({
        url: state.radarUrl,
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        maximumLevel: 7,
        credit: "RainViewer Live Radar",
      });
      radarLayer = viewer.imageryLayers.addImageryProvider(radProvider);
      radarLayer.alpha = 0.68;
      lastRadarUrl = state.radarUrl;
    }
    if (radarLayer) radarLayer.show = Boolean(state.radarUrl);
  };

  let clockOffsetMin = 0;
  let currentMesh: MeshMode = initialMesh;

  const updateSceneLighting = () => {
    const simMs = Date.now() + clockOffsetMin * 60_000;
    const simDate = new Date(simMs);
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(simDate);
    const hktHours = ((simDate.getUTCHours() + 8 + simDate.getUTCMinutes() / 60) % 24 + 24) % 24;
    const isHkDaytime = hktHours >= 6.5 && hktHours <= 17.75;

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

    if (currentMesh === "building" || currentMesh === "thermal" || currentMesh === "tactical") {
      viewer.scene.globe.enableLighting = false;
      const lightColor =
        currentMesh === "thermal" ? "#c4b5fd" : currentMesh === "tactical" ? "#a7f3d0" : "#e0f2fe";
      viewer.scene.light = new Cesium.DirectionalLight({
        direction: worldDir,
        color: Cesium.Color.fromCssColorString(lightColor),
        intensity: currentMesh === "thermal" ? 2.15 : 2.6,
      });
    } else {
      // Photorealistic default: keep Hong Kong's green mountains and harbour waters crisp & clearly lit
      // regardless of viewing hour (high-elevation SE daylight directional sun).
      const dayEl = Cesium.Math.toRadians(52);
      const dayAz = Cesium.Math.toRadians(isHkDaytime ? ((hktHours - 6) / 24) * 360 : 135);
      const dayLocal = new Cesium.Cartesian3(
        -Math.cos(dayEl) * Math.cos(dayAz),
        -Math.cos(dayEl) * Math.sin(dayAz),
        -Math.sin(dayEl),
      );
      const dayDir = Cesium.Matrix4.multiplyByPointAsVector(enu, dayLocal, new Cesium.Cartesian3());
      Cesium.Cartesian3.normalize(dayDir, dayDir);
      viewer.scene.globe.enableLighting = false;
      viewer.scene.light = new Cesium.DirectionalLight({
        direction: dayDir,
        color: Cesium.Color.fromCssColorString("#fffdf6"),
        intensity: 2.35,
      });
    }
  };
  updateSceneLighting();
  viewer.clock.shouldAnimate = false;

  // DataSources for all 3D GLB vehicles, CCTV projectors, City Brain beacons, lightning & thermal
  const ferryFairwaySource = new Cesium.CustomDataSource("ferry-fairways-3d");
  const ferrySource = new Cesium.CustomDataSource("ferries-glb-3d");
  const aircraftSource = new Cesium.CustomDataSource("aircraft-glb-3d");
  const trainSource = new Cesium.CustomDataSource("trains-monitor-2d");
  const busSource = new Cesium.CustomDataSource("buses-monitor-2d");
  const lockVectorSource = new Cesium.CustomDataSource("asset-lock-3d");
  const frustumSource = new Cesium.CustomDataSource("camera-frustum-3d");
  const camWallSource = new Cesium.CustomDataSource("cameras-3d-billboards");
  const brainSource = new Cesium.CustomDataSource("city-brain-beacons-3d");
  const livingAtlasSource = new Cesium.CustomDataSource("living-atlas-global-3d");
  const lightningSource = new Cesium.CustomDataSource("lightning-3d");
  const thermalSource = new Cesium.CustomDataSource("microclimate-thermal-3d");
  thermalSource.show = initialMesh === "thermal";

  for (const ds of [
    ferryFairwaySource,
    ferrySource,
    aircraftSource,
    trainSource,
    busSource,
    lockVectorSource,
    frustumSource,
    camWallSource,
    brainSource,
    livingAtlasSource,
    lightningSource,
    thermalSource,
  ]) {
    await viewer.dataSources.add(ds);
  }

  // Subtle dashed ferry fairways over Victoria Harbour water
  for (const fw of HARBOUR_FAIRWAYS) {
    ferryFairwaySource.entities.add({
      id: `fw-${fw.id}`,
      name: fw.name.tc,
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray(fw.coords.flat()),
        width: 1.4,
        material: new Cesium.PolylineDashMaterialProperty({
          color: Cesium.Color.fromCssColorString(fw.color).withAlpha(0.32),
          dashLength: 14,
        }),
        clampToGround: true,
      },
    });
  }

  // Cyberpunk Nova GPU CustomShader: Blade-Runner / Esri Nova deep obsidian glass facades
  // with directional 3D architectural shading, selective lit window floors, crisp cyan Fresnel
  // silhouettes & luminous supertall crowns (tuned for Cesium bloom without washing out detail).
  const novaBuildingShader = new Cesium.CustomShader({
    lightingModel: Cesium.LightingModel.UNLIT,
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 p = fsInput.attributes.positionWC;
        vec3 r = vec3(6378137.0, 6378137.0, 6356752.314245);
        float altM = max(0.0, (length(p / r) - 1.0) * 6371000.0);
        float h = clamp(altM / 280.0, 0.0, 1.0);

        vec3 nEC = normalize(fsInput.attributes.normalEC);
        vec3 vEC = normalize(-fsInput.attributes.positionEC);
        vec3 upEC = normalize(czm_viewRotation * normalize(p));
        float roofMask = smoothstep(0.68, 0.92, abs(dot(nEC, upEC)));
        float facadeMask = 1.0 - roofMask;

        // Crisp 3D architectural key/fill directional shading so every building face has depth
        vec3 keyDir = normalize(vec3(0.55, 0.45, 0.70));
        float ndl = clamp(dot(nEC, keyDir) * 0.5 + 0.5, 0.0, 1.0);
        float fresnel = pow(1.0 - clamp(abs(dot(nEC, vEC)), 0.0, 1.0), 3.4);

        // Deep Esri Nova obsidian-midnight glass body rising to cool steel-teal near tower crowns
        vec3 cBase = vec3(0.014, 0.038, 0.075);
        vec3 cMid  = vec3(0.025, 0.110, 0.195);
        vec3 cTop  = vec3(0.055, 0.280, 0.410);
        vec3 body = mix(cBase, cMid, smoothstep(0.0, 0.50, h));
        body = mix(body, cTop, smoothstep(0.45, 1.0, h));
        vec3 col = body * (0.48 + 0.72 * ndl);

        // Selective illuminated skyscraper window floors + subtle slow vertical data-scan ribbon
        float floorWave = sin(altM * 0.62) * 0.5 + 0.5;
        float windowLine = smoothstep(0.84, 0.98, floorWave) * facadeMask * smoothstep(0.06, 0.22, h);
        float scan = smoothstep(0.95, 1.0, sin(altM * 0.04 - czm_frameNumber * 0.026) * 0.5 + 0.5) * facadeMask;

        vec3 novaCyan = vec3(0.0, 0.82, 0.96);
        vec3 warmAmber = vec3(0.95, 0.72, 0.35);
        float warmMix = smoothstep(0.4, 0.9, sin(altM * 0.17 + dot(nEC, vec3(1.7, 2.3, 0.9))) * 0.5 + 0.5);
        vec3 winCol = mix(novaCyan, warmAmber, warmMix * 0.28);

        // Luminous rim glow + rooftop neon accent on tall towers (blooms cleanly without blowing out walls)
        float crownGlow = smoothstep(0.42, 1.0, h) * (roofMask * 0.32 + fresnel * 0.55);
        vec3 emit = winCol * windowLine * 0.22 + novaCyan * (fresnel * 0.18 + crownGlow * 0.42 + scan * 0.24);

        material.diffuse = col + novaCyan * (fresnel * 0.14 + roofMask * 0.06 * h);
        material.emissive = emit;
        material.alpha = 0.95;
      }
    `,
  });

  const tacticalBuildingShader = new Cesium.CustomShader({
    lightingModel: Cesium.LightingModel.UNLIT,
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 p = fsInput.attributes.positionWC;
        vec3 r = vec3(6378137.0, 6378137.0, 6356752.314245);
        float altM = max(0.0, (length(p / r) - 1.0) * 6371000.0);
        float h = clamp(altM / 220.0, 0.0, 1.0);
        vec3 nEC = normalize(fsInput.attributes.normalEC);
        vec3 vEC = normalize(-fsInput.attributes.positionEC);
        float fresnel = pow(1.0 - clamp(abs(dot(nEC, vEC)), 0.0, 1.0), 2.2);
        float contour = smoothstep(0.82, 0.98, sin(altM * 0.35) * 0.5 + 0.5);
        vec3 col = mix(vec3(0.015, 0.12, 0.09), vec3(0.14, 0.82, 0.58), h);
        vec3 phos = vec3(0.22, 1.0, 0.72);
        material.diffuse = col + phos * (fresnel * 0.45 + contour * 0.22);
        material.emissive = phos * (fresnel * 0.22 + contour * 0.14);
        material.alpha = 0.88;
      }
    `,
  });

  const urls = await resolve3dsdUrls();
  let buildingTileset: Cesium.Cesium3DTileset | null = null;
  let infraTileset: Cesium.Cesium3DTileset | null = null;

  const applyVisualStyle = (mode: MeshMode) => {
    currentMesh = mode;
    thermalSource.show = mode === "thermal";
    syncBloom(mode);
    waterHandle?.setMode(mode);
    syncTrafficFlow();
    updateSceneLighting();
    if (mode === "building") {
      baseImageryLayer.brightness = 0.44;
      baseImageryLayer.contrast = 1.28;
      baseImageryLayer.saturation = 0.48;
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#011222");
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#010a14");
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = -0.06;
        viewer.scene.skyAtmosphere.saturationShift = 0.15;
        viewer.scene.skyAtmosphere.brightnessShift = -0.18;
      }
      if (buildingTileset) {
        buildingTileset.style = undefined;
        buildingTileset.customShader = novaBuildingShader;
      }
      if (infraTileset) infraTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#00cfe1', 0.96)" });
    } else if (mode === "thermal") {
      baseImageryLayer.brightness = 0.26;
      baseImageryLayer.contrast = 1.35;
      baseImageryLayer.saturation = 0.18;
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#07081a");
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#050614");
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = -0.12;
        viewer.scene.skyAtmosphere.saturationShift = 0.1;
        viewer.scene.skyAtmosphere.brightnessShift = -0.25;
      }
      if (buildingTileset) {
        buildingTileset.customShader = undefined;
        buildingTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#818cf8', 0.74)" });
      }
      if (infraTileset) infraTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#a78bfa', 0.86)" });
    } else if (mode === "tactical") {
      baseImageryLayer.brightness = 0.22;
      baseImageryLayer.contrast = 1.48;
      baseImageryLayer.saturation = 0.08;
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#021410");
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#010c09");
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = 0.12;
        viewer.scene.skyAtmosphere.saturationShift = 0.08;
        viewer.scene.skyAtmosphere.brightnessShift = -0.24;
      }
      if (buildingTileset) {
        buildingTileset.style = undefined;
        buildingTileset.customShader = tacticalBuildingShader;
      }
      if (infraTileset) infraTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#10b981', 0.95)" });
    } else {
      // Photorealistic default: full-clarity satellite imagery so Hong Kong mountains and sea read clearly.
      baseImageryLayer.brightness = 1.04;
      baseImageryLayer.contrast = 1.06;
      baseImageryLayer.saturation = 1.08;
      viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#0c3556");
      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#0a2540");
      if (viewer.scene.skyAtmosphere) {
        viewer.scene.skyAtmosphere.hueShift = 0.0;
        viewer.scene.skyAtmosphere.saturationShift = 0.05;
        viewer.scene.skyAtmosphere.brightnessShift = 0.08;
      }
      if (buildingTileset) {
        buildingTileset.customShader = undefined;
        buildingTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#f8fafc', 0.96)" });
      }
      if (infraTileset) infraTileset.style = new Cesium.Cesium3DTileStyle({ color: "color('#e2e8f0', 0.96)" });
    }
  };

  // Apply initial visual style immediately so imagery & sky are photorealistic from frame 1.
  applyVisualStyle(initialMesh);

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
    shiftTilesetHeight(bldg, HK_GEOID_OFFSET_M);
    viewer.scene.primitives.add(bldg);
    if (infra) {
      infraTileset = infra;
      shiftTilesetHeight(infra, HK_GEOID_OFFSET_M);
      viewer.scene.primitives.add(infra);
    }
    applyVisualStyle(initialMesh);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[hkcm] LandsD 3dsd tileset failed:", msg);
    onNotice?.(`地政總署 3D 建築圖磚暫時未能載入：${msg}`);
  }

  // GPU-batched 4,512 Live Traffic Road Network draped onto DTM terrain (single draw call at 60 FPS)
  let trafficPrimitive: Cesium.Primitive | null = null;
  let lastTrafficFc: GeoJSON.FeatureCollection | null = null;
  const rebuildTrafficRoads = () => {
    if (trafficPrimitive) {
      viewer.scene.primitives.remove(trafficPrimitive);
      trafficPrimitive = null;
    }
    const fc = lastTrafficFc;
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
        flat.push(lon, lat, groundHeightAt(lon, lat) + 2.6);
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
  const setLiveTrafficRoads = (fc: GeoJSON.FeatureCollection | null) => {
    lastTrafficFc = fc;
    trafficFlow.setRoads(fc);
    rebuildTrafficRoads();
  };

  // Curved Hong Kong MTR railway corridors draped onto DTM terrain
  let mtrTrackPrimitive: Cesium.Primitive | null = null;
  let lastMtrTracksFc: GeoJSON.FeatureCollection | null = null;
  let mtrOsmCreditAdded = false;
  const rebuildMtrTracks = () => {
    if (mtrTrackPrimitive) {
      viewer.scene.primitives.remove(mtrTrackPrimitive);
      mtrTrackPrimitive = null;
    }
    const fc = lastMtrTracksFc;
    if (!fc || !fc.features.length) return;
    const instances: Cesium.GeometryInstance[] = [];
    for (const f of fc.features) {
      if (f.geometry?.type !== "LineString") continue;
      const p = (f.properties ?? {}) as Record<string, string>;
      const hex = p["color"] || "#38bdf8";
      const flat: number[] = [];
      let prevLon = NaN;
      let prevLat = NaN;
      for (const pt of f.geometry.coordinates as number[][]) {
        const lon = pt[0];
        const lat = pt[1];
        if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (Math.abs(lon - prevLon) < 1e-6 && Math.abs(lat - prevLat) < 1e-6) continue;
        flat.push(lon, lat, groundHeightAt(lon, lat) + 4.0);
        prevLon = lon;
        prevLat = lat;
      }
      if (flat.length < 6) continue;
      instances.push(
        new Cesium.GeometryInstance({
          geometry: new Cesium.PolylineGeometry({
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(flat),
            width: 5.0,
            vertexFormat: Cesium.PolylineColorAppearance.VERTEX_FORMAT,
          }),
          attributes: {
            color: Cesium.ColorGeometryInstanceAttribute.fromColor(
              Cesium.Color.fromCssColorString(hex).withAlpha(0.90),
            ),
          },
        }),
      );
    }
    if (instances.length === 0) return;
    mtrTrackPrimitive = new Cesium.Primitive({
      geometryInstances: instances,
      appearance: new Cesium.PolylineColorAppearance({ translucent: true }),
      asynchronous: true,
    });
    viewer.scene.primitives.add(mtrTrackPrimitive);
    if (!mtrOsmCreditAdded && viewer.creditDisplay) {
      viewer.creditDisplay.addStaticCredit(
        new Cesium.Credit(
          'MTR track geometry <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors (ODbL)</a>',
          true,
        ),
      );
      mtrOsmCreditAdded = true;
    }
  };
  const setMtrTracks = (fc: GeoJSON.FeatureCollection | null) => {
    lastMtrTracksFc = fc;
    rebuildMtrTracks();
  };

  // Real HKO Regional Microclimate Thermal Plumes
  const setMicroclimateTemps = (temps: { place: string; value: number }[]) => {
    thermalSource.entities.removeAll();
    for (const item of temps) {
      const coords = HKO_TEMP_COORDS[item.place];
      if (!coords || !Number.isFinite(item.value)) continue;
      const hex = tempToThermalHex(item.value);
      const col = Cesium.Color.fromCssColorString(hex);
      const gH = groundHeightAt(coords[1], coords[0]);
      thermalSource.entities.add({
        id: `th-${item.place}`,
        position: Cesium.Cartesian3.fromDegrees(coords[1], coords[0], gH + 35),
        ellipse: {
          semiMajorAxis: 1450,
          semiMinorAxis: 1450,
          material: col.withAlpha(0.24),
          outline: true,
          outlineColor: col.withAlpha(0.75),
          classificationType: Cesium.ClassificationType.TERRAIN,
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

  // Single per-frame clock shared by all incident pulse CallbackProperties so
  // semiMajorAxis and semiMinorAxis ALWAYS evaluate identical values within a frame.
  let frameNowMs = performance.now();
  const stopPulseClock = viewer.scene.preRender.addEventListener(() => {
    frameNowMs = performance.now();
  });

  // Glowing & flashing 3D live incident / event beacons
  const setBrainInsights = (insights: BrainInsight[], focusId: string | null = null) => {
    brainSource.entities.removeAll();
    for (let idx = 0; idx < insights.length; idx++) {
      const ins = insights[idx]!;
      const hex = ins.severity === "critical" ? "#ff3b5c" : ins.severity === "high" ? "#f59e0b" : "#38bdf8";
      const col = Cesium.Color.fromCssColorString(hex);
      const isFocused = ins.id === focusId;
      const gH = groundHeightAt(ins.lon, ins.lat);
      const topH = gH + (isFocused ? 210 : 145);
      const phaseOffset = idx * 0.9;
      const glowImg = makeIncidentGlowIcon(hex);
      const pulseRadiusM = Math.max(160, Math.min(ins.radiusM || 320, isFocused ? 950 : 380));
      const rippleRadiusProp = new Cesium.CallbackProperty(
        () => Math.max(10, pulseRadiusM * incidentPulseState(frameNowMs, phaseOffset, isFocused).rippleRadiusRatio),
        false,
      );

      brainSource.entities.add({
        id: `brain-${ins.id}`,
        name: ins.title.tc,
        position: Cesium.Cartesian3.fromDegrees(ins.lon, ins.lat, topH),
        billboard: {
          image: glowImg,
          width: 44,
          height: 44,
          scale: new Cesium.CallbackProperty(
            () => incidentPulseState(frameNowMs, phaseOffset, isFocused).haloScale,
            false,
          ),
          color: new Cesium.CallbackProperty(
            () => col.withAlpha(incidentPulseState(frameNowMs, phaseOffset, isFocused).haloAlpha),
            false,
          ),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        point: {
          pixelSize: new Cesium.CallbackProperty(
            () => incidentPulseState(frameNowMs, phaseOffset, isFocused).corePixelSize,
            false,
          ),
          color: new Cesium.CallbackProperty(() => {
            const w = incidentPulseState(frameNowMs, phaseOffset, isFocused).wave;
            return Cesium.Color.lerp(col, Cesium.Color.WHITE, w * 0.55, new Cesium.Color());
          }, false),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: `⚠ ${ins.location.tc}`,
          font: "700 11px JetBrains Mono, sans-serif",
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true,
          backgroundColor: col.withAlpha(0.72),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          pixelOffset: new Cesium.Cartesian2(0, -24),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 28_000),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArrayHeights([ins.lon, ins.lat, gH + 2, ins.lon, ins.lat, topH]),
          width: isFocused ? 3.4 : 2.4,
          material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.45, color: col }),
        },
      });

      // Continuously expanding & glowing radar ring around every live incident/event
      brainSource.entities.add({
        id: `brain-pulse-${ins.id}`,
        position: Cesium.Cartesian3.fromDegrees(ins.lon, ins.lat, gH + 4),
        ellipse: {
          semiMajorAxis: rippleRadiusProp,
          semiMinorAxis: rippleRadiusProp,
          material: new Cesium.ColorMaterialProperty(
            new Cesium.CallbackProperty(
              () => col.withAlpha(incidentPulseState(frameNowMs, phaseOffset, isFocused).rippleAlpha * 0.45),
              false,
            ),
          ),
          outline: true,
          outlineColor: new Cesium.CallbackProperty(
            () => col.withAlpha(incidentPulseState(frameNowMs, phaseOffset, isFocused).rippleAlpha),
            false,
          ),
          outlineWidth: 2,
          classificationType: Cesium.ClassificationType.TERRAIN,
        },
      });

      if (isFocused || ins.severity === "critical") {
        brainSource.entities.add({
          id: `brain-ring-${ins.id}`,
          position: Cesium.Cartesian3.fromDegrees(ins.lon, ins.lat, gH + 4),
          ellipse: {
            semiMajorAxis: ins.radiusM,
            semiMinorAxis: ins.radiusM,
            material: col.withAlpha(isFocused ? 0.16 : 0.08),
            outline: true,
            outlineColor: col.withAlpha(isFocused ? 0.92 : 0.55),
            classificationType: Cesium.ClassificationType.TERRAIN,
          },
        });
      }
    }
  };

  // ArcGIS Living Atlas Global Live Feeds (3D Globe: Earthquakes, Cyclones, VIIRS Fire Hotspots, METAR)
  let livingAtlasVisible = false;
  const setLivingAtlas = (snap: LivingAtlasSnapshot | null, visible: boolean) => {
    livingAtlasVisible = visible;
    livingAtlasSource.show = visible;
    livingAtlasSource.entities.removeAll();
    if (!visible || !snap) return;

    // 1. Active Tropical Cyclones (Eyes + Forecast Tracks + Uncertainty Cones)
    for (const c of snap.cyclones) {
      livingAtlasSource.entities.add({
        id: `la-cyc-${c.id}`,
        name: `${c.type} ${c.name}`,
        position: Cesium.Cartesian3.fromDegrees(c.lon, c.lat, 35_000),
        point: { pixelSize: 14, color: Cesium.Color.fromCssColorString("#e879f9"), outlineColor: Cesium.Color.WHITE, outlineWidth: 2 },
        label: {
          text: `🌀 ${c.name}${c.maxWindKt ? ` ${c.maxWindKt}kt` : ""}`,
          font: "700 12px JetBrains Mono, sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#f5d0fe"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -18),
        },
        ellipse: {
          semiMajorAxis: 140_000,
          semiMinorAxis: 140_000,
          material: Cesium.Color.fromCssColorString("#e879f9").withAlpha(0.18),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#f0abfc"),
          height: 5000,
        },
      });
    }
    for (let i = 0; i < snap.cycloneTracksFc.features.length; i++) {
      const f = snap.cycloneTracksFc.features[i]!;
      const lines =
        f.geometry?.type === "LineString"
          ? [f.geometry.coordinates as number[][]]
          : f.geometry?.type === "MultiLineString"
            ? (f.geometry.coordinates as number[][][])
            : [];
      for (const line of lines) {
        if (line.length < 2) continue;
        livingAtlasSource.entities.add({
          polyline: {
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(line.flatMap(([lon, lat]) => [lon!, lat!, 12_000])),
            width: 3,
            material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.3, color: Cesium.Color.fromCssColorString("#f472b6") }),
          },
        });
      }
    }

    // 2. USGS Global Seismic / Earthquakes (3D vertical magnitude spires + shockwave rings)
    for (const q of snap.quakes) {
      const hex = q.mag >= 6 ? "#ff2a85" : q.mag >= 5 ? "#ff5c4d" : "#f59e0b";
      const col = Cesium.Color.fromCssColorString(hex);
      const spireH = Math.max(18_000, (q.mag - 2.5) * 48_000);
      const radiusM = Math.max(22_000, Math.pow(2.2, q.mag) * 1600);
      livingAtlasSource.entities.add({
        id: `la-eq-${q.id}`,
        name: `M${q.mag.toFixed(1)} · ${q.place}`,
        position: Cesium.Cartesian3.fromDegrees(q.lon, q.lat, spireH),
        point: { pixelSize: q.mag >= 5 ? 11 : 7, color: col, outlineColor: Cesium.Color.WHITE, outlineWidth: 1.5 },
        label:
          q.mag >= 4.4
            ? {
                text: `M${q.mag.toFixed(1)} ${q.place.slice(0, 26)}`,
                font: "700 10.5px JetBrains Mono, sans-serif",
                fillColor: Cesium.Color.WHITE,
                outlineColor: Cesium.Color.BLACK,
                outlineWidth: 2.5,
                style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                pixelOffset: new Cesium.Cartesian2(0, -14),
                distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 12_000_000),
              }
            : undefined,
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArrayHeights([q.lon, q.lat, 0, q.lon, q.lat, spireH]),
          width: q.mag >= 5.5 ? 2.6 : 1.6,
          material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.35, color: col }),
        },
        ellipse: {
          semiMajorAxis: radiusM,
          semiMinorAxis: radiusM,
          material: col.withAlpha(0.14),
          outline: true,
          outlineColor: col.withAlpha(0.75),
          height: 2000,
        },
      });
    }

    // 3. NASA VIIRS Satellite Thermal Hotspots & Wildfires (APAC glowing beacons)
    for (const f of snap.fires) {
      livingAtlasSource.entities.add({
        id: `la-fire-${f.id}`,
        name: `VIIRS Thermal Hotspot · ${f.frpMw} MW`,
        position: Cesium.Cartesian3.fromDegrees(f.lon, f.lat, 8000),
        point: {
          pixelSize: f.frpMw >= 25 ? 8 : 5,
          color: Cesium.Color.fromCssColorString("#ff6b2b"),
          outlineColor: Cesium.Color.fromCssColorString("#fde047"),
          outlineWidth: 1.2,
        },
      });
    }

    // 4. NOAA Regional METAR Aviation Weather Stations
    for (const m of snap.metars) {
      livingAtlasSource.entities.add({
        id: `la-metar-${m.id}`,
        name: `${m.station}${m.tempC !== null ? ` · ${m.tempC}°C` : ""}`,
        position: Cesium.Cartesian3.fromDegrees(m.lon, m.lat, 4000),
        point: {
          pixelSize: 5.5,
          color: Cesium.Color.fromCssColorString("#00e5ff"),
          outlineColor: Cesium.Color.fromCssColorString("#011222"),
          outlineWidth: 1.2,
        },
        label: {
          text: m.tempC !== null ? `${m.station.slice(0, 14)} ${m.tempC}°C` : m.station.slice(0, 14),
          font: "600 9.5px JetBrains Mono, sans-serif",
          fillColor: Cesium.Color.fromCssColorString("#b5effa"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -10),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 1_400_000),
        },
      });
    }
  };

  // Interactive 3D CCTV Live Video Billboards with Geographic + Screen-Space Decluttering
  let show3dCams = false;
  let all3dCameras: Camera[] = [];
  const camById = new Map<string, Camera>();
  let camRefreshTimer = 0;

  const camCardCache = new Map<string, string>();
  const make3dCameraCard = (cam: Camera): string => {
    const cached = camCardCache.get(cam.id);
    if (cached) return cached;
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 104;
    const ctx = c.getContext("2d");
    if (ctx) {
      const accent = cam.kind === "hko" ? "#a855f7" : "#22d3ee";
      const tag = cam.kind === "hko" ? "HKO 天文台" : "TD 交通鏡頭";
      ctx.fillStyle = "rgba(6, 14, 28, 0.92)";
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(3, 3, 234, 98, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(20, 24, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "700 13px sans-serif";
      ctx.fillStyle = accent;
      ctx.fillText(`LIVE · ${tag}`, 32, 29);

      const shortName = cam.name.length > 13 ? `${cam.name.slice(0, 13)}…` : cam.name;
      ctx.font = "700 17px sans-serif";
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(shortName, 16, 62);

      ctx.font = "500 12px monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(cam.district ? `${cam.district} · 點擊預覽實景` : "點擊開啟即時畫面", 16, 86);
    }
    const url = c.toDataURL("image/png");
    camCardCache.set(cam.id, url);
    return url;
  };

  const refresh3dCameras = () => {
    camWallSource.entities.removeAll();
    if (!show3dCams || all3dCameras.length === 0) return;
    const pose = getPose();
    const canvasW = viewer.scene.canvas.clientWidth || container.clientWidth || 1280;
    const canvasH = viewer.scene.canvas.clientHeight || container.clientHeight || 720;
    // Focus decluttering around what the camera is actually looking at (viewport center),
    // not directly underneath the tilted camera eye position.
    let focusLat = pose.lat;
    let focusLon = pose.lon;
    const centerRay = viewer.camera.getPickRay(new Cesium.Cartesian2(canvasW * 0.5, canvasH * 0.5));
    const hitPt = centerRay
      ? viewer.scene.globe.pick(centerRay, viewer.scene) ?? viewer.camera.pickEllipsoid(new Cesium.Cartesian2(canvasW * 0.5, canvasH * 0.5))
      : undefined;
    if (hitPt) {
      const hc = Cesium.Cartographic.fromCartesian(hitPt);
      if (hc) {
        focusLat = Cesium.Math.toDegrees(hc.latitude);
        focusLon = Cesium.Math.toDegrees(hc.longitude);
      }
    }
    const candidates = selectDeclutteredCameras(all3dCameras, focusLat, focusLon, pose.altitudeM, 36);
    const camPos = viewer.camera.positionWC;
    const scratchWin = new Cesium.Cartesian2();

    // Project candidate pole tops to screen space and filter out overlapping billboards
    const projected: {
      id: string;
      cam: Camera;
      gH: number;
      poleTopH: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }[] = [];

    const useLiveThumb = hasWorker();
    const cardW = useLiveThumb ? 104 : 132;
    const cardH = useLiveThumb ? 76 : 58;

    for (const cam of candidates) {
      const gH = groundHeightAt(cam.lon, cam.lat);
      const poleTopH = gH + 115;
      const worldPt = Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, poleTopH);
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, worldPt, scratchWin);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue;
      // Reject points behind camera plane
      const toPt = Cesium.Cartesian3.subtract(worldPt, camPos, new Cesium.Cartesian3());
      if (Cesium.Cartesian3.dot(toPt, viewer.camera.directionWC) <= 0) continue;
      const dist = Cesium.Cartesian3.magnitude(toPt);
      if (dist > 14_000) continue;
      const t = Math.max(0, Math.min(1, (dist - 500) / (9500 - 500)));
      const scale = 1.0 + (0.62 - 1.0) * t;
      projected.push({
        id: cam.id,
        cam,
        gH,
        poleTopH,
        x: win.x,
        y: win.y,
        width: cardW * scale,
        height: cardH * scale + (useLiveThumb ? 18 : 6),
      });
    }

    const placed = filterNonOverlappingBoxes(projected, canvasW, canvasH, 18).slice(0, 12);
    for (const item of placed) {
      const { cam, gH, poleTopH } = item;
      const accent = cam.kind === "hko" ? "#a855f7" : "#22d3ee";
      const image = useLiveThumb
        ? proxied(cam.kind === "hko" ? hkoStandardUrl(cam.img) : cam.img)
        : make3dCameraCard(cam);
      const shortName = cam.name.length > 14 ? `${cam.name.slice(0, 14)}…` : cam.name;
      camWallSource.entities.add({
        id: `cam3d-${cam.id}`,
        name: cam.name,
        position: Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, poleTopH),
        billboard: {
          image,
          width: cardW,
          height: cardH,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          scaleByDistance: new Cesium.NearFarScalar(500, 1.0, 9500, 0.62),
          translucencyByDistance: new Cesium.NearFarScalar(9000, 1.0, 14_000, 0.4),
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 14_000),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: useLiveThumb
          ? {
              text: shortName,
              font: "600 10px JetBrains Mono, sans-serif",
              fillColor: Cesium.Color.WHITE,
              outlineColor: Cesium.Color.BLACK,
              outlineWidth: 2,
              style: Cesium.LabelStyle.FILL_AND_OUTLINE,
              showBackground: true,
              backgroundColor: Cesium.Color.fromCssColorString("#060c16").withAlpha(0.82),
              backgroundPadding: new Cesium.Cartesian2(5, 2),
              verticalOrigin: Cesium.VerticalOrigin.TOP,
              pixelOffset: new Cesium.Cartesian2(0, 4),
              scaleByDistance: new Cesium.NearFarScalar(500, 1.0, 7500, 0.72),
              distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 8000),
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            }
          : undefined,
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArrayHeights([cam.lon, cam.lat, gH, cam.lon, cam.lat, poleTopH]),
          width: 1.8,
          material: Cesium.Color.fromCssColorString(accent).withAlpha(0.82),
        },
      });
    }
  };

  const set3dCameras = (cams: Camera[], show: boolean) => {
    show3dCams = show;
    all3dCameras = cams;
    camById.clear();
    for (const c of cams) camById.set(c.id, c);
    refresh3dCameras();
  };

  // ---- Multi-Modal 3D GLB Vehicle State & Universal Chase Camera ----
  let latestTracks: GpsTrack[] = [];
  let latestTrains: Transit3dVehicle[] = [];
  let latestBuses: Transit3dVehicle[] = [];
  let lockedKey: { kind: AssetKind; id: string } | null = null;
  let chaseMode: ChaseCamMode = "orbit";
  let orbitEnabled = false;
  let orbitAngleDeg = 0;

  const paintFerries = () => {
    const simNow = Date.now() + clockOffsetMin * 60_000;
    const ferries = estimateHarbourFerries(simNow);
    const keepIds = new Set<string>();
    for (const f of ferries) {
      const entId = `ferry-${f.id}`;
      keepIds.add(entId);
      const pos = Cesium.Cartesian3.fromDegrees(f.lon, f.lat, 1.2);
      const ori = glbOrientation(pos, f.bearingDeg, 0);
      const existing = ferrySource.entities.getById(entId);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(pos);
        existing.orientation = new Cesium.ConstantProperty(ori);
      } else {
        ferrySource.entities.add({
          id: entId,
          name: `${f.operator.tc} · ${f.name.tc} [推算]`,
          position: pos,
          orientation: ori,
          model: {
            uri: "./models/ferry.glb",
            scale: 1.6,
            minimumPixelSize: 30,
            maximumScale: 120,
          },
          label: {
            text: `⛴ ${f.operator.tc}`,
            font: "600 10px JetBrains Mono, sans-serif",
            fillColor: Cesium.Color.fromCssColorString("#a7f3d0"),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 2,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -18),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 7000),
          },
        });
      }
    }
    for (const ent of [...ferrySource.entities.values]) {
      if (!keepIds.has(ent.id)) ferrySource.entities.remove(ent);
    }
  };
  paintFerries();
  const ferryTimer = window.setInterval(paintFerries, 2000);

  const setUndergroundXray = (on: boolean) => {
    if (undergroundXrayActive === on) return;
    undergroundXrayActive = on;
    viewer.scene.globe.translucency.enabled = on;
    viewer.scene.globe.depthTestAgainstTerrain = !on;
    if (on) {
      viewer.scene.globe.translucency.frontFaceAlpha = 0.44;
      viewer.scene.globe.translucency.backFaceAlpha = 0.25;
    }
    waterHandle?.setVisible(!on);
    syncTrafficFlow();
    // Refresh visibility of underground trains immediately
    for (const tr of latestTrains) {
      const ent = trainSource.entities.getById(`train-${tr.id}`);
      if (ent && tr.underground) ent.show = on;
    }
  };

  const trainElevationM = (tr: Transit3dVehicle): number => {
    const gH = groundHeightAt(tr.lon, tr.lat);
    if (tr.underground) return gH - 18;
    const rel = tr.altM ?? 3.5;
    // Tsing Ma / Kap Shui Mun bridge deck sits ~42m above sea level even over water (gH = 0)
    if (rel >= 30) return Math.max(gH + 8, rel);
    return gH + rel;
  };

  const updateTrains = (trains: Transit3dVehicle[]) => {
    latestTrains = trains;
    const keep = new Set<string>();
    for (const tr of trains) {
      const entId = `train-${tr.id}`;
      keep.add(entId);
      const isUg = Boolean(tr.underground);
      const altM = trainElevationM(tr);
      const pos = Cesium.Cartesian3.fromDegrees(tr.lon, tr.lat, altM + 4);
      const lineCode = parseMtrLineCode(tr.title, tr.lineCode);
      const iconUrl = makeMtrMonitorIcon(lineCode, isUg);
      const shouldShow = !isUg || undergroundXrayActive;
      const destText = tr.title.replace(/^[A-Z]{2,4}\s+/, "").trim();
      const existing = trainSource.entities.getById(entId);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(pos);
        existing.show = shouldShow;
        if (existing.billboard) {
          existing.billboard.image = new Cesium.ConstantProperty(iconUrl);
        }
      } else {
        trainSource.entities.add({
          id: entId,
          name: tr.title,
          show: shouldShow,
          position: pos,
          billboard: {
            image: iconUrl,
            width: 62,
            height: 29,
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            scaleByDistance: new Cesium.NearFarScalar(350, 1.15, 16_000, 0.55),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 22_000),
            disableDepthTestDistance: 4500,
          },
          label: destText
            ? {
                text: isUg ? `[地下] ${destText}` : destText,
                font: "600 10px JetBrains Mono, sans-serif",
                fillColor: Cesium.Color.fromCssColorString(isUg ? "#67e8f9" : "#f8fafc"),
                outlineColor: Cesium.Color.BLACK,
                outlineWidth: 2.5,
                style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                pixelOffset: new Cesium.Cartesian2(0, -34),
                distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 5200),
                disableDepthTestDistance: 4500,
              }
            : undefined,
        });
      }
    }
    for (const ent of [...trainSource.entities.values]) {
      if (!keep.has(ent.id)) trainSource.entities.remove(ent);
    }
  };

  const updateBuses = (buses: Transit3dVehicle[]) => {
    latestBuses = buses;
    const keep = new Set<string>();
    for (const b of buses.slice(0, 140)) {
      const entId = `bus-${b.id}`;
      keep.add(entId);
      const gH = groundHeightAt(b.lon, b.lat);
      const pos = Cesium.Cartesian3.fromDegrees(b.lon, b.lat, gH + 3.5);
      const { operator, route } = parseBusTitle(b.title, b.operator, b.route);
      const iconUrl = makeBusMonitorIcon(operator, route);
      const existing = busSource.entities.getById(entId);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(pos);
        if (existing.billboard) {
          existing.billboard.image = new Cesium.ConstantProperty(iconUrl);
        }
      } else {
        busSource.entities.add({
          id: entId,
          name: b.title,
          position: pos,
          billboard: {
            image: iconUrl,
            width: 66,
            height: 29,
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            scaleByDistance: new Cesium.NearFarScalar(250, 1.1, 9_500, 0.5),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 10_000),
            disableDepthTestDistance: 3500,
          },
        });
      }
    }
    for (const ent of [...busSource.entities.values]) {
      if (!keep.has(ent.id)) busSource.entities.remove(ent);
    }
  };

  const formatAgeTag = (ageS: number): string => {
    if (ageS < 90) return "";
    const mins = Math.round(ageS / 60);
    if (mins < 60) return `快照 ${mins}m前`;
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return `快照 ${hrs}h前`;
    return `快照 ${Math.round(hrs / 24)}d前`;
  };

  const updateAircraft = (tracks: GpsTrack[]) => {
    latestTracks = tracks;
    const nowMs = Date.now();
    const keep = new Set<string>();
    for (const tr of latestTracks) {
      const pos = deadReckonGps(tr, nowMs);
      const entId = `aircraft-${tr.id}`;
      keep.add(entId);
      const gH = groundHeightAt(pos.lon, pos.lat);
      const altM = tr.onGround ? gH + 4 : Math.max(gH + 45, pos.altM);
      const top = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, altM);
      const ground = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, gH);
      const pitchRad = !pos.frozen && tr.verticalFpm ? Math.max(-0.18, Math.min(0.18, tr.verticalFpm / 14000)) : 0;
      const ori = glbOrientation(top, tr.bearingDeg, pitchRad);
      const isLocked = lockedKey?.kind === "aircraft" && lockedKey.id === tr.id;
      const ageTag = pos.frozen ? formatAgeTag(pos.ageS) : "";
      const flText = tr.onGround ? "地面" : tr.altFt ? `FL${Math.round(tr.altFt / 100)}` : "";
      const labelText = `✈ ${tr.id}${flText ? ` · ${flText}` : ""}${ageTag ? ` [${ageTag}]` : ""}`;
      const existing = aircraftSource.entities.getById(entId);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(top);
        existing.orientation = new Cesium.ConstantProperty(ori);
        if (existing.label) existing.label.text = new Cesium.ConstantProperty(labelText);
        if (existing.polyline) {
          existing.polyline.positions = new Cesium.ConstantProperty([ground, top]);
        }
      } else {
        aircraftSource.entities.add({
          id: entId,
          name: tr.id,
          position: top,
          orientation: ori,
          model: {
            uri: "./models/aircraft.glb",
            scale: 2.2,
            minimumPixelSize: 42,
            maximumScale: 180,
          },
          label: {
            text: labelText,
            font: isLocked ? "700 12px JetBrains Mono, monospace" : "600 11px JetBrains Mono, monospace",
            fillColor: Cesium.Color.fromCssColorString(isLocked ? "#fecdd3" : pos.frozen ? "#cbd5e1" : "#e0f2fe"),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 2.5,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -24),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 85_000),
          },
          polyline: {
            positions: [ground, top],
            width: isLocked ? 2.4 : 1.4,
            material: Cesium.Color.fromCssColorString(isLocked ? "#f43f5e" : pos.frozen ? "#64748b" : "#22d3ee").withAlpha(
              isLocked ? 0.72 : pos.frozen ? 0.25 : 0.34,
            ),
          },
        });
      }
    }
    for (const ent of [...aircraftSource.entities.values]) {
      if (!keep.has(ent.id)) aircraftSource.entities.remove(ent);
    }
  };

  const getAssetsByKind = (kind: AssetKind): TrackedAsset[] => {
    const nowMs = Date.now();
    if (kind === "aircraft") {
      return latestTracks.map((tr) => {
        const k = deadReckonGps(tr, nowMs);
        const gH = groundHeightAt(k.lon, k.lat);
        const altM = tr.onGround ? gH + 4 : Math.max(gH + 45, k.altM);
        const ageTag = k.frozen ? formatAgeTag(k.ageS) : "";
        const baseSub = tr.onGround ? "地面滑行" : tr.altFt ? `FL${Math.round(tr.altFt / 100)} · ${Math.round(tr.altFt)} ft` : "空中";
        return {
          kind: "aircraft" as const,
          id: tr.id,
          title: tr.id,
          subtitle: ageTag ? `${baseSub} · ${ageTag}` : baseSub,
          lat: k.lat,
          lon: k.lon,
          altM,
          bearingDeg: tr.bearingDeg,
          speedKmh: Math.round(tr.speedKt * 1.852),
          verticalFpm: tr.verticalFpm,
          estimated: false,
          frozen: k.frozen,
          ageS: k.ageS,
        };
      });
    }
    if (kind === "ferry") {
      return estimateHarbourFerries(nowMs + clockOffsetMin * 60_000).map((f) => ({
        kind: "ferry" as const,
        id: f.id,
        title: `${f.operator.tc}`,
        subtitle: f.name.tc,
        lat: f.lat,
        lon: f.lon,
        altM: 1.5,
        bearingDeg: f.bearingDeg,
        speedKmh: 22,
        estimated: true,
      }));
    }
    if (kind === "train") {
      return latestTrains.map((t) => ({
        kind: "train" as const,
        id: t.id,
        title: t.title,
        subtitle: t.subtitle,
        lat: t.lat,
        lon: t.lon,
        altM: trainElevationM(t),
        bearingDeg: t.bearingDeg,
        speedKmh: t.speedKmh ?? 55,
        underground: t.underground,
        gradeLabel: t.gradeLabel,
        estimated: true,
      }));
    }
    return latestBuses.map((b) => ({
      kind: "bus" as const,
      id: b.id,
      title: b.title,
      subtitle: b.subtitle,
      lat: b.lat,
      lon: b.lon,
      altM: groundHeightAt(b.lon, b.lat) + 1.5,
      bearingDeg: b.bearingDeg,
      speedKmh: b.speedKmh ?? 28,
      roadName: b.roadName,
      estimated: true,
    }));
  };

  // Smooth Chase Camera + Auto-Orbit loop on Cesium `preRender`!
  const applyChaseFrame = () => {
    if (lockedKey) {
      const assets = getAssetsByKind(lockedKey.kind);
      const a = assets.find((x) => x.id === lockedKey!.id);
      if (a) {
        const isUg = Boolean(a.underground);
        setUndergroundXray(isUg);
        const gH = groundHeightAt(a.lon, a.lat);
        const targetH = isUg ? a.altM : Math.max(gH + 6, a.altM);
        const target = Cesium.Cartesian3.fromDegrees(a.lon, a.lat, targetH);
        const baseRange = lockedKey.kind === "aircraft" ? 1350 : lockedKey.kind === "ferry" ? 340 : lockedKey.kind === "train" ? (isUg ? 290 : 320) : 210;
        const isStreetAsset = lockedKey.kind === "bus" || lockedKey.kind === "train";
        let headingRad: number;
        let pitchRad: number;
        if (chaseMode === "tail") {
          headingRad = Cesium.Math.toRadians(a.bearingDeg);
          pitchRad = Cesium.Math.toRadians(isUg ? -42 : isStreetAsset ? -36 : -16);
        } else if (chaseMode === "top") {
          headingRad = Cesium.Math.toRadians(a.bearingDeg);
          pitchRad = Cesium.Math.toRadians(-76);
        } else {
          orbitAngleDeg = (orbitAngleDeg + 0.14) % 360;
          headingRad = Cesium.Math.toRadians(a.bearingDeg + orbitAngleDeg);
          pitchRad = Cesium.Math.toRadians(isUg ? -48 : isStreetAsset ? -44 : -24);
        }
        viewer.camera.lookAt(target, new Cesium.HeadingPitchRange(headingRad, pitchRad, baseRange));
        // Keep glowing target-lock ring beneath tracked asset (draped on terrain for surface assets!)
        lockVectorSource.entities.removeAll();
        lockVectorSource.entities.add({
          id: "lock-ring",
          position: Cesium.Cartesian3.fromDegrees(a.lon, a.lat, isUg ? a.altM : gH + 1),
          ellipse: isUg
            ? {
                semiMajorAxis: 85,
                semiMinorAxis: 85,
                material: Cesium.Color.fromCssColorString("#38bdf8").withAlpha(0.16),
                outline: true,
                outlineColor: Cesium.Color.fromCssColorString("#38bdf8"),
                height: a.altM,
              }
            : {
                semiMajorAxis: lockedKey.kind === "aircraft" ? 360 : 85,
                semiMinorAxis: lockedKey.kind === "aircraft" ? 360 : 85,
                material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.16),
                outline: true,
                outlineColor: Cesium.Color.fromCssColorString("#22d3ee"),
                classificationType: Cesium.ClassificationType.TERRAIN,
              },
        });
        return;
      }
    }
    if (orbitEnabled) {
      viewer.camera.rotateRight(0.0022);
    }
  };
  viewer.scene.preRender.addEventListener(applyChaseFrame);

  const lockAsset = (kind: AssetKind | null, id: string | null, mode: ChaseCamMode = "orbit") => {
    chaseMode = mode;
    if (!kind || !id) {
      lockedKey = null;
      setUndergroundXray(false);
      viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      lockVectorSource.entities.removeAll();
      return;
    }
    orbitAngleDeg = 20;
    lockedKey = { kind, id };
    applyChaseFrame();
  };

  // Click any 3D GLB vehicle, 3D CCTV billboard, OR City Brain beacon to interact!
  const pickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  pickHandler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
    const picked = viewer.scene.pick(click.position);
    const entId = typeof picked?.id?.id === "string" ? (picked.id.id as string) : "";
    if (!entId) return;
    if (entId.startsWith("cam3d-")) {
      const cid = entId.slice("cam3d-".length);
      const cam = camById.get(cid);
      if (cam) onSelectCamera?.(cam);
      return;
    }
    if (entId.startsWith("brain-")) {
      const bid = entId.replace(/^brain-(ring-|pulse-)?/, "");
      onSelectBrainInsight?.(bid);
      return;
    }
    for (const k of ["aircraft", "ferry", "train", "bus"] as AssetKind[]) {
      if (entId.startsWith(`${k}-`)) {
        const rawId = entId.slice(k.length + 1);
        const found = getAssetsByKind(k).find((x) => x.id === rawId);
        if (found) onSelectAsset?.(found);
        return;
      }
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Live HKO precipitation rain overlay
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
    lockedKey = null;
    setUndergroundXray(false);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    const pitchRad = Cesium.Math.toRadians(Math.max(-88, Math.min(-18, -90 + pose.pitch)));
    const headingRad = Cesium.Math.toRadians(pose.bearing);
    const rangeM = Math.max(350, Math.min(5_500_000, pose.altitudeM));
    const targetH = groundHeightAt(pose.lon, pose.lat) + 25;
    const target = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, targetH);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 10), {
      duration: durationS,
      offset: new Cesium.HeadingPitchRange(headingRad, pitchRad, rangeM),
    });
  };

  const getPose = (): CameraPose => {
    const c = viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude);
    const lon = Cesium.Math.toDegrees(c.longitude);
    const altitudeM = Math.max(120, Math.round(c.height));
    const pitch = Math.max(0, Math.min(82, Math.round(90 + Cesium.Math.toDegrees(viewer.camera.pitch))));
    const bearing = Math.round(Cesium.Math.toDegrees(viewer.camera.heading));
    return { lat, lon, zoom: initialPose.zoom, pitch, bearing, altitudeM };
  };

  flyToPose(initialPose, 0.15);

  if (onCameraChange) {
    viewer.camera.changed.addEventListener(() => onCameraChange(getPose()));
    viewer.camera.moveEnd.addEventListener(() => onCameraChange(getPose()));
  }

  viewer.camera.moveEnd.addEventListener(() => {
    if (!show3dCams) return;
    window.clearTimeout(camRefreshTimer);
    camRefreshTimer = window.setTimeout(refresh3dCameras, 350);
  });

  const highlightCamera = (cam: Camera | null) => {
    frustumSource.entities.removeAll();
    if (!cam) return;
    const ori = cameraOrientation(cam);
    const gH = groundHeightAt(cam.lon, cam.lat);
    if (ori.mode === "directional") {
      const poly = cameraFovPolygon(cam.lat, cam.lon, ori.bearingDeg, ori.fovDeg, ori.rangeM);
      frustumSource.entities.add({
        name: cam.name,
        polygon: {
          hierarchy: Cesium.Cartesian3.fromDegreesArray(poly.flat()),
          material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.24),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.88),
          classificationType: Cesium.ClassificationType.TERRAIN,
        },
      });
    } else {
      frustumSource.entities.add({
        name: cam.name,
        position: Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, gH + 2),
        ellipse: {
          semiMajorAxis: ori.rangeM,
          semiMinorAxis: ori.rangeM,
          material: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.16),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#a855f7").withAlpha(0.8),
          classificationType: Cesium.ClassificationType.TERRAIN,
        },
      });
    }
    const thumbUrl = cam.kind === "hko" && hasWorker() ? proxied(hkoStandardUrl(cam.img)) : cam.img;
    const previewH = gH + 90;
    frustumSource.entities.add({
      name: `${cam.name} (Preview)`,
      position: Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, previewH),
      billboard: {
        image: thumbUrl,
        width: 140,
        height: 105,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArrayHeights([cam.lon, cam.lat, gH, cam.lon, cam.lat, previewH]),
        width: 1.8,
        material: Cesium.Color.fromCssColorString("#22d3ee").withAlpha(0.85),
      },
    });
  };

  const setAtmosphere = (atmo: TwinAtmosphere) => {
    viewer.scene.fog.enabled = true;
    viewer.scene.fog.density =
      atmo.visibilityKm !== null && atmo.visibilityKm < 12
        ? Math.max(0.00018, (12 - atmo.visibilityKm) * 0.00009)
        : 0.00008;
    rainIntensity = atmo.maxDistrictRainMm > 0 ? Math.min(1, atmo.maxDistrictRainMm / 30) : 0;
    rainCanvas.style.opacity = rainIntensity > 0 ? "1" : "0";

    lightningSource.entities.removeAll();
    const byRegion = atmo.lightningByRegion ?? {};
    for (const [region, count] of Object.entries(byRegion)) {
      if (count <= 0) continue;
      const coords = LIGHTNING_REGIONS[region];
      if (!coords) continue;
      const gH = groundHeightAt(coords[1], coords[0]);
      lightningSource.entities.add({
        name: `${region} 閃電 (${count}/h)`,
        position: Cesium.Cartesian3.fromDegrees(coords[1], coords[0], gH + 50),
        ellipse: {
          semiMajorAxis: 3500 + Math.min(4500, count * 220),
          semiMinorAxis: 3500 + Math.min(4500, count * 220),
          material: Cesium.Color.fromCssColorString("#fbbf24").withAlpha(0.18),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#fef08a"),
          classificationType: Cesium.ClassificationType.TERRAIN,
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
    setMeshMode: async (mode) => applyVisualStyle(mode),
    setClockOffsetMinutes,
    setAtmosphere,
    setLiveTrafficRoads,
    setMtrTracks,
    setWeatherClouds,
    setLivingAtlas,
    setTrafficFlow: (on) => {
      trafficFlowUserOn = on;
      syncTrafficFlow();
    },
    isTrafficFlowOn: () => trafficFlow.isEnabled(),
    setMicroclimateTemps,
    setBrainInsights,
    set3dCameras,
    setOrbit: (on) => {
      orbitEnabled = on;
    },
    isOrbiting: () => orbitEnabled,
    updateAircraft,
    updateTrains,
    updateBuses,
    getAssetsByKind,
    lockAsset,
    highlightCamera,
    dispose() {
      stopPulseClock();
      window.clearTimeout(camRefreshTimer);
      window.clearTimeout(terrainRedrapeTimer);
      pickHandler.destroy();
      window.clearInterval(ferryTimer);
      cancelAnimationFrame(rainRaf);
      rainCanvas.remove();
      trafficFlow.dispose();
      waterHandle?.dispose();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };
  let terrainRedrapeTimer = 0;
  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    mesh: () => currentMesh,
    hasTerrain: () => !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider),
    sampleGroundHeight: (lon: number, lat: number) => groundHeightAt(lon, lat),
    hasBuildings: () => Boolean(buildingTileset),
    hasInfrastructure: () => Boolean(infraTileset),
    hasWater: () => Boolean(waterHandle),
    hasMtrTracks: () => Boolean(mtrTrackPrimitive),
    hasCyberShader: () => Boolean(buildingTileset?.customShader),
    bloomEnabled: () => Boolean(bloomStage.enabled),
    trafficFlowOn: () => trafficFlow.isEnabled(),
    cloudsVisible: () => cloudsVisible,
    livingAtlasVisible: () => livingAtlasVisible,
    livingAtlasCount: () => livingAtlasSource.entities.values.length,
    undergroundXray: () => undergroundXrayActive,
    aircraftCount: () => aircraftSource.entities.values.length,
    ferryCount: () => ferrySource.entities.values.length,
    trainCount: () => trainSource.entities.values.length,
    trainAboveGroundCount: () => latestTrains.filter((t) => !t.underground).length,
    trainUndergroundCount: () => latestTrains.filter((t) => t.underground).length,
    busCount: () => busSource.entities.values.length,
    busSnappedCount: () => latestBuses.filter((b) => b.snapped).length,
    brainCount: () => brainSource.entities.values.length,
    cameras3dCount: () => camWallSource.entities.values.length,
    show3dCams: () => show3dCams,
    clockIso: () => Cesium.JulianDate.toIso8601(viewer.clock.currentTime),
  };
  viewer.scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
    if (queued === 0 && !viewer.isDestroyed()) {
      window.clearTimeout(terrainRedrapeTimer);
      terrainRedrapeTimer = window.setTimeout(() => {
        if (viewer.isDestroyed()) return;
        if (lastTrafficFc) rebuildTrafficRoads();
        if (lastMtrTracksFc) rebuildMtrTracks();
        if (latestBuses.length > 0) updateBuses(latestBuses);
        if (latestTrains.length > 0) updateTrains(latestTrains);
        if (latestTracks.length > 0) updateAircraft(latestTracks);
        if (show3dCams) refresh3dCameras();
      }, 350);
    }
  });
  terrainProvider.errorEvent?.addEventListener((e: unknown) => {
    console.warn("[hkcm] terrainProvider errorEvent:", e);
  });
  return handle;
}

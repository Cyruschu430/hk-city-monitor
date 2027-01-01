// cesiumTwin.ts — Lazy-loaded Photorealistic CesiumJS 3D Engine (LandsD Open3D HK F2 + LOD Live Streams).
//
// Architecture (high-FPS >= 45 target, zero per-frame globe.getHeight() hot-path calls):
//   - Base: Esri WorldElevation3D / Terrain3D 65x65 DTM + Esri World Imagery + LandsD Open3D HK F2 mesh
//     + dynamic-wave Hong Kong Ocean Water + real-time astronomical Sun/Moon & 4D timeline clock
//   - Camera envelope: strictly clamped within Hong Kong territory (`hkBounds.ts`)
//   - Live vehicles LOD (`aircraft` / `ferry` / `train` / `bus`):
//       * Overview: 2D canvas sprites in a single `BillboardCollection` + short vertical stems in
//         `PolylineCollection` (ZERO GLB models in overview).
//       * Click any vehicle: hide its 2D icon, load ONLY ONE shared GLB (`aircraft.glb`, `ferry.glb`,
//         `mtr_train.glb`, `hk_bus.glb`), and follow with a smooth god's-eye camera (no HUD / no orbit pill).
//       * Click same vehicle, click elsewhere, or press Esc: release lock, destroy GLB, restore 2D icon.
//   - MTR tracking X-ray: LandsD F2 tileset automatically switches to 80% transparent (`opacity = 0.2`)
//     while tracking an MTR train (plus translucent terrain if underground), restoring cleanly on release.
//   - TD live road speed overlay: GPU-batched `GroundPolylinePrimitive` clamped to Terrain3D & F2 mesh,
//     reusing 2.5D traffic data and speed band colours (`#10b981` / `#f59e0b` / `#ff3b5c`).
//   - Lightweight HKO-driven rain effect: zero allocation when dry; single procedural PostProcessStage
//     when HKO rainfall/warnings indicate rain or forced via `setRainOverride(...)`.

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker } from "../config.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import type { AssetKind, CameraPose, TrackedAsset, TwinAtmosphere } from "../core/twinStore.ts";
import { estimateHarbourFerries, type EstimatedFerry } from "../data/harbour_fairways.ts";
import { addHkWater, type HkWaterHandle } from "./hkWater.ts";
import type { WaterQualityOverride } from "./hkWaterSim.ts";
import { addHkLandmarks, type HkLandmarksHandle } from "./hkLandmarks.ts";
import { isPointInFrontOfCamera } from "./hkLandmarksData.ts";
import {
  createTrafficIntel3d,
  type BorderPillarSnapshot,
  type TrafficIntel3dHandle,
  type TunnelBadgeSnapshot,
} from "./trafficIntel3d.ts";
import type { ControlPointRef, RawImmdQueuePayload, TunnelDestId, BorderImmdCode } from "./trafficIntel3dData.ts";
import type { JourneyTimeReading } from "../lib/parsers.ts";
import type { Camera } from "../map/cameras.ts";
import { createHkTerrainProvider, WORLD_TERRAIN_URL } from "./hkTerrain.ts";
import { sharedDtmCache } from "./dtmGrid.ts";
import {
  BloomFpsGovernor,
  computeSceneAtmosphere,
  computeSceneSolarLighting,
  computeSolarAngles,
  type BloomOverride,
} from "./hkSun.ts";
import { createHkNightLights } from "./hkNightLights.ts";
import { createTrafficFlow3d } from "./trafficFlow3d.ts";
import { createMtrRailway3d, type MtrRailway3dHandle, type MtrRailway3dStats } from "./mtrRailway3d.ts";
import { createCctv3d, type Cctv3dHandle, type Cctv3dStats } from "./cctv3d.ts";
import { createHkRainEffect, type HkRainState } from "./hkRain.ts";
import {
  HK_3D_CAMERA_BOUNDS,
  HK_3D_MAX_ZOOM_M,
  HK_3D_MIN_ZOOM_M,
  HK_CORE_BOUNDS,
  clampHkCameraPosition,
  clampHkTargetPose,
} from "./hkBounds.ts";
import {
  VEHICLE_GLB_SPECS,
  computeGodsEyeChaseParams,
  computeVehicleDeclutter,
  formatVehiclePickId,
  groundCacheKey,
  isInHkLiveBounds,
  parseVehiclePickId,
  resolveF2OpacityForLock,
  selectDistributedVehicles,
  type VehicleScreenCandidate,
} from "./hkLive3d.ts";
import {
  VEHICLE_ICON_DISPLAY_SIZE,
  busOperatorStyle,
  formatAircraftAltBadge,
  makeAircraftMonitorIcon,
  makeBusMonitorIcon,
  makeFerryMonitorIcon,
  makeMtrMonitorIcon,
  mtrLineColor,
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
  setClockOffsetMinutes(offsetMin: number): void;
  setAtmosphere(atmo: TwinAtmosphere | null): void;
  setLiveTrafficRoads(fc: GeoJSON.FeatureCollection | null): void;
  setRoadSpeedVisible(on: boolean): void;
  isRoadSpeedVisible(): boolean;
  setTunnelJourneyTimes(readings: ReadonlyMap<string, JourneyTimeReading> | null): void;
  setBorderControlPoints(points: readonly ControlPointRef[]): void;
  setBorderQueueData(payload: RawImmdQueuePayload | null): void;
  setBorderQueueVisible(on: boolean): void;
  isBorderQueueVisible(): boolean;
  setMtrRailwayVisible(on: boolean): void;
  isMtrRailwayVisible(): boolean;
  setCameras(cameras: { td: Camera[]; hko: Camera[] }): void;
  setCctvVisible(on: boolean): void;
  isCctvVisible(): boolean;
  setRainOverride(mode: boolean | number | null): void;
  isRainActive(): boolean;
  getRainState(): HkRainState;
  updateAircraft(tracks: GpsTrack[]): void;
  updateTrains(trains: Transit3dVehicle[]): void;
  updateBuses(buses: Transit3dVehicle[]): void;
  getAssetsByKind(kind: AssetKind): TrackedAsset[];
  lockAsset(kind: AssetKind, id: string): boolean;
  unlockAsset(): void;
  getLockedAsset(): TrackedAsset | null;
  dispose(): void;
}

interface VehicleRecord {
  pickId: string;
  kind: AssetKind;
  id: string;
  title: string;
  subtitle: string;
  estimated: boolean;
  lat: number;
  lon: number;
  altM: number;
  groundH: number;
  bearingDeg: number;
  pitchRad: number;
  speedKmh: number | null;
  verticalFpm?: number;
  underground?: boolean;
  gradeLabel?: string;
  roadName?: string;
  lineCode?: string;
  accentHex: string;
  frozen?: boolean;
  ageS?: number;
  /** Raw ADS-B track when kind === "aircraft" for smooth preRender dead-reckoning. */
  gpsTrack?: GpsTrack;
  /** Smooth interpolation endpoints for non-aircraft vehicles during single-target chase. */
  prevLat: number;
  prevLon: number;
  prevAltM: number;
  prevBearingDeg: number;
  updatedMs: number;
  tickSpanMs: number;
  iconHeight: number;
  bbPos: Cesium.Cartesian3;
  billboard: Cesium.Billboard;
  stem: Cesium.Polyline;
}

/** Resolve LandsD Open3D HK F2 textured 3D mesh URL from Worker /config/3d (F2-only, never F1 or 3dsd). */
async function resolveF2TilesetUrl(): Promise<string | null> {
  if (!hasWorker()) return null;
  try {
    const res = await fetch(`${WORKER_BASE}/config/3d`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const cfg = (await res.json()) as { wgs84?: Record<string, string | undefined> };
    return cfg.wgs84?.["f2"] ?? null;
  } catch {
    return null;
  }
}

/** Compute a glTF 2.0 (+Z forward, +Y up) modelMatrix aligned with compass bearing (deg CW from N). */
function computeGlbModelMatrix(
  pos: Cesium.Cartesian3,
  bearingDeg: number,
  pitchRad: number,
  hprScratch: Cesium.HeadingPitchRoll,
  result: Cesium.Matrix4,
): Cesium.Matrix4 {
  hprScratch.heading = Cesium.Math.toRadians(bearingDeg) - Math.PI / 2;
  hprScratch.pitch = pitchRad;
  hprScratch.roll = 0;
  return Cesium.Transforms.headingPitchRollToFixedFrame(pos, hprScratch, Cesium.Ellipsoid.WGS84, undefined, result);
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + diff * t) % 360) + 360) % 360;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export async function mountCesiumTwin(
  container: HTMLElement,
  initialPose: CameraPose,
  onCameraChange?: (pose: CameraPose) => void,
  onNotice?: (message: string) => void,
  onLockChange?: (asset: TrackedAsset | null) => void,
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

  const glCtx =
    (viewer.scene.canvas as HTMLCanvasElement).getContext("webgl2") ??
    (viewer.scene.canvas as HTMLCanvasElement).getContext("webgl");
  const dbgExt = glCtx?.getExtension("WEBGL_debug_renderer_info");
  const glRenderer = dbgExt && glCtx ? String(glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) ?? "") : "";
  const isSoftwareGl = /swiftshader|llvmpipe|softpipe|mesa offscreen|microsoft basic render/i.test(glRenderer);

  // Photorealistic astronomical sun, moon, sky atmosphere, vertical terrain relief & built-in bloom
  const VERTICAL_EXAGGERATION = 1.35;
  const VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M = 4.0;
  viewer.scene.verticalExaggeration = VERTICAL_EXAGGERATION;
  viewer.scene.verticalExaggerationRelativeHeight = VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M;

  viewer.scene.highDynamicRange = false;
  viewer.scene.postProcessStages.fxaa.enabled = !isSoftwareGl;
  const bloomStage = viewer.scene.postProcessStages.bloom;
  bloomStage.enabled = false;
  bloomStage.uniforms.glowOnly = false;
  bloomStage.uniforms.contrast = 142.0;
  bloomStage.uniforms.brightness = -0.44;
  bloomStage.uniforms.delta = 1.0;
  bloomStage.uniforms.sigma = 2.7;
  bloomStage.uniforms.stepSize = 1.5;
  const bloomGovernor = new BloomFpsGovernor({
    minFps: 45,
    warmupMs: 5000,
    windowMs: 1000,
    requiredSlowWindows: 3,
  });

  viewer.scene.fog.enabled = true;
  viewer.scene.fog.density = 0.000056;
  viewer.scene.fog.minimumBrightness = 0.08;
  viewer.scene.fog.screenSpaceErrorFactor = 2.0;

  if (!viewer.scene.sun) viewer.scene.sun = new Cesium.Sun();
  viewer.scene.sun.show = true;
  viewer.scene.sun.glowFactor = 1.5;

  if (!viewer.scene.moon) viewer.scene.moon = new Cesium.Moon();
  viewer.scene.moon.show = true;

  if (!viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere = new Cesium.SkyAtmosphere();
  viewer.scene.skyAtmosphere.show = true;
  viewer.scene.skyAtmosphere.hueShift = 0.0;
  viewer.scene.skyAtmosphere.saturationShift = 0.04;
  viewer.scene.skyAtmosphere.brightnessShift = 0.02;
  viewer.scene.atmosphere.dynamicLighting = Cesium.DynamicAtmosphereLightingType.SUNLIGHT;

  const sunLight = new Cesium.SunLight({
    color: Cesium.Color.WHITE,
    intensity: 2.1,
  });
  const nightLight = new Cesium.DirectionalLight({
    direction: (() => {
      const up = Cesium.Cartesian3.normalize(Cesium.Cartesian3.fromDegrees(114.17, 22.29, 0), new Cesium.Cartesian3());
      return Cesium.Cartesian3.normalize(
        new Cesium.Cartesian3(-up.x * 1.0 + 0.22, -up.y * 1.0 - 0.12, -up.z * 1.0 + 0.18),
        new Cesium.Cartesian3(),
      );
    })(),
    color: Cesium.Color.fromCssColorString("#9fb8e8"),
    intensity: 0,
  });
  viewer.scene.light = sunLight;

  viewer.scene.globe.enableLighting = true;
  viewer.scene.globe.dynamicAtmosphereLighting = true;
  viewer.scene.globe.dynamicAtmosphereLightingFromSun = true;
  viewer.scene.globe.showGroundAtmosphere = true;
  viewer.scene.globe.lightingFadeOutDistance = 1.0;
  viewer.scene.globe.lightingFadeInDistance = 2.0;
  viewer.scene.globe.atmosphereLightIntensity = 14.0;
  viewer.scene.globe.lambertDiffuseMultiplier = 1.28;
  viewer.scene.globe.vertexShadowDarkness = 0.28;
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.scene.globe.preloadAncestors = false;
  viewer.scene.globe.maximumScreenSpaceError = 2.0;
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#0b2942");
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#040b16");

  baseImageryLayer.brightness = 1.03;
  baseImageryLayer.contrast = 1.05;
  baseImageryLayer.saturation = 1.06;

  // Constrain zoom strictly within Hong Kong scale (prevents zooming out to wider South China)
  viewer.scene.screenSpaceCameraController.maximumZoomDistance = HK_3D_MAX_ZOOM_M;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = HK_3D_MIN_ZOOM_M;

  // Quantized ~50m terrain height cache — ONLY queried during slow data ticks & flyTo, NEVER per-frame!
  const groundHeightCache = new Map<string, number>();
  const sampleCartoScratch = new Cesium.Cartographic();
  const sampleCachedGroundM = (lon: number, lat: number): number => {
    const key = groundCacheKey(lat, lon);
    const hit = groundHeightCache.get(key);
    if (hit !== undefined) return hit;
    sampleCartoScratch.longitude = Cesium.Math.toRadians(lon);
    sampleCartoScratch.latitude = Cesium.Math.toRadians(lat);
    const h = viewer.scene.globe.getHeight(sampleCartoScratch);
    if (Number.isFinite(h)) {
      const safeH = Math.max(0, h!);
      if (groundHeightCache.size > 4000) groundHeightCache.clear();
      groundHeightCache.set(key, safeH);
      return safeH;
    }
    const dtmHit = sharedDtmCache.sampleExaggeratedM(
      lon,
      lat,
      VERTICAL_EXAGGERATION,
      VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
      0,
    );
    return dtmHit.level >= 0 ? Math.max(0, dtmHit.elevationM) : 0;
  };

  let clockOffsetMin = 0;
  let waterHandle: HkWaterHandle | null = null;
  let landmarksHandle: HkLandmarksHandle | null = null;
  let trafficIntelHandle: TrafficIntel3dHandle | null = null;
  let mtrRailwayHandle: MtrRailway3dHandle | null = null;
  let cctv3dHandle: Cctv3dHandle | null = null;
  let latestAtmosphere: TwinAtmosphere | null = null;

  // Lightweight HKO-driven rain post-process (zero allocation when dry!)
  const rainCtrl = createHkRainEffect(viewer);

  // Two pre-built LandsD F2 CustomShaders:
  //   1) Opaque pass (normal browsing, opacity = 1.0) — subtle hemisphere/sun relief, street-canyon
  //      contact AO, crisp architectural micro-contrast, procedural night window lights (strictly 0
  //      during daytime), golden-hour aerial scattering, and distant-only (>3.6 km) HK aerial perspective.
  //   2) Translucent pass (MTR tracking X-ray, opacity = 0.2 -> 80% transparent) so trains pop cleanly.
  const hkOriginWC = Cesium.Cartesian3.fromDegrees(114.1675, 22.2905, 0);
  const hkEllipsoidRadiusM = Cesium.Cartesian3.magnitude(hkOriginWC);
  const hkEnuMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(hkOriginWC);
  const hkEastWC = Cesium.Matrix4.getColumn(hkEnuMatrix, 0, new Cesium.Cartesian4());
  const hkNorthWC = Cesium.Matrix4.getColumn(hkEnuMatrix, 1, new Cesium.Cartesian4());
  const hkUpWC = Cesium.Matrix4.getColumn(hkEnuMatrix, 2, new Cesium.Cartesian4());
  const hkEastVec = new Cesium.Cartesian3(hkEastWC.x, hkEastWC.y, hkEastWC.z);
  const hkNorthVec = new Cesium.Cartesian3(hkNorthWC.x, hkNorthWC.y, hkNorthWC.z);
  const hkUpVec = new Cesium.Cartesian3(hkUpWC.x, hkUpWC.y, hkUpWC.z);
  const hkExagParams = new Cesium.Cartesian2(
    VERTICAL_EXAGGERATION,
    VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
  );
  const f2TintVec = new Cesium.Cartesian3(1.0, 1.0, 1.0);
  const f2SunDirEC = new Cesium.Cartesian3(0.3, 0.5, 0.8);
  const f2HazeColorVec = new Cesium.Cartesian3(0.56, 0.72, 0.86);
  const f2SunWorldScratch = new Cesium.Cartesian3(0, 0, 1);
  const f2SunInertialScratch = new Cesium.Cartesian3();
  const f2RotScratch = new Cesium.Matrix3();
  const f2ViewRotScratch = new Cesium.Matrix3();

  const f2OpaqueShader = new Cesium.CustomShader({
    mode: Cesium.CustomShaderMode.MODIFY_MATERIAL,
    translucencyMode: Cesium.CustomShaderTranslucencyMode.OPAQUE,
    uniforms: {
      u_tint: {
        type: Cesium.UniformType.VEC3,
        value: f2TintVec,
      },
      u_sunDirEC: {
        type: Cesium.UniformType.VEC3,
        value: f2SunDirEC,
      },
      u_hazeColor: {
        type: Cesium.UniformType.VEC3,
        value: f2HazeColorVec,
      },
      u_hazeStrength: {
        type: Cesium.UniformType.FLOAT,
        value: 0.15,
      },
      u_dayFactor: {
        type: Cesium.UniformType.FLOAT,
        value: 1.0,
      },
      u_nightLights: {
        type: Cesium.UniformType.FLOAT,
        value: 0.0,
      },
      u_sunScatter: {
        type: Cesium.UniformType.FLOAT,
        value: 0.0,
      },
      u_hkRadius: {
        type: Cesium.UniformType.FLOAT,
        value: hkEllipsoidRadiusM,
      },
      u_hkOriginWC: {
        type: Cesium.UniformType.VEC3,
        value: hkOriginWC,
      },
      u_hkEastWC: {
        type: Cesium.UniformType.VEC3,
        value: hkEastVec,
      },
      u_hkNorthWC: {
        type: Cesium.UniformType.VEC3,
        value: hkNorthVec,
      },
      u_hkUpWC: {
        type: Cesium.UniformType.VEC3,
        value: hkUpVec,
      },
      u_exagParams: {
        type: Cesium.UniformType.VEC2,
        value: hkExagParams,
      },
    },
    fragmentShaderText: `
      float hkHash21(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float hkHash31(vec3 p3) {
        p3 = fract(p3 * 0.1031);
        p3 += dot(p3, p3.zyx + 31.32);
        return fract((p3.x + p3.y) * p3.z);
      }

      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 posEC = fsInput.attributes.positionEC;
        vec3 posWC = fsInput.attributes.positionWC;
        vec3 crossN = cross(dFdx(posEC), dFdy(posEC));
        float nLen = length(crossN);
        vec3 nEC = nLen > 1e-6 ? (crossN / nLen) : vec3(0.0, 0.0, 1.0);
        vec3 viewDir = normalize(-posEC);
        if (dot(nEC, viewDir) < 0.0) nEC = -nEC;

        vec3 upEC = normalize(czm_viewRotation * normalize(posWC));
        float upDot = clamp(dot(nEC, upEC), -1.0, 1.0);
        vec3 sunDir = normalize(u_sunDirEC);
        float sunDot = clamp(dot(nEC, sunDir), 0.0, 1.0);

        // Subtle hemisphere sky/ground bounce + gentle solar facade relief (never darkens daytime F2)
        float hemi = mix(0.92, 1.04, upDot * 0.5 + 0.5);
        float sunRelief = mix(0.95, 1.07, sunDot);
        float lightMod = hemi * mix(1.0, sunRelief, u_dayFactor);

        // Local Hong Kong metric ENU coordinates & true (un-exaggerated) altitude in metres
        vec3 relWC = posWC - u_hkOriginWC;
        float eastM = dot(relWC, u_hkEastWC);
        float northM = dot(relWC, u_hkNorthWC);
        float upM = dot(relWC, u_hkUpWC) + (eastM * eastM + northM * northM) * 7.84e-8;
        float rawAltM = max(0.0, (upM - u_exagParams.y) / max(1.0, u_exagParams.x) + u_exagParams.y);

        // Grounded street-canyon & overhang contact AO (keeps skyscrapers anchored along harbour)
        float verticalWall = 1.0 - abs(upDot);
        float baseAo = mix(1.0 - 0.10 * verticalWall, 1.0, smoothstep(2.0, 28.0, rawAltM));
        float overhangAo = mix(0.89, 1.0, smoothstep(-0.35, 0.05, upDot));
        float contactAo = baseAo * overhangAo;

        vec3 baseDiffuse = material.diffuse;
        vec3 col = baseDiffuse * u_tint * lightMod * contactAo;

        // Crisp architectural micro-contrast in daylight (identical to baseline daytime quality)
        vec3 crisp = col * col * (3.0 - 2.0 * col);
        col = mix(col, crisp, 0.09 * u_dayFactor);

        float distM = length(posEC);

        // Procedural night building window lights (strictly 0 when sun >= 0 deg; zero extra textures)
        if (u_nightLights > 0.001) {
          float wallMask = smoothstep(0.40, 0.82, verticalWall);
          float heightMask = smoothstep(12.0, 26.0, rawAltM) * (1.0 - smoothstep(460.0, 520.0, rawAltM));
          // Exclude green hillside foliage (relative green ratio works even on dark shadowed trees)
          float maxRB = max(baseDiffuse.r, baseDiffuse.b);
          float greenRatio = baseDiffuse.g / max(0.05, maxRB);
          float darkFoliage = 1.0 - smoothstep(0.14, 0.24, dot(baseDiffuse, vec3(0.299, 0.587, 0.114)));
          float urbanMask = (1.0 - smoothstep(1.03, 1.13, greenRatio)) * (1.0 - darkFoliage * smoothstep(0.98, 1.06, greenRatio));

          vec3 nWC = normalize(czm_inverseViewRotation * nEC);
          float horizM = abs(dot(nWC, u_hkEastWC)) > abs(dot(nWC, u_hkNorthWC)) ? northM : eastM;
          float depthBin = floor((eastM * 0.7 - northM * 0.7) / 14.0);

          float bayCoord = horizM / 2.85;
          float floorCoord = rawAltM / 3.45;
          vec2 cellId = vec2(floor(bayCoord), floor(floorCoord));
          vec2 cellUv = fract(vec2(bayCoord, floorCoord));

          // Crisp horizontal window pane with smooth distance attenuation (zero far moire)
          float paneX = smoothstep(0.14, 0.24, cellUv.x) * (1.0 - smoothstep(0.76, 0.86, cellUv.x));
          float paneY = smoothstep(0.24, 0.36, cellUv.y) * (1.0 - smoothstep(0.68, 0.80, cellUv.y));
          float sharpPane = paneX * paneY;
          float farSoft = mix(sharpPane, 0.42, smoothstep(2400.0, 7500.0, distM));

          // Sparse occupancy: tower block variation + occasional office floor bands + per-window seed
          float blockAct = hkHash21(floor(vec2(eastM, northM) / 28.0));
          float floorBand = hkHash21(vec2(floor((eastM + northM) / 24.0), cellId.y));
          float winSeed = hkHash31(vec3(cellId, depthBin));
          float towerBoost = smoothstep(55.0, 190.0, rawAltM) * 0.10;
          float litProb = winSeed * 0.68 + floorBand * 0.22 + blockAct * 0.10 + towerBoost;
          float lit = smoothstep(0.74, 0.86, litProb);

          // Warm HK tungsten / amber / warm-white office colour variation
          float tone = hkHash31(vec3(cellId + 19.3, depthBin * 1.7));
          vec3 warmAmber = vec3(1.00, 0.66, 0.26);
          vec3 warmGold = vec3(1.00, 0.82, 0.46);
          vec3 softOffice = vec3(0.98, 0.91, 0.76);
          vec3 coolOffice = vec3(0.74, 0.88, 1.00);
          vec3 winCol = mix(warmAmber, warmGold, smoothstep(0.0, 0.48, tone));
          winCol = mix(winCol, softOffice, smoothstep(0.48, 0.84, tone));
          winCol = mix(winCol, coolOffice, smoothstep(0.86, 0.98, tone) * smoothstep(40.0, 120.0, rawAltM));

          float distFade = 1.0 - smoothstep(7500.0, 18500.0, distM);
          float winStrength = lit * farSoft * wallMask * heightMask * urbanMask * distFade * u_nightLights;
          col += winCol * winStrength * 1.05;

          // Subtle architectural skyline rim & bright signage accent without overexposing dark rooftops
          float lum = dot(baseDiffuse, vec3(0.299, 0.587, 0.114));
          float nightAccent = smoothstep(0.66, 0.95, lum) * wallMask * urbanMask * u_nightLights;
          col += vec3(0.14, 0.10, 0.06) * nightAccent;
        }

        // Distant-only (>3.6 km) subtropical HK aerial perspective + golden-hour solar forward scattering
        float farHaze = smoothstep(3600.0, 21500.0, distM) * u_hazeStrength;
        vec3 hazeCol = u_hazeColor;
        if (u_sunScatter > 0.001) {
          float sunForward = pow(max(0.0, dot(-viewDir, sunDir)), 4.0);
          hazeCol += vec3(1.0, 0.58, 0.24) * (sunForward * u_sunScatter);
        }
        material.diffuse = clamp(mix(col, hazeCol, farHaze), 0.0, 1.0);
      }
    `,
  });
  const f2TranslucentShader = new Cesium.CustomShader({
    mode: Cesium.CustomShaderMode.MODIFY_MATERIAL,
    translucencyMode: Cesium.CustomShaderTranslucencyMode.TRANSLUCENT,
    uniforms: {
      u_tint: {
        type: Cesium.UniformType.VEC3,
        value: f2TintVec,
      },
      u_alpha: {
        type: Cesium.UniformType.FLOAT,
        value: 0.2,
      },
    },
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        material.diffuse *= u_tint;
        material.alpha = u_alpha;
      }
    `,
  });

  let f2Tileset: Cesium.Cesium3DTileset | null = null;
  let f2Opacity = 1.0;
  let undergroundXrayActive = false;

  const applyF2VisualState = () => {
    const targetOpacity = resolveF2OpacityForLock(lockedKind);
    f2Opacity = targetOpacity;
    if (f2Tileset) {
      if (targetOpacity < 0.99) {
        f2TranslucentShader.setUniform("u_alpha", targetOpacity);
        f2Tileset.customShader = f2TranslucentShader;
      } else {
        f2Tileset.customShader = f2OpaqueShader;
      }
    }
    // Keep 3D MTR railway visible and boost tunnel dash clarity while tracking an MTR train (F2 80% transparent)
    mtrRailwayHandle?.setXrayBoost(lockedKind === "train");
  };

  const setUndergroundXray = (on: boolean) => {
    if (undergroundXrayActive === on) return;
    undergroundXrayActive = on;
    viewer.scene.globe.translucency.enabled = on;
    viewer.scene.globe.depthTestAgainstTerrain = !on;
    if (on) {
      viewer.scene.globe.translucency.frontFaceAlpha = 0.48;
      viewer.scene.globe.translucency.backFaceAlpha = 0.28;
    }
    waterHandle?.setVisible(!on);
    landmarksHandle?.setVisible(!on);
    trafficIntelHandle?.setMasterVisible(!on);
    cctv3dHandle?.setMasterVisible(!on);
  };

  const updateF2SunWorld = (jd: Cesium.JulianDate) => {
    const rot =
      Cesium.Transforms.computeIcrfToFixedMatrix(jd, f2RotScratch) ??
      Cesium.Transforms.computeTemeToPseudoFixedMatrix(jd, f2RotScratch);
    Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd, f2SunInertialScratch);
    Cesium.Matrix3.multiplyByVector(rot, f2SunInertialScratch, f2SunWorldScratch);
    Cesium.Cartesian3.normalize(f2SunWorldScratch, f2SunWorldScratch);
  };

  // Cached night street-light glow layer (PointPrimitiveCollection, <=4000 pts, DTM cached)
  const nightLightsCtrl = createHkNightLights(viewer, {
    dtmCache: sharedDtmCache,
    verticalExaggeration: VERTICAL_EXAGGERATION,
    relativeHeightM: VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
  });

  // True 3D GPU-batched streaming traffic flow layer (DTM cached heights, view-culled, 2.5D untouched)
  const trafficFlowCtrl = createTrafficFlow3d(viewer, {
    dtmCache: sharedDtmCache,
    verticalExaggeration: VERTICAL_EXAGGERATION,
    relativeHeightM: VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
  });

  let lastAtmoSummary = computeSceneAtmosphere(30, null, 0);
  let lastLightingSummary = computeSceneSolarLighting(30);

  const applySolarSceneTuning = (simDate: Date) => {
    const sunElDeg = waterHandle ? waterHandle.getSunElevationDeg() : computeSolarAngles(simDate).elevationDeg;
    const lighting = computeSceneSolarLighting(sunElDeg);
    const rainState = rainCtrl.getState();
    const rainIntensity = rainState.active ? rainState.intensity : 0;
    const atmoProfile = computeSceneAtmosphere(sunElDeg, latestAtmosphere?.visibilityKm ?? null, rainIntensity);
    lastAtmoSummary = atmoProfile;
    lastLightingSummary = lighting;

    sunLight.color.red = lighting.sunLightColor.r;
    sunLight.color.green = lighting.sunLightColor.g;
    sunLight.color.blue = lighting.sunLightColor.b;
    sunLight.intensity = lighting.sunLightIntensity;

    nightLight.intensity = lighting.nightLightIntensity;
    viewer.scene.light = lighting.sunLightIntensity > 0.02 ? sunLight : nightLight;

    // Cohesive HK atmospheric depth, solar glow, real-time solar terrain relief & terrain/F2 luminance matching
    viewer.scene.fog.density = atmoProfile.fogDensity;
    viewer.scene.fog.minimumBrightness = atmoProfile.fogMinBrightness;
    if (viewer.scene.sun) {
      viewer.scene.sun.glowFactor = atmoProfile.sunGlowFactor;
    }
    if (viewer.scene.skyAtmosphere) {
      viewer.scene.skyAtmosphere.hueShift = atmoProfile.skyHueShift;
      viewer.scene.skyAtmosphere.saturationShift = atmoProfile.skySaturationShift;
      viewer.scene.skyAtmosphere.brightnessShift = atmoProfile.skyBrightnessShift;
    }
    viewer.scene.globe.lambertDiffuseMultiplier = atmoProfile.terrainLambertMultiplier;
    viewer.scene.globe.vertexShadowDarkness = atmoProfile.terrainShadowDarkness;

    baseImageryLayer.brightness = atmoProfile.imageryBrightness;
    baseImageryLayer.contrast = atmoProfile.imageryContrast;
    baseImageryLayer.saturation = atmoProfile.imagerySaturation;

    // Built-in Cesium Bloom for golden hour / blue hour / night lights (auto-disables if FPS < 45)
    const shouldBloom = bloomGovernor.shouldEnable(atmoProfile.bloomDesired, isSoftwareGl);
    bloomStage.enabled = shouldBloom;
    if (shouldBloom) {
      bloomStage.uniforms.contrast = atmoProfile.bloomContrast;
      bloomStage.uniforms.brightness = atmoProfile.bloomBrightness;
      bloomStage.uniforms.sigma = atmoProfile.bloomSigma;
    }

    f2TintVec.x = lighting.f2Tint.r;
    f2TintVec.y = lighting.f2Tint.g;
    f2TintVec.z = lighting.f2Tint.b;
    f2HazeColorVec.x = atmoProfile.hazeColor.r;
    f2HazeColorVec.y = atmoProfile.hazeColor.g;
    f2HazeColorVec.z = atmoProfile.hazeColor.b;

    f2OpaqueShader.setUniform("u_tint", f2TintVec);
    f2OpaqueShader.setUniform("u_hazeColor", f2HazeColorVec);
    f2OpaqueShader.setUniform("u_hazeStrength", atmoProfile.hazeStrength);
    f2OpaqueShader.setUniform("u_dayFactor", lighting.dayFactor);
    f2OpaqueShader.setUniform("u_nightLights", lighting.nightWindowIntensity);
    f2OpaqueShader.setUniform("u_sunScatter", atmoProfile.sunScatterStrength);
    f2TranslucentShader.setUniform("u_tint", f2TintVec);

    nightLightsCtrl.setIntensity(lighting.streetLightIntensity);
    trafficFlowCtrl.setNightFactor(1 - lighting.dayFactor);
    waterHandle?.setRainIntensity(rainIntensity);
  };

  const syncClock = () => {
    const simDate = new Date(Date.now() + clockOffsetMin * 60_000);
    const jd = Cesium.JulianDate.fromDate(simDate);
    viewer.clock.currentTime = jd;
    updateF2SunWorld(jd);
    waterHandle?.syncSun(jd);
    applySolarSceneTuning(simDate);
  };
  syncClock();
  viewer.clock.shouldAnimate = false;

  const clockSyncTimer = window.setInterval(() => {
    if (!viewer.isDestroyed() && clockOffsetMin === 0) {
      syncClock();
    }
  }, 15_000);

  // Photorealistic dynamic-wave Hong Kong ocean water synchronized to the real astronomical sun/moon & hkRain
  void addHkWater(viewer).then((wh) => {
    if (!wh || viewer.isDestroyed()) {
      wh?.dispose();
      return;
    }
    waterHandle = wh;
    waterHandle.syncSun(viewer.clock.currentTime);
    const rainState = rainCtrl.getState();
    waterHandle.setRainIntensity(rainState.active ? rainState.intensity : 0);
    if (undergroundXrayActive) waterHandle.setVisible(false);
    applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
  });

  // ---- Requirement C / Part B: 3D Streaming TD Live Road Speed Flow + Cached Night Street Lights ----
  let roadSpeedVisible = true;
  let nightLightsFallbackFetched = false;

  const setLiveTrafficRoads = (fc: GeoJSON.FeatureCollection | null) => {
    trafficFlowCtrl.setRoads(fc);
    if (fc && fc.features.length > 0) {
      nightLightsCtrl.setRoadGeometry(fc);
      nightLightsCtrl.setIntensity(lastLightingSummary.streetLightIntensity);
    }
  };

  // Fallback geometry hydration for night street lights if TD live speed XML has not yet arrived
  const ensureStreetLightGeometry = () => {
    if (nightLightsFallbackFetched || nightLightsCtrl.getPointCount() > 0) return;
    nightLightsFallbackFetched = true;
    void fetch("data/traffic_roads.geojson")
      .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : null))
      .then((fc) => {
        if (!viewer.isDestroyed() && fc && nightLightsCtrl.getPointCount() === 0) {
          nightLightsCtrl.setRoadGeometry(fc);
          nightLightsCtrl.setIntensity(lastLightingSummary.streetLightIntensity);
        }
      })
      .catch(() => {
        /* optional */
      });
  };
  ensureStreetLightGeometry();

  const setRoadSpeedVisible = (on: boolean) => {
    roadSpeedVisible = on;
    trafficFlowCtrl.setVisible(on);
  };

  // ---- Requirement A & B: 2D Billboard Overview + Single Clicked GLB + God's-Eye Chase ----
  const vehicleBillboards = viewer.scene.primitives.add(
    new Cesium.BillboardCollection({ scene: viewer.scene }),
  ) as Cesium.BillboardCollection;
  const vehicleStems = viewer.scene.primitives.add(
    new Cesium.PolylineCollection(),
  ) as Cesium.PolylineCollection;
  const trackedLabels = viewer.scene.primitives.add(
    new Cesium.LabelCollection({ scene: viewer.scene }),
  ) as Cesium.LabelCollection;
  const trackedGuides = viewer.scene.primitives.add(
    new Cesium.PolylineCollection(),
  ) as Cesium.PolylineCollection;

  const billboardScaleByDistance = new Cesium.NearFarScalar(400, 1.15, 20_000, 0.56);
  const billboardTranslucencyByDistance = new Cesium.NearFarScalar(2_500, 1.0, 22_000, 0.52);
  // Each polyline in PolylineCollection owns its Material (Cesium destroys it on remove()).
  const makeStemMaterial = (hex: string): Cesium.Material =>
    Cesium.Material.fromType("Color", {
      color: Cesium.Color.fromCssColorString(hex).withAlpha(0.75),
    });

  // Lightweight hover tooltip for 3D vehicle & CCTV billboards (updated only on throttled MOUSE_MOVE)
  const tooltipEl = document.createElement("div");
  tooltipEl.className = "hk-3d-tooltip";
  tooltipEl.hidden = true;
  const tooltipTitleEl = document.createElement("div");
  tooltipTitleEl.className = "hk-3d-tt-title";
  const tooltipSubEl = document.createElement("div");
  tooltipSubEl.className = "hk-3d-tt-sub";
  tooltipEl.append(tooltipTitleEl, tooltipSubEl);
  viewer.container.appendChild(tooltipEl);

  const hideTooltip = () => {
    if (!tooltipEl.hidden) tooltipEl.hidden = true;
  };
  const showTooltip = (x: number, y: number, title: string, subtitle: string, accentHex: string) => {
    tooltipTitleEl.textContent = title;
    tooltipSubEl.textContent = subtitle;
    tooltipEl.style.borderLeftColor = accentHex;
    const vw = viewer.container.clientWidth || 1440;
    const vh = viewer.container.clientHeight || 900;
    const left = Math.max(12, Math.min(vw - 268, Math.round(x + 16)));
    const top = Math.max(76, Math.min(vh - 64, Math.round(y - 26)));
    tooltipEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    tooltipEl.hidden = false;
  };

  const records = new Map<string, VehicleRecord>();
  let lockedPickId: string | null = null;
  let lockedKind: AssetKind | null = null;
  let lockGen = 0;
  let activeGlbModel: Cesium.Model | null = null;
  let activeGlbUri: string | null = null;
  let trackedLabel: Cesium.Label | null = null;
  let trackedGuideLine: Cesium.Polyline | null = null;

  const toTrackedAsset = (rec: VehicleRecord): TrackedAsset => ({
    kind: rec.kind,
    id: rec.id,
    title: rec.title,
    subtitle: rec.subtitle,
    lat: rec.lat,
    lon: rec.lon,
    altM: rec.altM,
    bearingDeg: rec.bearingDeg,
    speedKmh: rec.speedKmh,
    verticalFpm: rec.verticalFpm,
    underground: rec.underground,
    gradeLabel: rec.gradeLabel,
    roadName: rec.roadName,
    estimated: rec.estimated,
    frozen: rec.frozen,
    ageS: rec.ageS,
  });

  const removeActiveGlb = () => {
    if (activeGlbModel) {
      if (!viewer.isDestroyed()) viewer.scene.primitives.remove(activeGlbModel);
      activeGlbModel = null;
      activeGlbUri = null;
    }
    if (trackedLabel) {
      trackedLabels.remove(trackedLabel);
      trackedLabel = null;
    }
    if (trackedGuideLine) {
      trackedGuides.remove(trackedGuideLine);
      trackedGuideLine = null;
    }
  };

  const unlockAsset = () => {
    if (!lockedPickId && !activeGlbModel) return;
    lockGen++;
    const prevRec = lockedPickId ? records.get(lockedPickId) : undefined;
    if (prevRec) {
      prevRec.billboard.show = true;
      prevRec.stem.show = true;
    }
    lockedPickId = null;
    lockedKind = null;
    removeActiveGlb();
    setUndergroundXray(false);
    applyF2VisualState();
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    scheduleVehicleDeclutter(60);
    onLockChange?.(null);
  };

  // Scratch objects for zero-allocation per-frame tracking & clamping
  const chaseTargetScratch = new Cesium.Cartesian3();
  const chaseModelPosScratch = new Cesium.Cartesian3();
  const chaseLabelPosScratch = new Cesium.Cartesian3();
  const chaseHprScratch = new Cesium.HeadingPitchRoll();
  const chaseMatrixScratch = new Cesium.Matrix4();
  const chaseOffsetScratch = new Cesium.HeadingPitchRange();

  const evaluateLockedPose = (rec: VehicleRecord, perfNowMs: number) => {
    let lat = rec.lat;
    let lon = rec.lon;
    let altM = rec.altM;
    let bearingDeg = rec.bearingDeg;
    let pitchRad = rec.pitchRad;

    if (rec.kind === "aircraft" && rec.gpsTrack) {
      const k = deadReckonGps(rec.gpsTrack, Date.now());
      lat = k.lat;
      lon = k.lon;
      altM = rec.gpsTrack.onGround ? rec.groundH + 4 : Math.max(rec.groundH + 65, k.altM);
      bearingDeg = k.bearingDeg;
      pitchRad = !k.frozen && rec.verticalFpm ? clamp(rec.verticalFpm / 14_000, -0.18, 0.18) : 0;
    } else if (rec.tickSpanMs > 0) {
      const t = clamp((perfNowMs - rec.updatedMs) / rec.tickSpanMs, 0, 1);
      lat = rec.prevLat + (rec.lat - rec.prevLat) * t;
      lon = rec.prevLon + (rec.lon - rec.prevLon) * t;
      altM = rec.prevAltM + (rec.altM - rec.prevAltM) * t;
      bearingDeg = lerpAngleDeg(rec.prevBearingDeg, rec.bearingDeg, t);
    }

    return { lat, lon, altM, bearingDeg, pitchRad };
  };

  const updateTrackedGuideLine = (
    lon: number,
    lat: number,
    altM: number,
    bearingDeg: number,
    accentHex: string,
    isTrain: boolean,
  ) => {
    if (!isTrain) {
      if (trackedGuideLine) {
        trackedGuides.remove(trackedGuideLine);
        trackedGuideLine = null;
      }
      return;
    }
    // Draw a crisp 220m rail corridor highlight aligned with the tracked MTR train so it pops through translucent F2
    const rad = Cesium.Math.toRadians(bearingDeg);
    const dLat = (Math.cos(rad) * 110) / 110_950;
    const dLon = (Math.sin(rad) * 110) / (111_320 * Math.cos((lat * Math.PI) / 180));
    const pA = Cesium.Cartesian3.fromDegrees(lon - dLon, lat - dLat, altM);
    const pB = Cesium.Cartesian3.fromDegrees(lon + dLon, lat + dLat, altM);
    if (!trackedGuideLine) {
      trackedGuideLine = trackedGuides.add({
        positions: [pA, pB],
        width: 5.0,
        material: Cesium.Material.fromType("Color", {
          color: Cesium.Color.fromCssColorString(accentHex).withAlpha(0.95),
        }),
      });
    } else {
      trackedGuideLine.positions = [pA, pB];
    }
  };

  const lockAsset = (kind: AssetKind, id: string): boolean => {
    const pickId = formatVehiclePickId(kind, id);
    const rec = records.get(pickId);
    if (!rec) return false;

    // Clicking the already-locked vehicle releases it
    if (lockedPickId === pickId) {
      unlockAsset();
      return false;
    }

    // Release any previous lock cleanly before engaging the new one
    if (lockedPickId) {
      const prevRec = records.get(lockedPickId);
      if (prevRec) {
        prevRec.billboard.show = true;
        prevRec.stem.show = true;
      }
      removeActiveGlb();
    }

    const gen = ++lockGen;
    lockedPickId = pickId;
    lockedKind = kind;
    rec.billboard.show = false;
    rec.stem.show = false;

    // Requirement B: LandsD F2 becomes 80% transparent (opacity = 0.2) while tracking MTR
    applyF2VisualState();
    setUndergroundXray(kind === "train" && Boolean(rec.underground));

    const spec = VEHICLE_GLB_SPECS[kind];
    const pose = evaluateLockedPose(rec, performance.now());
    Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, pose.altM, Cesium.Ellipsoid.WGS84, chaseModelPosScratch);
    computeGlbModelMatrix(chaseModelPosScratch, pose.bearingDeg, pose.pitchRad, chaseHprScratch, chaseMatrixScratch);

    // Compact floating callout right above the single active GLB (no HUD panel!)
    const tagText = rec.estimated ? `${rec.title} [推算]` : rec.title;
    Cesium.Cartesian3.fromDegrees(
      pose.lon,
      pose.lat,
      pose.altM + (kind === "aircraft" ? 28 : 16),
      Cesium.Ellipsoid.WGS84,
      chaseLabelPosScratch,
    );
    trackedLabel = trackedLabels.add({
      position: Cesium.Cartesian3.clone(chaseLabelPosScratch),
      text: tagText,
      font: "700 12px JetBrains Mono, sans-serif",
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString("#07101f").withAlpha(0.84),
      backgroundPadding: new Cesium.Cartesian2(8, 4),
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      pixelOffset: new Cesium.Cartesian2(0, -14),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });

    updateTrackedGuideLine(pose.lon, pose.lat, pose.altM, pose.bearingDeg, rec.accentHex, kind === "train");

    void Cesium.Model.fromGltfAsync({
      url: spec.uri,
      id: pickId,
      modelMatrix: Cesium.Matrix4.clone(chaseMatrixScratch),
      scale: spec.scale,
      minimumPixelSize: spec.minimumPixelSize,
      maximumScale: spec.maximumScale,
      allowPicking: true,
      silhouetteColor: kind === "train" ? Cesium.Color.fromCssColorString(rec.accentHex) : undefined,
      silhouetteSize: kind === "train" ? 1.8 : 0,
    })
      .then((model) => {
        if (viewer.isDestroyed() || gen !== lockGen || lockedPickId !== pickId) {
          model.destroy();
          return;
        }
        activeGlbModel = model;
        activeGlbUri = spec.uri;
        viewer.scene.primitives.add(model);
      })
      .catch((err) => {
        console.warn(`[hkcm] Failed to load GLB ${spec.uri}:`, err);
      });

    onLockChange?.(toTrackedAsset(rec));
    onNotice?.(
      `${rec.title}${rec.estimated ? " [推算]" : ""} · 按 Esc 或再點擊取消追蹤`,
    );
    return true;
  };

  // Upsert helper for overview 2D billboards + short vertical drop stems (never loads GLB)
  const upsertVehicleRecord = (opts: {
    kind: AssetKind;
    id: string;
    title: string;
    subtitle: string;
    estimated: boolean;
    lat: number;
    lon: number;
    altM: number;
    groundH: number;
    bearingDeg: number;
    pitchRad: number;
    speedKmh: number | null;
    verticalFpm?: number;
    underground?: boolean;
    gradeLabel?: string;
    roadName?: string;
    lineCode?: string;
    accentHex: string;
    iconUrl: string;
    iconWidth: number;
    iconHeight: number;
    stemBottomM: number;
    stemTopM: number;
    tickSpanMs: number;
    frozen?: boolean;
    ageS?: number;
    gpsTrack?: GpsTrack;
  }) => {
    const pickId = formatVehiclePickId(opts.kind, opts.id);
    const isLocked = lockedPickId === pickId;
    const bbPos = Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, opts.stemTopM);
    const stemPositions = [
      Cesium.Cartesian3.fromDegrees(opts.lon, opts.lat, opts.stemBottomM),
      bbPos,
    ];
    const nowMs = performance.now();
    const existing = records.get(pickId);

    if (existing) {
      existing.prevLat = existing.lat;
      existing.prevLon = existing.lon;
      existing.prevAltM = existing.altM;
      existing.prevBearingDeg = existing.bearingDeg;
      existing.lat = opts.lat;
      existing.lon = opts.lon;
      existing.altM = opts.altM;
      existing.groundH = opts.groundH;
      existing.bearingDeg = opts.bearingDeg;
      existing.pitchRad = opts.pitchRad;
      existing.speedKmh = opts.speedKmh;
      existing.verticalFpm = opts.verticalFpm;
      existing.underground = opts.underground;
      existing.gradeLabel = opts.gradeLabel;
      existing.roadName = opts.roadName;
      existing.lineCode = opts.lineCode;
      existing.title = opts.title;
      existing.subtitle = opts.subtitle;
      existing.accentHex = opts.accentHex;
      existing.frozen = opts.frozen;
      existing.ageS = opts.ageS;
      existing.gpsTrack = opts.gpsTrack;
      existing.updatedMs = nowMs;
      existing.tickSpanMs = opts.tickSpanMs;
      existing.iconHeight = opts.iconHeight;
      existing.bbPos = bbPos;

      existing.billboard.position = bbPos;
      if (existing.billboard.image !== opts.iconUrl) {
        existing.billboard.image = opts.iconUrl;
      }
      existing.billboard.width = opts.iconWidth;
      existing.billboard.height = opts.iconHeight;
      if (isLocked) {
        existing.billboard.show = false;
        existing.stem.show = false;
      }
      existing.stem.positions = stemPositions;

      if (isLocked && existing.kind === "train") {
        setUndergroundXray(Boolean(existing.underground));
      }
      return;
    }

    const billboard = vehicleBillboards.add({
      id: pickId,
      position: bbPos,
      image: opts.iconUrl,
      width: opts.iconWidth,
      height: opts.iconHeight,
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      scaleByDistance: billboardScaleByDistance,
      translucencyByDistance: billboardTranslucencyByDistance,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: !isLocked,
    });
    const stem = vehicleStems.add({
      id: pickId,
      positions: stemPositions,
      width: 1.5,
      material: makeStemMaterial(opts.accentHex),
      show: !isLocked,
    });

    records.set(pickId, {
      pickId,
      kind: opts.kind,
      id: opts.id,
      title: opts.title,
      subtitle: opts.subtitle,
      estimated: opts.estimated,
      lat: opts.lat,
      lon: opts.lon,
      altM: opts.altM,
      groundH: opts.groundH,
      bearingDeg: opts.bearingDeg,
      pitchRad: opts.pitchRad,
      speedKmh: opts.speedKmh,
      verticalFpm: opts.verticalFpm,
      underground: opts.underground,
      gradeLabel: opts.gradeLabel,
      roadName: opts.roadName,
      lineCode: opts.lineCode,
      accentHex: opts.accentHex,
      frozen: opts.frozen,
      ageS: opts.ageS,
      gpsTrack: opts.gpsTrack,
      prevLat: opts.lat,
      prevLon: opts.lon,
      prevAltM: opts.altM,
      prevBearingDeg: opts.bearingDeg,
      updatedMs: nowMs,
      tickSpanMs: opts.tickSpanMs,
      iconHeight: opts.iconHeight,
      bbPos,
      billboard,
      stem,
    });
  };

  // Screen-space decollision + distance fade for 200+ vehicle billboards (off preRender hot-path!)
  const declutterScreenScratch = new Cesium.Cartesian2();
  const runVehicleDeclutter = () => {
    if (viewer.isDestroyed() || records.size === 0) return;
    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || viewer.container.clientWidth || 1440;
    const vh = canvas.clientHeight || viewer.container.clientHeight || 900;
    const camPosWC = viewer.camera.positionWC;
    const camDirWC = viewer.camera.directionWC;
    const camAltM = Math.max(80, viewer.camera.positionCartographic?.height ?? 2200);

    const candidates: VehicleScreenCandidate[] = [];
    for (const rec of records.values()) {
      if (rec.pickId === lockedPickId) {
        rec.billboard.show = false;
        rec.stem.show = false;
        continue;
      }
      if (!isPointInFrontOfCamera(camPosWC, camDirWC, rec.bbPos)) {
        rec.billboard.show = false;
        rec.stem.show = false;
        continue;
      }
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, rec.bbPos, declutterScreenScratch);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) {
        rec.billboard.show = false;
        rec.stem.show = false;
        continue;
      }
      const distM = Cesium.Cartesian3.distance(camPosWC, rec.bbPos);
      const tScale = clamp((distM - 400) / (20_000 - 400), 0, 1);
      const scaleFactor = 1.15 + (0.56 - 1.15) * tScale;
      candidates.push({
        pickId: rec.pickId,
        kind: rec.kind,
        screenX: win.x,
        screenY: win.y,
        distM,
        sizePx: rec.iconHeight * scaleFactor,
      });
    }

    const decisions = computeVehicleDeclutter(candidates, vw, vh, camAltM);
    for (const rec of records.values()) {
      if (rec.pickId === lockedPickId) continue;
      const d = decisions.get(rec.pickId);
      if (!d || !d.visible) {
        rec.billboard.show = false;
        rec.stem.show = false;
      } else {
        rec.billboard.show = true;
        rec.stem.show = true;
        rec.billboard.color = Cesium.Color.WHITE.withAlpha(d.alpha);
      }
    }
  };

  let vehicleDeclutterTimer = 0;
  const scheduleVehicleDeclutter = (delayMs: number) => {
    if (viewer.isDestroyed()) return;
    window.clearTimeout(vehicleDeclutterTimer);
    vehicleDeclutterTimer = window.setTimeout(() => {
      if (!viewer.isDestroyed()) runVehicleDeclutter();
    }, delayMs);
  };
  const stopVehCamChanged = viewer.camera.changed.addEventListener(() => scheduleVehicleDeclutter(220));
  const stopVehCamMoveEnd = viewer.camera.moveEnd.addEventListener(() => scheduleVehicleDeclutter(80));

  const pruneKindRecords = (kind: AssetKind, keepPickIds: Set<string>) => {
    for (const [pickId, rec] of records.entries()) {
      if (rec.kind !== kind || keepPickIds.has(pickId)) continue;
      if (lockedPickId === pickId) unlockAsset();
      vehicleBillboards.remove(rec.billboard);
      vehicleStems.remove(rec.stem);
      records.delete(pickId);
    }
  };

  // --- Feed 1: Harbour Ferries ([推算], from harbour_fairways.ts) ---
  const paintFerries = () => {
    if (viewer.isDestroyed()) return;
    const simNow = Date.now() + clockOffsetMin * 60_000;
    const ferries: EstimatedFerry[] = estimateHarbourFerries(simNow);
    const keep = new Set<string>();
    const spec = VEHICLE_GLB_SPECS.ferry;
    for (const f of ferries) {
      const pickId = formatVehiclePickId("ferry", f.id);
      keep.add(pickId);
      const seaH = 3.5;
      upsertVehicleRecord({
        kind: "ferry",
        id: f.id,
        title: `${f.operator.tc} · ${f.name.tc}`,
        subtitle: `${f.operator.tc} · ${f.name.tc} [推算]`,
        estimated: true,
        lat: f.lat,
        lon: f.lon,
        altM: seaH,
        groundH: seaH,
        bearingDeg: f.bearingDeg,
        pitchRad: 0,
        speedKmh: 22,
        accentHex: f.color,
        iconUrl: makeFerryMonitorIcon(f.operator.tc, f.color),
        iconWidth: VEHICLE_ICON_DISPLAY_SIZE.ferry.width,
        iconHeight: VEHICLE_ICON_DISPLAY_SIZE.ferry.height,
        stemBottomM: seaH,
        stemTopM: seaH + spec.stemHeightM,
        tickSpanMs: 2000,
      });
    }
    pruneKindRecords("ferry", keep);
    scheduleVehicleDeclutter(60);
  };
  paintFerries();
  const ferryTimer = window.setInterval(paintFerries, 2000);

  // --- Feed 2: Aircraft (ADS-B, Tier-1 measured GPS) ---
  const updateAircraft = (tracks: GpsTrack[]) => {
    if (viewer.isDestroyed()) return;
    const nowMs = Date.now();
    const keep = new Set<string>();
    const spec = VEHICLE_GLB_SPECS.aircraft;
    for (const tr of tracks) {
      const pos = deadReckonGps(tr, nowMs);
      if (!isInHkLiveBounds(pos.lat, pos.lon)) continue;
      const pickId = formatVehiclePickId("aircraft", tr.id);
      keep.add(pickId);
      const gH = sampleCachedGroundM(pos.lon, pos.lat);
      const altM = tr.onGround ? gH + 4 : Math.max(gH + 65, pos.altM);
      const pitchRad = !pos.frozen && tr.verticalFpm ? clamp(tr.verticalFpm / 14_000, -0.18, 0.18) : 0;
      const altBadge = formatAircraftAltBadge(tr.altFt, tr.onGround);
      upsertVehicleRecord({
        kind: "aircraft",
        id: tr.id,
        title: `✈ ${tr.id} · ${altBadge}`,
        subtitle: tr.onGround ? "香港國際機場地面" : `${altBadge} · ${Math.round(tr.speedKt * 1.852)} km/h`,
        estimated: false,
        lat: pos.lat,
        lon: pos.lon,
        altM,
        groundH: gH,
        bearingDeg: pos.bearingDeg,
        pitchRad,
        speedKmh: Math.round(tr.speedKt * 1.852),
        verticalFpm: tr.verticalFpm,
        accentHex: pos.frozen ? "#94a3b8" : "#38bdf8",
        iconUrl: makeAircraftMonitorIcon(tr.id, altBadge, pos.frozen),
        iconWidth: VEHICLE_ICON_DISPLAY_SIZE.aircraft.width,
        iconHeight: VEHICLE_ICON_DISPLAY_SIZE.aircraft.height,
        stemBottomM: Math.max(gH + 2, altM - spec.stemHeightM),
        stemTopM: altM,
        tickSpanMs: 1500,
        frozen: pos.frozen,
        ageS: pos.ageS,
        gpsTrack: tr,
      });
    }
    pruneKindRecords("aircraft", keep);
    scheduleVehicleDeclutter(60);
  };

  // --- Feed 3: MTR Trains ([推算], from MTR ETA schedules + curved OSM track + elevation classification) ---
  const updateTrains = (trains: Transit3dVehicle[]) => {
    if (viewer.isDestroyed()) return;
    const keep = new Set<string>();
    const spec = VEHICLE_GLB_SPECS.train;
    for (const tr of trains) {
      if (!isInHkLiveBounds(tr.lat, tr.lon)) continue;
      const pickId = formatVehiclePickId("train", tr.id);
      keep.add(pickId);
      const isUg = Boolean(tr.underground);
      const gH = sampleCachedGroundM(tr.lon, tr.lat);
      const rel = tr.altM ?? 3.5;
      const trainAltM = isUg ? gH - 16 : rel >= 30 ? Math.max(gH + 8, rel) : gH + rel;
      const lineCode = parseMtrLineCode(tr.title, tr.lineCode);
      const lineHex = isUg ? "#38bdf8" : mtrLineColor(lineCode);
      // Place overview billboard visibly above buildings/street so both surface and underground trains are clickable
      const stemBottomM = isUg ? gH + 2 : trainAltM + 2;
      const stemTopM = isUg ? gH + spec.stemHeightM + 14 : trainAltM + spec.stemHeightM;
      upsertVehicleRecord({
        kind: "train",
        id: tr.id,
        title: tr.title,
        subtitle: tr.subtitle,
        estimated: true,
        lat: tr.lat,
        lon: tr.lon,
        altM: trainAltM,
        groundH: gH,
        bearingDeg: tr.bearingDeg,
        pitchRad: 0,
        speedKmh: tr.speedKmh ?? 55,
        underground: isUg,
        gradeLabel: tr.gradeLabel,
        lineCode,
        accentHex: lineHex,
        iconUrl: makeMtrMonitorIcon(lineCode, isUg),
        iconWidth: VEHICLE_ICON_DISPLAY_SIZE.train.width,
        iconHeight: VEHICLE_ICON_DISPLAY_SIZE.train.height,
        stemBottomM,
        stemTopM,
        tickSpanMs: 1500,
      });
    }
    pruneKindRecords("train", keep);
    scheduleVehicleDeclutter(60);
  };

  // --- Feed 4: HK Buses ([推算], KMB/CTB/LWB ETA road-snapped positions) ---
  const updateBuses = (buses: Transit3dVehicle[]) => {
    if (viewer.isDestroyed()) return;
    const keep = new Set<string>();
    const spec = VEHICLE_GLB_SPECS.bus;
    const selected = selectDistributedVehicles(buses, 120);
    for (const b of selected) {
      if (!isInHkLiveBounds(b.lat, b.lon)) continue;
      const pickId = formatVehiclePickId("bus", b.id);
      keep.add(pickId);
      const gH = sampleCachedGroundM(b.lon, b.lat);
      const { operator, route } = parseBusTitle(b.title, b.operator, b.route);
      const opStyle = busOperatorStyle(operator);
      const busAltM = gH + 1.6;
      upsertVehicleRecord({
        kind: "bus",
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        estimated: true,
        lat: b.lat,
        lon: b.lon,
        altM: busAltM,
        groundH: gH,
        bearingDeg: b.bearingDeg,
        pitchRad: 0,
        speedKmh: b.speedKmh ?? 28,
        roadName: b.roadName,
        accentHex: opStyle.bg,
        iconUrl: makeBusMonitorIcon(operator, route),
        iconWidth: VEHICLE_ICON_DISPLAY_SIZE.bus.width,
        iconHeight: VEHICLE_ICON_DISPLAY_SIZE.bus.height,
        stemBottomM: busAltM,
        stemTopM: busAltM + spec.stemHeightM,
        tickSpanMs: 1500,
      });
    }
    pruneKindRecords("bus", keep);
    scheduleVehicleDeclutter(60);
  };

  const getAssetsByKind = (kind: AssetKind): TrackedAsset[] => {
    const out: TrackedAsset[] = [];
    for (const rec of records.values()) {
      if (rec.kind === kind) out.push(toTrackedAsset(rec));
    }
    return out;
  };

  // Refresh cached terrain heights once terrain tiles finish streaming (debounced, off hot-path)
  let tileClearTimer = 0;
  const stopTileProgress = viewer.scene.globe.tileLoadProgressEvent.addEventListener((remaining: number) => {
    if (remaining === 0 && !viewer.isDestroyed()) {
      window.clearTimeout(tileClearTimer);
      tileClearTimer = window.setTimeout(() => {
        groundHeightCache.clear();
        nightLightsCtrl.refreshHeightsFromDtm();
        trafficFlowCtrl.refreshHeightsFromDtm();
        trafficIntelHandle?.refreshHeightsFromDtm();
        mtrRailwayHandle?.refreshHeightsFromDtm();
        cctv3dHandle?.refreshHeightsFromDtm();
      }, 450);
    }
  });

  // Load ONLY LandsD Open3D HK F2 textured 3D mesh (native LOD handles both far & close views).
  const f2Url = await resolveF2TilesetUrl();
  if (f2Url) {
    try {
      const ts = await Cesium.Cesium3DTileset.fromUrl(f2Url, {
        maximumScreenSpaceError: 8,
        dynamicScreenSpaceError: false,
        skipLevelOfDetail: true,
        baseScreenSpaceError: 1024,
        skipScreenSpaceErrorFactor: 16,
        skipLevels: 1,
        loadSiblings: false,
        cullRequestsWhileMoving: true,
        cullRequestsWhileMovingMultiplier: 60.0,
        foveatedScreenSpaceError: true,
        cacheBytes: 512 * 1024 * 1024,
        maximumCacheOverflowBytes: 256 * 1024 * 1024,
      });
      if (!viewer.isDestroyed()) {
        f2Tileset = ts;
        viewer.scene.primitives.add(ts);
        applyF2VisualState();
        applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[hkcm] LandsD F2 textured 3D mesh failed:", msg);
      onNotice?.(`地政總署 F2 實景 3D 圖磚暫時未能載入：${msg}`);
    }
  } else {
    console.warn("[hkcm] Worker /config/3d wgs84.f2 unavailable; rendering terrain, imagery & ocean only.");
    onNotice?.("地政總署 F2 實景 3D 圖磚暫不可用（需連接 Worker /config/3d）");
  }

  // Click picking on 2D vehicle icons, the single active 3D GLB model, and 3D landmark leader pins:
  //   - Click a vehicle icon -> load GLB + hide icon + god's-eye chase
  //   - Click the active GLB again -> release
  //   - Click a 3D landmark pin/dot (DOM pills handle their own clicks directly) -> fly to viewpoint
  //   - Click empty scene while locked -> release
  const pickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  pickHandler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
    hideTooltip();
    const picked = viewer.scene.pick(click.position);
    const parsed = parseVehiclePickId(picked?.id);
    if (parsed) {
      lockAsset(parsed.kind, parsed.id);
      return;
    }
    if (activeGlbModel && picked?.primitive === activeGlbModel) {
      unlockAsset();
      return;
    }
    if (cctv3dHandle?.handlePick(picked?.id)) {
      return;
    }
    if (landmarksHandle?.handlePick(picked?.id)) {
      return;
    }
    if (trafficIntelHandle?.handlePick(picked?.id)) {
      return;
    }
    if (lockedPickId) {
      unlockAsset();
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Hover cursor & tooltip feedback for clickable vehicle billboards, 3D CCTV, and landmark pills (throttled ~80ms)
  let lastHoverMs = 0;
  pickHandler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
    const now = performance.now();
    if (now - lastHoverMs < 80) return;
    lastHoverMs = now;
    const picked = viewer.scene.pick(movement.endPosition);
    const vehParsed = parseVehiclePickId(picked?.id);
    if (vehParsed) {
      const rec = records.get(formatVehiclePickId(vehParsed.kind, vehParsed.id));
      if (rec) {
        showTooltip(movement.endPosition.x, movement.endPosition.y, rec.title, rec.subtitle, rec.accentHex);
      }
      viewer.scene.canvas.style.cursor = "pointer";
      return;
    }
    const cctvHover = cctv3dHandle?.getHoverInfo(picked?.id) ?? null;
    if (cctvHover) {
      showTooltip(movement.endPosition.x, movement.endPosition.y, cctvHover.title, cctvHover.subtitle, cctvHover.accentHex);
      viewer.scene.canvas.style.cursor = "pointer";
      return;
    }
    hideTooltip();
    const hitInteractive =
      (activeGlbModel !== null && picked?.primitive === activeGlbModel) ||
      Boolean(landmarksHandle?.isLandmarkPick(picked?.id)) ||
      Boolean(trafficIntelHandle?.isInteractivePick(picked?.id));
    viewer.scene.canvas.style.cursor = hitInteractive ? "pointer" : "";
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  // Esc key releases any active vehicle lock & restores icon + F2 opacity
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && lockedPickId) {
      e.preventDefault();
      unlockAsset();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  // Clamp camera position smoothly within Hong Kong territory before every rendered frame
  // (reusable scratch objects -> zero per-frame allocations, zero globe.getHeight()!).
  const clampDestScratch = new Cesium.Cartesian3();
  const enforceHkBounds = () => {
    const cam = viewer.camera;
    const carto = cam.positionCartographic;
    if (!carto) return;
    const latDeg = Cesium.Math.toDegrees(carto.latitude);
    const lonDeg = Cesium.Math.toDegrees(carto.longitude);
    const res = clampHkCameraPosition(latDeg, lonDeg, carto.height);
    if (!res.clamped) return;
    Cesium.Cartesian3.fromDegrees(res.lonDeg, res.latDeg, res.heightM, Cesium.Ellipsoid.WGS84, clampDestScratch);
    cam.setView({
      destination: clampDestScratch,
      orientation: {
        heading: cam.heading,
        pitch: cam.pitch,
        roll: cam.roll,
      },
    });
  };

  // Smooth God's-Eye single-vehicle chase + hard HK camera envelope enforcement (ZERO globe.getHeight()!)
  const stopPreRender = viewer.scene.preRender.addEventListener(() => {
    if (lockedPickId) {
      const rec = records.get(lockedPickId);
      if (rec) {
        const pose = evaluateLockedPose(rec, performance.now());
        Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, pose.altM, Cesium.Ellipsoid.WGS84, chaseModelPosScratch);

        if (activeGlbModel) {
          computeGlbModelMatrix(
            chaseModelPosScratch,
            pose.bearingDeg,
            pose.pitchRad,
            chaseHprScratch,
            chaseMatrixScratch,
          );
          Cesium.Matrix4.clone(chaseMatrixScratch, activeGlbModel.modelMatrix);
        }
        if (trackedLabel) {
          Cesium.Cartesian3.fromDegrees(
            pose.lon,
            pose.lat,
            pose.altM + (rec.kind === "aircraft" ? 28 : 16),
            Cesium.Ellipsoid.WGS84,
            chaseLabelPosScratch,
          );
          trackedLabel.position = chaseLabelPosScratch;
        }
        if (rec.kind === "train") {
          updateTrackedGuideLine(pose.lon, pose.lat, pose.altM, pose.bearingDeg, rec.accentHex, true);
        }

        const safeLat = clamp(pose.lat, HK_CORE_BOUNDS.minLat, HK_CORE_BOUNDS.maxLat);
        const safeLon = clamp(pose.lon, HK_CORE_BOUNDS.minLon, HK_CORE_BOUNDS.maxLon);
        Cesium.Cartesian3.fromDegrees(safeLon, safeLat, pose.altM, Cesium.Ellipsoid.WGS84, chaseTargetScratch);

        const chase = computeGodsEyeChaseParams(rec.kind, pose.bearingDeg, Boolean(rec.underground));
        chaseOffsetScratch.heading = Cesium.Math.toRadians(chase.headingDeg);
        chaseOffsetScratch.pitch = Cesium.Math.toRadians(chase.pitchDeg);
        chaseOffsetScratch.range = chase.rangeM;

        viewer.camera.lookAt(chaseTargetScratch, chaseOffsetScratch);
        // Immediately restore IDENTITY transform so enforceHkBounds() & world camera ops stay safe
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      }
    }
    // Keep F2 solar relief aligned with real astronomical sun in eye space (zero allocations)
    if (f2Tileset && f2Opacity >= 0.99) {
      Cesium.Matrix4.getMatrix3(viewer.camera.viewMatrix, f2ViewRotScratch);
      Cesium.Matrix3.multiplyByVector(f2ViewRotScratch, f2SunWorldScratch, f2SunDirEC);
      Cesium.Cartesian3.normalize(f2SunDirEC, f2SunDirEC);
      f2OpaqueShader.setUniform("u_sunDirEC", f2SunDirEC);
    }
    // Auto-disable Cesium bloom if sustained FPS falls below 45
    if (bloomGovernor.recordFrame(performance.now(), bloomStage.enabled)) {
      bloomStage.enabled = false;
    }
    enforceHkBounds();
  });

  const flyToPose = (pose: CameraPose, durationS = 1.1) => {
    if (lockedPickId) unlockAsset();
    const safePose = clampHkTargetPose(pose);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    const pitchRad = Cesium.Math.toRadians(Math.max(-88, Math.min(-18, -90 + safePose.pitch)));
    const headingRad = Cesium.Math.toRadians(safePose.bearing);
    const targetH = sampleCachedGroundM(safePose.lon, safePose.lat) + 25;
    const target = Cesium.Cartesian3.fromDegrees(safePose.lon, safePose.lat, targetH);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 10), {
      duration: durationS,
      offset: new Cesium.HeadingPitchRange(headingRad, pitchRad, safePose.altitudeM),
    });
  };

  // 3D-only DOM frosted-glass landmark labels with 3D leader pins, LOD, toolbar safe-zone & click-to-fly
  landmarksHandle = addHkLandmarks(viewer, (pose) => {
    flyToPose(pose, 1.25);
  });

  // 3D-only Traffic Intel: cross-harbour tunnel live journey-time badges + 8 border waiting-time 3D pillars
  trafficIntelHandle = createTrafficIntel3d(
    viewer,
    (pose) => {
      flyToPose(pose, 1.25);
    },
    {
      dtmCache: sharedDtmCache,
      verticalExaggeration: VERTICAL_EXAGGERATION,
      relativeHeightM: VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
      initialBorderVisible: true,
    },
  );

  // 3D-only MTR Railway Network (solid surface/elevated tracks + semi-transparent dashed tunnels, DTM cached)
  mtrRailwayHandle = createMtrRailway3d(viewer, {
    dtmCache: sharedDtmCache,
    verticalExaggeration: VERTICAL_EXAGGERATION,
    relativeHeightM: VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
    initialVisible: true,
  });

  // 3D-only Decluttered TD + HKO CCTV Billboards (click opens snapshot drawer + PiP pin)
  cctv3dHandle = createCctv3d(
    viewer,
    (cam) => {
      onSelectCamera?.(cam);
    },
    {
      dtmCache: sharedDtmCache,
      verticalExaggeration: VERTICAL_EXAGGERATION,
      relativeHeightM: VERTICAL_EXAGGERATION_RELATIVE_HEIGHT_M,
      initialVisible: true,
    },
  );

  const getPose = (): CameraPose => {
    const c = viewer.camera.positionCartographic;
    const lat = Cesium.Math.toDegrees(c.latitude);
    const lon = Cesium.Math.toDegrees(c.longitude);
    const altitudeM = Math.max(HK_3D_MIN_ZOOM_M, Math.round(c.height));
    const pitch = Math.max(0, Math.min(82, Math.round(90 + Cesium.Math.toDegrees(viewer.camera.pitch))));
    const bearing = Math.round(Cesium.Math.toDegrees(viewer.camera.heading));
    return { lat, lon, zoom: initialPose.zoom, pitch, bearing, altitudeM };
  };

  // Place camera immediately inside Hong Kong on first mount (avoids outer-space start frame)
  flyToPose(initialPose, 0);

  if (onCameraChange) {
    viewer.camera.changed.addEventListener(() => onCameraChange(getPose()));
    viewer.camera.moveEnd.addEventListener(() => onCameraChange(getPose()));
  }

  const setClockOffsetMinutes = (offsetMin: number) => {
    clockOffsetMin = offsetMin;
    syncClock();
    paintFerries();
  };

  const countByKind = () => {
    let aircraft = 0;
    let ferry = 0;
    let train = 0;
    let bus = 0;
    for (const r of records.values()) {
      if (r.kind === "aircraft") aircraft++;
      else if (r.kind === "ferry") ferry++;
      else if (r.kind === "train") train++;
      else bus++;
    }
    return { aircraft, ferry, train, bus, total: records.size };
  };

  const handle: CesiumTwinHandle = {
    flyToPose,
    getPose,
    setClockOffsetMinutes,
    setAtmosphere: (atmo) => {
      latestAtmosphere = atmo;
      rainCtrl.setAtmosphere(atmo);
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
    },
    setLiveTrafficRoads,
    setRoadSpeedVisible,
    isRoadSpeedVisible: () => roadSpeedVisible,
    setTunnelJourneyTimes: (readings) => {
      trafficIntelHandle?.setTunnelReadings(readings);
    },
    setBorderControlPoints: (points) => {
      trafficIntelHandle?.setControlPoints(points);
    },
    setBorderQueueData: (payload) => {
      trafficIntelHandle?.setBorderQueuePayload(payload);
    },
    setBorderQueueVisible: (on) => {
      trafficIntelHandle?.setBorderVisible(on);
    },
    isBorderQueueVisible: () => trafficIntelHandle?.isBorderVisible() ?? true,
    setMtrRailwayVisible: (on) => {
      mtrRailwayHandle?.setVisible(on);
    },
    isMtrRailwayVisible: () => mtrRailwayHandle?.isVisible() ?? true,
    setCameras: (cams) => {
      cctv3dHandle?.setCameras(cams);
    },
    setCctvVisible: (on) => {
      cctv3dHandle?.setVisible(on);
    },
    isCctvVisible: () => cctv3dHandle?.isVisible() ?? true,
    setRainOverride: (mode) => {
      rainCtrl.setOverride(mode);
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
    },
    isRainActive: () => rainCtrl.isActive(),
    getRainState: () => rainCtrl.getState(),
    updateAircraft,
    updateTrains,
    updateBuses,
    getAssetsByKind,
    lockAsset,
    unlockAsset,
    getLockedAsset: () => {
      if (!lockedPickId) return null;
      const r = records.get(lockedPickId);
      return r ? toTrackedAsset(r) : null;
    },
    dispose() {
      document.removeEventListener("keydown", onKeyDown);
      pickHandler.destroy();
      stopPreRender();
      stopTileProgress();
      stopVehCamChanged();
      stopVehCamMoveEnd();
      window.clearTimeout(tileClearTimer);
      window.clearTimeout(vehicleDeclutterTimer);
      window.clearInterval(clockSyncTimer);
      window.clearInterval(ferryTimer);
      tooltipEl.remove();
      removeActiveGlb();
      trafficFlowCtrl.dispose();
      nightLightsCtrl.dispose();
      mtrRailwayHandle?.dispose();
      cctv3dHandle?.dispose();
      trafficIntelHandle?.dispose();
      landmarksHandle?.dispose();
      rainCtrl.dispose();
      waterHandle?.dispose();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };

  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    hasF2TexturedMesh: () => Boolean(f2Tileset),
    f2Url: () => f2Url,
    f2Opacity: () => f2Opacity,
    undergroundXray: () => undergroundXrayActive,
    hasTerrain: () => !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider),
    hasWater: () => Boolean(waterHandle),
    waterQualityMode: () => waterHandle?.getQualityMode() ?? null,
    setWaterQualityOverride: (mode: WaterQualityOverride) => waterHandle?.setQualityOverride(mode),
    waterFpsEstimate: () => waterHandle?.getFpsEstimate() ?? null,
    waterRainIntensity: () => waterHandle?.getRainIntensity() ?? 0,
    landmarkCount: () => landmarksHandle?.count() ?? 0,
    visibleLandmarkIds: () => landmarksHandle?.getVisibleIds() ?? [],
    clickLandmark: (id: string) => Boolean(landmarksHandle?.clickById(id)),
    projectLandmarkToScreen: (id: string) => landmarksHandle?.projectToScreen(id) ?? null,
    atmosphereSummary: () => ({ ...lastAtmoSummary }),
    sunElevationDeg: () => waterHandle?.getSunElevationDeg() ?? null,
    globeLighting: () => viewer.scene.globe.enableLighting,
    sunShown: () => Boolean(viewer.scene.sun?.show),
    verticalExaggeration: () => viewer.scene.verticalExaggeration,
    verticalExaggerationRelativeHeight: () => viewer.scene.verticalExaggerationRelativeHeight,
    hasTerrainVertexNormals: () => Boolean(viewer.terrainProvider.hasVertexNormals),
    dtmCachedTiles: () => sharedDtmCache.size,
    bloomEnabled: () => Boolean(bloomStage.enabled),
    bloomAutoDisabled: () => bloomGovernor.autoDisabled,
    bloomGovernorFps: () => bloomGovernor.lastFps,
    setBloomOverride: (mode: BloomOverride) => {
      bloomGovernor.setOverride(mode);
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
    },
    nightWindowIntensity: () => lastLightingSummary.nightWindowIntensity,
    streetLightCount: () => nightLightsCtrl.getPointCount(),
    streetLightsVisible: () => nightLightsCtrl.isVisible(),
    trafficFlowStats: () => trafficFlowCtrl.getStats(),
    cameraBounds: () => ({ ...HK_3D_CAMERA_BOUNDS, minZoomM: HK_3D_MIN_ZOOM_M, maxZoomM: HK_3D_MAX_ZOOM_M }),
    maximumZoomDistance: () => viewer.scene.screenSpaceCameraController.maximumZoomDistance,
    getPose,
    dataSourceCount: () => viewer.dataSources.length,
    primitiveCount: () => viewer.scene.primitives.length,
    imageryLayerCount: () => viewer.imageryLayers.length,
    clockIso: () => Cesium.JulianDate.toIso8601(viewer.clock.currentTime),
    setClockOffsetMinutes,
    flyToPose,
    // Live 3D streams inspection & QA hooks
    vehicleCounts: countByKind,
    billboardCount: () => vehicleBillboards.length,
    visibleBillboardCount: () => {
      let n = 0;
      for (let i = 0; i < vehicleBillboards.length; i++) {
        if (vehicleBillboards.get(i).show) n++;
      }
      return n;
    },
    activeGlbModel: () => activeGlbUri,
    lockedAsset: () => handle.getLockedAsset(),
    getAssetsByKind,
    lockAsset,
    unlockAsset,
    roadSpeedVisible: () => roadSpeedVisible,
    roadSpeedCount: () => trafficFlowCtrl.getStats().activeSegments,
    setRoadSpeedVisible,
    tunnelBadgeStates: (): TunnelBadgeSnapshot[] => trafficIntelHandle?.getTunnelSnapshots() ?? [],
    clickTunnelBadge: (destId: TunnelDestId) => Boolean(trafficIntelHandle?.clickTunnel(destId)),
    borderQueueVisible: () => trafficIntelHandle?.isBorderVisible() ?? false,
    setBorderQueueVisible: (on: boolean) => trafficIntelHandle?.setBorderVisible(on),
    borderPillarStates: (): BorderPillarSnapshot[] => trafficIntelHandle?.getBorderSnapshots() ?? [],
    clickBorderPillar: (code: BorderImmdCode) => Boolean(trafficIntelHandle?.clickBorder(code)),
    mtrRailwayVisible: () => mtrRailwayHandle?.isVisible() ?? false,
    setMtrRailwayVisible: (on: boolean) => mtrRailwayHandle?.setVisible(on),
    mtrRailwayStats: (): MtrRailway3dStats | null => mtrRailwayHandle?.getStats() ?? null,
    cctv3dVisible: () => cctv3dHandle?.isVisible() ?? false,
    setCctvVisible: (on: boolean) => cctv3dHandle?.setVisible(on),
    cctv3dStats: (): Cctv3dStats | null => cctv3dHandle?.getStats() ?? null,
    visibleCctvIds: () => cctv3dHandle?.getVisibleCameraIds() ?? [],
    clickCctv: (id: string) => Boolean(cctv3dHandle?.clickCameraById(id)),
    vehicleDeclutterStats: () => {
      const counts = { total: records.size, visible: 0, byKindTotal: countByKind(), byKindVisible: { aircraft: 0, ferry: 0, train: 0, bus: 0 } };
      for (const r of records.values()) {
        if (r.billboard.show) {
          counts.visible++;
          counts.byKindVisible[r.kind]++;
        }
      }
      return counts;
    },
    isRainActive: () => rainCtrl.isActive(),
    getRainState: () => rainCtrl.getState(),
    setRainOverride: (mode: boolean | number | null) => {
      rainCtrl.setOverride(mode);
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
    },
    projectAssetToScreen: (kind: AssetKind, id: string): { x: number; y: number } | null => {
      const rec = records.get(formatVehiclePickId(kind, id));
      if (!rec) return null;
      const worldPos = rec.billboard.show
        ? rec.billboard.position
        : Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, rec.altM);
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, worldPos);
      if (!win) return null;
      return { x: Math.round(win.x), y: Math.round(win.y) };
    },
    glRenderer: () => glRenderer,
  };

  terrainProvider.errorEvent?.addEventListener((e: unknown) => {
    console.warn("[hkcm] terrainProvider errorEvent:", e);
  });

  return handle;
}

// cesiumTwin.ts — Lazy-loaded Photorealistic CesiumJS 3D Base Engine (LandsD Open3D HK).
//
// Deliberately base-only for high photorealism and smooth >=30 FPS performance:
//   - Esri WorldElevation3D / Terrain3D 65x65 DTM terrain
//   - Esri World Imagery satellite drape
//   - LandsD Open3D HK 3D Tiles via Worker /config/3d (wgs84.f1 overview + wgs84.f2 textured mesh)
//   - Photorealistic Hong Kong Ocean Water synced to real astronomical Sun/Moon & sky reflections
//   - Real-time Hong Kong astronomical clock (with 4D timeline offset) & Cesium SunLight + globe lighting
//   - Zero live stream layers or per-frame globe.getHeight() hot-path calls

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker } from "../config.ts";
import {
  resolve3dLodTier,
  type CameraPose,
  type MeshMode,
} from "../core/twinStore.ts";
import { addHkWater, type HkWaterHandle } from "./hkWater.ts";
import { createHkTerrainProvider, WORLD_TERRAIN_URL } from "./hkTerrain.ts";
import { computeSceneSolarLighting, computeSolarAngles } from "./hkSun.ts";

export interface CesiumTwinHandle {
  flyToPose(pose: CameraPose, durationS?: number): void;
  getPose(): CameraPose;
  setMeshMode(mode: MeshMode): Promise<void>;
  getActiveLodTier(): "f1" | "f2";
  setClockOffsetMinutes(offsetMin: number): void;
  setOrbit(on: boolean): void;
  isOrbiting(): boolean;
  dispose(): void;
}

const DEFAULT_BUILDING_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json";
const DEFAULT_INFRA_URL = "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/infrastructure/tileset.json";
// Hong Kong EGM96 geoid undulation is ~-2.5 m: LandsD 3D tilesets use WGS84 ellipsoidal
// heights while Terrain3D provides orthometric (MSL) heights, so shift tilesets by +2.5 m
// along the local vertical to seat building bases flush on the DTM terrain.
const HK_GEOID_OFFSET_M = 2.5;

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

interface Resolved3dUrls {
  building: string;
  infrastructure: string;
  /** LandsD F1 non-textured 3D Visualisation Map tileset (exposed by Worker /config/3d). */
  f1?: string;
  /** LandsD F2 photorealistic textured 3D Mesh tileset (exposed by Worker /config/3d). */
  f2?: string;
}

async function resolve3dsdUrls(): Promise<Resolved3dUrls> {
  if (!hasWorker()) return { building: DEFAULT_BUILDING_URL, infrastructure: DEFAULT_INFRA_URL };
  try {
    const res = await fetch(`${WORKER_BASE}/config/3d`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return { building: DEFAULT_BUILDING_URL, infrastructure: DEFAULT_INFRA_URL };
    const cfg = (await res.json()) as { wgs84?: Record<string, string | undefined> };
    return {
      building: cfg.wgs84?.["building"] ?? DEFAULT_BUILDING_URL,
      infrastructure: cfg.wgs84?.["infrastructure"] ?? DEFAULT_INFRA_URL,
      f1: cfg.wgs84?.["f1"],
      f2: cfg.wgs84?.["f2"],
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
  onLodChange?: (tier: "f1" | "f2") => void,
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

  // Photorealistic astronomical sun, moon, sky atmosphere & real globe lighting
  viewer.scene.highDynamicRange = false;
  viewer.scene.postProcessStages.fxaa.enabled = !isSoftwareGl;
  viewer.scene.postProcessStages.bloom.enabled = false;
  viewer.scene.fog.enabled = true;
  viewer.scene.fog.density = 0.00009;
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
  // After sunset the real sun is below the horizon, which leaves the whole globe black.
  // A dim top-down skyglow/moonlight keeps the night city readable while the sun still
  // drives the lit daytime scene exactly.
  const nightLight = new Cesium.DirectionalLight({
    // Local-down at Victoria Harbour (ECEF), tilted slightly off vertical so slopes read.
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
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.scene.globe.preloadAncestors = false;
  viewer.scene.globe.maximumScreenSpaceError = 2.0;
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#0b2942");
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#040b16");

  baseImageryLayer.brightness = 1.03;
  baseImageryLayer.contrast = 1.05;
  baseImageryLayer.saturation = 1.06;

  viewer.scene.screenSpaceCameraController.maximumZoomDistance = 5_000_000;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = 45;

  // One-shot terrain height lookup used ONLY when initiating flyToPose (never in per-frame loops)
  const flyTargetCartoScratch = new Cesium.Cartographic();
  const sampleFlyTargetGroundM = (lon: number, lat: number): number => {
    flyTargetCartoScratch.longitude = Cesium.Math.toRadians(lon);
    flyTargetCartoScratch.latitude = Cesium.Math.toRadians(lat);
    const h = viewer.scene.globe.getHeight(flyTargetCartoScratch);
    return Number.isFinite(h) ? Math.max(0, h!) : 0;
  };

  let clockOffsetMin = 0;
  let waterHandle: HkWaterHandle | null = null;
  let currentMesh: MeshMode = initialMesh;
  let activeLodTier: "f1" | "f2" = resolve3dLodTier(initialMesh, initialPose.altitudeM, "f1");
  let orbitEnabled = false;

  // Subtle atmospheric colour grading for unlit LandsD F2 photogrammetry mesh so
  // midday remains pure untouched photogrammetry while sunset warms and night dims coherently.
  const f2TintVec = new Cesium.Cartesian3(1.0, 1.0, 1.0);
  const f2AtmosphereShader = new Cesium.CustomShader({
    mode: Cesium.CustomShaderMode.MODIFY_MATERIAL,
    uniforms: {
      u_tint: {
        type: Cesium.UniformType.VEC3,
        value: f2TintVec,
      },
    },
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        material.diffuse *= u_tint;
      }
    `,
  });

  let buildingTileset: Cesium.Cesium3DTileset | null = null;
  let infraTileset: Cesium.Cesium3DTileset | null = null;
  let f2Tileset: Cesium.Cesium3DTileset | null = null;
  let f2Loading = false;
  let f2Unavailable = false;

  const applySolarSceneTuning = (simDate: Date) => {
    const sunElDeg = waterHandle ? waterHandle.getSunElevationDeg() : computeSolarAngles(simDate).elevationDeg;
    const lighting = computeSceneSolarLighting(sunElDeg);
    sunLight.color.red = lighting.sunLightColor.r;
    sunLight.color.green = lighting.sunLightColor.g;
    sunLight.color.blue = lighting.sunLightColor.b;
    sunLight.intensity = lighting.sunLightIntensity;

    // Sun below the horizon -> keep real darkness but light the scene with a soft skylight floor
    nightLight.intensity = lighting.nightLightIntensity;
    viewer.scene.light = lighting.sunLightIntensity > 0.02 ? sunLight : nightLight;

    const ibl = lighting.f1IblFactor;
    if (buildingTileset?.imageBasedLighting) {
      buildingTileset.imageBasedLighting.imageBasedLightingFactor.x = ibl;
      buildingTileset.imageBasedLighting.imageBasedLightingFactor.y = ibl;
    }
    if (infraTileset?.imageBasedLighting) {
      infraTileset.imageBasedLighting.imageBasedLightingFactor.x = ibl;
      infraTileset.imageBasedLighting.imageBasedLightingFactor.y = ibl;
    }

    f2TintVec.x = lighting.f2Tint.r;
    f2TintVec.y = lighting.f2Tint.g;
    f2TintVec.z = lighting.f2Tint.b;
    f2AtmosphereShader.setUniform("u_tint", f2TintVec);
  };

  const syncClock = () => {
    const simDate = new Date(Date.now() + clockOffsetMin * 60_000);
    const jd = Cesium.JulianDate.fromDate(simDate);
    viewer.clock.currentTime = jd;
    waterHandle?.syncSun(jd);
    applySolarSceneTuning(simDate);
  };
  syncClock();
  viewer.clock.shouldAnimate = false;

  // Keep live astronomical sun & ocean reflections tracking real-time HKT when offset === 0
  const clockSyncTimer = window.setInterval(() => {
    if (!viewer.isDestroyed() && clockOffsetMin === 0) {
      syncClock();
    }
  }, 15_000);

  // Photorealistic Hong Kong ocean water synchronized to the real astronomical sun/moon
  void addHkWater(viewer).then((wh) => {
    if (!wh || viewer.isDestroyed()) {
      wh?.dispose();
      return;
    }
    waterHandle = wh;
    waterHandle.syncSun(viewer.clock.currentTime);
    applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
  });

  // Photorealistic PBR architectural shader for LandsD F1 non-textured overview massing:
  // lit directly by Cesium's real astronomical SunLight with natural limestone/glass facades,
  // subtle ground-contact AO, and realistic warm city window ambiance after sunset.
  const f1PhotorealShader = new Cesium.CustomShader({
    lightingModel: Cesium.LightingModel.PBR,
    translucencyMode: Cesium.CustomShaderTranslucencyMode.OPAQUE,
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec3 p = fsInput.attributes.positionWC;
        vec3 upWC = normalize(p);
        vec3 r = vec3(6378137.0, 6378137.0, 6356752.314245);
        float altM = max(0.0, (length(p / r) - 1.0) * 6371000.0);
        float h = clamp(altM / 240.0, 0.0, 1.0);

        vec3 nEC = normalize(fsInput.attributes.normalEC);
        vec3 upEC = normalize(czm_viewRotation * upWC);
        float roofMask = smoothstep(0.72, 0.94, abs(dot(nEC, upEC)));
        float facadeMask = 1.0 - roofMask;

        // Subtle urban facade & roof material variation
        float floorBand = smoothstep(0.55, 0.92, sin(altM * 1.45) * 0.5 + 0.5) * facadeMask;
        float ao = mix(0.74, 1.0, smoothstep(0.0, 45.0, altM));

        vec3 concrete = mix(vec3(0.72, 0.74, 0.76), vec3(0.84, 0.86, 0.88), h);
        vec3 glassTint = vec3(0.56, 0.66, 0.76);
        vec3 facade = mix(concrete, glassTint, floorBand * 0.36);
        vec3 roof = vec3(0.64, 0.66, 0.68);

        // Real astronomical sun elevation dims night albedo slightly and lights warm windows
        float sunSinEl = dot(normalize(czm_sunDirectionWC), upWC);
        float nightFactor = 1.0 - smoothstep(-0.08, 0.06, sunSinEl);

        vec3 dayAlbedo = mix(facade, roof, roofMask) * ao;
        vec3 nightAlbedo = dayAlbedo * vec3(0.28, 0.34, 0.46);
        material.diffuse = mix(dayAlbedo, nightAlbedo, nightFactor);
        material.roughness = mix(0.60 - floorBand * 0.24, 0.84, roofMask);

        float winGlow = floorBand * (0.20 + 0.80 * h) * facadeMask;
        vec3 warmCity = vec3(0.98, 0.76, 0.44) * (winGlow * 0.55) + vec3(0.025, 0.04, 0.075);
        material.emissive = warmCity * nightFactor;
      }
    `,
  });

  const urls = await resolve3dsdUrls();
  f2Unavailable = !urls.f2;

  const ensureF2Tileset = async () => {
    if (f2Tileset || f2Loading || f2Unavailable || !urls.f2) return;
    f2Loading = true;
    try {
      const ts = await Cesium.Cesium3DTileset.fromUrl(urls.f2, {
        maximumScreenSpaceError: 10,
        dynamicScreenSpaceError: true,
        dynamicScreenSpaceErrorDensity: 0.00278,
        dynamicScreenSpaceErrorFactor: 4.0,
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
      if (viewer.isDestroyed()) return;
      f2Tileset = ts;
      ts.customShader = f2AtmosphereShader;
      shiftTilesetHeight(ts, HK_GEOID_OFFSET_M);
      viewer.scene.primitives.add(ts);
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
      applyLodTier(activeLodTier);
    } catch (err) {
      f2Unavailable = true;
      console.warn("[hkcm] LandsD F2 textured mesh unavailable, keeping F1 detail:", err);
    } finally {
      f2Loading = false;
    }
  };

  const applyLodTier = (tier: "f1" | "f2") => {
    const changed = tier !== activeLodTier;
    activeLodTier = tier;

    if (tier === "f2") {
      if (urls.f2 && !f2Tileset && !f2Unavailable) {
        void ensureF2Tileset();
      }
      if (f2Tileset) {
        f2Tileset.show = true;
        if (buildingTileset) buildingTileset.show = false;
        if (infraTileset) infraTileset.show = false;
      } else {
        // Fallback when Worker F2 is unavailable or still loading: high-precision F1 massing
        if (buildingTileset) {
          buildingTileset.show = true;
          buildingTileset.maximumScreenSpaceError = 8;
          buildingTileset.customShader = f1PhotorealShader;
          buildingTileset.style = undefined;
        }
        if (infraTileset) {
          infraTileset.show = true;
          infraTileset.maximumScreenSpaceError = 8;
          infraTileset.customShader = f1PhotorealShader;
          infraTileset.style = undefined;
        }
      }
    } else {
      if (f2Tileset) f2Tileset.show = false;
      if (buildingTileset) {
        buildingTileset.show = true;
        buildingTileset.maximumScreenSpaceError = 18;
        buildingTileset.customShader = f1PhotorealShader;
        buildingTileset.style = undefined;
      }
      if (infraTileset) {
        infraTileset.show = true;
        infraTileset.maximumScreenSpaceError = 18;
        infraTileset.customShader = f1PhotorealShader;
        infraTileset.style = undefined;
      }
    }
    if (changed) onLodChange?.(tier);
  };

  const applyVisualStyle = (mode: MeshMode) => {
    currentMesh = mode;
    const altM = Math.max(120, Math.round(viewer.camera.positionCartographic?.height || initialPose.altitudeM));
    const nextTier = resolve3dLodTier(mode, altM, activeLodTier);
    applyLodTier(nextTier);
  };

  try {
    const f1PrimaryUrl = urls.f1 ?? urls.building;
    const f1Opts = {
      maximumScreenSpaceError: 18,
      dynamicScreenSpaceError: true,
      dynamicScreenSpaceErrorDensity: 0.00278,
      dynamicScreenSpaceErrorFactor: 4.0,
      skipLevelOfDetail: true,
      baseScreenSpaceError: 1024,
      skipScreenSpaceErrorFactor: 16,
      skipLevels: 1,
      loadSiblings: false,
      cullRequestsWhileMoving: true,
      cullRequestsWhileMovingMultiplier: 60.0,
      foveatedScreenSpaceError: true,
      cacheBytes: 256 * 1024 * 1024,
      maximumCacheOverflowBytes: 256 * 1024 * 1024,
    };
    const [bldg, infra] = await Promise.all([
      Cesium.Cesium3DTileset.fromUrl(f1PrimaryUrl, f1Opts),
      urls.f1
        ? Promise.resolve(null)
        : Cesium.Cesium3DTileset.fromUrl(urls.infrastructure, f1Opts).catch(() => null),
    ]);
    if (!viewer.isDestroyed()) {
      buildingTileset = bldg;
      shiftTilesetHeight(bldg, HK_GEOID_OFFSET_M);
      viewer.scene.primitives.add(bldg);
      if (infra) {
        infraTileset = infra;
        shiftTilesetHeight(infra, HK_GEOID_OFFSET_M);
        viewer.scene.primitives.add(infra);
      }
      applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
      applyVisualStyle(initialMesh);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[hkcm] LandsD 3D tileset failed:", msg);
    onNotice?.(`地政總署 3D 建築圖磚暫時未能載入：${msg}`);
  }

  // Lightweight optional auto-orbit (zero terrain/entity queries per frame)
  const stopOrbitListener = viewer.scene.preRender.addEventListener(() => {
    if (orbitEnabled) {
      viewer.camera.rotateRight(0.0018);
    }
  });

  const flyToPose = (pose: CameraPose, durationS = 1.1) => {
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    const pitchRad = Cesium.Math.toRadians(Math.max(-88, Math.min(-18, -90 + pose.pitch)));
    const headingRad = Cesium.Math.toRadians(pose.bearing);
    const rangeM = Math.max(120, Math.min(2_500_000, pose.altitudeM));
    const targetH = sampleFlyTargetGroundM(pose.lon, pose.lat) + 25;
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
    const altitudeM = Math.max(80, Math.round(c.height));
    const pitch = Math.max(0, Math.min(82, Math.round(90 + Cesium.Math.toDegrees(viewer.camera.pitch))));
    const bearing = Math.round(Cesium.Math.toDegrees(viewer.camera.heading));
    return { lat, lon, zoom: initialPose.zoom, pitch, bearing, altitudeM };
  };

  flyToPose(initialPose, 0.15);

  const syncAutoLodFromCamera = () => {
    if (currentMesh !== "auto") return;
    const altM = Math.max(80, Math.round(viewer.camera.positionCartographic?.height || initialPose.altitudeM));
    const nextTier = resolve3dLodTier(currentMesh, altM, activeLodTier);
    if (nextTier !== activeLodTier) applyLodTier(nextTier);
  };

  if (onCameraChange) {
    viewer.camera.changed.addEventListener(() => onCameraChange(getPose()));
    viewer.camera.moveEnd.addEventListener(() => {
      onCameraChange(getPose());
      syncAutoLodFromCamera();
    });
  } else {
    viewer.camera.moveEnd.addEventListener(syncAutoLodFromCamera);
  }

  const setClockOffsetMinutes = (offsetMin: number) => {
    clockOffsetMin = offsetMin;
    syncClock();
  };

  const handle: CesiumTwinHandle = {
    flyToPose,
    getPose,
    setMeshMode: async (mode) => applyVisualStyle(mode),
    getActiveLodTier: () => activeLodTier,
    setClockOffsetMinutes,
    setOrbit: (on) => {
      orbitEnabled = on;
    },
    isOrbiting: () => orbitEnabled,
    dispose() {
      stopOrbitListener();
      window.clearInterval(clockSyncTimer);
      waterHandle?.dispose();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };

  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    mesh: () => currentMesh,
    activeLodTier: () => activeLodTier,
    hasF1Tileset: () => Boolean(buildingTileset),
    hasF2TexturedMesh: () => Boolean(f2Tileset),
    f1Url: () => urls.f1 ?? urls.building,
    f2Url: () => urls.f2 ?? null,
    hasTerrain: () => !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider),
    hasWater: () => Boolean(waterHandle),
    sunElevationDeg: () => waterHandle?.getSunElevationDeg() ?? null,
    globeLighting: () => viewer.scene.globe.enableLighting,
    sunShown: () => Boolean(viewer.scene.sun?.show),
    dataSourceCount: () => viewer.dataSources.length,
    primitiveCount: () => viewer.scene.primitives.length,
    imageryLayerCount: () => viewer.imageryLayers.length,
    clockIso: () => Cesium.JulianDate.toIso8601(viewer.clock.currentTime),
    setClockOffsetMinutes,
    flyToPose,
    setMeshMode: (mode: MeshMode) => applyVisualStyle(mode),
  };

  terrainProvider.errorEvent?.addEventListener((e: unknown) => {
    console.warn("[hkcm] terrainProvider errorEvent:", e);
  });

  return handle;
}

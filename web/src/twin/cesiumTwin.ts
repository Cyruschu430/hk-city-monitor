// cesiumTwin.ts — Lazy-loaded Photorealistic CesiumJS 3D Base Engine (LandsD Open3D HK F2).
//
// Deliberately base-only for high photorealism and smooth >=50 FPS performance:
//   - Esri WorldElevation3D / Terrain3D 65x65 DTM terrain
//   - Esri World Imagery satellite drape
//   - LandsD Open3D HK F2 photorealistic textured 3D Mesh via Worker /config/3d (wgs84.f2 only; native LOD)
//   - Hong Kong territory camera bounds (pan & zoom constrained inside HK)
//   - Photorealistic dynamic-wave Hong Kong Ocean Water synced to real astronomical Sun/Moon & sky reflections
//   - Real-time Hong Kong astronomical clock (with 4D timeline offset) & Cesium SunLight + globe lighting
//   - Zero live stream layers or per-frame globe.getHeight() hot-path calls

import "cesium/Build/Cesium/Widgets/widgets.css";
import * as Cesium from "cesium";
import { WORKER_BASE, hasWorker } from "../config.ts";
import type { CameraPose } from "../core/twinStore.ts";
import { addHkWater, type HkWaterHandle } from "./hkWater.ts";
import { createHkTerrainProvider, WORLD_TERRAIN_URL } from "./hkTerrain.ts";
import { computeSceneSolarLighting, computeSolarAngles } from "./hkSun.ts";
import {
  HK_3D_CAMERA_BOUNDS,
  HK_3D_MAX_ZOOM_M,
  HK_3D_MIN_ZOOM_M,
  clampHkCameraPosition,
  clampHkTargetPose,
} from "./hkBounds.ts";

export interface CesiumTwinHandle {
  flyToPose(pose: CameraPose, durationS?: number): void;
  getPose(): CameraPose;
  setClockOffsetMinutes(offsetMin: number): void;
  setOrbit(on: boolean): void;
  isOrbiting(): boolean;
  dispose(): void;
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

export async function mountCesiumTwin(
  container: HTMLElement,
  initialPose: CameraPose,
  onCameraChange?: (pose: CameraPose) => void,
  onNotice?: (message: string) => void,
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

  // Constrain zoom strictly within Hong Kong scale (prevents zooming out to wider South China)
  viewer.scene.screenSpaceCameraController.maximumZoomDistance = HK_3D_MAX_ZOOM_M;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = HK_3D_MIN_ZOOM_M;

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

  let f2Tileset: Cesium.Cesium3DTileset | null = null;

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

  // Photorealistic dynamic-wave Hong Kong ocean water synchronized to the real astronomical sun/moon
  void addHkWater(viewer).then((wh) => {
    if (!wh || viewer.isDestroyed()) {
      wh?.dispose();
      return;
    }
    waterHandle = wh;
    waterHandle.syncSun(viewer.clock.currentTime);
    applySolarSceneTuning(new Date(Date.now() + clockOffsetMin * 60_000));
  });

  // Load ONLY LandsD Open3D HK F2 textured 3D mesh (native LOD handles both far & close views).
  // LandsD F2 mesh elevations already align with Esri Terrain3D at 0 m offset (no geoid shift).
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
        ts.customShader = f2AtmosphereShader;
        viewer.scene.primitives.add(ts);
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

  // Clamp camera position smoothly within Hong Kong territory before every rendered frame
  // (reusable scratch objects -> zero per-frame allocations).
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

  // Lightweight optional auto-orbit + hard HK camera envelope enforcement
  const stopPreRender = viewer.scene.preRender.addEventListener(() => {
    if (orbitEnabled) {
      viewer.camera.rotateRight(0.0018);
    }
    enforceHkBounds();
  });

  const flyToPose = (pose: CameraPose, durationS = 1.1) => {
    const safePose = clampHkTargetPose(pose);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    const pitchRad = Cesium.Math.toRadians(Math.max(-88, Math.min(-18, -90 + safePose.pitch)));
    const headingRad = Cesium.Math.toRadians(safePose.bearing);
    const targetH = sampleFlyTargetGroundM(safePose.lon, safePose.lat) + 25;
    const target = Cesium.Cartesian3.fromDegrees(safePose.lon, safePose.lat, targetH);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 10), {
      duration: durationS,
      offset: new Cesium.HeadingPitchRange(headingRad, pitchRad, safePose.altitudeM),
    });
  };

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
  };

  const handle: CesiumTwinHandle = {
    flyToPose,
    getPose,
    setClockOffsetMinutes,
    setOrbit: (on) => {
      orbitEnabled = on;
    },
    isOrbiting: () => orbitEnabled,
    dispose() {
      stopPreRender();
      window.clearInterval(clockSyncTimer);
      waterHandle?.dispose();
      if (!viewer.isDestroyed()) viewer.destroy();
    },
  };

  (window as unknown as Record<string, unknown>)["__cesiumTwin"] = {
    hasF2TexturedMesh: () => Boolean(f2Tileset),
    f2Url: () => f2Url,
    hasTerrain: () => !(viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider),
    hasWater: () => Boolean(waterHandle),
    sunElevationDeg: () => waterHandle?.getSunElevationDeg() ?? null,
    globeLighting: () => viewer.scene.globe.enableLighting,
    sunShown: () => Boolean(viewer.scene.sun?.show),
    cameraBounds: () => ({ ...HK_3D_CAMERA_BOUNDS, minZoomM: HK_3D_MIN_ZOOM_M, maxZoomM: HK_3D_MAX_ZOOM_M }),
    maximumZoomDistance: () => viewer.scene.screenSpaceCameraController.maximumZoomDistance,
    getPose,
    dataSourceCount: () => viewer.dataSources.length,
    primitiveCount: () => viewer.scene.primitives.length,
    imageryLayerCount: () => viewer.imageryLayers.length,
    clockIso: () => Cesium.JulianDate.toIso8601(viewer.clock.currentTime),
    setClockOffsetMinutes,
    flyToPose,
  };

  terrainProvider.errorEvent?.addEventListener((e: unknown) => {
    console.warn("[hkcm] terrainProvider errorEvent:", e);
  });

  return handle;
}

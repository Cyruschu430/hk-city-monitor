// transitIcons.test.ts — Offline unit tests for 2D bus/MTR monitor icon metadata,
// glowing/flashing incident pulse kinematics, HK 3D camera bounds, and solar/ocean lighting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  busOperatorStyle,
  formatAircraftAltBadge,
  incidentPulseState,
  mtrLineColor,
  parseBusTitle,
  parseMtrLineCode,
  shortFerryOperator,
} from "./transitIcons.ts";
import {
  MTR_TRACKING_F2_OPACITY,
  VEHICLE_GLB_SPECS,
  computeGodsEyeChaseParams,
  formatVehiclePickId,
  groundCacheKey,
  isInHkLiveBounds,
  parseVehiclePickId,
  resolveF2OpacityForLock,
  resolveHkRainState,
} from "./hkLive3d.ts";
import { encodeTwinUrl, readInitialTwinState } from "../core/twinStore.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import { targetPanelIdsForInsight } from "../lib/spatialBrain.ts";
import { computeOceanPalette, computeSceneAtmosphere, computeSceneSolarLighting, computeSolarAngles } from "./hkSun.ts";
import { WaveEquationSim, WaterQualityGovernor } from "./hkWaterSim.ts";
import {
  DEFAULT_LANDMARK_SAFE_ZONE,
  HK_LANDMARKS,
  computeLandmarkDomPlacement,
  computeLandmarkVisibility,
  formatLandmarkPickId,
  getLandmarkById,
  isPointAboveHorizon,
  isPointInFrontOfCamera,
  parseLandmarkPickId,
  resolveLandmarkPose,
  snapToDevicePixel,
  type LandmarkScreenCandidate,
} from "./hkLandmarksData.ts";
import {
  HK_3D_CAMERA_BOUNDS,
  HK_3D_MAX_FLY_RANGE_M,
  HK_3D_MAX_ZOOM_M,
  HK_3D_MIN_ZOOM_M,
  HK_CORE_BOUNDS,
  clampHkCameraPosition,
  clampHkTargetPose,
} from "./hkBounds.ts";

// 1) Bus operator livery & title parsing (KMB / CTB / LWB)
assert.equal(busOperatorStyle("KMB").bg, "#dc2626");
assert.equal(busOperatorStyle("CTB").bg, "#1d4ed8");
assert.equal(busOperatorStyle("lwb").bg, "#ea580c");
assert.equal(busOperatorStyle("UNKNOWN").code, "KMB");
assert.deepEqual(parseBusTitle("KMB 1A"), { operator: "KMB", route: "1A" });
assert.deepEqual(parseBusTitle("CTB 969", "CTB", "969"), { operator: "CTB", route: "969" });

// 2) MTR official line colours & code parsing
assert.equal(mtrLineColor("ISL"), "#0071ce");
assert.equal(mtrLineColor("TWL"), "#e2231a");
assert.equal(mtrLineColor("KTL"), "#00ab4e");
assert.equal(parseMtrLineCode("TWL 往荃灣"), "TWL");
assert.equal(parseMtrLineCode("東涌綫", "TCL"), "TCL");

// 3) Glowing & flashing incident pulse kinematics oscillate smoothly within bounds
const s0 = incidentPulseState(0, 0, false);
const sQuarter = incidentPulseState(185, 0, false);
const sFocused = incidentPulseState(185, 0, true);
assert.ok(s0.haloAlpha >= 0.48 && s0.haloAlpha <= 1.0);
assert.ok(sQuarter.wave > s0.wave, "pulse wave should rise on quarter cycle");
assert.ok(sQuarter.corePixelSize > s0.corePixelSize, "core point should flash larger at peak");
assert.ok(sFocused.haloScale > sQuarter.haloScale, "focused incident should glow larger");
assert.ok(s0.rippleRadiusRatio >= 0.25 && s0.rippleRadiusRatio <= 1.1);

// 4) 3D Twin URL state: F2-only (legacy ?mesh= params ignored & stripped on encode)
const defState = readInitialTwinState("?view=3d");
assert.equal(defState.engine, "cesium");
assert.ok(!encodeTwinUrl(defState, "https://example.com/?view=3d&mesh=f1").includes("mesh="));

// 5) Hong Kong 3D camera bounds clamping (no panning/zooming out to wider South China)
assert.ok(HK_3D_MAX_ZOOM_M <= 35_000, "3D max zoom must prevent zooming out to wider South China");
const inside = clampHkCameraPosition(22.2905, 114.1675, 2200);
assert.equal(inside.clamped, false);
const tooFarNorth = clampHkCameraPosition(23.2, 114.17, 1500);
assert.equal(tooFarNorth.clamped, true);
assert.equal(tooFarNorth.latDeg, HK_3D_CAMERA_BOUNDS.maxLat);
const tooFarWest = clampHkCameraPosition(22.29, 113.1, 1500);
assert.equal(tooFarWest.clamped, true);
assert.equal(tooFarWest.lonDeg, HK_3D_CAMERA_BOUNDS.minLon);
const tooHigh = clampHkCameraPosition(22.29, 114.17, 500_000);
assert.equal(tooHigh.clamped, true);
assert.equal(tooHigh.heightM, HK_3D_MAX_ZOOM_M);
const tooLow = clampHkCameraPosition(22.29, 114.17, 5);
assert.equal(tooLow.clamped, true);
assert.equal(tooLow.heightM, HK_3D_MIN_ZOOM_M);

// All built-in viewpoints must stay strictly inside core HK bounds & fly range
for (const vp of VIEWPOINTS) {
  const clamped = clampHkTargetPose(vp.pose);
  assert.equal(clamped.lat, vp.pose.lat, `viewpoint ${vp.id} lat must be inside HK core bounds`);
  assert.equal(clamped.lon, vp.pose.lon, `viewpoint ${vp.id} lon must be inside HK core bounds`);
  assert.equal(clamped.altitudeM, vp.pose.altitudeM, `viewpoint ${vp.id} altitude must be within fly range`);
}
const outsidePose = clampHkTargetPose({ lat: 35.68, lon: 139.76, zoom: 6, pitch: 50, bearing: 0, altitudeM: 900_000 });
assert.equal(outsidePose.lat, HK_CORE_BOUNDS.maxLat);
assert.equal(outsidePose.lon, HK_CORE_BOUNDS.maxLon);
assert.equal(outsidePose.altitudeM, HK_3D_MAX_FLY_RANGE_M);

// 6) City Brain insight -> info panel sync targets (including derived layers D1/D3/D4)
assert.ok(targetPanelIdsForInsight("traffic").includes("special_traffic_list"));
assert.ok(targetPanelIdsForInsight("traffic").includes("road_events_list"));
assert.ok(targetPanelIdsForInsight("congestion").includes("road_events_list"));
assert.ok(targetPanelIdsForInsight("health").includes("ae_waiting_grid"));
assert.ok(targetPanelIdsForInsight("water").includes("water_suspension_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("warnings_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("flood_risk_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("typhoon_scenario"));
assert.ok(targetPanelIdsForInsight("border").includes("tp_queue_grid"));

// 7) Removed UI items must not reappear in core data / URL state
assert.ok(
  !VIEWPOINTS.some((vp) => vp.id === "apac_globe"),
  "APAC Globe viewpoint must be removed from VIEWPOINTS",
);
const legacyKiosk = readInitialTwinState("?layout=kiosk");
assert.equal(legacyKiosk.layout, "split", "legacy ?layout=kiosk must safely fall back to split");

// 8) Real astronomical solar angles, ocean palette & night anti-blowout for Hong Kong
const hkNoonUtc = new Date("2026-06-21T04:30:00Z"); // 12:30 HKT summer solstice
const hkMidnightUtc = new Date("2026-06-21T16:30:00Z"); // 00:30 HKT
const noonAngles = computeSolarAngles(hkNoonUtc);
const nightAngles = computeSolarAngles(hkMidnightUtc);
assert.ok(noonAngles.elevationDeg > 75, `expected high HK midday sun, got ${noonAngles.elevationDeg}`);
assert.ok(nightAngles.elevationDeg < -35, `expected deep night sun below horizon, got ${nightAngles.elevationDeg}`);

const dayWater = computeOceanPalette(noonAngles.elevationDeg);
const goldenWater = computeOceanPalette(3);
const nightWater = computeOceanPalette(nightAngles.elevationDeg, 25);
assert.equal(dayWater.useMoonSpecular, false);
assert.ok(dayWater.dayFactor > 0.95);
assert.ok(dayWater.whitecapAmount >= 0.45, "daytime ocean should show wave crest whitecaps");
assert.ok(goldenWater.skyHorizon.r > goldenWater.skyHorizon.b, "golden hour horizon must be warm");
assert.equal(nightWater.useMoonSpecular, true);
assert.ok(nightWater.dayFactor < 0.05);
assert.ok(nightWater.deep.b < dayWater.deep.b, "night water must be darker than midday water");
assert.ok(nightWater.whitecapAmount <= 0.12, "night ocean whitecaps must stay dim (no blowout)");
assert.ok(nightWater.foamColor.r < 0.3 && nightWater.foamColor.b < 0.45, "night foam colour must stay dark");
assert.ok(nightWater.specularStrength <= 0.25, "night lunar specular must stay restrained");

const dayScene = computeSceneSolarLighting(noonAngles.elevationDeg);
const goldenScene = computeSceneSolarLighting(4);
const nightScene = computeSceneSolarLighting(nightAngles.elevationDeg);
assert.ok(dayScene.sunLightIntensity > 2.0);
assert.ok(goldenScene.sunLightColor.r > goldenScene.sunLightColor.b, "golden hour sunlight must be warm");
assert.ok(goldenScene.f2Tint.r > goldenScene.f2Tint.b, "golden hour F2 tint must be warm");
assert.equal(nightScene.sunLightIntensity, 0, "sunlight must turn off below horizon");
assert.ok(nightScene.nightLightIntensity > 0.2, "night skylight floor must keep the night city readable");
assert.equal(dayScene.nightLightIntensity, 0, "skylight floor must be off in daylight");
assert.ok(nightScene.f2Tint.b > nightScene.f2Tint.r, "night F2 tint must be cool moonlit blue");

assert.ok(nightScene.f2Tint.b > nightScene.f2Tint.r, "night F2 tint must be cool moonlit blue");

// 9) 3D Live Streams LOD: icon badges, shared GLB specs, pick IDs, MTR F2 80% transparency & god's-eye chase
assert.equal(shortFerryOperator("天星小輪"), "天星");
assert.equal(shortFerryOperator("新渡輪"), "新渡輪");
assert.equal(shortFerryOperator("港九小輪"), "港九");
assert.equal(shortFerryOperator("富裕小輪"), "富裕");
assert.equal(formatAircraftAltBadge(12400, false), "FL124");
assert.equal(formatAircraftAltBadge(0, true), "GND");
assert.equal(formatAircraftAltBadge(null, false), "ADS-B");

assert.equal(VEHICLE_GLB_SPECS.aircraft.uri, "./models/aircraft.glb");
assert.equal(VEHICLE_GLB_SPECS.ferry.uri, "./models/ferry.glb");
assert.equal(VEHICLE_GLB_SPECS.train.uri, "./models/mtr_train.glb");
assert.equal(VEHICLE_GLB_SPECS.bus.uri, "./models/hk_bus.glb");

assert.deepEqual(parseVehiclePickId(formatVehiclePickId("train", "TWL-12")), { kind: "train", id: "TWL-12" });
assert.deepEqual(parseVehiclePickId("aircraft:CPA123"), { kind: "aircraft", id: "CPA123" });
assert.equal(parseVehiclePickId("unknown:1"), null);
assert.equal(parseVehiclePickId(null), null);

// MTR tracking drops LandsD F2 tileset opacity to 0.2 (80% transparent); release/other kinds stay 1.0
assert.equal(MTR_TRACKING_F2_OPACITY, 0.2);
assert.equal(resolveF2OpacityForLock("train"), 0.2);
assert.equal(resolveF2OpacityForLock("aircraft"), 1.0);
assert.equal(resolveF2OpacityForLock("ferry"), 1.0);
assert.equal(resolveF2OpacityForLock("bus"), 1.0);
assert.equal(resolveF2OpacityForLock(null), 1.0);

// God's-eye chase params stay overhead oblique
const acChase = computeGodsEyeChaseParams("aircraft", 90);
const mtrUgChase = computeGodsEyeChaseParams("train", 180, true);
assert.ok(acChase.pitchDeg <= -35 && acChase.pitchDeg >= -70);
assert.ok(mtrUgChase.pitchDeg <= -45 && mtrUgChase.rangeM >= 200);
assert.equal(isInHkLiveBounds(22.29, 114.17), true);
assert.equal(isInHkLiveBounds(23.5, 114.17), false);
assert.equal(groundCacheKey(22.2901, 114.1674), groundCacheKey(22.2902, 114.1673));

// 10) HKO-driven lightweight 3D rain state + test override
const dryAtmo = { visibilityKm: 10, lightningPastHour: 0, maxDistrictRainMm: 0, tempC: 24, warnings: [] };
const lightRainAtmo = { ...dryAtmo, maxDistrictRainMm: 3.5 };
const redRainAtmo = { ...dryAtmo, maxDistrictRainMm: 12, warnings: ["WRAINR"] };
assert.deepEqual(resolveHkRainState(dryAtmo, null), { active: false, intensity: 0, override: null, source: "none" });
assert.equal(resolveHkRainState(lightRainAtmo, null).active, true);
assert.equal(resolveHkRainState(lightRainAtmo, null).source, "hko");
assert.ok(resolveHkRainState(redRainAtmo, null).intensity >= 0.85);
assert.equal(resolveHkRainState(dryAtmo, true).active, true);
assert.equal(resolveHkRainState(dryAtmo, true).source, "override");
assert.equal(resolveHkRainState(dryAtmo, 0.45).intensity, 0.45);
assert.equal(resolveHkRainState(redRainAtmo, false).active, false);
assert.equal(resolveHkRainState(redRainAtmo, 0).active, false);

// 11) Performance guardrail: preRender hot loop in cesiumTwin.ts must never invoke globe.getHeight()
const cesiumTwinSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "cesiumTwin.ts"), "utf8");
const preRenderIdx = cesiumTwinSrc.indexOf("viewer.scene.preRender.addEventListener");
assert.ok(preRenderIdx > 0, "expected preRender listener in cesiumTwin.ts");
const preRenderSlice = cesiumTwinSrc.slice(preRenderIdx, preRenderIdx + 2400);
assert.ok(!preRenderSlice.includes("globe.getHeight("), "preRender must never call globe.getHeight()");

// 12) 2D Wave-Equation PDE ripple solver & automatic <45 FPS fallback governor
const simDry = new WaveEquationSim(32);
const simRain = new WaveEquationSim(32);
for (let i = 0; i < 40; i++) {
  simDry.step(0.032, 1.0, 0);
  simRain.step(0.032, 1.0, 0.85);
}
const dryEnergy = simDry.getEnergy();
const rainEnergy = simRain.getEnergy();
assert.ok(dryEnergy > 0.005 && dryEnergy < 1.0, `dry wave energy must be alive and bounded, got ${dryEnergy}`);
assert.ok(rainEnergy > dryEnergy, `raindrop impulses should raise ripple energy (${rainEnergy} > ${dryEnergy})`);
assert.equal(simDry.rgba.length, 32 * 32 * 4);

const gov = new WaterQualityGovernor({
  fallbackThresholdFps: 45,
  recoverThresholdFps: 54,
  warmupFrames: 10,
  lowSustainedMs: 600,
  recoverSustainedMs: 900,
});
let tMs = 0;
// Steady 60 FPS -> stays in high quality
for (let i = 0; i < 40; i++) {
  tMs += 16.67;
  assert.equal(gov.recordFrame(tMs), "high");
}
// Single GC hitch frame must NOT false-trigger fallback
tMs += 90;
assert.equal(gov.recordFrame(tMs), "high");
// Sustained 36 FPS (~27.8 ms/frame) for > 600 ms -> automatically falls back to procedural
for (let i = 0; i < 45; i++) {
  tMs += 27.8;
  gov.recordFrame(tMs);
}
assert.equal(gov.getMode(), "procedural", "sustained <45 FPS must trigger procedural water fallback");
assert.ok(gov.getFpsEstimate() < 45);
// Sustained 60 FPS recovery with hysteresis -> returns to high quality
for (let i = 0; i < 90; i++) {
  tMs += 16.2;
  gov.recordFrame(tMs);
}
assert.equal(gov.getMode(), "high", "sustained >=54 FPS should recover high quality");
gov.setOverride("procedural");
assert.equal(gov.getMode(), "procedural");
gov.setOverride("auto");

// 13) 3D Glass Landmark billboards: real HK coordinates, viewpoint links, LOD & toolbar safe-zone declutter
const requiredLandmarks = [
  "harbour",
  "peak",
  "hkia",
  "tunnels",
  "kwai_tsing",
  "border",
  "icc",
  "ifc",
  "mplus",
  "tsing_ma",
];
assert.ok(HK_LANDMARKS.length >= requiredLandmarks.length);
for (const id of requiredLandmarks) {
  const lm = getLandmarkById(id);
  assert.ok(lm, `missing required HK landmark: ${id}`);
  assert.ok(
    lm.lat >= HK_CORE_BOUNDS.minLat && lm.lat <= HK_CORE_BOUNDS.maxLat,
    `landmark ${id} lat out of HK core bounds`,
  );
  assert.ok(
    lm.lon >= HK_CORE_BOUNDS.minLon && lm.lon <= HK_CORE_BOUNDS.maxLon,
    `landmark ${id} lon out of HK core bounds`,
  );
  const pose = resolveLandmarkPose(lm);
  const clamped = clampHkTargetPose(pose);
  assert.equal(pose.lat, clamped.lat);
  assert.equal(pose.lon, clamped.lon);
}
// Linked viewpoints must match VIEWPOINTS coordinates exactly
const peakLm = getLandmarkById("peak")!;
const peakVp = VIEWPOINTS.find((v) => v.id === "peak")!;
assert.deepEqual(resolveLandmarkPose(peakLm), clampHkTargetPose(peakVp.pose));
assert.equal(parseLandmarkPickId(formatLandmarkPickId("icc")), "icc");
assert.equal(parseLandmarkPickId("train:TWL-1"), null);

// Safe-zone + LOD + screen-space collision declutter
const candidates: LandmarkScreenCandidate[] = [
  // Blocked by top toolbar / 4D timeline safe zone (top < 92px)
  { id: "harbour", tier: 1, priority: 1, maxDistM: 28_000, distM: 2200, screenX: 700, screenY: 80, widthPx: 70, heightPx: 35 },
  // Visible primary landmark
  { id: "peak", tier: 1, priority: 2, maxDistM: 28_000, distM: 2400, screenX: 500, screenY: 420, widthPx: 80, heightPx: 35 },
  // Overlaps with "peak" -> must be decluttered out
  { id: "ifc", tier: 2, priority: 8, maxDistM: 9_600, distM: 1900, screenX: 520, screenY: 425, widthPx: 64, heightPx: 35 },
  // Separate Tier 2 landmark -> visible at mid altitude, hidden at far altitude (> 8,800 m)
  { id: "icc", tier: 2, priority: 7, maxDistM: 9_600, distM: 2100, screenX: 900, screenY: 360, widthPx: 64, heightPx: 35 },
  // Tier 3 landmark -> visible only close up (<= 2,600 m)
  { id: "boc", tier: 3, priority: 12, maxDistM: 3_600, distM: 1600, screenX: 300, screenY: 500, widthPx: 84, heightPx: 35 },
];
const midVis = computeLandmarkVisibility(candidates, 1440, 900, 3200, DEFAULT_LANDMARK_SAFE_ZONE);
assert.equal(midVis.has("harbour"), false, "landmark intruding into top toolbar/timeline must be hidden");
assert.equal(midVis.has("peak"), true);
assert.equal(midVis.has("ifc"), false, "overlapping lower-priority landmark must be decluttered");
assert.equal(midVis.has("icc"), true);
assert.equal(midVis.has("boc"), false, "tier 3 landmark must stay hidden above 2600m");

const farVis = computeLandmarkVisibility(candidates, 1440, 900, 12_000, DEFAULT_LANDMARK_SAFE_ZONE);
assert.equal(farVis.has("peak"), true, "tier 1 landmark stays visible in far overview");
assert.equal(farVis.has("icc"), false, "tier 2 landmark must collapse in far overview");

const closeVis = computeLandmarkVisibility(candidates, 1440, 900, 1400, DEFAULT_LANDMARK_SAFE_ZONE);
assert.equal(closeVis.has("boc"), true, "tier 3 landmark appears at close zoom");

// 13b) DOM landmark overlay positioning, behind-camera dot check & Earth horizon occlusion
assert.equal(
  isPointInFrontOfCamera({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 0 }),
  true,
  "point ahead of camera must pass front-plane check",
);
assert.equal(
  isPointInFrontOfCamera({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 25 }),
  false,
  "point behind camera must be rejected",
);
assert.equal(
  isPointInFrontOfCamera({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: -1 }, { x: 5, y: 0, z: 10 }),
  false,
  "point strictly on camera plane (dot == 0) must be rejected",
);

// Earth horizon occlusion (WGS84 ellipsoid)
const earthR = 6_378_137;
const camAboveEqu = { x: earthR + 2200, y: 0, z: 0 };
const nearbySurface = { x: earthR * Math.cos(0.002), y: earthR * Math.sin(0.002), z: 0 };
const overHorizon = { x: earthR * Math.cos(0.15), y: earthR * Math.sin(0.15), z: 0 };
const antipode = { x: -earthR, y: 0, z: 0 };
assert.equal(isPointAboveHorizon(camAboveEqu, nearbySurface), true, "nearby point above horizon must be visible");
assert.equal(isPointAboveHorizon(camAboveEqu, overHorizon), false, "point past curved Earth horizon must be occluded");
assert.equal(isPointAboveHorizon(camAboveEqu, antipode), false, "point on far side of Earth must be occluded");

// Device-pixel snapping and bottom-centered pill placement (zero CSS scale -> sharp text at any DPR)
assert.equal(snapToDevicePixel(100.3, 1), 100);
assert.equal(snapToDevicePixel(100.3, 2), 100.5);
assert.equal(snapToDevicePixel(100.74, 2), 100.5);
assert.equal(snapToDevicePixel(100.76, 2), 101);
assert.equal(snapToDevicePixel(50.4, 0), 50, "invalid DPR falls back cleanly to 1");

const placed1x = computeLandmarkDomPlacement(500.4, 420.2, 73, 27, 2000, 1);
assert.equal(placed1x.leftPx, 464, "pill horizontally centered and snapped to 1x pixel");
assert.equal(placed1x.topPx, 393, "pill bottom caret meets pin tip and snaps to 1x pixel");
assert.equal(placed1x.transform, "translate3d(464px, 393px, 0)");
assert.equal(placed1x.transform.includes("scale"), false, "DOM pills must never apply fractional CSS scale");
assert.ok(placed1x.opacity >= 0.9 && placed1x.opacity <= 0.98);

const placedFar = computeLandmarkDomPlacement(500.3, 420.2, 73, 27, 25_000, 2);
assert.equal(placedFar.leftPx, 464, "2x DPR snapping aligns to half CSS pixels");
assert.equal(placedFar.topPx, 393);
assert.equal(placedFar.opacity, 0.82, "distant pill opacity clamps cleanly at 0.82");

// 14) Atmospheric depth & terrain/F2 coherence (never grays out foreground F2; dark marine night)
const clearDayAtmo = computeSceneAtmosphere(45, 18, 0);
const rainyDayAtmo = computeSceneAtmosphere(45, 5, 0.8);
const clearNightAtmo = computeSceneAtmosphere(-35, 18, 0);
assert.ok(clearDayAtmo.fogDensity <= 0.00006, "clear day fog must stay restrained so F2 stays crisp");
assert.ok(rainyDayAtmo.fogDensity > clearDayAtmo.fogDensity, "rain/low visibility should raise atmospheric haze");
assert.ok(rainyDayAtmo.hazeStrength <= 0.24, "distant haze blend must remain capped");
assert.ok(clearNightAtmo.fogMinBrightness <= 0.03, "night fog must remain deep navy, not gray");
assert.ok(clearNightAtmo.imageryBrightness < clearDayAtmo.imageryBrightness, "night terrain imagery should dim harmoniously");

console.log("transitIcons.test.ts: ALL PASS");

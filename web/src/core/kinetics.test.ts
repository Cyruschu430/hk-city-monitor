// kinetics.test.ts — Offline unit tests for the Two-Tier Honest Kinetic Engine,
// Cross-Harbour Tunnel Live Flow Corridors, and Evidence-First Correlation Engine.
import assert from "node:assert/strict";
import { deadReckonGps, MAX_EXTRAPOLATE_S, samplePolyline } from "./kinetics.ts";
import { ferryWakesToGeoJson, estimateHarbourFerries } from "../data/harbour_fairways.ts";
import { detectCorrelations } from "../lib/correlation.ts";
import { buildLiveTrafficGeoJson, parseIrnSpeedXml } from "../lib/trafficSpeed.ts";
import { analyzeCityBrain, geocodeHkIncident } from "../lib/spatialBrain.ts";
import { advanceAlongRoad, createRoadSnapper } from "../lib/roadSnap.ts";
import { classifyMtrSection } from "../data/mtr_elevation.ts";
import { fToC, summarizeLivingAtlas } from "../lib/livingAtlas.ts";
import type { PulseSnapshot } from "../lib/pulse.ts";

const t0 = 1_700_000_000_000;

// 1. Due North at 100 knots for 36s ≈ 1 nautical mile ≈ 1,852 m ≈ +0.01667° lat
const p1 = deadReckonGps(
  { id: "TEST1", lat: 22.3, lon: 114.1, altFt: 10000, speedKt: 100, bearingDeg: 0, verticalFpm: 600, observedMs: t0 },
  t0 + 36_000,
);
assert.equal(p1.frozen, false);
assert.ok(p1.lat > 22.315 && p1.lat < 22.318, `unexpected lat: ${p1.lat}`);
assert.ok(Math.abs(p1.lon - 114.1) < 0.0005);
assert.ok(p1.altM > 3150 && p1.altM < 3170, `expected climb altM, got ${p1.altM}`);

// 2. Stale track (> 60s) must FREEZE at MAX_EXTRAPOLATE_S
const pCap = deadReckonGps(
  { id: "TEST2", lat: 22.3, lon: 114.1, altFt: 5000, speedKt: 200, bearingDeg: 90, observedMs: t0 },
  t0 + MAX_EXTRAPOLATE_S * 1000,
);
const pStale = deadReckonGps(
  { id: "TEST2", lat: 22.3, lon: 114.1, altFt: 5000, speedKt: 200, bearingDeg: 90, observedMs: t0 },
  t0 + 300_000,
);
assert.equal(pCap.frozen, false);
assert.equal(pStale.frozen, true);
assert.equal(pStale.lon, pCap.lon, "stale GPS track must freeze instead of flying off-map");

// 3. On-ground aircraft stay grounded and stationary
const pGnd = deadReckonGps(
  { id: "GND1", lat: 22.31, lon: 113.91, altFt: 28, speedKt: 15, bearingDeg: 70, onGround: true, observedMs: t0 },
  t0 + 20_000,
);
assert.equal(pGnd.lat, 22.31);
assert.equal(pGnd.altM, 0);

// 4. Polyline-snapped gliding computes segment-accurate heading
const route: [number, number][] = [
  [114.15, 22.28],
  [114.17, 22.28], // East (90°)
  [114.17, 22.30], // North (0°)
];
const sEast = samplePolyline(route, 0.25);
assert.ok(Math.abs(sEast.bearingDeg - 90) < 1.5, `expected ~90°, got ${sEast.bearingDeg}`);
const sNorth = samplePolyline(route, 0.75);
assert.ok(sNorth.bearingDeg < 1.5 || sNorth.bearingDeg > 358.5, `expected ~0°, got ${sNorth.bearingDeg}`);

// 5. Civic AI City Brain: Special Traffic News geocoding + 1.2km cross-layer spatial reasoning + decision engine
const sampleTdnPulse: PulseSnapshot = {
  v: 2,
  generatedAt: new Date(t0).toISOString(),
  okCount: 4,
  totalCount: 4,
  errors: {},
  attribution: "test",
  feeds: {
    td_specialtrafficnews: {
      group: "transport",
      publisher: { tc: "TD", en: "TD" },
      url: "",
      observedAt: "2026-12-28 20:30",
      format: "text",
      data: `<messages><message><ChinText>因交通意外，龍翔道往觀塘方向近黃大仙的部份行車線現已封閉。</ChinText><EngText>Traffic accident on Lung Cheung Road near Wong Tai Sin.</EngText></message></messages>`,
    },
    ha_ae_waiting: {
      group: "health",
      publisher: { tc: "HA", en: "HA" },
      url: "",
      observedAt: null,
      format: "json",
      data: { waitTime: [{ hospName: "伊利沙伯醫院", topWait: "超過 5 小時" }, { hospName: "廣華醫院", topWait: "超過 2 小時" }] },
    },
  },
};
const mtrSample = [{ code: "WTS", name_tc: "黃大仙", name_en: "Wong Tai Sin", lat: 22.3417, lon: 114.1938 }];
const camSample = [{ id: "K101", name: "龍翔道近黃大仙", lat: 22.3419, lon: 114.1932, img: "https://example.com/cam.jpg", kind: "td" as const }];
const slowLungCheung: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: Array.from({ length: 7 }, (_, i) => ({
    type: "Feature" as const,
    geometry: { type: "LineString" as const, coordinates: [[114.192 + i * 0.0004, 22.3418], [114.1925 + i * 0.0004, 22.3418]] },
    properties: { id: `lc-${i}`, tc: "龍翔道", en: "LUNG CHEUNG ROAD", speed: 11.5, band: "slow", color: "#ff3b5c" },
  })),
};
const geoTest = geocodeHkIncident("因交通意外，龍翔道近黃大仙封閉", [{ tc: "龍翔道", en: "LUNG CHEUNG ROAD", lat: 22.3418, lon: 114.1935, speed: 11.5, band: "slow" }], mtrSample);
assert.ok(geoTest && Math.abs(geoTest.lat - 22.3418) < 0.01, "must geocode Lung Cheung Rd near Wong Tai Sin");
const brainInsights = analyzeCityBrain({
  pulse: sampleTdnPulse,
  trafficRoads: slowLungCheung,
  mtrStations: mtrSample,
  cameras: camSample,
  waterSuspensions: [],
});
const trafficInsight = brainInsights.find((b) => b.kind === "traffic");
assert.ok(trafficInsight, "must produce geocoded traffic insight");
assert.equal(trafficInsight!.severity, "critical");
assert.ok(trafficInsight!.decision.tc.includes("黃大仙"), "must suggest nearest MTR station diversion");
assert.equal(trafficInsight!.nearestCameras.length, 1, "must attach nearest live verification camera");
const aeInsight = brainInsights.find((b) => b.kind === "health");
assert.ok(aeInsight && aeInsight.decision.tc.includes("廣華醫院"), "must recommend nearest shorter-wait hospital");

// Directional clause "(往九龍方向)" must NEVER hijack Sha Tin geocoding, and "現已解封" must downgrade severity!
const dirGeo = geocodeHkIncident(
  "較早前因交通意外而封閉的大埔公路 – 沙田段(往九龍方向)近沙田馬場的部份行車線現已解封。",
  [],
  [{ code: "KOW", name_tc: "九龍", name_en: "Kowloon", lat: 22.3049, lon: 114.1615 }],
);
assert.ok(dirGeo && dirGeo.lat > 22.38, `must geocode to Sha Tin (>22.38N), not Kowloon (got ${dirGeo?.lat})`);
const clearedPulse: PulseSnapshot = {
  ...sampleTdnPulse,
  feeds: {
    td_specialtrafficnews: {
      group: "transport",
      publisher: { tc: "TD", en: "TD" },
      url: "",
      observedAt: null,
      format: "text",
      data: `<messages><message><ChinText>較早前因交通意外而封閉的龍翔道(往九龍方向)現已解封。</ChinText></message></messages>`,
    },
  },
};
const clearedInsights = analyzeCityBrain({
  pulse: clearedPulse,
  trafficRoads: slowLungCheung,
  mtrStations: mtrSample,
  cameras: camSample,
  waterSuspensions: [],
});
assert.equal(clearedInsights.find((b) => b.kind === "traffic")?.severity, "advisory", "reopened notice must not be critical");

// 6. Ferry wakes trail behind estimated vessels
const ferries = estimateHarbourFerries(t0);
assert.ok(ferries.length >= 6);
const wakes = ferryWakesToGeoJson(ferries);
assert.equal(wakes.features.length, ferries.length);

// 7. Correlation engine excludes dry-weather warnings (WFIRE / WCOLD) from road-weather alerts
const dryPulse: PulseSnapshot = {
  v: 2,
  generatedAt: new Date(t0).toISOString(),
  okCount: 3,
  totalCount: 3,
  errors: {},
  attribution: "test",
  feeds: {
    hko_warnsum: { group: "weather", publisher: { tc: "HKO", en: "HKO" }, url: "", observedAt: null, format: "json", data: { WFIREY: {}, WCOLD: {} } },
    hko_rhrread: { group: "weather", publisher: { tc: "HKO", en: "HKO" }, url: "", observedAt: null, format: "json", data: { rainfall: { data: [{ max: 0 }] } } },
    td_specialtrafficnews: { group: "transport", publisher: { tc: "TD", en: "TD" }, url: "", observedAt: null, format: "text", data: "<messages><message>1</message></messages>" },
  },
};
assert.equal(detectCorrelations(dryPulse).some((c) => c.id === "weather-traffic"), false, "dry WFIREY/WCOLD must not trigger weather-traffic");

const stormPulse: PulseSnapshot = {
  ...dryPulse,
  feeds: {
    ...dryPulse.feeds,
    hko_warnsum: { group: "weather", publisher: { tc: "HKO", en: "HKO" }, url: "", observedAt: null, format: "json", data: { WRAINR: {} } },
  },
};
assert.equal(detectCorrelations(stormPulse).some((c) => c.id === "weather-traffic"), true, "Red Rainstorm must trigger weather-traffic");

// 8. Live Traffic Road Network XML parser & GeoJSON joiner (honest validity filtering)
const sampleIrnXml = `
  <segment_speed_list><date>2026-12-28</date><time>20:15:00</time><segments>
    <segment><segment_id>101</segment_id><speed>12.5</speed><valid>Y</valid></segment>
    <segment><segment_id>102</segment_id><speed>34.0</speed><valid>Y</valid></segment>
    <segment><segment_id>103</segment_id><speed>68.4</speed><valid>Y</valid></segment>
    <segment><segment_id>104</segment_id><speed>50.0</speed><valid>N</valid></segment>
  </segments></segment_speed_list>
`;
const parsedIrn = parseIrnSpeedXml(sampleIrnXml);
assert.equal(parsedIrn.observedAt, "2026-12-28 20:15:00");
assert.equal(parsedIrn.speeds.size, 3, "valid=N segments must be omitted");
const baseRoads: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", geometry: { type: "LineString", coordinates: [[114.15, 22.28], [114.16, 22.28]] }, properties: { id: "101", tc: "干諾道中" } },
    { type: "Feature", geometry: { type: "LineString", coordinates: [[114.16, 22.28], [114.17, 22.28]] }, properties: { id: "102", tc: "告士打道" } },
    { type: "Feature", geometry: { type: "LineString", coordinates: [[114.17, 22.28], [114.18, 22.28]] }, properties: { id: "103", tc: "東區走廊" } },
    { type: "Feature", geometry: { type: "LineString", coordinates: [[114.18, 22.28], [114.19, 22.28]] }, properties: { id: "104", tc: "無效路段" } },
  ],
};
const liveRoads = buildLiveTrafficGeoJson(baseRoads, parsedIrn);
assert.equal(liveRoads.summary.drawn, 3);
assert.equal(liveRoads.summary.slow, 1);
assert.equal(liveRoads.summary.busy, 1);
assert.equal(liveRoads.summary.smooth, 1);
assert.equal((liveRoads.fc.features[0]!.properties as Record<string, unknown>)["color"], "#ff3b5c");

// 9. Road-network snapping & polyline advancement (vehicles align to TD road centerline & travel direction)
const roadSnapper = createRoadSnapper({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "LineString", coordinates: [[114.170, 22.300], [114.170, 22.305]] }, // Due North (0°) Nathan Rd
      properties: { id: "nathan-n", tc: "彌敦道", speed: 36 },
    },
    {
      type: "Feature",
      geometry: { type: "LineString", coordinates: [[114.168, 22.302], [114.172, 22.302]] }, // Due East (90°) cross-street
      properties: { id: "jordan-e", tc: "佐敦道", speed: 24 },
    },
  ],
});
// Bus heading North (5°), slightly off Nathan Rd centerline (~30m East): must snap to Nathan Rd (0°), NOT Jordan Rd (90°)
const busSnap = roadSnapper.snap(22.3021, 114.1703, 5);
assert.equal(busSnap.snapped, true);
assert.equal(busSnap.roadName, "彌敦道");
assert.ok(Math.abs(busSnap.lon - 114.170) < 1e-4, "must project onto Nathan Rd centerline");
assert.ok(busSnap.bearingDeg < 2 || busSnap.bearingDeg > 358, `expected ~0° North tangent, got ${busSnap.bearingDeg}`);
const busMoved = advanceAlongRoad(busSnap, 5); // 5s at 36 km/h = +50m North
assert.ok(busMoved.lat > busSnap.lat + 0.0003, "must advance North along snapped road polyline");

// 10. MTR real-world track grade classification (underground vs elevated viaduct vs surface vs Tsing Ma Bridge)
const islCentral = classifyMtrSection("ISL", "CEN", "ADM");
assert.equal(islCentral.underground, true);
assert.ok(islCentral.altM < 0, "Central-Admiralty must be underground");
const ktlViaduct = classifyMtrSection("KTL", "KOB", "NTK");
assert.equal(ktlViaduct.underground, false);
assert.equal(ktlViaduct.grade, "elevated");
const ealSurface = classifyMtrSection("EAL", "SHT", "FOT");
assert.equal(ealSurface.underground, false);
assert.equal(ealSurface.grade, "surface");
const ealBeaconHill = classifyMtrSection("EAL", "KOT", "TAW");
assert.equal(ealBeaconHill.underground, true, "Beacon Hill Tunnel must be underground");
const tclTsingMa = classifyMtrSection("TCL", "TSY", "SUN");
assert.equal(tclTsingMa.underground, false);
assert.ok(tclTsingMa.altM >= 40, "Tsing Ma Bridge deck must be elevated");

// 11. ArcGIS Living Atlas pure utilities (METAR °F→°C & global live feed counts)
assert.equal(fToC(68), 20);
assert.equal(fToC(59), 15);
assert.equal(fToC("bad"), null);
const laSummary = summarizeLivingAtlas({
  fetchedAtMs: t0,
  cyclones: [{ id: "c1", name: "TYPHOON", type: "TY", maxWindKt: 90, minPresMb: 960, advDate: "", lat: 20, lon: 120 }],
  cycloneTracksFc: { type: "FeatureCollection", features: [] },
  cycloneConesFc: { type: "FeatureCollection", features: [] },
  quakes: [
    { id: "q1", place: "Hualien, Taiwan", mag: 5.4, depthKm: 12, lat: 24, lon: 121.6, eventTimeMs: t0 },
    { id: "q2", place: "Luzon", mag: 4.2, depthKm: 25, lat: 18, lon: 120.5, eventTimeMs: t0 },
  ],
  fires: [{ id: "f1", lat: 23, lon: 113, frpMw: 14.5, brightK: 330, confidence: "n", acqDate: "2026-12-28" }],
  metars: [{ id: "m1", station: "Hong Kong Intl", lat: 22.3, lon: 113.9, tempC: 15, windKt: 11, windDir: 80, sky: "FEW", obsMs: t0 }],
});
assert.equal(laSummary.cyclones, 1);
assert.equal(laSummary.quakes, 2);
assert.equal(laSummary.maxMag, 5.4);
assert.equal(laSummary.fires, 1);
assert.equal(laSummary.metars, 1);

console.log("kinetics.test.ts: ALL PASS");

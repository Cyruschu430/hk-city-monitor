// kinetics.test.ts — Offline unit tests for the Two-Tier Honest Kinetic Engine,
// Cross-Harbour Tunnel Live Flow Corridors, and Evidence-First Correlation Engine.
import assert from "node:assert/strict";
import { deadReckonGps, MAX_EXTRAPOLATE_S, samplePolyline } from "./kinetics.ts";
import { parseHarbourTunnelStatus, ferryWakesToGeoJson, estimateHarbourFerries } from "../data/harbour_fairways.ts";
import { detectCorrelations } from "../lib/correlation.ts";
import { buildLiveTrafficGeoJson, parseIrnSpeedXml } from "../lib/trafficSpeed.ts";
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

// 5. Cross-Harbour Tunnel status parses TD COLOUR_ID (1=red, 2=amber, 3=green) & honest spans
const sampleJtXml = `
  <jtis_journey_list>
    <jtis_journey_time><LOCATION_ID>H1</LOCATION_ID><DESTINATION_ID>CH</DESTINATION_ID><JOURNEY_DATA>14</JOURNEY_DATA><COLOUR_ID>2</COLOUR_ID></jtis_journey_time>
    <jtis_journey_time><LOCATION_ID>K01</LOCATION_ID><DESTINATION_ID>CH</DESTINATION_ID><JOURNEY_DATA>26</JOURNEY_DATA><COLOUR_ID>1</COLOUR_ID></jtis_journey_time>
    <jtis_journey_time><LOCATION_ID>H2</LOCATION_ID><DESTINATION_ID>WH</DESTINATION_ID><JOURNEY_DATA>5</JOURNEY_DATA><COLOUR_ID>3</COLOUR_ID></jtis_journey_time>
  </jtis_journey_list>
`;
const tunnels = parseHarbourTunnelStatus(sampleJtXml);
const ch = tunnels.find((t) => t.id === "CH")!;
const wh = tunnels.find((t) => t.id === "WH")!;
const eh = tunnels.find((t) => t.id === "EH")!;
assert.equal(ch.colourId, 1);
assert.equal(ch.hex, "#ef4444");
assert.equal(ch.label.tc, "紅隧 14–26m");
assert.equal(wh.colourId, 3);
assert.equal(wh.hex, "#22c55e");
assert.equal(wh.label.tc, "西隧 5m");
assert.equal(eh.colourId, null, "missing tunnel feed must never invent minutes");
assert.equal(eh.label.tc, "東隧");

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

console.log("kinetics.test.ts: ALL PASS");

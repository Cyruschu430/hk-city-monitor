// test-microclimate.mjs — Unit tests for D6 Microclimate Hotspots IDW grid (worker/src/microclimate.js).
// Run: node test/test-microclimate.mjs   (from worker/)

import assert from "node:assert/strict";
import HKO_STATIONS from "../src/hkoStations.generated.js";
import {
  MICROCLIMATE_LEGEND,
  buildMicroclimateHotspots,
  classifyTemperatureBand,
  idwInterpolate,
  parse1MinTempCsv,
  parseHeatIndexCsv,
} from "../src/microclimate.js";
import { buildPulse } from "../src/pulse.js";
import worker from "../src/index.js";

// 1) Generated HKO stations sanity check
assert.ok(Array.isArray(HKO_STATIONS.stations) && HKO_STATIONS.stations.length >= 40);

// 2) CSV parsers (1-min temp + 10-min heat index latest-per-station)
const SAMPLE_TEMP_CSV = [
  "Date time,Automatic Weather Station,Air Temperature(degree Celsius)",
  "202612311650,HK Observatory,33.5",
  "202612311650,Sha Tin,34.2",
  "202612311650,Cheung Chau,27.0",
  "202612311650,Tai Mo Shan,15.5",
].join("\n");

const SAMPLE_HEAT_CSV = [
  "Date time,Automatic Weather Station,10 minute mean Hong Kong Heat Index",
  "202612311640,Hong Kong Observatory,31.0",
  "202612311650,Hong Kong Observatory,32.5",
  "202612311650,Sha Tin,33.1",
].join("\n");

const tParsed = parse1MinTempCsv(SAMPLE_TEMP_CSV);
assert.equal(tParsed.observedAt, "2026-12-31T16:50:00+08:00");
assert.equal(tParsed.readings.length, 4);

const hParsed = parseHeatIndexCsv(SAMPLE_HEAT_CSV);
assert.equal(hParsed.observedAt, "2026-12-31T16:50:00+08:00");
assert.equal(hParsed.readings.length, 2, "latest row per station deduplicated");
assert.equal(hParsed.readings.find((r) => r.key === "hong kong observatory").heatIndex, 32.5);

// 3) Band classification + IDW interpolation exactness at station coordinate
assert.equal(classifyTemperatureBand(14.9).id, "cool");
assert.equal(classifyTemperatureBand(20.0).id, "mild");
assert.equal(classifyTemperatureBand(25.0).id, "warm");
assert.equal(classifyTemperatureBand(30.0).id, "hot");
assert.equal(classifyTemperatureBand(33.5).id, "very_hot");

const idw = idwInterpolate(22.3, 114.17, [
  { name: "A", name_en: "A", name_tc: "A", lat: 22.3, lon: 114.17, value: 31.0 },
  { name: "B", name_en: "B", name_tc: "B", lat: 22.35, lon: 114.22, value: 25.0 },
]);
assert.ok(idw && idw.value > 30.8 && idw.value <= 31.0, "IDW at exact station hugs station value");

// 4) Full IDW grid build with station count, legend, 推算 label, estimated:true
{
  const out = buildMicroclimateHotspots({
    stations: HKO_STATIONS,
    tempCsv: SAMPLE_TEMP_CSV,
    heatIndexCsv: SAMPLE_HEAT_CSV,
    nowIso: "2026-12-31T08:55:00Z",
  });
  assert.equal(out.type, "FeatureCollection");
  assert.equal(out.estimated, true);
  assert.equal(out.label.tc, "推算");
  assert.equal(out.label.en, "Estimated");
  assert.equal(out.status, "ok");
  assert.equal(out.station_count, 4);
  assert.equal(out.heat_index_station_count, 2);
  assert.equal(out.legend.length, MICROCLIMATE_LEGEND.length);
  assert.equal(out.summary.max_temp_c, 34.2);
  assert.equal(out.summary.min_temp_c, 15.5);
  assert.equal(out.summary.max_heat_index, 33.1);
  assert.ok(out.features.length > 20, `expected >20 IDW cells, got ${out.features.length}`);
  const f0 = out.features[0];
  assert.equal(f0.geometry.type, "Polygon");
  assert.equal(f0.properties.estimated, true);
  assert.equal(f0.properties.station_count, 4);
  assert.equal(f0.properties.label.tc, "推算");
}

// 5) Empty inputs -> honest empty state, zero features
{
  const empty = buildMicroclimateHotspots({ stations: HKO_STATIONS, tempCsv: "", nowIso: "2026-12-31T08:55:00Z" });
  assert.equal(empty.status, "no_stations");
  assert.equal(empty.station_count, 0);
  assert.equal(empty.features.length, 0);
  assert.equal(empty.estimated, true);
}

// 6) Worker route /derived/microclimate.geojson
{
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("latest_1min_temperature.csv")) return new Response(SAMPLE_TEMP_CSV, { status: 200 });
    if (s.includes("recent10_10min_hkhi.csv")) return new Response(SAMPLE_HEAT_CSV, { status: 200 });
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const pulse = await buildPulse(mockFetch, 3000, { now: new Date("2026-12-31T08:55:00Z") });
  assert.ok(pulse.derived.microclimate);
  assert.equal(pulse.derived.microclimate.station_count, 4);

  const env = {
    PULSE_BUCKET: {
      async get(key) {
        if (key === "pulse.json") return { async json() { return pulse; } };
        return null;
      },
    },
  };
  const res = await worker.fetch(new Request("https://worker.example/derived/microclimate.geojson"), env, {});
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("Content-Type").includes("application/geo+json"));
  const body = await res.json();
  assert.equal(body.estimated, true);
  assert.equal(body.station_count, 4);
  assert.ok(body.features.length > 20);
}

console.log("test-microclimate: ALL PASS");

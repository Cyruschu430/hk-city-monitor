// microclimate.test.ts — Unit tests for D6 Microclimate Hotspots IDW grid (web/src/lib/microclimate.ts).
// Run: TZ=UTC node src/lib/microclimate.test.ts   (from web/)

import assert from "node:assert/strict";
import {
  MICROCLIMATE_LEGEND,
  buildMicroclimateHotspots,
  classifyTemperatureBand,
  idwInterpolate,
  parse1MinTempCsv,
  parseHeatIndexCsv,
  type HkoStationsFile,
} from "./microclimate.ts";

const STATIONS: HkoStationsFile = {
  fetched_at: "2026-12-31T08:55:00Z",
  stations: [
    { name_en: "Hong Kong Observatory", name_tc: "香港天文台", lat: 22.30194, lon: 114.17417 },
    { name_en: "Sha Tin", name_tc: "沙田", lat: 22.4025, lon: 114.21 },
    { name_en: "Cheung Chau", name_tc: "長洲", lat: 22.20111, lon: 114.02667 },
    { name_en: "Tai Mo Shan", name_tc: "大帽山", lat: 22.41056, lon: 114.12444 },
  ],
};

const TEMP_CSV = [
  "Date time,Automatic Weather Station,Air Temperature(degree Celsius)",
  "202612311650,HK Observatory,33.5",
  "202612311650,Sha Tin,34.2",
  "202612311650,Cheung Chau,27.0",
  "202612311650,Tai Mo Shan,15.5",
].join("\n");

const HEAT_CSV = [
  "Date time,Automatic Weather Station,10 minute mean Hong Kong Heat Index",
  "202612311650,Hong Kong Observatory,32.5",
  "202612311650,Sha Tin,33.1",
].join("\n");

assert.equal(parse1MinTempCsv(TEMP_CSV).observedAt, "2026-12-31T16:50:00+08:00");
assert.equal(parseHeatIndexCsv(HEAT_CSV).readings.length, 2);
assert.equal(classifyTemperatureBand(15).id, "cool");
assert.equal(classifyTemperatureBand(34).id, "very_hot");

// 1) IDW build with 1-min temp + heat index
{
  const out = buildMicroclimateHotspots({
    stations: STATIONS,
    tempCsv: TEMP_CSV,
    heatIndexCsv: HEAT_CSV,
    nowIso: "2026-12-31T08:55:00Z",
  });
  assert.equal(out.estimated, true);
  assert.equal(out.label.tc, "推算");
  assert.equal(out.label.en, "Estimated");
  assert.equal(out.station_count, 4);
  assert.equal(out.heat_index_station_count, 2);
  assert.equal(out.legend.length, MICROCLIMATE_LEGEND.length);
  assert.equal(out.summary.max_temp_c, 34.2);
  assert.equal(out.summary.min_temp_c, 15.5);
  assert.equal(out.summary.max_heat_index, 33.1);
  assert.ok(out.features.length > 20);
  const f = out.features[0]!;
  assert.equal(f.geometry.type, "Polygon");
  const props = f.properties as Record<string, unknown>;
  assert.equal(props["estimated"], true);
  assert.equal(props["station_count"], 4);
}

// 2) Fallback to rhrread Chinese place names when 1-min CSV absent
{
  const out = buildMicroclimateHotspots({
    stations: STATIONS,
    rhrread: {
      updateTime: "2026-12-31T16:02:00+08:00",
      temperature: {
        data: [
          { place: "香港天文台", value: 23 },
          { place: "沙田", value: 24 },
        ],
      },
    },
    nowIso: "2026-12-31T08:55:00Z",
  });
  assert.equal(out.status, "ok");
  assert.equal(out.station_count, 2);
  assert.equal(out.inputs[0]!.id, "hko_rhrread");
  assert.ok(out.features.length > 10);
}

// 3) IDW interpolation sanity + empty state
assert.ok(
  (idwInterpolate(22.30194, 114.17417, [
    { name: "HKO", name_en: "HKO", name_tc: "HKO", lat: 22.30194, lon: 114.17417, value: 30 },
  ])?.value ?? 0) === 30,
);
{
  const empty = buildMicroclimateHotspots({ stations: STATIONS, tempCsv: "", nowIso: "2026-12-31T08:55:00Z" });
  assert.equal(empty.status, "no_stations");
  assert.equal(empty.station_count, 0);
  assert.equal(empty.features.length, 0);
}

console.log("microclimate.test.ts: ALL PASS");

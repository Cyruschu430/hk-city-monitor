// test-slope-risk.mjs — Unit tests for D2 Rain-on-Slope derived layer (worker/src/slopeRisk.js).
// Run: node test/test-slope-risk.mjs   (from worker/)

import assert from "node:assert/strict";
import SLOPE_GRID from "../src/slopeGrid.generated.js";
import {
  SLOPE_GRID_CELL_M,
  SLOPE_HIGH_RAIN_MM,
  SLOPE_MEDIUM_RAIN_MM,
  buildSlopeRisk,
  classifySlopeRisk,
  updateRollingRain24h,
  sumRollingRain24h,
} from "../src/slopeRisk.js";
import { buildPulse } from "../src/pulse.js";
import worker from "../src/index.js";

const SAMPLE_GRID = {
  fetched_at: "2026-12-31T08:54:00Z",
  grid: { cell_m: 500, origin_lat: 22.15, origin_lon: 113.82, dlat: 0.0044991, dlon: 0.0048554 },
  sources: {
    cedd_landslide_incidents: { observedAt: "2026-12-31T08:54:00Z", count: 10854 },
    cedd_man_made_slopes: { observedAt: "2026-12-31T08:54:00Z", count: 61538 },
  },
  cells: [
    {
      cell_id: "hk500-72-29",
      gx: 72,
      gy: 29,
      lat: 22.282,
      lon: 114.172,
      incidents_total: 12,
      last_year: 2024,
      district_tc: "中西區",
      district_en: "Central and Western",
      sample_location: "Mid-Levels, Conduit Road",
    },
    {
      cell_id: "hk500-90-45",
      gx: 90,
      gy: 45,
      lat: 22.354,
      lon: 114.259,
      incidents_total: 2,
      last_year: 2021,
      district_tc: "西貢",
      district_en: "Sai Kung",
      sample_location: "Clear Water Bay Road",
    },
    {
      cell_id: "hk500-35-60",
      gx: 35,
      gy: 60,
      lat: 22.422,
      lon: 113.992,
      incidents_total: 4,
      last_year: 2019,
      district_tc: "屯門",
      district_en: "Tuen Mun",
      sample_location: "Castle Peak Road",
    },
  ],
};

// 1) Generated CEDD grid sanity check
assert.ok(Array.isArray(SLOPE_GRID.cells) && SLOPE_GRID.cells.length >= 1000, "generated CEDD grid populated");
assert.equal(SLOPE_GRID.grid.cell_m, SLOPE_GRID_CELL_M);

// 2) Classification thresholds & strict zero-rain rule
assert.equal(classifySlopeRisk(0, 10), null, "0 mm rain -> null (no feature)");
assert.equal(classifySlopeRisk(-1, 10), null, "negative rain -> null");
assert.equal(classifySlopeRisk(50, 0), null, "0 incidents -> null");
assert.equal(classifySlopeRisk(5, 2), "low");
assert.equal(classifySlopeRisk(SLOPE_MEDIUM_RAIN_MM, 2), "medium");
assert.equal(classifySlopeRisk(15, 5), "medium", "dense historical incidents lower medium threshold");
assert.equal(classifySlopeRisk(SLOPE_HIGH_RAIN_MM, 2), "high");
assert.equal(classifySlopeRisk(70, 5), "high", "dense historical incidents lower high threshold");

// 3) No rain -> NO features
{
  const dryRhrread = {
    updateTime: "2026-12-31T16:00:00+08:00",
    rainfall: {
      endTime: "2026-12-31T15:45:00+08:00",
      data: [
        { place: "中西區", max: 0 },
        { place: "西貢", max: 0 },
        { place: "屯門", max: 0 },
      ],
    },
  };
  const res = buildSlopeRisk({
    grid: SAMPLE_GRID,
    rhrread: dryRhrread,
    nowIso: "2026-12-31T08:05:00Z",
  });
  assert.equal(res.type, "FeatureCollection");
  assert.equal(res.estimated, true);
  assert.equal(res.label.tc, "推算");
  assert.equal(res.label.en, "Estimated");
  assert.equal(res.status, "no_rain");
  assert.equal(res.features.length, 0, "dry weather must emit zero features");
  assert.equal(res.cells.length, 0);
  assert.equal(res.computed_at, "2026-12-31T08:05:00Z");
  assert.ok(res.inputs.some((i) => i.id === "cedd_landslide_incidents"));
  assert.ok(res.inputs.some((i) => i.id === "hko_rhrread"));
}

// 4) Missing rainfall feed -> NO features
{
  const res = buildSlopeRisk({ grid: SAMPLE_GRID, rhrread: null, nowIso: "2026-12-31T08:05:00Z" });
  assert.equal(res.status, "no_rainfall");
  assert.equal(res.features.length, 0);
  assert.equal(res.estimated, true);
}

// 5) Rain in two districts -> only those districts emit Polygon features with required properties
{
  const wetRhrread = {
    updateTime: "2026-12-31T16:00:00+08:00",
    rainfall: {
      endTime: "2026-12-31T15:45:00+08:00",
      data: [
        { place: "中西區", max: 75 },
        { place: "西貢", max: 12 },
        { place: "屯門", max: 0 },
      ],
    },
  };
  const res = buildSlopeRisk({
    grid: SAMPLE_GRID,
    rhrread: wetRhrread,
    warnsum: { WL: { name: "山泥傾瀉警告" } },
    warnsumObservedAt: "2026-12-31T15:50:00+08:00",
    nowIso: "2026-12-31T08:05:00Z",
  });
  assert.equal(res.status, "ok");
  assert.equal(res.landslip_warning_active, true);
  assert.equal(res.features.length, 2, "dry district cell excluded");
  assert.equal(res.summary.high, 1);
  assert.equal(res.summary.low, 1);

  const first = res.features[0];
  assert.equal(first.geometry.type, "Polygon");
  assert.equal(first.geometry.coordinates[0].length, 5);
  assert.equal(first.properties.cell_id, "hk500-72-29");
  assert.equal(first.properties.incidents_total, 12);
  assert.equal(first.properties.last_year, 2024);
  assert.equal(first.properties.rain_24h_mm, 75);
  assert.equal(first.properties.level, "high");
  assert.equal(first.properties.estimated, true);
  assert.equal(first.properties.label.tc, "推算");
  assert.equal(first.properties.computed_at, "2026-12-31T08:05:00Z");
  assert.ok(Array.isArray(first.properties.inputs) && first.properties.inputs.length >= 2);
  assert.ok(res.notice.tc.includes("歷史紀錄 + 今日雨量"));
  assert.ok(!res.notice.tc.includes("預測會塌"));
}

// 6) Rolling 24 h bucket accumulation + expiry
{
  const t1 = new Date("2026-12-30T08:00:00Z"); // 16:00 HKT
  const t2 = new Date("2026-12-30T09:00:00Z"); // 17:00 HKT
  const t3 = new Date("2026-12-31T08:30:00Z"); // >24h after t1, <24h after t2
  let store = updateRollingRain24h(null, { rainfall: { data: [{ place: "中西區", max: 20 }] } }, t1);
  store = updateRollingRain24h(store, { rainfall: { data: [{ place: "中西區", max: 35 }] } }, t2);
  const sumMid = sumRollingRain24h(store, t2);
  assert.equal(sumMid.byDistrict["中西"], 55);
  assert.equal(sumMid.windowHours, 2);
  const sumLater = sumRollingRain24h(store, t3);
  assert.equal(sumLater.byDistrict["中西"], 35, "bucket older than 24 h expired");
  assert.equal(sumLater.windowHours, 1);
}

// 7) Worker integration: /derived/slope_risk.geojson returns GeoJSON with estimated:true
{
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes("dataType=rhrread")) {
      return new Response(
        JSON.stringify({
          updateTime: "2026-12-31T16:00:00+08:00",
          rainfall: { endTime: "2026-12-31T15:45:00+08:00", data: [{ place: "中西區", max: 0 }] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const pulse = await buildPulse(mockFetch, 3000, { slopeGrid: SAMPLE_GRID, now: new Date("2026-12-31T08:05:00Z") });
  assert.ok(pulse.derived.slope_risk, "pulse includes derived.slope_risk");
  assert.equal(pulse.derived.slope_risk.estimated, true);
  assert.equal(pulse.derived.slope_risk.features.length, 0);

  const env = {
    PULSE_BUCKET: {
      async get(key) {
        if (key === "pulse.json") return { async json() { return pulse; } };
        return null;
      },
    },
  };
  const res = await worker.fetch(new Request("https://worker.example/derived/slope_risk.geojson"), env, {});
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("Content-Type").includes("application/geo+json"));
  const body = await res.json();
  assert.equal(body.type, "FeatureCollection");
  assert.equal(body.estimated, true);
  assert.equal(body.label.tc, "推算");
  assert.equal(body.features.length, 0);
}

console.log("test-slope-risk: ALL PASS");

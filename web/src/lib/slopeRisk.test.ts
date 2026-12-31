// slopeRisk.test.ts — Unit tests for D2 Rain-on-Slope derived layer (web/src/lib/slopeRisk.ts).
// Run: TZ=UTC node src/lib/slopeRisk.test.ts   (from web/)

import assert from "node:assert/strict";
import {
  SLOPE_HIGH_RAIN_MM,
  SLOPE_MEDIUM_RAIN_MM,
  buildSlopeRisk,
  classifySlopeRisk,
  normalizeDistrictKey,
  type SlopeGridFile,
} from "./slopeRisk.ts";

const GRID: SlopeGridFile = {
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
  ],
};

// 1) District normalization
assert.equal(normalizeDistrictKey("中西區"), "中西");
assert.equal(normalizeDistrictKey("灣仔"), "灣仔");
assert.equal(normalizeDistrictKey("灣仔區"), "灣仔");

// 2) Thresholds & strict zero-rain rule
assert.equal(classifySlopeRisk(0, 10), null);
assert.equal(classifySlopeRisk(5, 0), null);
assert.equal(classifySlopeRisk(5, 2), "low");
assert.equal(classifySlopeRisk(SLOPE_MEDIUM_RAIN_MM, 2), "medium");
assert.equal(classifySlopeRisk(15, 5), "medium");
assert.equal(classifySlopeRisk(SLOPE_HIGH_RAIN_MM, 2), "high");
assert.equal(classifySlopeRisk(70, 5), "high");

// 3) Dry weather (0 mm) -> zero features
{
  const out = buildSlopeRisk({
    grid: GRID,
    rhrread: {
      updateTime: "2026-12-31T16:00:00+08:00",
      rainfall: {
        endTime: "2026-12-31T15:45:00+08:00",
        data: [
          { place: "中西區", max: 0 },
          { place: "西貢", max: 0 },
        ],
      },
    },
    nowIso: "2026-12-31T08:05:00Z",
  });
  assert.equal(out.status, "no_rain");
  assert.equal(out.estimated, true);
  assert.equal(out.label.tc, "推算");
  assert.equal(out.features.length, 0);
  assert.equal(out.cells.length, 0);
  assert.equal(out.computed_at, "2026-12-31T08:05:00Z");
  assert.ok(out.inputs.some((i) => i.id === "cedd_landslide_incidents"));
  assert.ok(out.inputs.some((i) => i.id === "hko_rhrread"));
}

// 4) Active rain -> only rainy district cells emitted, with 推算 label and honest wording
{
  const out = buildSlopeRisk({
    grid: GRID,
    rhrread: {
      updateTime: "2026-12-31T16:00:00+08:00",
      rainfall: {
        endTime: "2026-12-31T15:45:00+08:00",
        data: [
          { place: "中西區", max: 80 },
          { place: "西貢", max: 0 },
        ],
      },
    },
    nowIso: "2026-12-31T08:05:00Z",
  });
  assert.equal(out.status, "ok");
  assert.equal(out.features.length, 1);
  assert.equal(out.summary.high, 1);
  const feat = out.features[0]!;
  assert.equal(feat.geometry.type, "Polygon");
  const props = feat.properties as Record<string, unknown>;
  assert.equal(props["cell_id"], "hk500-72-29");
  assert.equal(props["incidents_total"], 12);
  assert.equal(props["last_year"], 2024);
  assert.equal(props["rain_24h_mm"], 80);
  assert.equal(props["level"], "high");
  assert.equal(props["estimated"], true);
  assert.ok(out.notice.tc.includes("歷史紀錄 + 今日雨量"));
  assert.ok(!out.notice.tc.includes("預測會塌"));
}

console.log("slopeRisk.test.ts: ALL PASS");

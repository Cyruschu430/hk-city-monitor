// floodRisk.test.ts — Deterministic Flood Risk (D1) unit tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FLOOD_RISK_HIGH_MM,
  FLOOD_RISK_MEDIUM_MM,
  buildFloodRisk,
  parseDsdSites,
  type FloodSitesFile,
} from "./floodRisk.ts";
import { detectCorrelations } from "./correlation.ts";
import type { PulseSnapshot } from "./pulse.ts";

const here = dirname(fileURLToPath(import.meta.url));
const sitesFile = JSON.parse(
  readFileSync(resolve(here, "../../../data/dsd_flood_sites.json"), "utf8"),
) as FloodSitesFile;

assert.equal(sitesFile.sites.length, 30, "expected 4 DSD blackspots + 26 DSD coastal low-lying areas");
assert.equal(sitesFile.sites.filter((s) => s.site_kind === "blackspot").length, 4);
assert.equal(sitesFile.sites.filter((s) => s.site_kind === "low_lying").length, 26);

function makeNowcastCsv(mmPerHalfHour: (lat: number, lon: number) => number, updated = "202612301824"): string {
  const header =
    "Updated Date and Time (in Hong Kong Time),Ending Date and Time (in Hong Kong Time),Latitude (degree),Longitude (degree),Half-hourly Nowcast Accumulated Rainfall (mm)";
  const endings = ["202612301854", "202612301924", "202612301954", "202612302024"];
  const rows = [header];
  for (const ending of endings) {
    for (const s of sitesFile.sites) {
      const mm = mmPerHalfHour(s.lat, s.lon);
      rows.push(`${updated},${ending},${s.lat.toFixed(3)},${s.lon.toFixed(3)},${mm.toFixed(2)}`);
    }
  }
  return rows.join("\n") + "\n";
}

// 1. Synthetic nowcast with 0 mm -> every point is `low` and carries full epistemic metadata.
const dryCsv = makeNowcastCsv(() => 0);
const dry = buildFloodRisk({
  nowcastCsv: dryCsv,
  sites: sitesFile,
  rhrread: { updateTime: "2026-12-30T18:15:00+08:00", rainfall: { data: [{ place: "元朗", max: 0 }] } },
  warnsum: {},
  nowIso: "2026-12-30T10:30:00.000Z",
});

assert.equal(dry.type, "FeatureCollection");
assert.equal(dry.estimated, true);
assert.deepEqual(dry.label, { tc: "推算", en: "Estimated" });
assert.equal(dry.status, "ok");
assert.equal(dry.computed_at, "2026-12-30T10:30:00.000Z");
assert.equal(dry.features.length, 30);
assert.equal(dry.summary.total, 30);
assert.equal(dry.summary.low, 30);
assert.equal(dry.summary.medium, 0);
assert.equal(dry.summary.high, 0);
assert.equal(dry.summary.max_rain_2h_mm, 0);
assert.ok(dry.method.description_tc.includes(String(FLOOD_RISK_HIGH_MM)));
assert.ok(dry.method.description_en.includes(String(FLOOD_RISK_MEDIUM_MM)));

for (const feat of dry.features) {
  const p = feat.properties as Record<string, unknown>;
  assert.equal(p["level"], "low");
  assert.equal(p["rain_2h_mm"], 0);
  assert.equal(p["risk_score"], 0);
  assert.equal(p["estimated"], true);
  assert.deepEqual(p["label"], { tc: "推算", en: "Estimated" });
  assert.equal(p["computed_at"], "2026-12-30T10:30:00.000Z");
  assert.ok(typeof p["method"] === "string" && (p["method"] as string).includes("60 mm"));
  const inputs = p["inputs"] as { id: string; observedAt: string | null }[];
  assert.ok(Array.isArray(inputs) && inputs.length >= 2);
  assert.equal(inputs[0]?.id, "hko_rain_nowcast");
  assert.equal(inputs[0]?.observedAt, "2026-12-30T18:24:00+08:00");
}

// 2. Synthetic nowcast > threshold -> high (and medium for 20-<60 mm).
// Put heavy rain (20 mm/30min x 4 = 80 mm > 60 mm) on northern NT (lat >= 22.44),
// moderate rain (8 mm/30min x 4 = 32 mm) on Kowloon/urban (22.30 <= lat < 22.44),
// and light rain (1 mm/30min x 4 = 4 mm) south of 22.30.
const stormCsv = makeNowcastCsv((lat) => (lat >= 22.44 ? 20 : lat >= 22.3 ? 8 : 1));
const storm = buildFloodRisk({
  nowcastCsv: stormCsv,
  sites: sitesFile,
  warnsum: { WRAINR: { name: "紅色暴雨警告信號" } },
  warnsumObservedAt: "2026-12-30T18:20:00+08:00",
  nowIso: "2026-12-30T10:30:00.000Z",
});

assert.equal(storm.status, "ok");
assert.equal(storm.features.length, 30);
assert.ok(storm.summary.high > 0, "expected >=1 high risk site");
assert.ok(storm.summary.medium > 0, "expected >=1 medium risk site");
assert.ok(storm.summary.low > 0, "expected >=1 low risk site");
assert.equal(storm.summary.high + storm.summary.medium + storm.summary.low, 30);
assert.equal(storm.summary.max_rain_2h_mm, 80);
assert.equal(storm.sites[0]?.level, "high", "highest-risk sites must sort first");
assert.equal(storm.sites[0]?.rain_2h_mm, 80);
assert.equal(storm.sites[0]?.risk_score, 1);

// 500 m buffer mean: two cells within 500 m of Shek Wu Wai (40 mm + 80 mm) / 2 = 60 mm -> high.
const sww = sitesFile.sites.find((s) => s.blackspot_id === "dsd-blackspot-1")!;
const bufCsv = [
  "Updated,Ending,Lat,Lon,Rain",
  ...["202612301854", "202612301924", "202612301954", "202612302024"].flatMap((end) => [
    `202612301824,${end},${sww.lat.toFixed(4)},${sww.lon.toFixed(4)},10.00`,
    `202612301824,${end},${(sww.lat + 0.001).toFixed(4)},${sww.lon.toFixed(4)},20.00`,
  ]),
].join("\n");
const bufOut = buildFloodRisk({ nowcastCsv: bufCsv, sites: [sww], nowIso: "2026-12-30T10:30:00.000Z" });
assert.equal(bufOut.sites.length, 1);
assert.equal(bufOut.sites[0]?.cell_count, 2);
assert.equal(bufOut.sites[0]?.rain_2h_mm, 60);
assert.equal(bufOut.sites[0]?.level, "high");

// 3. Missing / empty nowcast -> ZERO output (never fabricated lows).
for (const badCsv of ["", "   ", "Updated,Ending,Lat,Lon,Rain\n"]) {
  const empty = buildFloodRisk({ nowcastCsv: badCsv, sites: sitesFile, nowIso: "2026-12-30T10:30:00.000Z" });
  assert.equal(empty.estimated, true);
  assert.deepEqual(empty.label, { tc: "推算", en: "Estimated" });
  assert.equal(empty.status, "no_nowcast");
  assert.equal(empty.features.length, 0);
  assert.equal(empty.sites.length, 0);
  assert.equal(empty.summary.total, 0);
  assert.equal(empty.summary.max_rain_2h_mm, null);
}

// 4. Raw CSDI GeoJSON parsing helper works cleanly.
const parsedSites = parseDsdSites(
  {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [114.075, 22.4916] },
        properties: {
          RECORD_ID: "1",
          LOCATION_EN: "Shek Wu Wai",
          LOCATION_TC: "新田石湖圍",
          DISTRICT_EN: "Yuen Long",
          DISTRICT_TC: "元朗",
          FLOODING_BLACKSPOT_SCALE: "3",
          CAUSE_OF_FLOODING_EN: "Low-lying area",
          CAUSE_OF_FLOODING_TC: "低窪地帶",
        },
      },
    ],
  },
  {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [113.8625, 22.2514] },
        properties: { RECORD_ID: "26", LOCATION_EN: "Tai O", LOCATION_TC: "大澳" },
      },
    ],
  },
);
assert.equal(parsedSites.length, 2);
assert.equal(parsedSites[0]?.site_kind, "blackspot");
assert.equal(parsedSites[1]?.site_kind, "low_lying");

// 5. Correlation engine emits a card only when medium/high risk exists.
const basePulse: PulseSnapshot = {
  v: 2,
  generatedAt: "2026-12-30T10:30:00.000Z",
  okCount: 1,
  totalCount: 1,
  feeds: {},
  errors: {},
  attribution: "test",
};
const dryCards = detectCorrelations({ ...basePulse, derived: { flood_risk: dry } });
assert.equal(dryCards.find((c) => c.id === "derived-flood-risk"), undefined);

const stormCards = detectCorrelations({ ...basePulse, derived: { flood_risk: storm } });
const floodCard = stormCards.find((c) => c.id === "derived-flood-risk");
assert.ok(floodCard, "expected derived-flood-risk correlation card on storm");
assert.equal(floodCard.severity, "alert");
assert.ok(floodCard.title.tc.includes("推算"));
assert.ok(floodCard.title.en.includes("Estimated"));

console.log("floodRisk.test.ts: ALL PASS");

#!/usr/bin/env node
// test-flood-risk.mjs — Offline unit tests for D1 Flood Risk (worker/src/floodRisk.js,
// 12-minute cadence in worker/src/pulse.js, and /derived/flood_risk.geojson route).
import assert from "node:assert/strict";
import FLOOD_SITES from "../src/floodSites.generated.js";
import {
  FLOOD_RISK_CADENCE_MS,
  FLOOD_RISK_HIGH_MM,
  FLOOD_RISK_MEDIUM_MM,
  buildFloodRisk,
  shouldRecomputeFloodRisk,
} from "../src/floodRisk.js";
import { buildPulse } from "../src/pulse.js";
import worker from "../src/index.js";

assert.equal(FLOOD_SITES.sites.length, 30, "expected 4 DSD blackspots + 26 DSD low-lying sites");

function syntheticNowcast(mmPerSlotFn, updated = "202612301824") {
  const header =
    "Updated Date and Time (in Hong Kong Time),Ending Date and Time (in Hong Kong Time),Latitude (degree),Longitude (degree),Half-hourly Nowcast Accumulated Rainfall (mm)";
  const endings = ["202612301854", "202612301924", "202612301954", "202612302024"];
  const lines = [header];
  for (const end of endings) {
    for (const s of FLOOD_SITES.sites) {
      lines.push(`${updated},${end},${s.lat.toFixed(3)},${s.lon.toFixed(3)},${mmPerSlotFn(s).toFixed(2)}`);
    }
  }
  return lines.join("\n") + "\n";
}

// 1) Synthetic 0 mm -> every site low, full provenance attached.
{
  const res = buildFloodRisk({
    nowcastCsv: syntheticNowcast(() => 0),
    sites: FLOOD_SITES,
    nowIso: "2026-12-30T10:30:00.000Z",
  });
  assert.equal(res.type, "FeatureCollection");
  assert.equal(res.estimated, true);
  assert.deepEqual(res.label, { tc: "推算", en: "Estimated" });
  assert.equal(res.status, "ok");
  assert.equal(res.features.length, 30);
  assert.equal(res.summary.low, 30);
  assert.equal(res.summary.medium, 0);
  assert.equal(res.summary.high, 0);
  assert.ok(res.method.description_tc.includes(String(FLOOD_RISK_HIGH_MM)));
  assert.ok(res.method.description_en.includes(String(FLOOD_RISK_MEDIUM_MM)));

  for (const f of res.features) {
    assert.equal(f.properties.level, "low");
    assert.equal(f.properties.rain_2h_mm, 0);
    assert.equal(f.properties.estimated, true);
    assert.deepEqual(f.properties.label, { tc: "推算", en: "Estimated" });
    assert.equal(f.properties.computed_at, "2026-12-30T10:30:00.000Z");
    assert.ok(typeof f.properties.method === "string" && f.properties.method.includes("60 mm"));
    assert.ok(Array.isArray(f.properties.inputs) && f.properties.inputs.length >= 2);
    assert.equal(f.properties.inputs[0].id, "hko_rain_nowcast");
    assert.equal(f.properties.inputs[0].observedAt, "2026-12-30T18:24:00+08:00");
  }
}

// 2) Synthetic > threshold -> high (and medium band).
{
  const res = buildFloodRisk({
    nowcastCsv: syntheticNowcast((s) => (s.site_kind === "blackspot" ? 20 : 7.5)),
    sites: FLOOD_SITES,
    nowIso: "2026-12-30T10:30:00.000Z",
  });
  assert.equal(res.status, "ok");
  assert.equal(res.summary.high, 4, "4 blackspots at 80 mm/2h -> high");
  assert.equal(res.summary.medium, 26, "26 low-lying at 30 mm/2h -> medium");
  assert.equal(res.summary.low, 0);
  assert.equal(res.features[0].properties.level, "high");
  assert.equal(res.features[0].properties.rain_2h_mm, 80);
  assert.equal(res.features[0].properties.risk_score, 1);
}

// 3) Missing / empty nowcast -> zero features (honest empty output).
{
  const res = buildFloodRisk({
    nowcastCsv: "",
    sites: FLOOD_SITES,
    nowIso: "2026-12-30T10:30:00.000Z",
  });
  assert.equal(res.estimated, true);
  assert.deepEqual(res.label, { tc: "推算", en: "Estimated" });
  assert.equal(res.status, "no_nowcast");
  assert.equal(res.features.length, 0);
  assert.equal(res.sites.length, 0);
  assert.equal(res.summary.total, 0);
}

// 4) 12-minute recompute cadence in shouldRecomputeFloodRisk & buildPulse.
{
  const t0 = new Date("2026-12-30T10:00:00.000Z");
  const t5 = new Date(t0.getTime() + 5 * 60_000);
  const t12 = new Date(t0.getTime() + FLOOD_RISK_CADENCE_MS);

  assert.equal(shouldRecomputeFloodRisk(null, t0), true);

  let nowcastFetches = 0;
  let activeNowcastCsv = syntheticNowcast(() => 0, "202612301800");

  const fakeFetch = async (url) => {
    if (url.includes("Gridded_rainfall_nowcast.csv")) {
      nowcastFetches += 1;
      if (activeNowcastCsv === null) return new Response("unavailable", { status: 503 });
      return new Response(activeNowcastCsv, { status: 200 });
    }
    if (url.includes("warnsum")) return new Response(JSON.stringify({}));
    if (url.includes("rhrread")) {
      return new Response(JSON.stringify({ updateTime: "2026-12-30T18:00:00+08:00", rainfall: { data: [] } }));
    }
    if (url.includes("get_all_the_roadworks.geojson")) {
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }));
    }
    return new Response("", { status: 404 });
  };

  // Initial pulse at t0 -> fetches nowcast once.
  const p0 = await buildPulse(fakeFetch, 2000, { now: t0 });
  assert.equal(nowcastFetches, 1);
  assert.equal(p0.derived.flood_risk.computed_at, t0.toISOString());
  assert.equal(p0.derived.flood_risk.summary.low, 30);

  // 5 minutes later -> reuses previousFloodRisk without fetching nowcast again.
  assert.equal(shouldRecomputeFloodRisk(p0.derived.flood_risk, t5), false);
  const p5 = await buildPulse(fakeFetch, 2000, { now: t5, previousFloodRisk: p0.derived.flood_risk });
  assert.equal(nowcastFetches, 1, "must NOT refetch nowcast before 12 minutes");
  assert.equal(p5.derived.flood_risk.computed_at, t0.toISOString());

  // 12 minutes later -> recomputes with updated storm nowcast.
  assert.equal(shouldRecomputeFloodRisk(p0.derived.flood_risk, t12), true);
  activeNowcastCsv = syntheticNowcast(() => 20, "202612301812");
  const p12 = await buildPulse(fakeFetch, 2000, { now: t12, previousFloodRisk: p0.derived.flood_risk });
  assert.equal(nowcastFetches, 2, "must refetch nowcast at 12-minute boundary");
  assert.equal(p12.derived.flood_risk.computed_at, t12.toISOString());
  assert.equal(p12.derived.flood_risk.summary.high, 30);

  // Upstream nowcast failure -> honest empty output, error recorded.
  activeNowcastCsv = null;
  const t24 = new Date(t0.getTime() + 2 * FLOOD_RISK_CADENCE_MS);
  const p24 = await buildPulse(fakeFetch, 2000, { now: t24, previousFloodRisk: p12.derived.flood_risk });
  assert.equal(p24.errors.hko_rain_nowcast, "HTTP 503");
  assert.equal(p24.derived.flood_risk.status, "no_nowcast");
  assert.equal(p24.derived.flood_risk.features.length, 0);

  // 5) Worker route GET /derived/flood_risk.geojson serves GeoJSON directly from pulse.
  const fakeEnv = {
    PULSE_BUCKET: {
      async get(key) {
        if (key === "pulse.json") {
          return { json: async () => p12 };
        }
        return null;
      },
    },
  };
  const routeRes = await worker.fetch(new Request("https://worker.local/derived/flood_risk.geojson"), fakeEnv, {});
  assert.equal(routeRes.status, 200);
  assert.ok((routeRes.headers.get("Content-Type") || "").includes("application/geo+json"));
  const geo = await routeRes.json();
  assert.equal(geo.type, "FeatureCollection");
  assert.equal(geo.estimated, true);
  assert.equal(geo.features.length, 30);
  assert.equal(geo.summary.high, 30);
}

console.log("test-flood-risk: ALL PASS");

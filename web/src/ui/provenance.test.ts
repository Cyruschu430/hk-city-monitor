// provenance.test.ts — Offline unit tests for the Panel Provenance Drawer model.
// Runs under TZ=UTC Node ESM with zero DOM dependencies.

import assert from "node:assert/strict";
import { buildProvenanceModel } from "./provenance.ts";
import { degrade, errored, live, LOADING } from "../lib/honesty.ts";
import type { SourceDef } from "../lib/sources.ts";

const now = new Date("2026-12-30T08:00:00.000Z");

const hkoSource: SourceDef = {
  id: "hko_warnsum",
  group: "weather",
  name: "天文台 天氣警告一覽",
  name_en: "HKO Weather Warnings",
  type: "json",
  url: "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc",
  cadence: "as issued",
  fetch: "browser",
  license: "HKSAR Government open data (data.gov.hk terms) — attribution required",
  notes: "CORS allow-origin * so the browser can fetch directly.",
};

// 1) Live direct source
const mLive = buildProvenanceModel(
  {
    panel: {
      id: "warnings_list",
      source: "hko_warnsum",
      title: { tc: "天氣警告", en: "Weather Warnings" },
      cadence_note: { tc: "即時", en: "As issued" },
    },
    source: hkoSource,
    honesty: live(new Date("2026-12-30T07:55:00.000Z")),
  },
  now,
);
assert.equal(mLive.statusTone, "live");
assert.equal(mLive.sourceId, "hko_warnsum");
assert.equal(mLive.catalogueHref, "/sources/#hko_warnsum");
assert.equal(mLive.publisher.en, "HKO Weather Warnings");
assert.ok(mLive.observedStamp.endsWith("15:55"), `expected HKT 15:55, got ${mLive.observedStamp}`);
assert.equal(mLive.isDerived, false);
assert.ok(mLive.fetchMode.en.includes("Direct"));
assert.ok(mLive.license?.includes("data.gov.hk"));

// 2) Stale proxy source reports lag honestly
const proxySource: SourceDef = {
  id: "td_roadworks",
  group: "transport",
  name: "運輸署 道路工程",
  name_en: "TD Roadworks",
  type: "geojson",
  url: "https://resource.data.one.gov.hk/td/roadworks-location/get_all_the_roadworks.geojson",
  cadence: "5 minutes",
  fetch: "proxy",
};
const staleHonesty = degrade(live(new Date("2026-12-30T07:30:00.000Z")), 600, now);
const mStale = buildProvenanceModel(
  {
    panel: {
      id: "road_events_list",
      source: "td_roadworks",
      title: { tc: "道路工程事件鏈", en: "Road Event Chain" },
      cadence_note: { tc: "5 分鐘", en: "5 min" },
    },
    source: proxySource,
    honesty: staleHonesty,
  },
  now,
);
assert.equal(mStale.statusTone, "stale");
assert.equal(mStale.isDerived, true);
assert.ok(mStale.statusLabel.en.includes("Stale"), "stale label must state lag");
assert.ok(mStale.fetchMode.en.includes("Worker proxy"));

// 3) Errored source preserves last-known timestamp and surfaces failure detail
const mErr = buildProvenanceModel(
  {
    panel: {
      id: "flood_risk_list",
      source: "dsd_flooding_blackspots",
      title: { tc: "水浸風險推算", en: "Flood Risk (Est.)" },
      cadence_note: { tc: "12 分鐘", en: "12 min" },
    },
    source: undefined,
    honesty: errored("HTTP 503", new Date("2026-12-30T07:00:00.000Z")),
  },
  now,
);
assert.equal(mErr.statusTone, "error");
assert.equal(mErr.errorDetail, "HTTP 503");
assert.ok(mErr.observedStamp.endsWith("15:00"), `expected HKT 15:00, got ${mErr.observedStamp}`);
assert.equal(mErr.isDerived, true);
assert.equal(mErr.catalogueHref, "/sources/#dsd_flooding_blackspots");

// 4) Loading state has no fabricated timestamp
const mLoad = buildProvenanceModel(
  {
    panel: {
      id: "warnings_list",
      source: "hko_warnsum",
      title: { tc: "天氣警告", en: "Weather Warnings" },
      cadence_note: { tc: "即時", en: "As issued" },
    },
    source: hkoSource,
    honesty: LOADING,
  },
  now,
);
assert.equal(mLoad.statusTone, "loading");
assert.equal(mLoad.observedStamp, "—");

console.log("provenance.test.ts: ALL PASS");

#!/usr/bin/env node
// test-road-events.mjs — Offline synthetic-input unit tests for the Road Event Chain.
// Must pass identically under TZ=UTC.
import assert from "node:assert/strict";
import {
  baselineKeyForHour,
  buildRoadEvents,
  computeHourlyMedians,
  hktDateParts,
  parseIrnSpeedXml,
  updateHourlyBaseline,
} from "../src/roadEvents.js";
import { buildPulse } from "../src/pulse.js";
import { handleMcpRequest } from "../src/mcp.js";

const NOW_ISO = "2026-12-14T14:12:00.000Z"; // 22:12 HKT

// Synthetic road segments near West Kowloon Highway (22.33309, 114.13925) and a distant road > 450 m away.
const SEGMENTS = [
  ["1042", "西九龍公路", "WEST KOWLOON HIGHWAY", [114.1385, 22.3330, 114.1400, 22.3332]], // passes ~10 m from roadworks
  ["1043", "西九龍公路", "WEST KOWLOON HIGHWAY", [114.1400, 22.3332, 114.1425, 22.3335]], // starts ~80 m from roadworks
  ["9001", "吐露港公路", "TOLO HIGHWAY", [114.2050, 22.4290, 114.2080, 22.4310]], // > 10 km away
  ["1099", "荔枝角道", "LAI CHI KOK ROAD", [114.1392, 22.3376, 114.1410, 22.3376]], // ~500 m north (> 300 m)
];

const SYNTHETIC_ROADWORKS = {
  type: "FeatureCollection",
  name: "geotagging",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [114.13925, 22.33309] },
      properties: {
        roadworks_id: "34853",
        datasource: "Highways Department",
        datasource_tc: "路政署",
        workstype: "Routine road maintenance works",
        workstype_tc: "例行道路保養工程",
        starttime: "2026-12-14 22:00",
        endtime: "2026-12-15 06:00",
        district: "Kwai Tsing",
        district_tc: "葵青區",
        roadname: "WEST KOWLOON HIGHWAY",
        roadname_tc: "西九龍公路",
        locdesc: "near Lai Chi Kok Park to Vwalk direction",
        locdesc_tc: "近荔枝角公園往南昌方向",
        bound: "South",
        bound_tc: "南行",
        lane: "Slow",
        lane_tc: "慢線",
        worksstatus: "In Progress",
        worksstatus_tc: "進行中",
        lastupdatetime: "2026-12-14 22:05:00",
      },
    },
  ],
};

const SYNTHETIC_SPEED_XML = `<segment_speed_list>
  <date>2026-12-14</date><time>22:10:00</time>
  <segments>
    <segment><segment_id>1042</segment_id><speed>32.0</speed><valid>Y</valid></segment>
    <segment><segment_id>1043</segment_id><speed>37.0</speed><valid>Y</valid></segment>
    <segment><segment_id>1099</segment_id><speed>18.0</speed><valid>Y</valid></segment>
    <segment><segment_id>9001</segment_id><speed>15.0</speed><valid>Y</valid></segment>
  </segments>
</segment_speed_list>`;

const SYNTHETIC_NEWS_XML = `<body xmlns="http://data.one.gov.hk/td">
  <message>
    <msgID>265901</msgID>
    <ChinText>因道路工程，西九龍公路（往尖沙咀方向）近荔枝角公園的慢線現已封閉。現時上址交通繁忙。</ChinText>
    <EngText>Due to roadworks, slow lane of West Kowloon Highway (Tsim Sha Tsui bound) near Lai Chi Kok Park is closed.</EngText>
    <ReferenceDate>2026/12/14 下午 10:08:00</ReferenceDate>
  </message>
  <message>
    <msgID>265902</msgID>
    <ChinText>因交通意外，龍翔道交通繁忙。</ChinText>
    <EngText>Traffic is busy on Lung Cheung Road due to traffic accident.</EngText>
    <ReferenceDate>2026/12/14 下午 10:09:00</ReferenceDate>
  </message>
</body>`;

// 1) HKT date/hour conversion is deterministic under TZ=UTC
const parts = hktDateParts(new Date("2026-12-14T16:30:00.000Z")); // 2026-12-15 00:30 HKT
assert.equal(parts.dateKey, "2026-12-15");
assert.equal(parts.hour, 0);
assert.equal(baselineKeyForHour(parts.hour), "speed-baseline/hour-00.json");

// 2) 7-day rolling hourly baseline accumulation, pruning, and exact median
let baseline = null;
const dailySamples = [
  ["2026-12-07T14:00:00Z", 50], // day 1 — will be pruned once day 8 lands
  ["2026-12-08T14:00:00Z", 68],
  ["2026-12-09T14:00:00Z", 70],
  ["2026-12-10T14:00:00Z", 72],
  ["2026-12-11T14:00:00Z", 74],
  ["2026-12-12T14:00:00Z", 76],
  ["2026-12-13T14:00:00Z", 78],
  ["2026-12-14T14:00:00Z", 80], // day 8
];
for (const [iso, spd] of dailySamples) {
  baseline = updateHourlyBaseline(baseline, new Map([["1042", spd], ["1043", spd - 4], ["1099", 55], ["9001", 80]]), new Date(iso));
}
assert.equal(baseline.days.length, 7, "baseline must retain at most 7 days");
assert.equal(baseline.days[0], "2026-12-08", "oldest day beyond 7-day window must be pruned");
const { medians, meta } = computeHourlyMedians(baseline);
assert.equal(medians["1042"], 74, "median of [68,70,72,74,76,78,80] must be 74");
assert.equal(medians["1043"], 70);
assert.equal(meta.days, 7);
assert.equal(meta.status, "ready");

// 3) Synthetic roadworks + synthetic speed drop within 300 m + matching news -> event produced
const parsedSpeeds = parseIrnSpeedXml(SYNTHETIC_SPEED_XML);
const resHit = buildRoadEvents({
  roadworks: SYNTHETIC_ROADWORKS,
  speeds: parsedSpeeds.speeds,
  speedObservedAt: parsedSpeeds.observedAt,
  segments: SEGMENTS,
  medians,
  baselineMeta: meta,
  specialTrafficXml: SYNTHETIC_NEWS_XML,
  nowIso: NOW_ISO,
});

assert.equal(resHit.estimated, true);
assert.equal(resHit.label.tc, "推算");
assert.equal(resHit.computed_at, NOW_ISO);
assert.equal(resHit.events.length, 1, "expected 1 road event chain");
assert.equal(resHit.features.length, 1, "expected 1 GeoJSON point feature");

const ev = resHit.events[0];
assert.equal(ev.id, "rw-34853");
assert.equal(ev.kind, "roadworks");
assert.equal(ev.road_name, "西九龍公路");
assert.equal(ev.road_name_en, "WEST KOWLOON HIGHWAY");
assert.deepEqual(ev.segment_ids, ["1042", "1043"], "only segments within 300 m must match (1099 at ~500 m excluded)");
assert.equal(ev.speed_before, 72); // mean of 74 and 70
assert.equal(ev.speed_now, 34.5); // mean of 32 and 37
assert.deepEqual(ev.news_ids, ["265901"], "only Special Traffic News naming West Kowloon Highway should attach");
assert.equal(ev.computed_at, NOW_ISO);
assert.equal(ev.estimated, true);
assert.ok(ev.sources.some((s) => s.id === "td_roadworks" && s.observedAt === "2026-12-14 22:05:00"));
assert.ok(ev.sources.some((s) => s.id === "td_detector_avg_speed" && s.observedAt === "2026-12-14 22:10:00"));
assert.ok(ev.sources.some((s) => s.id === "td_specialtrafficnews"));

// 4) Acceptance rule: NO roadworks -> NO event (even when speeds dropped and news exists)
const resNoRoadworks = buildRoadEvents({
  roadworks: { type: "FeatureCollection", name: "geotagging", features: [] },
  speeds: parsedSpeeds.speeds,
  speedObservedAt: parsedSpeeds.observedAt,
  segments: SEGMENTS,
  medians,
  baselineMeta: meta,
  specialTrafficXml: SYNTHETIC_NEWS_XML,
  nowIso: NOW_ISO,
});
assert.equal(resNoRoadworks.events.length, 0, "no roadworks must produce zero events");
assert.equal(resNoRoadworks.features.length, 0);
assert.equal(resNoRoadworks.inputs.find((i) => i.id === "td_roadworks")?.status, "empty");

// 5) Roadworks within 300 m, but speed did NOT drop below 7-day median -> NO event
const resNoDrop = buildRoadEvents({
  roadworks: SYNTHETIC_ROADWORKS,
  speeds: new Map([["1042", 71.0], ["1043", 69.0]]), // < 15% drop
  speedObservedAt: "2026-12-14 22:10:00",
  segments: SEGMENTS,
  medians,
  baselineMeta: meta,
  specialTrafficXml: SYNTHETIC_NEWS_XML,
  nowIso: NOW_ISO,
});
assert.equal(resNoDrop.events.length, 0, "normal speeds near roadworks must not emit a speed-drop event");

// 6) Roadworks > 300 m from all dropped segments -> NO event
const distantRoadworks = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [114.13925, 22.3420] }, // ~500 m north of 1099 and ~1 km from 1042
      properties: { roadworks_id: "99999", roadname: "WEST KOWLOON HIGHWAY", roadname_tc: "西九龍公路" },
    },
  ],
};
const resFar = buildRoadEvents({
  roadworks: distantRoadworks,
  speeds: parsedSpeeds.speeds,
  speedObservedAt: parsedSpeeds.observedAt,
  segments: SEGMENTS,
  medians,
  baselineMeta: meta,
  specialTrafficXml: SYNTHETIC_NEWS_XML,
  nowIso: NOW_ISO,
});
assert.equal(resFar.events.length, 0, "roadworks beyond 300 m must not link to dropped segments");

// 7) Cold start without 7-day baseline -> never fabricates a baseline, emits 0 events with warming status
const resWarming = buildRoadEvents({
  roadworks: SYNTHETIC_ROADWORKS,
  speeds: parsedSpeeds.speeds,
  speedObservedAt: parsedSpeeds.observedAt,
  segments: SEGMENTS,
  medians: {},
  specialTrafficXml: SYNTHETIC_NEWS_XML,
  nowIso: NOW_ISO,
});
assert.equal(resWarming.events.length, 0);
assert.equal(resWarming.inputs.find((i) => i.id === "td_speed_7d_median")?.status, "warming");

// 8) End-to-end buildPulse + MCP hkcm_traffic_incidents integration
const fakeFetch = async (url) => {
  if (url.includes("get_all_the_roadworks.geojson")) return new Response(JSON.stringify(SYNTHETIC_ROADWORKS));
  if (url.includes("irnAvgSpeed")) return new Response(SYNTHETIC_SPEED_XML);
  if (url.includes("specialtrafficnews")) return new Response(SYNTHETIC_NEWS_XML);
  return new Response("", { status: 404 });
};
const pulse = await buildPulse(fakeFetch, 2000, {
  segments: SEGMENTS,
  medians,
  baselineMeta: meta,
  now: new Date(NOW_ISO),
});
assert.equal(pulse.derived.road_events.events.length, 1);
assert.equal(pulse.derived.road_events.events[0].id, "rw-34853");

const mcpReq = new Request("http://local/mcp", {
  method: "POST",
  body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "hkcm_traffic_incidents" } }),
});
const mcpRes = await (await handleMcpRequest(mcpReq, async () => pulse, (h) => h)).json();
const mcpBody = JSON.parse(mcpRes.result.content[0].text);
assert.equal(mcpBody.roadEventChain.estimated, true);
assert.equal(mcpBody.roadEventChain.events.length, 1);
assert.equal(mcpBody.roadEventChain.events[0].id, "rw-34853");

console.log("test-road-events: ALL PASS");

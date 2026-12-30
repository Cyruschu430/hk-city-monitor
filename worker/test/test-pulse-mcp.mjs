#!/usr/bin/env node
// test-pulse-mcp.mjs — Offline unit test for worker/src/pulse.js and worker/src/mcp.js.
import assert from "node:assert/strict";
import { buildPulse, extractAtmosphere, historyKeyFor } from "../src/pulse.js";
import { handleMcpRequest } from "../src/mcp.js";

const mockData = {
  warnsum: { WFIRE: { name: "火災危險警告", issueTime: "2026-12-27T12:00:00+08:00" } },
  rhrread: {
    updateTime: "2026-12-27T19:00:00+08:00",
    temperature: { data: [{ place: "香港天文台", value: 21 }] },
    rainfall: { data: [{ place: "沙田", max: 12 }] },
  },
  ae_waiting: { updateTime: "2026年12月27日 下午7時00分", waitTime: [{ hospName: "瑪麗醫院", t45p50: "2 小時" }] },
  cp_queue: { LWS: { arrQueue: 15, depQueue: 20 } },
  aqhi: [{ station: "Central", aqhi: 4, health_risk: "Moderate", publish_date: "2026-12-27T19:00:00" }],
  vis: "Date time,Automatic Weather Station,10-Minute Mean Visibility(km)\n202612271900,Chek Lap Kok,18\n",
  lhl: "日期時間,類別,區域,閃電次數\n202612271900-202612271959,雲對地,新界東,3\n202612271900-202612271959,雲對地,大嶼山,2\n202612271900-202612271959,雲對地,香港境內,5\n202612271900-202612271959,雲間,香港境內,9\n",
  spd: "<segment_speed_list><segments><segment><segment_id>1</segment_id><speed>15.0</speed><valid>Y</valid></segment><segment><segment_id>2</segment_id><speed>65.0</speed><valid>Y</valid></segment></segments></segment_speed_list>",
  tdn: "<list><message><ChinText>龍翔道交通繁忙</ChinText><ReferenceDate>2026-12-27 19:00</ReferenceDate></message></list>",
};

const fakeFetch = async (url) => {
  if (url.includes("warnsum")) return new Response(JSON.stringify(mockData.warnsum));
  if (url.includes("rhrread")) return new Response(JSON.stringify(mockData.rhrread));
  if (url.includes("aedwtdata2")) return new Response(JSON.stringify(mockData.ae_waiting));
  if (url.includes("CPQueueTimeR")) return new Response(JSON.stringify(mockData.cp_queue));
  if (url.includes("aqhi-individual")) return new Response(JSON.stringify(mockData.aqhi));
  if (url.includes("LTMV")) return new Response(mockData.vis);
  if (url.includes("LHL")) return new Response(mockData.lhl);
  if (url.includes("irnAvgSpeed")) return new Response(mockData.spd);
  if (url.includes("specialtrafficnews")) return new Response(mockData.tdn);
  if (url.includes("get_all_the_roadworks.geojson")) {
    return new Response(JSON.stringify({ type: "FeatureCollection", name: "geotagging", features: [] }));
  }
  if (url.includes("Gridded_rainfall_nowcast.csv")) {
    return new Response(
      "Updated,Ending,Lat,Lon,Rain\n202612271900,202612271930,22.492,114.075,0.00\n",
    );
  }
  return new Response("", { status: 404 });
};

const pulse = await buildPulse(fakeFetch, 2000);
assert.equal(pulse.v, 2);
assert.ok(pulse.okCount >= 10, `expected >=10 ok feeds, got ${pulse.okCount}`);
assert.equal(pulse.feeds.hko_rhrread.observedAt, "2026-12-27T19:00:00+08:00");
assert.equal(pulse.derived.road_events.estimated, true);
assert.equal(pulse.derived.road_events.events.length, 0);
assert.equal(pulse.derived.flood_risk.estimated, true);
assert.ok(pulse.derived.flood_risk.features.length >= 1);

const atmo = extractAtmosphere(pulse);
assert.equal(atmo.tempC, 21);
assert.equal(atmo.maxDistrictRainMm, 12);
assert.equal(atmo.visibilityKm, 18);
assert.equal(atmo.lightningPastHour, 5);
assert.equal(atmo.lightningByRegion["新界東"], 3);
assert.equal(atmo.lightningByRegion["大嶼山"], 2);
assert.equal(atmo.roadSpeed.validSegments, 2);
assert.equal(atmo.roadSpeed.avgKmh, 40);
assert.deepEqual(atmo.warnings, ["WFIRE"]);

assert.equal(historyKeyFor(new Date("2026-12-27T12:17:00Z")), "history/2026-12-27/2015.json");

const callMcp = async (payload) => {
  const req = new Request("http://local/mcp", { method: "POST", body: JSON.stringify(payload) });
  const res = await handleMcpRequest(req, async () => pulse, (h) => h);
  return res.json();
};

const init = await callMcp({ jsonrpc: "2.0", id: 1, method: "initialize" });
assert.equal(init.result.serverInfo.name, "hk-city-monitor");

const list = await callMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
assert.ok(list.result.tools.length >= 6);

const resPulse = await callMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "hkcm_city_pulse" } });
const parsed = JSON.parse(resPulse.result.content[0].text);
assert.equal(parsed.atmosphere.tempC, 21);
assert.equal(parsed.maxAqhi.station, "Central");

const resLink = await callMcp({
  jsonrpc: "2.0",
  id: 4,
  method: "tools/call",
  params: { name: "hkcm_twin_link", arguments: { lat: 22.29, lon: 114.17, view: "3d", mode: "traffic" } },
});
const link = JSON.parse(resLink.result.content[0].text);
assert.ok(link.url.includes("view=3d") && link.url.includes("mode=traffic"));

console.log("test-pulse-mcp: ALL PASS");

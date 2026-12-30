// roadEvents.test.ts — Offline synthetic-input unit test for the Road Event Chain
// and its correlation card integration. Runs directly under Node with TZ=UTC.
import assert from "node:assert/strict";
import { buildRoadEvents, buildRoadEventsFromXml, type RoadSegmentInput } from "./roadEvents.ts";
import { detectCorrelations } from "./correlation.ts";
import type { PulseSnapshot } from "./pulse.ts";

const NOW_ISO = "2026-12-14T14:12:00.000Z";

const SEGMENTS: RoadSegmentInput[] = [
  { id: "1042", tc: "西九龍公路", en: "WEST KOWLOON HIGHWAY", coords: [[114.1385, 22.333], [114.14, 22.3332]] },
  { id: "1043", tc: "西九龍公路", en: "WEST KOWLOON HIGHWAY", coords: [[114.14, 22.3332], [114.1425, 22.3335]] },
  { id: "1099", tc: "荔枝角道", en: "LAI CHI KOK ROAD", coords: [[114.1392, 22.3376], [114.141, 22.3376]] },
];

const MEDIANS: Record<string, number> = { "1042": 74, "1043": 70, "1099": 55 };

const SYNTHETIC_ROADWORKS: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [114.13925, 22.33309] },
      properties: {
        roadworks_id: "34853",
        roadname: "WEST KOWLOON HIGHWAY",
        roadname_tc: "西九龍公路",
        district: "Kwai Tsing",
        district_tc: "葵青區",
        lane: "Slow",
        lane_tc: "慢線",
        worksstatus: "In Progress",
        worksstatus_tc: "進行中",
        lastupdatetime: "2026-12-14 22:05:00",
      },
    },
  ],
};

const SPEED_XML = `<segment_speed_list><date>2026-12-14</date><time>22:10:00</time><segments>
  <segment><segment_id>1042</segment_id><speed>32.0</speed><valid>Y</valid></segment>
  <segment><segment_id>1043</segment_id><speed>37.0</speed><valid>Y</valid></segment>
  <segment><segment_id>1099</segment_id><speed>18.0</speed><valid>Y</valid></segment>
</segments></segment_speed_list>`;

const NEWS_XML = `<body xmlns="http://data.one.gov.hk/td">
  <message>
    <msgID>265901</msgID>
    <ChinText>因道路工程，西九龍公路慢線封閉。</ChinText>
    <EngText>Slow lane of West Kowloon Highway closed due to roadworks.</EngText>
    <ReferenceDate>2026/12/14 下午 10:08:00</ReferenceDate>
  </message>
</body>`;

// 1) Synthetic roadworks + speed drop -> produces event with 推算 / estimated:true and matching news
const hit = buildRoadEventsFromXml(SYNTHETIC_ROADWORKS, SPEED_XML, SEGMENTS, MEDIANS, NEWS_XML, NOW_ISO);
assert.equal(hit.estimated, true);
assert.equal(hit.label.tc, "推算");
assert.equal(hit.events.length, 1);
assert.equal(hit.features.length, 1);

const ev = hit.events[0]!;
assert.equal(ev.id, "rw-34853");
assert.equal(ev.kind, "roadworks");
assert.equal(ev.road_name, "西九龍公路");
assert.deepEqual(ev.segment_ids, ["1042", "1043"]);
assert.equal(ev.speed_before, 72);
assert.equal(ev.speed_now, 34.5);
assert.deepEqual(ev.news_ids, ["265901"]);
assert.equal(ev.computed_at, NOW_ISO);
assert.equal(ev.estimated, true);

// 2) No roadworks -> no event (no false closure)
const empty = buildRoadEventsFromXml(
  { type: "FeatureCollection", features: [] },
  SPEED_XML,
  SEGMENTS,
  MEDIANS,
  NEWS_XML,
  NOW_ISO,
);
assert.equal(empty.events.length, 0);
assert.equal(empty.features.length, 0);

// 3) Roadworks present, but speed did NOT drop below 7-day median -> no event
const noDrop = buildRoadEvents({
  roadworks: SYNTHETIC_ROADWORKS,
  speeds: new Map([["1042", 70], ["1043", 68]]),
  speedObservedAt: "2026-12-14 22:10:00",
  segments: SEGMENTS,
  medians: MEDIANS,
  specialTrafficXml: NEWS_XML,
  nowIso: NOW_ISO,
});
assert.equal(noDrop.events.length, 0);

// 4) Correlation engine surfaces a 推算 card when events exist and omits it when empty
const basePulse: PulseSnapshot = {
  v: 2,
  generatedAt: NOW_ISO,
  okCount: 2,
  totalCount: 2,
  feeds: {},
  errors: {},
  derived: { road_events: hit },
  attribution: "test",
};
const cardsWithEvent = detectCorrelations(basePulse);
const chainCard = cardsWithEvent.find((c) => c.id === "road-event-chain");
assert.ok(chainCard, "expected road-event-chain correlation card");
assert.ok(chainCard.title.tc.includes("推算"));
assert.ok(chainCard.title.en.includes("Estimated"));

const cardsEmpty = detectCorrelations({ ...basePulse, derived: { road_events: empty } });
assert.equal(cardsEmpty.find((c) => c.id === "road-event-chain"), undefined);

console.log("roadEvents.test.ts: ALL PASS");

// typhoonScenario.test.ts — unit tests for D4 Typhoon Scenario Panel assembly.
// Covers BOTH populated feeds (with/without D1 flood risk, TC & EN, district filtering)
// and empty / dead / unavailable feeds (honest empty states, zero fake data, TZ=UTC safe).

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildTyphoonScenario,
  extractTyphoonShelters,
  findNearestShelter,
  summarizeFlightDisruptions,
  type TyphoonScenarioInputs,
} from "./typhoonScenario.ts";
import { buildFloodRisk, type FloodSitesFile } from "./floodRisk.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_DSD_SITES = JSON.parse(
  readFileSync(resolve(HERE, "../../../data/dsd_flood_sites.json"), "utf8"),
) as FloodSitesFile;

function sampleSheltersFc(): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: 1,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [114.155, 22.244],
              [114.160, 22.244],
              [114.160, 22.248],
              [114.155, 22.248],
              [114.155, 22.244],
            ],
          ],
        },
        properties: {
          OBJECTID: 1,
          OBJNAM: "Aberdeen West Typhoon Shelter",
          INFORM: "Vessels > 30.4m prohibited. Max speed 5 knots.",
        },
      },
      {
        type: "Feature",
        id: 6,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [114.020, 22.204],
              [114.028, 22.204],
              [114.028, 22.210],
              [114.020, 22.210],
              [114.020, 22.204],
            ],
          ],
        },
        properties: {
          OBJECTID: 6,
          OBJNAM: "Cheung Chau Typhoon Shelter",
          INFORM: "Vessels > 50m prohibited. Max speed 5 knots.",
        },
      },
      {
        type: "Feature",
        id: 2,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [114.205, 22.460],
              [114.212, 22.460],
              [114.212, 22.466],
              [114.205, 22.466],
              [114.205, 22.460],
            ],
          ],
        },
        properties: {
          OBJECTID: 2,
          OBJNAM: "Shuen Wan Typhoon Shelter",
          INFORM: "Max speed 5 knots.",
        },
      },
    ],
  };
}

function samplePopulatedInputs(lang: "tc" | "en", withD1: boolean): TyphoonScenarioInputs {
  const floodRisk = withD1
    ? buildFloodRisk({
        nowcastCsv: [
          "Date,EndTime,Latitude,Longitude,Rainfall(mm)",
          // Heavy rain over Cheung Chau / Islands (>60 mm total across 4 horizons -> high)
          "202612301900,202612301930,22.205,114.026,20.0",
          "202612301900,202612302000,22.205,114.026,20.0",
          "202612301900,202612302030,22.205,114.026,15.0",
          "202612301900,202612302100,22.205,114.026,15.0",
          // Moderate rain over South Horizons (25 mm -> medium)
          "202612301900,202612301930,22.236,114.151,10.0",
          "202612301900,202612302000,22.236,114.151,15.0",
        ].join("\n"),
        sites: REAL_DSD_SITES,
        nowIso: "2026-12-30T11:05:00Z",
      })
    : null;

  return {
    warnsum: {
      status: "ok",
      data: {
        WTCSGNL: {
          name: "熱帶氣旋警告信號",
          code: "TC8NE",
          type: "八號東北烈風或暴風信號",
          issueTime: "2026-12-30T18:20:00+08:00",
          updateTime: "2026-12-30T18:45:00+08:00",
        },
      },
    },
    swt: {
      status: "ok",
      data: [
        {
          desc: "預料未來數小時本港風勢進一步增強，低窪地區可能出現海水倒灌。",
          updateTime: "2026-12-30T18:50:00+08:00",
        },
      ],
    },
    dsdSites: {
      status: "ok",
      data: REAL_DSD_SITES,
    },
    floodRisk,
    shelters: {
      status: "ok",
      data: sampleSheltersFc(),
      observedAt: "2026-12-30T10:00:00Z",
    },
    hkkf: {
      status: "ok",
      observedAt: "2026-12-30T19:40:00+08:00",
      data: [
        {
          route_id: 2,
          name_tc: "中環往來榕樹灣",
          name_en: "Central<=>Yung Shue Wan",
          origin_tc: "中環",
          origin_en: "Central",
          destination_tc: "榕樹灣",
          destination_en: "Yung Shue Wan",
          nextEtaIso: "2026-12-30T19:56:00+08:00",
          etaCount: 1,
          generatedTimestamp: "2026-12-30T19:40:00+08:00",
        },
        {
          route_id: 4,
          name_tc: "坪洲往來喜靈洲",
          name_en: "Peng Chau<=>Hei Ling Chau",
          origin_tc: "坪洲",
          origin_en: "Peng Chau",
          destination_tc: "喜靈洲",
          destination_en: "Hei Ling Chau",
          nextEtaIso: null,
          etaCount: 0,
          generatedTimestamp: "2026-12-30T19:40:00+08:00",
        },
      ],
    },
    sunferry: {
      status: "unavailable",
      observedAt: null,
      note: lang === "tc" ? "新渡輪（sunferry_eta）：暫無實時資料（來源標記待修）" : "Sun Ferry (sunferry_eta): unavailable",
    },
    flights: {
      status: "ok",
      data: [
        {
          date: "2026-12-30",
          lastUpdatedTime: "2026-12-30T19:35:00+08:00",
          list: [
            { time: "19:40", flight: [{ no: "CX 500" }], status: "Cancelled", origin: ["NRT"] },
            { time: "20:05", flight: [{ no: "HX 608" }], status: "Delayed 21:30", origin: ["KIX"] },
            { time: "20:15", flight: [{ no: "UO 622" }], status: "Est at 20:15", origin: ["HND"] },
          ],
        },
      ],
    },
    aeWaiting: {
      status: "ok",
      data: {
        updateTime: "2026年12月30日 下午7時30分",
        waitTime: [
          { hospName: "長洲醫院", t45p50: "0.5 小時", t45p95: "1 小時" },
          { hospName: "瑪麗醫院", t45p50: "3.5 小時", t45p95: "6 小時" },
          { hospName: "屯門醫院", t45p50: "7 小時", t45p95: "9 小時" },
        ],
      },
    },
    lang,
  };
}

// --- Test 1: Populated path WITH D1 floodRisk (TC) ---
{
  const out = buildTyphoonScenario(samplePopulatedInputs("tc", true));
  assert.equal(out.shelters.length, 3, "should extract 3 shelters from polygon GeoJSON");
  assert.equal(out.shelters[0]!.name_tc, "香港仔西避風塘");

  // 7 territory-wide source summary cards + district rows
  const byId = new Map(out.cards.map((c) => [c.id, c]));
  assert.ok(byId.get("warnsum")!.title.includes("八號東北烈風或暴風信號"), "warnsum shows TC8");
  assert.ok(byId.get("warnsum")!.time.includes("2026-12-30 18:45"), "warnsum keeps HKO HKT timestamp");
  assert.equal(byId.get("warnsum")!.ok, false);

  assert.ok(byId.get("swt")!.sub.includes("海水倒灌"), "swt includes tip text");
  assert.ok(byId.get("swt")!.time.includes("2026-12-30 18:50"), "swt keeps HKO HKT timestamp");

  // D1 referenced -> MUST retain 推算 label AND both publisher timestamps
  const lowCard = byId.get("low_lying")!;
  assert.equal(lowCard.estimated, true, "low_lying marks estimated when D1 is used");
  assert.ok(lowCard.title.includes("推算"), "low_lying title retains 推算 label");
  assert.ok(lowCard.title.includes("26 點"), "low_lying references all 26 DSD points");
  assert.ok(lowCard.time.includes("2026-12-30 19:00"), "low_lying keeps HKO nowcast HKT timestamp");
  assert.ok(lowCard.time.includes("2026-12-30 18:43"), "low_lying keeps DSD snapshot HKT timestamp");

  // Shelters, ferries, flights, A&E each keep their own publisher timestamps
  assert.ok(byId.get("shelters")!.title.includes("3 個"), "shelters count matches input");
  assert.ok(byId.get("shelters")!.time.includes("2026-12-30 18:00"), "shelters keeps MD timestamp");

  assert.ok(byId.get("ferry")!.title.includes("1/2"), "HKKF reports 1/2 routes with upcoming sailings");
  assert.ok(byId.get("ferry")!.time.includes("2026-12-30 19:40"), "ferry keeps HKKF generated_timestamp");

  assert.ok(byId.get("flights")!.title.includes("取消 1"), "flights counts cancelled");
  assert.ok(byId.get("flights")!.title.includes("延誤 1"), "flights counts delayed");
  assert.ok(byId.get("flights")!.time.includes("2026-12-30 19:35"), "flights keeps HKIA lastUpdatedTime");

  assert.ok(byId.get("ae")!.title.includes("最長 7 小時"), "A&E highlights longest wait");
  assert.ok(byId.get("ae")!.time.includes("2026-12-30 19:30"), "A&E keeps HA Chinese updateTime in HKT");

  // District assembly: Islands has D1 high risk (Cheung Chau 70mm) -> sorted FIRST
  assert.ok(out.districts.length >= 12, "all districts with low-lying/shelter/A&E represented");
  assert.equal(out.districts[0]!.district_tc, "離島區", "highest D1 estimated risk district sorts first");
  assert.equal(out.districts[0]!.d1High, 1);
  assert.equal(out.districts[0]!.nearestShelter?.name_tc, "長洲避風塘");

  const islandsCard = byId.get("district-islands")!;
  assert.ok(islandsCard.title.includes("推算"), "district card retains 推算 label when D1 present");
  assert.ok(islandsCard.sub.includes("長洲醫院"), "district card includes local A&E");
  assert.ok(islandsCard.sub.includes("中環往來榕樹灣"), "district card includes serving ferry");
  assert.ok(islandsCard.time.includes("2026-12-30 19:30"), "district card preserves HA timestamp");
  assert.ok(islandsCard.time.includes("2026-12-30 19:40"), "district card preserves HKKF timestamp");

  // Every card has a non-empty time stamp string
  for (const item of out.items) {
    assert.ok(item.time && item.time.trim().length > 0, `card missing timestamp: ${item.title}`);
  }
  console.log("✓ populated TC path (with D1 Estimated label + per-card timestamps)");
}

// --- Test 2: Populated path WITHOUT D1 (pure DSD reference, no Estimated badge) + EN mode ---
{
  const out = buildTyphoonScenario(samplePopulatedInputs("en", false));
  const byId = new Map(out.cards.map((c) => [c.id, c]));
  const lowCard = byId.get("low_lying")!;
  assert.equal(lowCard.estimated, false, "without D1, low_lying must NOT be marked estimated");
  assert.ok(lowCard.title.includes("26 DSD reference sites"), "EN lists 26 DSD sites");
  assert.ok(!lowCard.title.includes("Estimated"), "no Estimated badge when D1 is absent");

  // With D1 in EN mode -> uses Estimated (not 推算)
  const outD1En = buildTyphoonScenario(samplePopulatedInputs("en", true));
  const lowD1En = outD1En.cards.find((c) => c.id === "low_lying")!;
  assert.equal(lowD1En.estimated, true);
  assert.ok(lowD1En.title.includes("Estimated"), "EN D1 retains Estimated label");
  assert.ok(!/[\u4e00-\u9fff]/.test(lowD1En.title), "EN low_lying title has no stray CJK");
  console.log("✓ populated EN path (with and without D1)");
}

// --- Test 3: District search filter ---
{
  const base = samplePopulatedInputs("tc", false);
  const filtered = buildTyphoonScenario({ ...base, districtQuery: "南區" });
  assert.equal(filtered.districts.length, 1);
  assert.equal(filtered.districts[0]!.district_tc, "南區");

  const miss = buildTyphoonScenario({ ...base, districtQuery: "不存在地區XYZ" });
  assert.equal(miss.districts.length, 0);
  assert.ok(miss.cards.some((c) => c.id === "district-none" && c.empty), "unmatched search shows honest empty card");
  console.log("✓ district search filter (hit & miss)");
}

// --- Test 4: Empty / failed feeds path (zero fake data, honest empty states) ---
{
  const emptyInputs: TyphoonScenarioInputs = {
    warnsum: { status: "ok", data: {} },
    swt: { status: "ok", data: [] },
    dsdSites: { status: "error", data: null, error: "HTTP 503" },
    floodRisk: null,
    shelters: { status: "error", data: null, error: "timeout" },
    hkkf: { status: "error", data: null, error: "network error" },
    sunferry: { status: "unavailable", observedAt: null },
    flights: { status: "unavailable", data: null },
    aeWaiting: { status: "error", data: null, error: "HTTP 500" },
    lang: "tc",
  };
  const out = buildTyphoonScenario(emptyInputs);
  assert.equal(out.observedAt, null, "empty/failed feeds must not invent observedAt");
  assert.equal(out.districts.length, 0, "no fake district rows when all geo/district feeds failed");
  assert.equal(out.cards.length, 7, "all 7 source cards still render honest empty/unavailable states");
  for (const c of out.cards) {
    assert.equal(c.empty, true, `card ${c.id} should be marked empty`);
    assert.equal(c.observedAt, null, `card ${c.id} must not invent observedAt`);
    assert.ok(c.time.length > 0, `card ${c.id} still names its publisher status`);
  }
  assert.ok(out.cards.find((c) => c.id === "warnsum")!.title.includes("現時無生效天氣警告"));
  assert.ok(out.cards.find((c) => c.id === "swt")!.title.includes("現時無特別天氣提示"));
  assert.ok(out.cards.find((c) => c.id === "flights")!.sub.includes("Worker"));
  console.log("✓ empty / failed feeds path (honest empty states, zero fake data)");
}

// --- Test 5: Quiet flights feed (0 disruptions) & shelter nearest lookup ---
{
  const quiet = summarizeFlightDisruptions([
    {
      date: "2026-12-30",
      lastUpdatedTime: "2026-12-30T19:45:00+08:00",
      list: [{ time: "20:00", flight: [{ no: "CX 101" }], status: "At gate 19:50", origin: ["SYD"] }],
    },
  ]);
  assert.equal(quiet.totalChecked, 1);
  assert.equal(quiet.cancelled, 0);
  assert.equal(quiet.delayed, 0);
  assert.ok(quiet.observedAt !== null);

  const shelters = extractTyphoonShelters(sampleSheltersFc());
  const near = findNearestShelter(22.245, 114.157, shelters);
  assert.equal(near?.shelter.name_en, "Aberdeen West Typhoon Shelter");
  assert.equal(findNearestShelter(22.245, 114.157, []), null);
  console.log("✓ flight disruption summary & nearest shelter helpers");
}

console.log("typhoonScenario.test.ts: ALL PASS");

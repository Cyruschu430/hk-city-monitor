// parkingFinder.test.ts — Unit tests for D5 Parking & EV Finder (web/src/lib/parkingFinder.ts).
// Run: TZ=UTC node src/lib/parkingFinder.test.ts   (from web/)

import assert from "node:assert/strict";
import {
  findNearestParking,
  parseDevbKeCarparks,
  parseHkTimestampMs,
  parseOgcioVacancyMap,
  parseVacancyStrict,
} from "./parkingFinder.ts";

// 1) Strict vacancy parsing: unknown != 0
assert.equal(parseVacancyStrict(null), null);
assert.equal(parseVacancyStrict(undefined), null);
assert.equal(parseVacancyStrict(""), null);
assert.equal(parseVacancyStrict(-1), null, "TD -1 sentinel must be unknown (null), never 0");
assert.equal(parseVacancyStrict(0), 0, "explicit 0 means confirmed full");
assert.equal(parseVacancyStrict(42), 42);

// 2) HKT timestamp parsing works under TZ=UTC
{
  const parsed = parseHkTimestampMs("2026-12-31 15:16:22");
  assert.equal(parsed.iso, "2026-12-31T15:16:22+08:00");
  assert.equal(parsed.ms, Date.parse("2026-12-31T07:16:22Z"));
}

// 3) DEVB Kowloon East + OGCIO join + unknown != 0 + EPD EV matcher + ranking
{
  const devbKeRaw = {
    results: [
      {
        _id: 12,
        name: "Amoy Plaza",
        privateCar: { space: 389 },
        coordinates: [114.216753, 22.324701] as [number, number],
      },
      {
        _id: 30,
        name: "Telford Plaza D Carpark",
        privateCar: { space: 70 },
        coordinates: [114.212043, 22.322289] as [number, number],
      },
      {
        _id: 99,
        name: "Zero Space Park",
        privateCar: { space: 50 },
        coordinates: [114.214, 22.323] as [number, number],
      },
    ],
  };

  const ogcioVacancyRaw = {
    results: [
      {
        park_Id: "12",
        privateCar: [{ vacancy_type: "A", vacancy: 39, vacancyEV: 2, lastupdate: "2026-12-31 15:16:22" }],
      },
      {
        park_Id: "30",
        // -1 sentinel = unknown, NEVER 0
        privateCar: [{ vacancy_type: "A", vacancy: -1, lastupdate: "2026-12-31 15:10:00" }],
      },
      {
        park_Id: "99",
        privateCar: [{ vacancy_type: "A", vacancy: 0, lastupdate: "2026-12-31 15:12:00" }],
      },
    ],
  };

  const evChargersGeo: GeoJSON.FeatureCollection = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [114.2168, 22.32475] },
        properties: { location_tc: "淘大商場", location_en: "Amoy Plaza", total: 12, quick: 4, fast: 2, medium: 6, std: 0 },
      },
    ],
  };

  const ogcioMap = parseOgcioVacancyMap(ogcioVacancyRaw);
  const keParks = parseDevbKeCarparks(devbKeRaw, ogcioMap);
  assert.equal(keParks.length, 3);
  const telford = keParks.find((p) => p.name.includes("Telford"))!;
  assert.equal(telford.vacancy, null, "negative sentinel must stay null, never 0");
  assert.equal(telford.vacancy_known, false);
  assert.equal(telford.observedAt, "2026-12-31T15:10:00+08:00");

  const result = findNearestParking({
    center: { lat: 22.3235, lon: 114.2145 },
    radiusM: 2000,
    devbKeRaw,
    ogcioVacancyRaw,
    evChargersGeo,
  });

  assert.equal(result.within_radius_count, 3);
  assert.equal(result.items.length, 3);
  // Ranking: Amoy (vacancy 39) first, Telford (unknown) second, Zero Space Park (confirmed full 0) last
  assert.equal(result.items[0]!.name, "Amoy Plaza");
  assert.equal(result.items[0]!.vacancy, 39);
  assert.equal(result.items[0]!.vacancy_known, true);
  assert.equal(result.items[0]!.ev_chargers_total, 12);
  assert.equal(result.items[0]!.ev_source, "epd_ev_chargers");
  assert.equal(result.items[0]!.source, "ogcio_carpark_vacancy");
  assert.equal(result.items[0]!.observedAt, "2026-12-31T15:16:22+08:00");
  assert.ok(result.items[0]!.distance_m >= 0 && result.items[0]!.distance_m < 500);

  assert.equal(result.items[1]!.name, "Telford Plaza D Carpark");
  assert.equal(result.items[1]!.vacancy, null);
  assert.equal(result.items[1]!.vacancy_known, false);
  assert.equal(result.items[1]!.vacancy_display.tc, "未知");
  assert.equal(result.items[1]!.vacancy_display.en, "Unknown");
  assert.equal(result.items[1]!.source, "devb_ke_carparks");

  assert.equal(result.items[2]!.name, "Zero Space Park");
  assert.equal(result.items[2]!.vacancy, 0);
  assert.equal(result.items[2]!.vacancy_known, true);
  assert.equal(result.items[2]!.vacancy_display.en, "Full (0)");

  // EV query filters to parks with nearby EPD EV chargers or live EV vacancy
  const evOnly = findNearestParking({
    center: { lat: 22.3235, lon: 114.2145 },
    radiusM: 2000,
    query: "EV",
    devbKeRaw,
    ogcioVacancyRaw,
    evChargersGeo,
  });
  assert.equal(evOnly.items.length, 1);
  assert.equal(evOnly.items[0]!.name, "Amoy Plaza");
}

// 4) Empty / missing feeds -> honest empty list
{
  const empty = findNearestParking({ center: { lat: 22.3, lon: 114.17 }, radiusM: 1000 });
  assert.equal(empty.items.length, 0);
  assert.equal(empty.total_candidates, 0);
}

console.log("parkingFinder.test.ts: ALL PASS");

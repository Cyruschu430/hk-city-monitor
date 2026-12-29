import assert from "node:assert/strict";
import { advanceAlongRoad, createRoadSnapper } from "./roadSnap.ts";

// Two connected eastbound segments forming a 400m road corridor + a perpendicular cross street
const fc: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [114.1500, 22.2800],
          [114.1520, 22.2800], // ~206 m East
        ],
      },
      properties: { id: "seg-1", tc: "干諾道中一段", en: "Connaught Rd 1", speed: 36 },
    },
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [114.1520, 22.2800],
          [114.1540, 22.2800], // ~206 m East
        ],
      },
      properties: { id: "seg-2", tc: "干諾道中二段", en: "Connaught Rd 2", speed: 54 },
    },
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [114.1520, 22.2790],
          [114.1520, 22.2810], // North-South cross street
        ],
      },
      properties: { id: "cross-1", tc: "畢打街", en: "Pedder St", speed: 20 },
    },
  ],
};

const snapper = createRoadSnapper(fc);
assert.equal(snapper.roadCount, 3);

// 1. Snap eastbound bus near seg-1 (ignores perpendicular cross street)
const snap0 = snapper.snap(22.2801, 114.1515, 88, 120);
assert.equal(snap0.snapped, true);
assert.equal(snap0.road?.id, "seg-1");
assert.ok(Math.abs(snap0.bearingDeg - 90) < 2);

// 2. Advancing past the end of seg-1 transitions seamlessly onto connected seg-2 (not cross-1, not stuck at end!)
const after = advanceAlongRoad(snap0, 10, 36, snapper); // 36 km/h * 10s = 100 m (> remaining ~51 m on seg-1)
assert.equal(after.road?.id, "seg-2", "bus transitioned onto connected downstream segment seg-2");
assert.equal(after.roadName, "干諾道中二段");
assert.equal(after.speedKmh, 54);
assert.ok(after.lon > 114.1522 && after.lon < 114.1535, `bus advanced smoothly into seg-2, lon=${after.lon}`);

console.log("roadSnap.test.ts: ALL PASS");

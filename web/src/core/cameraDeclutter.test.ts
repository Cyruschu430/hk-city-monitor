import assert from "node:assert/strict";
import {
  adaptiveCameraSpacingM,
  filterNonOverlappingBoxes,
  geoDistanceM,
  selectDeclutteredCameras,
} from "./cameraDeclutter.ts";

// 1. Adaptive spacing scales monotonically with altitude
assert.ok(adaptiveCameraSpacingM(500) < adaptiveCameraSpacingM(3000));
assert.ok(adaptiveCameraSpacingM(3000) < adaptiveCameraSpacingM(9000));
assert.ok(adaptiveCameraSpacingM(100) >= 200);

// 2. Geographic decluttering separates tightly clustered cameras (30m apart in Central)
const cluster = [
  { id: "c1", lat: 22.2820, lon: 114.1580 },
  { id: "c2", lat: 22.2822, lon: 114.1581 }, // ~24m away from c1
  { id: "c3", lat: 22.2823, lon: 114.1582 }, // ~38m away from c1
  { id: "c4", lat: 22.2860, lon: 114.1580 }, // ~444m north of c1
  { id: "c5", lat: 22.2820, lon: 114.1640 }, // ~617m east of c1
];
const picked = selectDeclutteredCameras(cluster, 22.2820, 114.1580, 1500, 10);
assert.equal(picked.length, 3, "only 1 camera kept from the 40m tight cluster + 2 distant cameras");
assert.equal(picked[0]!.id, "c1");
for (let i = 0; i < picked.length; i++) {
  for (let j = i + 1; j < picked.length; j++) {
    const d = geoDistanceM(picked[i]!.lat, picked[i]!.lon, picked[j]!.lat, picked[j]!.lon);
    assert.ok(d >= adaptiveCameraSpacingM(1500), `pair ${picked[i]!.id}/${picked[j]!.id} too close: ${d}m`);
  }
}

// 3. Screen-space AABB filter rejects overlapping and off-screen billboards
const boxes = [
  { id: "a", x: 500, y: 400, width: 96, height: 90 },
  { id: "b-overlap", x: 530, y: 410, width: 96, height: 90 }, // overlaps a
  { id: "c-clear", x: 700, y: 400, width: 96, height: 90 },   // clear of a
  { id: "d-offscreen", x: -120, y: 400, width: 96, height: 90 },
];
const visible = filterNonOverlappingBoxes(boxes, 1920, 1080, 12);
assert.deepEqual(visible.map((b) => b.id), ["a", "c-clear"]);

console.log("cameraDeclutter.test.ts: ALL PASS");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMtrTrackIndex } from "./mtrTrack.ts";

// 1. Curved L-shaped track: midpoint at t=0.5 must lie ON the bend, not cut straight across the chord
const curvedFc: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [114.100, 22.300],
          [114.110, 22.300], // due East ~1.03 km
          [114.110, 22.310], // due North ~1.11 km
        ],
      },
      properties: { line: "TST", color: "#00888A" },
    },
  ],
};
const idx = createMtrTrackIndex(curvedFc);
assert.equal(idx.lineCount, 1);

const leg1 = idx.sampleBetween("TST", 22.300, 114.100, 22.310, 114.110, 0.25);
assert.equal(leg1.onTrack, true);
assert.ok(Math.abs(leg1.lat - 22.300) < 1e-4, `leg1 stays on southern arm, got lat=${leg1.lat}`);
assert.ok(Math.abs(leg1.bearingDeg - 90) < 2, `leg1 heads East (~90°), got ${leg1.bearingDeg}`);

const leg2 = idx.sampleBetween("TST", 22.300, 114.100, 22.310, 114.110, 0.75);
assert.equal(leg2.onTrack, true);
assert.ok(Math.abs(leg2.lon - 114.110) < 1e-4, `leg2 stays on eastern arm, got lon=${leg2.lon}`);
assert.ok(leg2.bearingDeg < 2 || leg2.bearingDeg > 358, `leg2 heads North (~0°), got ${leg2.bearingDeg}`);

// 2. Reversed travel direction flips tangent heading by 180°
const rev = idx.sampleBetween("TST", 22.310, 114.110, 22.300, 114.100, 0.25);
assert.equal(rev.onTrack, true);
assert.ok(Math.abs(rev.bearingDeg - 180) < 2, `reversed leg2 heads South (~180°), got ${rev.bearingDeg}`);

// 3. Real data/mtr_lines.json: Airport Express between Tsing Yi and Airport bends along Lantau, not straight chord
const realFc = JSON.parse(readFileSync(new URL("../../../data/mtr_lines.json", import.meta.url), "utf8")) as GeoJSON.FeatureCollection;
const realIdx = createMtrTrackIndex(realFc);
assert.equal(realIdx.lineCount, 10, "all 10 MTR heavy-rail lines indexed");
// TSY (22.3584, 114.107) -> AIR (22.316, 113.9366)
const aelMid = realIdx.sampleBetween("AEL", 22.3584, 114.107, 22.316, 113.9366, 0.5);
const chordMidLat = (22.3584 + 22.316) / 2;
const chordMidLon = (114.107 + 113.9366) / 2;
assert.equal(aelMid.onTrack, true, "AEL Tsing Yi -> Airport snaps onto real curved track");
const deviationDeg = Math.hypot(aelMid.lat - chordMidLat, aelMid.lon - chordMidLon);
assert.ok(deviationDeg > 0.005, `AEL track deviates genuinely from straight chord (dev=${deviationDeg.toFixed(4)}°)`);

console.log("mtrTrack.test.ts: ALL PASS");

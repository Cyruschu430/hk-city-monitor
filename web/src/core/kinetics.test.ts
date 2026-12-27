// kinetics.test.ts — Offline unit tests for the Two-Tier Honest Kinetic Engine.
import assert from "node:assert/strict";
import { deadReckonGps, MAX_EXTRAPOLATE_S, samplePolyline } from "./kinetics.ts";

const t0 = 1_700_000_000_000;

// 1. Due North at 100 knots for 36s ≈ 1 nautical mile ≈ 1,852 m ≈ +0.01667° lat
const p1 = deadReckonGps(
  { id: "TEST1", lat: 22.3, lon: 114.1, altFt: 10000, speedKt: 100, bearingDeg: 0, verticalFpm: 600, observedMs: t0 },
  t0 + 36_000,
);
assert.equal(p1.frozen, false);
assert.ok(p1.lat > 22.315 && p1.lat < 22.318, `unexpected lat: ${p1.lat}`);
assert.ok(Math.abs(p1.lon - 114.1) < 0.0005);
assert.ok(p1.altM > 3150 && p1.altM < 3170, `expected climb altM, got ${p1.altM}`);

// 2. Stale track (> 60s) must FREEZE at MAX_EXTRAPOLATE_S
const pCap = deadReckonGps(
  { id: "TEST2", lat: 22.3, lon: 114.1, altFt: 5000, speedKt: 200, bearingDeg: 90, observedMs: t0 },
  t0 + MAX_EXTRAPOLATE_S * 1000,
);
const pStale = deadReckonGps(
  { id: "TEST2", lat: 22.3, lon: 114.1, altFt: 5000, speedKt: 200, bearingDeg: 90, observedMs: t0 },
  t0 + 300_000,
);
assert.equal(pCap.frozen, false);
assert.equal(pStale.frozen, true);
assert.equal(pStale.lon, pCap.lon, "stale GPS track must freeze instead of flying off-map");

// 3. On-ground aircraft stay grounded and stationary
const pGnd = deadReckonGps(
  { id: "GND1", lat: 22.31, lon: 113.91, altFt: 28, speedKt: 15, bearingDeg: 70, onGround: true, observedMs: t0 },
  t0 + 20_000,
);
assert.equal(pGnd.lat, 22.31);
assert.equal(pGnd.altM, 0);

// 4. Polyline-snapped gliding computes segment-accurate heading
const route: [number, number][] = [
  [114.15, 22.28],
  [114.17, 22.28], // East (90°)
  [114.17, 22.30], // North (0°)
];
const sEast = samplePolyline(route, 0.25);
assert.ok(Math.abs(sEast.bearingDeg - 90) < 1.5, `expected ~90°, got ${sEast.bearingDeg}`);
const sNorth = samplePolyline(route, 0.75);
assert.ok(sNorth.bearingDeg < 1.5 || sNorth.bearingDeg > 358.5, `expected ~0°, got ${sNorth.bearingDeg}`);

console.log("kinetics.test.ts: ALL PASS");

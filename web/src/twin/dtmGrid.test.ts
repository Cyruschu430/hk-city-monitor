import test from "node:test";
import assert from "node:assert/strict";
import { DTM_GRID_SIZE, downsampleHeightmap } from "./dtmGrid.ts";

test("downsampleHeightmap preserves exact corners and edges for 257x257 -> 65x65", () => {
  const srcW = 257;
  const srcH = 257;
  const src = new Float32Array(srcW * srcH);
  for (let r = 0; r < srcH; r++) {
    for (let c = 0; c < srcW; c++) {
      // Elevation ramp 0..552m (Victoria Peak)
      src[r * srcW + c] = (r / 256) * 300 + (c / 256) * 252;
    }
  }
  const out = downsampleHeightmap(src, srcW, srcH);
  assert.equal(out.length, DTM_GRID_SIZE * DTM_GRID_SIZE);
  // All four corner posts must match source corners identically for seamless tile stitching
  assert.ok(Math.abs(out[0]! - src[0]!) < 1e-4, "NW corner preserved");
  assert.ok(Math.abs(out[64]! - src[256]!) < 1e-4, "NE corner preserved");
  assert.ok(Math.abs(out[64 * 65]! - src[256 * 257]!) < 1e-4, "SW corner preserved");
  assert.ok(Math.abs(out[64 * 65 + 64]! - src[256 * 257 + 256]!) < 1e-4, "SE corner preserved");
  // Center post (32, 32) corresponds to (128, 128)
  assert.ok(Math.abs(out[32 * 65 + 32]! - src[128 * 257 + 128]!) < 1e-4, "Center post preserved");
});

test("downsampleHeightmap sanitizes LERC noData, NaN, and out-of-range spikes to 0", () => {
  const noData = -3.4027999387901484e38;
  const src = new Float32Array(257 * 257);
  src.fill(120);
  src[0] = noData;
  src[4] = Number.NaN;
  src[8] = -9999;
  src[12] = 99999;
  src[16] = -12.5; // valid shallow sea bathymetry
  const out = downsampleHeightmap(src, 257, 257, noData);
  assert.equal(out[0], 0);
  assert.equal(out[1], 0);
  assert.equal(out[2], 0);
  assert.equal(out[3], 0);
  assert.equal(out[4], -12.5);
  assert.equal(out[5], 120);
});

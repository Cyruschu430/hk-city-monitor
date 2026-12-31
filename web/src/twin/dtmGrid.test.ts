import test from "node:test";
import assert from "node:assert/strict";
import {
  DTM_GRID_SIZE,
  DtmGridCache,
  buildQuantizedMeshBuffers,
  downsampleHeightmap,
  exaggerateHeightM,
  lonLatToWebMercatorTile,
  octDecodeUnitVector,
  octEncodeUnitVector,
} from "./dtmGrid.ts";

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

test("exaggerateHeightM anchors relativeHeightM exactly and scales mountains proportionally", () => {
  assert.equal(exaggerateHeightM(3.25, 1.35, 3.25), 3.25);
  const peakExag = exaggerateHeightM(552, 1.35, 3.25);
  assert.ok(Math.abs(peakExag - ((552 - 3.25) * 1.35 + 3.25)) < 1e-6);
  // Below water anchor (F2 static harbour at 2.2m) stays safely below 3.25m
  assert.ok(exaggerateHeightM(2.2, 1.35, 3.25) < 3.25);
});

test("octEncodeUnitVector round-trips unit ECEF normals accurately", () => {
  const samples: [number, number, number][] = [
    [0, 0, 1],
    [0, 0, -1],
    [-0.378, 0.844, 0.381], // Hong Kong geodetic Up in ECEF
    [-0.51, 0.62, -0.596],
  ];
  for (const [nx, ny, nz] of samples) {
    const len = Math.hypot(nx, ny, nz);
    const ux = nx / len;
    const uy = ny / len;
    const uz = nz / len;
    const [bx, by] = octEncodeUnitVector(ux, uy, uz);
    const [dx, dy, dz] = octDecodeUnitVector(bx, by);
    const dot = ux * dx + uy * dy + uz * dz;
    assert.ok(dot > 0.998, `dot=${dot} for (${ux},${uy},${uz})`);
  }
});

test("buildQuantizedMeshBuffers generates valid geometry and tilted solar slope normals", () => {
  const size = 9;
  const deg = Math.PI / 180;
  const west = 114.14 * deg;
  const east = 114.18 * deg;
  const south = 22.26 * deg;
  const north = 22.30 * deg;

  // Flat plane: center normal should match local geodetic Up
  const flat = new Float32Array(size * size).fill(100);
  const flatMesh = buildQuantizedMeshBuffers(flat, size, west, south, east, north, 1.0);
  assert.equal(flatMesh.quantizedVertices.length, size * size * 3);
  assert.equal(flatMesh.indices.length, (size - 1) * (size - 1) * 6);
  assert.equal(flatMesh.encodedNormals.length, size * size * 2);

  const midIdx = 4 * size + 4;
  const midLat = (south + north) * 0.5;
  const midLon = (west + east) * 0.5;
  const upX = Math.cos(midLat) * Math.cos(midLon);
  const upY = Math.cos(midLat) * Math.sin(midLon);
  const upZ = Math.sin(midLat);
  const [fx, fy, fz] = octDecodeUnitVector(
    flatMesh.encodedNormals[midIdx * 2]!,
    flatMesh.encodedNormals[midIdx * 2 + 1]!,
  );
  assert.ok(fx * upX + fy * upY + fz * upZ > 0.998, "flat terrain normal equals geodetic Up");

  // Eastward rising mountain slope: normal must tilt westward (dot(normal, East) < 0)
  const slope = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      slope[r * size + c] = c * 150;
    }
  }
  const slopeMesh = buildQuantizedMeshBuffers(slope, size, west, south, east, north, 1.0);
  const [sx, sy, sz] = octDecodeUnitVector(
    slopeMesh.encodedNormals[midIdx * 2]!,
    slopeMesh.encodedNormals[midIdx * 2 + 1]!,
  );
  const eastX = -Math.sin(midLon);
  const eastY = Math.cos(midLon);
  const dotEast = sx * eastX + sy * eastY;
  assert.ok(dotEast < -0.2, `eastward rising slope should have westward-tilted normal, got dotEast=${dotEast}`);
  assert.ok(sx * upX + sy * upY + sz * upZ > 0.5, "normal still points generally upward");
});

test("DtmGridCache prefers finest WebMercator tile and bilinearly interpolates elevation", () => {
  const cache = new DtmGridCache(32);
  const lon = 114.1583;
  const lat = 22.2855;

  const coarseCoord = lonLatToWebMercatorTile(lon, lat, 10);
  const coarseGrid = new Float32Array(DTM_GRID_SIZE * DTM_GRID_SIZE).fill(42);
  cache.setTile(10, Math.floor(coarseCoord.x), Math.floor(coarseCoord.y), coarseGrid);

  const hit1 = cache.sample(lon, lat);
  assert.ok(hit1);
  assert.equal(hit1.level, 10);
  assert.ok(Math.abs(hit1.elevationM - 42) < 1e-4);

  // Add finer level 14 tile with linear ramp 100..200m
  const fineCoord = lonLatToWebMercatorTile(lon, lat, 14);
  const fineGrid = new Float32Array(DTM_GRID_SIZE * DTM_GRID_SIZE);
  for (let r = 0; r < DTM_GRID_SIZE; r++) {
    for (let c = 0; c < DTM_GRID_SIZE; c++) {
      fineGrid[r * DTM_GRID_SIZE + c] = 100 + (c / (DTM_GRID_SIZE - 1)) * 100;
    }
  }
  cache.setTile(14, Math.floor(fineCoord.x), Math.floor(fineCoord.y), fineGrid);

  const hit2 = cache.sample(lon, lat);
  assert.ok(hit2);
  assert.equal(hit2.level, 14);
  const expectedFine = 100 + (fineCoord.x - Math.floor(fineCoord.x)) * 100;
  assert.ok(Math.abs(hit2.elevationM - expectedFine) < 0.05, `expected ~${expectedFine}, got ${hit2.elevationM}`);

  // Exaggerated sample helper matches formula
  const ex = cache.sampleExaggeratedM(lon, lat, 1.35, 3.25);
  assert.ok(Math.abs(ex.elevationM - exaggerateHeightM(expectedFine, 1.35, 3.25)) < 0.1);
});

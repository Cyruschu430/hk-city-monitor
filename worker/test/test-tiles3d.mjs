// test-tiles3d.mjs — Security & routing tests for /config/3d and /tiles3d/(f1|f2)/* proxy.
// Verifies strict origin + prefix confinement so LANDSD_3D_API_KEY can never be exfiltrated.

import assert from "node:assert/strict";
import worker, { resolveTiles3dTarget } from "../src/index.js";

// 1) Valid F1 and F2 relative tile paths resolve strictly inside LandsD prefixes
const f1 = resolveTiles3dTarget("/tiles3d/f1/tileset.json");
assert.ok(f1);
assert.equal(f1.tier, "f1");
assert.equal(
  f1.target.toString(),
  "https://data.map.gov.hk/api/3d-data/individual_nontextured/WGS84/Bldg_Infr/tileset.json",
);

const f2 = resolveTiles3dTarget("/tiles3d/f2/0/1/tile.b3dm");
assert.ok(f2);
assert.equal(f2.tier, "f2");
assert.equal(
  f2.target.toString(),
  "https://data.map.gov.hk/api/3d-data/meshmodel/WGS84/0/1/tile.b3dm",
);

// 2) SSRF, scheme override, traversal, and query injection must ALL be rejected
const hostilePaths = [
  "/tiles3d/f1/https://evil.example/steal",
  "/tiles3d/f2/http://evil.example/steal",
  "/tiles3d/f1///evil.example/steal",
  "/tiles3d/f1//evil.example/steal",
  "/tiles3d/f1/../3dsd/tileset.json",
  "/tiles3d/f2/%2e%2e/secret.json",
  "/tiles3d/f1/sub/%2e%2e/%2e%2e/leak",
  "/tiles3d/f1/\\\\evil.example/steal",
  "/tiles3d/f1/tileset.json?key=override",
  "/tiles3d/f1/tileset.json#frag",
  "/tiles3d/f3/tileset.json",
  "/tiles3d/f1/",
];
for (const bad of hostilePaths) {
  assert.equal(resolveTiles3dTarget(bad), null, `hostile path must be rejected: ${bad}`);
}

// 3) /tiles3d returns 503 when LANDSD_3D_API_KEY is unconfigured
const resNoKey = await worker.fetch(new Request("https://worker.example/tiles3d/f1/tileset.json"), {}, {});
assert.equal(resNoKey.status, 503);

// 4) /tiles3d returns 400 on hostile path even when key IS configured (never calls fetch)
const resBad = await worker.fetch(
  new Request("https://worker.example/tiles3d/f1/https://evil.example/steal"),
  { LANDSD_3D_API_KEY: "SECRET_TEST_TOKEN_DO_NOT_LEAK" },
  {},
);
assert.equal(resBad.status, 400);

// 5) /config/3d exposes f1/f2 only when LANDSD_3D_API_KEY is set, and never leaks the secret
const baseEnv = {
  TILES3D_BUILDING_URL: "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/building/tileset.json",
  TILES3D_INFRASTRUCTURE_URL: "https://data.map.gov.hk/api/3d-data/3dsd/WGS84/infrastructure/tileset.json",
  TILES3D_TILEMODEL_URL: "https://data.map.gov.hk/api/3d-data/3dtiles/f2/tileset.json",
};
const cfgWithout = await worker.fetch(new Request("https://worker.example/config/3d"), baseEnv, {});
assert.equal(cfgWithout.status, 200);
const jsonWithout = await cfgWithout.json();
assert.equal(jsonWithout.wgs84.f1, undefined);
assert.equal(jsonWithout.wgs84.f2, undefined);

const cfgWith = await worker.fetch(
  new Request("https://worker.example/config/3d"),
  { ...baseEnv, LANDSD_3D_API_KEY: "SECRET_TEST_TOKEN_DO_NOT_LEAK" },
  {},
);
assert.equal(cfgWith.status, 200);
const textWith = await cfgWith.text();
assert.ok(!textWith.includes("SECRET_TEST_TOKEN_DO_NOT_LEAK"), "/config/3d must never leak LANDSD_3D_API_KEY");
const jsonWith = JSON.parse(textWith);
assert.equal(jsonWith.wgs84.f1, "https://worker.example/tiles3d/f1/tileset.json");
assert.equal(jsonWith.wgs84.f2, "https://worker.example/tiles3d/f2/tileset.json");

console.log("test-tiles3d: ALL PASS");

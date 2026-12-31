import test from "node:test";
import assert from "node:assert/strict";
import {
  BloomFpsGovernor,
  computeSceneAtmosphere,
  computeSceneSolarLighting,
} from "./hkSun.ts";
import {
  chunkPolylineForStreaming,
  classifyRoadHeightOffset,
  cullTrafficSegments,
  prepareTrafficSegments,
  sampleStreetLightPoints,
} from "./hkRoadLogic.ts";

test("hkSun keeps procedural window & street lights strictly 0 in daytime and ramps cleanly at night", () => {
  for (const el of [0, 5, 18, 45, 70]) {
    const l = computeSceneSolarLighting(el);
    assert.equal(l.nightWindowIntensity, 0, `nightWindowIntensity must be 0 at sunEl=${el}`);
    assert.equal(l.streetLightIntensity, 0, `streetLightIntensity must be 0 at sunEl=${el}`);
  }
  const midday = computeSceneSolarLighting(45);
  assert.equal(midday.f2Tint.r, 1);
  assert.equal(midday.f2Tint.g, 1);
  assert.equal(midday.f2Tint.b, 1);

  const blueHour = computeSceneSolarLighting(-4.5);
  assert.ok(blueHour.blueHourFactor > 0.5, "blue hour factor active at -4.5 deg");
  assert.ok(blueHour.nightWindowIntensity > 0 && blueHour.nightWindowIntensity < 1);
  assert.ok(blueHour.streetLightIntensity > 0);

  const deepNight = computeSceneSolarLighting(-18);
  assert.ok(deepNight.nightWindowIntensity > 0.9, "night windows full at deep night");
  assert.ok(deepNight.streetLightIntensity > 0.9, "street lights full at deep night");
  assert.ok(deepNight.f2Tint.r >= 0.2 && deepNight.f2Tint.b <= 0.55, "night city readable, not pitch black or blown out");
});

test("hkSun atmosphere tunes golden hour, blue hour, terrain relief, and bloom desire", () => {
  const day = computeSceneAtmosphere(40, 15, 0);
  const golden = computeSceneAtmosphere(3.5, 15, 0);
  const night = computeSceneAtmosphere(-15, 15, 0);

  assert.equal(day.bloomDesired, false, "bloom disabled during bright midday");
  assert.equal(golden.bloomDesired, true, "bloom enabled at golden hour");
  assert.equal(night.bloomDesired, true, "bloom enabled at night");
  assert.ok(golden.sunGlowFactor > day.sunGlowFactor + 1.0, "golden hour boosts solar halo glow");
  assert.ok(golden.sunScatterStrength > 0.1 && day.sunScatterStrength === 0);
  assert.ok(day.terrainLambertMultiplier > 1.1, "daytime real-sun mountain relief active");
  assert.ok(golden.terrainLambertMultiplier > day.terrainLambertMultiplier, "low-angle sun deepens ridge relief");
});

test("BloomFpsGovernor auto-disables bloom when sustained FPS drops below 45", () => {
  const gov = new BloomFpsGovernor({
    minFps: 45,
    warmupMs: 1000,
    windowMs: 500,
    requiredSlowWindows: 2,
  });

  assert.equal(gov.shouldEnable(true, false), true);
  assert.equal(gov.shouldEnable(true, true), false, "software GL never enables bloom");

  // Simulate 1.2s warmup at 30 FPS -> must NOT trigger during warmup
  let t = 0;
  for (let i = 0; i < 36; i++) {
    t += 33.3;
    assert.equal(gov.recordFrame(t, true), false);
  }
  assert.equal(gov.autoDisabled, false);

  // Two slow windows at 30 FPS (~15 frames per 500ms) -> must trigger auto-disable
  let tripped = false;
  for (let i = 0; i < 40; i++) {
    t += 33.3;
    if (gov.recordFrame(t, true)) {
      tripped = true;
      break;
    }
  }
  assert.equal(tripped, true, "governor must trip below 45 FPS");
  assert.equal(gov.autoDisabled, true);
  assert.equal(gov.shouldEnable(true, false), false);

  // Explicit QA override still works cleanly
  gov.setOverride(true);
  assert.equal(gov.shouldEnable(false, false), true);
  gov.setOverride(false);
  assert.equal(gov.shouldEnable(true, false), false);
});

test("classifyRoadHeightOffset distinguishes ground streets, flyovers, tunnels, and major bridges", () => {
  const street = classifyRoadHeightOffset("軒尼詩道", "HENNESSY ROAD", "");
  const flyover = classifyRoadHeightOffset("東區走廊", "ISLAND EASTERN CORRIDOR", "4");
  const bridge = classifyRoadHeightOffset("青馬大橋", "TSING MA BRIDGE", "8");
  const tunnel = classifyRoadHeightOffset("紅磡海底隧道", "CROSS HARBOUR TUNNEL", "1");

  assert.equal(street.kind, "ground");
  assert.equal(flyover.kind, "elevated");
  assert.ok(flyover.groundOffsetM > street.groundOffsetM + 5);
  assert.equal(bridge.kind, "major_bridge");
  assert.ok(bridge.minAbsHeightM >= 50);
  assert.equal(tunnel.kind, "tunnel");
});

test("sampleStreetLightPoints samples ~40m along roads and enforces strict <=4000 cap", () => {
  const features: GeoJSON.Feature[] = [];
  // Generate 250 long road features (~2 km each -> >12,000 raw 40m candidates)
  for (let i = 0; i < 250; i++) {
    const lat = 22.25 + (i % 25) * 0.004;
    const lon0 = 114.10 + Math.floor(i / 25) * 0.015;
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [lon0, lat],
          [lon0 + 0.02, lat],
        ],
      },
      properties: { id: String(i), tc: i % 5 === 0 ? "東區走廊" : "干諾道中", rt: i % 4 === 0 ? "4" : "" },
    });
  }
  const fc: GeoJSON.FeatureCollection = { type: "FeatureCollection", features };
  const pts = sampleStreetLightPoints(fc, 40, 4000);
  assert.ok(pts.length > 1000 && pts.length <= 4000, `expected 1000..4000 street lights, got ${pts.length}`);
  for (const p of pts) {
    assert.ok(Number.isFinite(p.lon) && Number.isFinite(p.lat));
    assert.ok(p.groundOffsetM > 5);
  }
});

test("cullTrafficSegments reduces 4500+ territory segments under cap and prioritizes slow/nearby roads", () => {
  const features: GeoJSON.Feature[] = [];
  for (let i = 0; i < 4500; i++) {
    const lon = 113.85 + (i % 90) * 0.0065;
    const lat = 22.18 + Math.floor(i / 90) * 0.007;
    const band = i % 15 === 0 ? "slow" : i % 4 === 0 ? "busy" : "smooth";
    features.push({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [lon, lat],
          [lon + 0.002, lat + 0.0005],
        ],
      },
      properties: {
        id: String(i),
        band,
        speed: band === "slow" ? 12 : band === "busy" ? 32 : 64,
        rt: i % 6 === 0 ? "1" : "",
      },
    });
  }
  const prepared = prepareTrafficSegments({ type: "FeatureCollection", features });
  assert.equal(prepared.length, 4500);

  const culled = cullTrafficSegments(prepared, 114.1675, 22.2905, 2200);
  assert.ok(culled.length > 100 && culled.length <= 950, `culled count ${culled.length} should stay <= 950`);
  // Far-away Tuen Mun / Lantau segments must be culled out of a Central 2.2 km view
  const farLeft = culled.filter((s) => s.midLon < 114.0);
  assert.equal(farLeft.length, 0, "distant out-of-range segments should be culled");
});

test("chunkPolylineForStreaming splits long expressways while preserving exact direction", () => {
  // ~1 km eastbound line
  const chunks = chunkPolylineForStreaming(
    [
      [114.15, 22.29],
      [114.16, 22.29],
    ],
    180,
  );
  assert.ok(chunks.length >= 5, `expected >= 5 chunks for ~1km road, got ${chunks.length}`);
  assert.deepEqual(chunks[0]![0], [114.15, 22.29]);
  const lastChunk = chunks[chunks.length - 1]!;
  assert.deepEqual(lastChunk[lastChunk.length - 1], [114.16, 22.29]);
  for (const ch of chunks) {
    assert.ok(ch[ch.length - 1]![0] > ch[0]![0], "chunk direction strictly preserved (+lon)");
  }
});

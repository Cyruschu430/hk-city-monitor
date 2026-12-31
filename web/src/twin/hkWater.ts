// hkWater.ts — Photorealistic Dynamic Ocean Wave & Ripple Shader for CesiumJS 3D Base.
//
// Features (pure CesiumJS Primitive + Material, zero Three.js / zero extra dependencies):
//   - Single pre-triangulated territory-wide HK sea layer (`113.8°E..114.6°E, 22.05°N..22.65°N`, 3,456 tris)
//     seated cleanly above LandsD F2 static harbour water (~2.0-2.3 m) and below coastal seawalls (>=4.0 m)
//   - Real-time astronomical Sun & Moon directions derived directly from `viewer.clock.currentTime`
//   - World-locked East/North tangent frame so swells roll on true geographic compass bearings
//   - Two-tier adaptive simulation with automatic <45 FPS watchdog (`WaterQualityGovernor`):
//       * "high": 2D wave-equation PDE ripple heightfield (`WaveEquationSim`, inspired by jeantimex/threejs-water)
//         + multi-directional wind-driven rolling main swell + cross swell + harbour chop + capillary normal maps
//         + shallow Beer-Lambert coastal transition & sunlit underwater caustics + concentric raindrop ripples
//       * "procedural" fallback: streamlined pure procedural normal wave shader (auto-engages if sustained FPS < 45)
//   - Crest-only breaking whitecaps + animated surging shoreline surf (`water-shore.png`, `water-foam.png`)
//   - Physical Schlick Fresnel sky dome reflection + restrained HK waterfront night shimmer (zero night blowout)
//   - Dual-lobe GGX microfacet specular + crisp sun/moon glint path
//   - Raindrop ripple linkage synced directly with HKO `hkRain` intensity
//   - Zero per-frame heap allocations & zero extra DataSource entities

import * as Cesium from "cesium";
import { computeOceanPalette, type RgbTuple } from "./hkSun.ts";
import {
  WaveEquationSim,
  WaterQualityGovernor,
  type WaterQualityMode,
  type WaterQualityOverride,
} from "./hkWaterSim.ts";

// Seated ~0.9 m above LandsD F2 static Victoria Harbour sea surface (~2.0-2.3 m) so this single
// dynamic ocean layer covers all harbour & coastal waters cleanly while seawalls, piers, and
// waterfront promenades (>=4.0 m) stay crisp and dry.
const HEIGHT = 3.25;
const WAVE_SIM_SIZE = 64;
const HK_HARBOUR_POS = Cesium.Cartesian3.fromDegrees(114.1675, 22.2905, 0);
const HK_UP_ECEF = Cesium.Cartesian3.normalize(HK_HARBOUR_POS, new Cesium.Cartesian3());

const OCEAN_SOURCE = `
  uniform float uTime;
  uniform sampler2D uShore;
  uniform sampler2D uNormal;
  uniform sampler2D uFoamTex;
  uniform sampler2D uWaveSim;
  uniform vec4 uDeep;
  uniform vec4 uShallow;
  uniform vec4 uSkyHorizon;
  uniform vec4 uSkyZenith;
  uniform vec4 uSunColor;
  uniform vec4 uFoamColor;
  uniform vec3 uSunDirEC;
  uniform float uSpecStrength;
  uniform float uFoamAmount;
  uniform float uWhitecapAmount;
  uniform float uDayFactor;
  uniform float uAlpha;
  uniform float uRainIntensity;
  uniform float uQuality;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  // Seamless repeating lookup compatible with Cesium Material's default CLAMP_TO_EDGE sampler
  // while preserving smooth hardware mipmap derivatives across tile boundaries.
  vec4 sampleTiled(sampler2D tex, vec2 uv) {
    return textureGrad(tex, fract(uv), dFdx(uv), dFdy(uv));
  }

  // Evaluate a 2nd-order Stokes / trochoidal rolling ocean wave (peaked crest, broad trough).
  // Returns vec3(height, dHeight/dx, dHeight/dy) in metric world coordinates.
  vec3 stokesWave(vec2 posM, vec2 dir, float wavelength, float amp, float speed, float time) {
    float k = 6.2831853 / wavelength;
    float ph = dot(dir, posM) * k - time * speed * k;
    float s = sin(ph);
    float c = cos(ph);
    float h = amp * (s + 0.25 * (2.0 * s * s - 1.0));
    float dh = amp * k * c * (1.0 + 1.0 * s);
    return vec3(h, dir.x * dh, dir.y * dh);
  }

  // Expanding concentric raindrop ring normal perturbation in metric world space (active only when raining).
  vec2 rainRippleLayer(vec2 posM, float cellM, float speed, float time, float seed) {
    vec2 p = posM / cellM;
    vec2 id = floor(p);
    vec2 f = fract(p);
    vec2 rnd = hash22(id + seed);
    vec2 center = 0.22 + 0.56 * rnd;
    float phase = fract(time * speed + rnd.x * 7.31 + rnd.y * 13.7);
    vec2 d = f - center;
    float dist = length(d) + 1e-4;
    float radius = phase * 0.48;
    float band = exp(-pow((dist - radius) * 14.0, 2.0));
    float fade = (1.0 - phase) * (1.0 - phase) * smoothstep(0.0, 0.08, phase);
    float ringWave = cos((dist - radius) * 44.0) * band * fade;
    return (d / dist) * ringWave;
  }

  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material m = czm_getDefaultMaterial(materialInput);
    vec2 st = materialInput.st;
    vec3 N0 = normalize(materialInput.normalEC);
    vec3 toEye = materialInput.positionToEyeEC;
    float camDist = length(toEye);
    vec3 V = toEye / max(camDist, 1.0);

    // World-locked local East (T) and North (B) tangent frame aligned with +st.x / +st.y
    // so rolling swells travel on true geographic bearings and never spin with camera yaw.
    vec3 northPoleEC = normalize(czm_normal * vec3(0.0, 0.0, 1.0));
    vec3 T = normalize(cross(northPoleEC, N0));
    vec3 B = normalize(cross(N0, T));

    // Sea mesh spans 0.80° lon (~82,360 m) x 0.60° lat (~66,570 m) at 22.3°N
    vec2 posM = st * vec2(82360.0, 66570.0);

    // Perspective LOD weights: crisp large-scale swells from overview, full chop & ripples close up
    float farSwellFade = 1.0 - smoothstep(3200.0, 11000.0, camDist);
    float midFade = 1.0 - smoothstep(1500.0, 5600.0, camDist);
    float chopFade = 1.0 - smoothstep(550.0, 2800.0, camDist);
    float fineFade = 1.0 - smoothstep(220.0, 1400.0, camDist);

    // Coastal depth & shoreline mask from water-shore.png (g = shallow coastal shelf, r = tight shoreline)
    vec4 shore = texture(uShore, st);
    float shallow = shore.g;
    float openWater = mix(1.0, 0.42, smoothstep(0.32, 0.90, shallow));
    float windBoost = 1.0 + uRainIntensity * 0.28;

    // Macro organic domain warp (breaks periodic wave stripes into natural wind-curved sea trains
    // and realistic aerial wind-slick patches across Victoria Harbour)
    vec2 warp1 = sampleTiled(uNormal, posM / 1380.0 + vec2(-uTime * 0.0020, uTime * 0.0013)).xy * 2.0 - 1.0;
    vec2 warp2 = sampleTiled(uNormal, posM / 430.0 + vec2(uTime * 0.0042, -uTime * 0.0029)).xy * 2.0 - 1.0;
    vec2 wavePos = posM + warp1 * 24.0 + warp2 * 8.5;

    // Layer group 1: Wind-driven primary easterly monsoon rolling swells
    vec3 w1 = stokesWave(wavePos, vec2(-0.946,  0.324), 146.0, 0.44 * openWater * windBoost, 9.6, uTime) * (0.20 + 0.80 * farSwellFade);
    vec3 w2 = stokesWave(wavePos, vec2(-0.819,  0.574),  84.0, 0.29 * openWater * windBoost, 7.4, uTime) * farSwellFade;
    // Layer group 2: Cross-swell train (~48 deg off primary) for authentic harbour interference waves
    vec3 w3 = stokesWave(wavePos, vec2(-0.574, -0.819),  52.0, 0.21 * openWater * windBoost, 6.1, uTime) * midFade;
    vec3 w4 = stokesWave(wavePos, vec2(-0.970, -0.242),  27.5, 0.13 * windBoost,             4.5, uTime) * midFade;

    float waveH = w1.x + w2.x + w3.x + w4.x;
    vec2 waveGrad = w1.yz + w2.yz + w3.yz + w4.yz;

    // High-quality tier adds finer cross-chop swells (procedural fallback skips these to hold >= 45 FPS)
    if (uQuality > 0.5) {
      vec3 w5 = stokesWave(wavePos, vec2(-0.839,  0.545), 13.8, 0.075 * windBoost, 3.2, uTime) * chopFade;
      vec3 w6 = stokesWave(wavePos, vec2( 0.454, -0.891),  6.6, 0.040 * windBoost, 2.3, uTime) * fineFade;
      waveH += w5.x + w6.x;
      waveGrad += w5.yz + w6.yz;
    }

    // Subtle tangent-space wave parallax so rolling crests read with genuine 3D relief
    vec2 viewTB = vec2(dot(V, T), dot(V, B));
    float viewUp = max(dot(V, N0), 0.24);
    vec2 parallaxM = posM - (viewTB / viewUp) * clamp(waveH * 0.85, -1.4, 1.4) * (0.20 + 0.80 * chopFade);

    // Distance-filtered multi-octave tiled capillary normal maps
    vec2 uvCap1 = parallaxM / 42.0 + vec2(-uTime * 0.040, uTime * 0.022);
    vec2 uvCap2 = parallaxM / 14.5 + vec2(uTime * 0.052, -uTime * 0.036);
    vec2 uvBroad = parallaxM / 245.0 + vec2(-uTime * 0.011, uTime * 0.008);
    vec2 nCap1 = sampleTiled(uNormal, uvCap1).xy * 2.0 - 1.0;
    vec2 nCap2 = sampleTiled(uNormal, uvCap2).xy * 2.0 - 1.0;
    vec2 nBroad = sampleTiled(uNormal, uvBroad).xy * 2.0 - 1.0;

    vec2 capSlope =
      nCap2 * (0.24 * fineFade) +
      nCap1 * (0.22 * chopFade + 0.06 * midFade) +
      nBroad * (0.12 * (0.35 + 0.65 * farSwellFade)) +
      warp2 * 0.045;

    // 2D Wave-Equation PDE ripple heightfield & caustic field (inspired by jeantimex/threejs-water)
    float simCaustic = 0.0;
    if (uQuality > 0.5) {
      vec4 sim1 = sampleTiled(uWaveSim, parallaxM / 24.0 + vec2(-uTime * 0.018, uTime * 0.011));
      vec4 sim2 = sampleTiled(uWaveSim, parallaxM / 58.0 + vec2(uTime * 0.009, -uTime * 0.013));
      vec2 simSlope = (sim1.gb * 2.0 - 1.0) * (0.30 * fineFade + 0.14 * chopFade)
                    + (sim2.gb * 2.0 - 1.0) * (0.14 * midFade);
      capSlope += simSlope;
      waveH += (sim1.r * 2.0 - 1.0) * 0.06 * chopFade;
      simCaustic = clamp((sim1.a - 0.48) * 1.9 + (sim2.a - 0.48) * 1.1, 0.0, 1.0);
    }

    // Concentric expanding raindrop ripples synced with hkRain (zero cost when dry)
    if (uRainIntensity > 0.005) {
      float rainVis = uRainIntensity * (0.35 * chopFade + 0.65 * fineFade);
      if (rainVis > 0.005) {
        vec2 r1 = rainRippleLayer(parallaxM, 5.2, 1.35, uTime, 1.3);
        vec2 r2 = rainRippleLayer(parallaxM + vec2(2.7, 1.9), 3.4, 1.65, uTime, 19.7);
        vec2 r3 = uQuality > 0.5
          ? rainRippleLayer(parallaxM + vec2(-1.8, 3.1), 8.5, 1.05, uTime, 41.1)
          : vec2(0.0);
        capSlope += (r1 * 0.55 + r2 * 0.45 + r3 * 0.35) * rainVis * 0.62;
      }
    }

    // Combine analytic Stokes/cross-swell slopes with capillary & wave-equation ripple slopes
    vec2 totalSlope = clamp(waveGrad * 1.50 + capSlope, vec2(-0.84), vec2(0.84));
    vec3 N = normalize(N0 - T * totalSlope.x - B * totalSlope.y);

    // Real astronomical Sun / Moon direction
    vec3 L = normalize(uSunDirEC);
    float sunAbove = smoothstep(-0.04, 0.08, dot(N0, L));

    // Beer-Lambert exponential coastal depth absorption (deep South China Sea -> emerald harbour -> shallow shelf)
    float depthFactor = exp(-2.35 * (1.0 - shallow));
    float windPatch = 0.93 + 0.14 * clamp(warp1.x * 0.5 + 0.5, 0.0, 1.0);
    float waveNorm = clamp(waveH * 0.72 + 0.5, 0.0, 1.0);
    vec3 body = mix(uDeep.rgb, uShallow.rgb, clamp(shallow * 0.55 + depthFactor * 0.42, 0.0, 0.94)) * windPatch;
    // Slight trough absorption darkening & crest lift
    body *= mix(0.83, 1.14, waveNorm);
    // Subtle seawall / breakwater contact AO darkening right at the water edge
    body *= mix(1.0, 0.86, smoothstep(0.68, 0.98, shore.r));

    // Sunlit shallow-water caustics (inspired by jeantimex/threejs-water, strictly daytime & shallow shelf only)
    if (uQuality > 0.5 && uDayFactor > 0.05 && shallow > 0.12) {
      vec2 refrPos = parallaxM + totalSlope * 3.8;
      float cTex1 = sampleTiled(uFoamTex, refrPos / 19.0 + vec2(uTime * 0.032, -uTime * 0.024)).r;
      float cTex2 = sampleTiled(uFoamTex, refrPos / 13.0 + vec2(-uTime * 0.027, uTime * 0.035)).r;
      float web = pow(clamp(cTex1 * cTex2 * 2.4, 0.0, 1.0), 2.2);
      float caustics = clamp(web * 0.75 + simCaustic * 0.55, 0.0, 1.0);
      float shallowMask = smoothstep(0.14, 0.72, shallow) * (1.0 - smoothstep(0.92, 1.0, shore.r));
      vec3 causticCol = mix(uShallow.rgb * 1.45, vec3(0.45, 0.92, 0.88), 0.45);
      body += causticCol * caustics * shallowMask * (0.28 + 0.72 * chopFade) * sunAbove * uDayFactor * (1.0 - 0.55 * uRainIntensity) * 0.34;
    }

    // Subsurface emerald-turquoise glow through sunlit wave crests (strictly zero at night)
    float crestPeak = smoothstep(0.18, 0.76, waveH);
    float backScatter = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0);
    float sssMask = crestPeak * (0.26 + 0.74 * backScatter) * sunAbove * uDayFactor * (1.0 - 0.4 * uRainIntensity);
    vec3 sssTint = mix(uShallow.rgb, vec3(0.05, 0.46, 0.46), 0.52);
    body += sssTint * sssMask * 0.34;

    // Physical Schlick Fresnel (water IOR 1.333 -> F0 = 0.0204) + atmospheric sky dome reflection
    float NoV = clamp(dot(N, V), 0.0, 1.0);
    float F0 = 0.0204;
    float F = F0 + 0.9796 * pow(1.0 - NoV, 5.0);
    vec3 R = reflect(-V, N);
    float reflElev = clamp(dot(R, N0), 0.015, 1.0);
    vec3 skyRefl = mix(uSkyHorizon.rgb, uSkyZenith.rgb, pow(reflElev, 0.56));
    // Soft humid Hong Kong horizon glow band
    float horizonBand = exp(-reflElev * 9.0);
    skyRefl = mix(skyRefl, uSkyHorizon.rgb * 1.06, horizonBand * 0.32);

    // Solar / lunar sky aureole along reflection vector
    float aureole = pow(clamp(dot(R, L), 0.0, 1.0), 10.0) * 0.48 * sunAbove * uSpecStrength * (1.0 - 0.55 * uRainIntensity);
    skyRefl += uSunColor.rgb * aureole;

    // Subtle Hong Kong waterfront skyline reflection shimmer on dark night harbour ripples (strictly bounded, zero blowout)
    float nightFactor = 1.0 - uDayFactor;
    if (nightFactor > 0.05) {
      float harbourMask = smoothstep(0.10, 0.78, shallow);
      float cityWave = clamp(0.5 + 0.5 * sin(posM.x * 0.018 + totalSlope.x * 9.0) * cos(posM.y * 0.022 + totalSlope.y * 9.0), 0.0, 1.0);
      float cityShimmer = pow(clamp(abs(totalSlope.x) * 0.8 + abs(totalSlope.y) * 1.2, 0.0, 1.0), 1.6) * harbourMask;
      vec3 hkNightGlow = mix(vec3(0.08, 0.24, 0.36), vec3(0.42, 0.28, 0.14), cityWave);
      skyRefl += hkNightGlow * cityShimmer * nightFactor * (0.28 + 0.35 * (1.0 - NoV)) * 0.36;
    }

    // Dual-lobe GGX microfacet specular (crisp core sun/moon glitter + broad grazing sheen, clamped at night)
    vec3 H = normalize(L + V);
    float NoL = clamp(dot(N, L), 0.0, 1.0);
    float NoH = clamp(dot(N, H), 0.0, 1.0);
    float VoH = clamp(dot(V, H), 0.0, 1.0);
    float rainRough = uRainIntensity * 0.055;
    float aCore = mix(0.036, 0.095, 1.0 - chopFade) + rainRough;
    float a2 = aCore * aCore;
    float dd = NoH * NoH * (a2 - 1.0) + 1.0;
    float Dcore = a2 / (3.14159265 * dd * dd);
    // Smith GGX geometric shadowing-masking term
    float kG = aCore * 0.5;
    float Gv = NoV / (NoV * (1.0 - kG) + kG + 1e-4);
    float Gl = NoL / (NoL * (1.0 - kG) + kG + 1e-4);
    float Fs = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
    float rainSpecDamp = 1.0 - 0.52 * uRainIntensity;
    float spec = Dcore * Gv * Gl * Fs * NoL * sunAbove * uSpecStrength * rainSpecDamp;

    if (uQuality > 0.5) {
      // Broad soft silk sheen lobe for golden-hour & low-sun reflections
      float aBroad = 0.21 + rainRough;
      float ab2 = aBroad * aBroad;
      float ddb = NoH * NoH * (ab2 - 1.0) + 1.0;
      float Dbroad = ab2 / (3.14159265 * ddb * ddb);
      spec += Dbroad * Fs * NoL * sunAbove * uSpecStrength * rainSpecDamp * 0.14;
    }

    // Fine sunlight sparkle glints dancing along steep sunlit wave facets (daytime/golden hour only)
    vec2 cell = floor(parallaxM / 9.5 + vec2(-uTime * 0.34, uTime * 0.20));
    float g = hash12(cell);
    float glint = max(0.0, step(0.987, g) * (0.35 + 0.65 * sin(uTime * 2.8 + g * 61.0)));
    spec += glint * smoothstep(0.18, 0.85, min(1.0, spec * 5.2)) * 0.72 * chopFade * uSpecStrength * uDayFactor * rainSpecDamp;

    // Hard specular energy cap keeps night lunar highlights restrained and natural
    float maxSpec = mix(1.05, 7.2, uDayFactor);
    vec3 col = mix(body, skyRefl, clamp(F * 0.88 + 0.04, 0.0, 0.90)) + uSunColor.rgb * min(spec, maxSpec) * 0.105;

    // Lacy wind-blown foam texture sampled seamlessly in metric world space
    float foamHi = sampleTiled(uFoamTex, parallaxM / 24.0 + vec2(-uTime * 0.042, uTime * 0.020)).r;
    float foamLo = sampleTiled(uFoamTex, parallaxM / 82.0 + vec2(uTime * 0.015, -uTime * 0.012)).r;
    float foamLace = foamHi * 0.64 + foamLo * 0.36;

    // 1) Crest-only open-ocean breaking whitecaps (strictly gated on positive wave crest height AND steepness)
    float steepness = length(waveGrad);
    float positiveCrest = smoothstep(0.24, 0.68, waveH);
    float breakingSlope = smoothstep(0.16, 0.52, steepness + waveH * 0.38);
    float whitecapGate = positiveCrest * breakingSlope;
    float whitecapRaw = smoothstep(0.28, 0.78, whitecapGate + (foamLace - 0.45) * 0.58 * positiveCrest);
    float whitecap = whitecapRaw * (0.48 + 0.52 * foamHi) * openWater * (0.18 + 0.82 * midFade) * uWhitecapAmount * (1.0 + uRainIntensity * 0.30);
    col = mix(col, uFoamColor.rgb, clamp(whitecap, 0.0, 0.74));

    // 2) Subtle wind-aligned foam streaks on open harbour crests (high tier, daytime only)
    if (uQuality > 0.5 && uDayFactor > 0.15) {
      vec2 streakUv = vec2(dot(parallaxM, vec2(-0.946, 0.324)) / 120.0 - uTime * 0.018, dot(parallaxM, vec2(-0.324, -0.946)) / 16.0);
      float streakTex = sampleTiled(uFoamTex, streakUv).r;
      float streakMask = smoothstep(0.76, 0.94, streakTex) * positiveCrest * openWater * midFade * uWhitecapAmount * uDayFactor;
      col = mix(col, uFoamColor.rgb, clamp(streakMask * 0.28, 0.0, 0.24));
    }

    // 3) Animated surging shoreline wave surf along Hong Kong coasts, piers & breakwaters
    float shoreSurge = 0.5 + 0.5 * sin(shore.r * 24.0 - uTime * 2.1 + waveH * 2.4);
    float shoreBand = smoothstep(0.45, 0.93, shore.r + (foamLace - 0.48) * 0.38 + (shoreSurge - 0.5) * 0.18 * shore.r);
    col = mix(col, uFoamColor.rgb, clamp(shoreBand, 0.0, 1.0) * uFoamAmount);

    // Subtle rainy mist sheen on water surface during active rainfall
    if (uRainIntensity > 0.02) {
      vec3 rainMist = mix(uSkyHorizon.rgb * 0.55, uFoamColor.rgb * 0.45, 0.35);
      col = mix(col, rainMist, uRainIntensity * 0.08 * (1.0 - NoV * 0.5));
    }

    // Rich opaque harbour seawater with gentle coastal edge blending
    float alpha = mix(uAlpha, min(uAlpha, 0.84), smoothstep(0.80, 1.0, shallow));

    m.diffuse = col;
    m.alpha = alpha;
    return m;
  }
`;

interface SeaMeshJson {
  bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number };
  triangleCount: number;
  coords: number[];
}

interface CesiumInternalTexture {
  width?: number;
  height?: number;
  copyFrom?: (options: {
    source: { width: number; height: number; arrayBufferView: Uint8Array };
    skipColorSpaceConversion?: boolean;
  }) => void;
}

export interface HkWaterHandle {
  syncSun(time: Cesium.JulianDate): void;
  setVisible(show: boolean): void;
  setRainIntensity(intensity: number): void;
  getRainIntensity(): number;
  getSunElevationDeg(): number;
  getQualityMode(): WaterQualityMode;
  setQualityOverride(mode: WaterQualityOverride): void;
  getFpsEstimate(): number;
  dispose(): void;
}

function setColorRgb(target: Cesium.Color, rgb: RgbTuple): void {
  target.red = rgb.r;
  target.green = rgb.g;
  target.blue = rgb.b;
  target.alpha = 1.0;
}

function createInitialWaveSimCanvas(size: number, rgba: Uint8Array): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (ctx) {
    const img = ctx.createImageData(size, size);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
  }
  return c;
}

export async function addHkWater(viewer: Cesium.Viewer): Promise<HkWaterHandle | null> {
  try {
    const res = await fetch("./water/sea-mesh.json");
    if (!res.ok) return null;
    const mesh = (await res.json()) as SeaMeshJson;
    const { coords, bbox } = mesh;
    const n = coords.length / 2;

    const positions = new Float64Array(n * 3);
    const normals = new Float32Array(n * 3);
    const sts = new Float32Array(n * 2);
    const scratch = new Cesium.Cartesian3();

    const lonSpan = bbox.maxLon - bbox.minLon;
    const latSpan = bbox.maxLat - bbox.minLat;

    const degrees = new Array<number>(n * 3);
    for (let i = 0; i < n; i++) {
      const lon = coords[i * 2]!;
      const lat = coords[i * 2 + 1]!;
      degrees[i * 3] = lon;
      degrees[i * 3 + 1] = lat;
      degrees[i * 3 + 2] = HEIGHT;
      sts[i * 2] = (lon - bbox.minLon) / lonSpan;
      sts[i * 2 + 1] = (lat - bbox.minLat) / latSpan;
    }

    const cart = Cesium.Cartesian3.fromDegreesArrayHeights(degrees);
    for (let i = 0; i < n; i++) {
      const p = cart[i]!;
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      Cesium.Cartesian3.normalize(p, scratch);
      normals[i * 3] = scratch.x;
      normals[i * 3 + 1] = scratch.y;
      normals[i * 3 + 2] = scratch.z;
    }

    const indices = new Uint16Array(n);
    for (let i = 0; i < n; i++) indices[i] = i;

    const attrs = new Cesium.GeometryAttributes();
    attrs.position = new Cesium.GeometryAttribute({
      componentDatatype: Cesium.ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3,
      values: positions,
    });
    attrs.normal = new Cesium.GeometryAttribute({
      componentDatatype: Cesium.ComponentDatatype.FLOAT,
      componentsPerAttribute: 3,
      values: normals,
    });
    attrs.st = new Cesium.GeometryAttribute({
      componentDatatype: Cesium.ComponentDatatype.FLOAT,
      componentsPerAttribute: 2,
      values: sts,
    });

    const geometry = new Cesium.Geometry({
      attributes: attrs,
      indices,
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(Array.from(positions)),
    });

    const waveSim = new WaveEquationSim(WAVE_SIM_SIZE);
    const governor = new WaterQualityGovernor({ fallbackThresholdFps: 45, recoverThresholdFps: 54 });
    const initialWaveCanvas = createInitialWaveSimCanvas(WAVE_SIM_SIZE, waveSim.rgba);

    const uDeep = new Cesium.Color(0.034, 0.172, 0.228, 1.0);
    const uShallow = new Cesium.Color(0.075, 0.315, 0.355, 1.0);
    const uSkyHorizon = new Cesium.Color(0.68, 0.80, 0.89, 1.0);
    const uSkyZenith = new Cesium.Color(0.18, 0.42, 0.66, 1.0);
    const uSunColor = new Cesium.Color(1.0, 0.98, 0.92, 1.0);
    const uFoamColor = new Cesium.Color(0.94, 0.97, 0.99, 1.0);
    const lightWorld = new Cesium.Cartesian3(0, 0, 1);
    const eyeSun = new Cesium.Cartesian3(0, 0, 1);

    const material = new Cesium.Material({
      translucent: true,
      fabric: {
        type: "HKOceanPro",
        uniforms: {
          uTime: 0,
          uShore: "./water/water-shore.png",
          uNormal: "./water/water-normal.png",
          uFoamTex: "./water/water-foam.png",
          uWaveSim: initialWaveCanvas,
          uDeep,
          uShallow,
          uSkyHorizon,
          uSkyZenith,
          uSunColor,
          uFoamColor,
          uSunDirEC: eyeSun,
          uSpecStrength: 1.0,
          uFoamAmount: 0.42,
          uWhitecapAmount: 0.55,
          uDayFactor: 1.0,
          uAlpha: 0.96,
          uRainIntensity: 0.0,
          uQuality: 1.0,
        },
        source: OCEAN_SOURCE,
      },
    });

    const primitive = new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry }),
      appearance: new Cesium.MaterialAppearance({
        material,
        materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED,
        translucent: true,
        flat: true,
      }),
      asynchronous: false,
    });
    viewer.scene.primitives.add(primitive);

    // Reusable scratch objects (zero per-frame allocations)
    const rotScratch = new Cesium.Matrix3();
    const viewRotScratch = new Cesium.Matrix3();
    const sunInertialScratch = new Cesium.Cartesian3();
    const moonInertialScratch = new Cesium.Cartesian3();
    const sunWorldScratch = new Cesium.Cartesian3();
    const moonWorldScratch = new Cesium.Cartesian3();
    const copyOpts = {
      source: {
        width: WAVE_SIM_SIZE,
        height: WAVE_SIM_SIZE,
        arrayBufferView: waveSim.rgba,
      },
      skipColorSpaceConversion: true,
    };

    let lastSunElDeg = 0;
    let rainIntensity = 0;

    const syncSun = (time: Cesium.JulianDate) => {
      const rot =
        Cesium.Transforms.computeIcrfToFixedMatrix(time, rotScratch) ??
        Cesium.Transforms.computeTemeToPseudoFixedMatrix(time, rotScratch);

      Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(time, sunInertialScratch);
      Cesium.Matrix3.multiplyByVector(rot, sunInertialScratch, sunWorldScratch);
      Cesium.Cartesian3.normalize(sunWorldScratch, sunWorldScratch);

      Cesium.Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(time, moonInertialScratch);
      Cesium.Matrix3.multiplyByVector(rot, moonInertialScratch, moonWorldScratch);
      Cesium.Cartesian3.normalize(moonWorldScratch, moonWorldScratch);

      const sunSinEl = Cesium.Math.clamp(Cesium.Cartesian3.dot(sunWorldScratch, HK_UP_ECEF), -1, 1);
      const moonSinEl = Cesium.Math.clamp(Cesium.Cartesian3.dot(moonWorldScratch, HK_UP_ECEF), -1, 1);
      const sunElDeg = Cesium.Math.toDegrees(Math.asin(sunSinEl));
      const moonElDeg = Cesium.Math.toDegrees(Math.asin(moonSinEl));
      lastSunElDeg = sunElDeg;

      const palette = computeOceanPalette(sunElDeg, moonElDeg);
      setColorRgb(uDeep, palette.deep);
      setColorRgb(uShallow, palette.shallow);
      setColorRgb(uSkyHorizon, palette.skyHorizon);
      setColorRgb(uSkyZenith, palette.skyZenith);
      setColorRgb(uSunColor, palette.sunColor);
      setColorRgb(uFoamColor, palette.foamColor);
      material.uniforms.uSpecStrength = palette.specularStrength;
      material.uniforms.uFoamAmount = palette.foamAmount;
      material.uniforms.uWhitecapAmount = palette.whitecapAmount;
      material.uniforms.uDayFactor = palette.dayFactor;
      material.uniforms.uAlpha = palette.alpha;

      // Track the sun during day/twilight and smoothly switch specular direction to the moon at night
      Cesium.Cartesian3.clone(palette.useMoonSpecular ? moonWorldScratch : sunWorldScratch, lightWorld);
    };

    syncSun(viewer.clock.currentTime);

    let lastClockJulianDay = -1;
    let lastClockSec = -1;
    let lastWaveStepMs = performance.now();

    const stopPreRender = viewer.scene.preRender.addEventListener(() => {
      if (!primitive.show) return;
      const nowMs = performance.now();
      const mode = governor.recordFrame(nowMs);
      const isHigh = mode === "high";
      material.uniforms.uQuality = isHigh ? 1.0 : 0.0;
      material.uniforms.uTime = nowMs * 0.001;
      material.uniforms.uRainIntensity = rainIntensity;

      // Advance 2D wave-equation PDE & upload in-place at ~30 Hz when in high quality mode (zero allocations)
      if (isHigh && nowMs - lastWaveStepMs >= 32) {
        const dtSec = (nowMs - lastWaveStepMs) * 0.001;
        lastWaveStepMs = nowMs;
        waveSim.step(dtSec, 1.0 + rainIntensity * 0.65, rainIntensity);
        const textures = (material as unknown as { _textures?: Record<string, CesiumInternalTexture> })._textures;
        const simTex = textures?.["uWaveSim"];
        if (simTex && simTex.width === WAVE_SIM_SIZE && typeof simTex.copyFrom === "function") {
          simTex.copyFrom(copyOpts);
        }
      }

      const nowTime = viewer.clock.currentTime;
      if (
        nowTime.dayNumber !== lastClockJulianDay ||
        Math.abs(nowTime.secondsOfDay - lastClockSec) >= 5
      ) {
        lastClockJulianDay = nowTime.dayNumber;
        lastClockSec = nowTime.secondsOfDay;
        syncSun(nowTime);
      }
      Cesium.Matrix4.getMatrix3(viewer.camera.viewMatrix, viewRotScratch);
      Cesium.Matrix3.multiplyByVector(viewRotScratch, lightWorld, eyeSun);
      Cesium.Cartesian3.normalize(eyeSun, eyeSun);
    });

    return {
      syncSun,
      setVisible(show: boolean) {
        primitive.show = show;
      },
      setRainIntensity(intensity: number) {
        rainIntensity = Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 0;
        material.uniforms.uRainIntensity = rainIntensity;
      },
      getRainIntensity: () => rainIntensity,
      getSunElevationDeg: () => lastSunElDeg,
      getQualityMode: () => governor.getMode(),
      setQualityOverride(mode: WaterQualityOverride) {
        governor.setOverride(mode);
        material.uniforms.uQuality = governor.getMode() === "high" ? 1.0 : 0.0;
      },
      getFpsEstimate: () => governor.getFpsEstimate(),
      dispose() {
        stopPreRender();
        if (!viewer.isDestroyed()) {
          viewer.scene.primitives.remove(primitive);
        }
      },
    };
  } catch {
    return null;
  }
}

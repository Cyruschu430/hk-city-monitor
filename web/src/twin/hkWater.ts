// hkWater.ts — Photorealistic Dynamic Ocean Wave Shader for CesiumJS 3D Base.
//
// Features:
//   - Single pre-triangulated territory-wide HK sea layer (`113.8°E..114.6°E, 22.05°N..22.65°N`, 3,456 tris)
//     seated cleanly above LandsD F2 static harbour water (~2.0-2.3 m) and below coastal seawalls/promenades (>=4.0 m)
//   - Real-time astronomical Sun & Moon directions derived directly from `viewer.clock.currentTime`
//     (100% consistent with Cesium `scene.sun`, `SunLight`, and 4D time-machine scrubbing)
//   - World-locked East/North tangent frame so waves roll along real compass bearings without spinning
//   - Domain-warped 6-layer dynamic trochoidal/Stokes rolling swells + harbour chop (zero grid/waffle tiling)
//     combined with distance-filtered multi-octave capillary normal-map ripples & tangent-space parallax relief
//   - Translucent sunlit wave-crest subsurface scattering + trough absorption (zero glow at night)
//   - Physical Schlick Fresnel sky dome reflection (horizon -> zenith gradient + solar sky aureole)
//   - GGX microfacet specular + sun/moon glint sparkle path (strictly clamped against night blowout)
//   - Dynamic open-ocean crest whitecaps + animated surging shoreline surf (`water-shore.png`, `water-foam.png`)
//   - Zero per-frame heap allocations & zero extra DataSource entities

import * as Cesium from "cesium";
import { computeOceanPalette, type RgbTuple } from "./hkSun.ts";

// Seated ~0.8 m above LandsD F2 static Victoria Harbour sea surface (~2.0-2.3 m) so this single
// dynamic ocean layer covers all harbour & coastal waters cleanly while seawalls, piers, and
// waterfront promenades (>=4.0 m) stay crisp and dry.
const HEIGHT = 3.25;
const HK_HARBOUR_POS = Cesium.Cartesian3.fromDegrees(114.1675, 22.2905, 0);
const HK_UP_ECEF = Cesium.Cartesian3.normalize(HK_HARBOUR_POS, new Cesium.Cartesian3());

const OCEAN_SOURCE = `
  uniform float uTime;
  uniform sampler2D uShore;
  uniform sampler2D uNormal;
  uniform sampler2D uFoamTex;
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

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  // Evaluate a 2nd-order Stokes / trochoidal rolling ocean wave (peaked crest, broad trough).
  // Returns vec3(height, dHeight/dx, dHeight/dy) in metric world coordinates.
  vec3 stokesWave(vec2 posM, vec2 dir, float wavelength, float amp, float speed, float time) {
    float k = 6.2831853 / wavelength;
    float ph = dot(dir, posM) * k - time * speed * k;
    float s = sin(ph);
    float c = cos(ph);
    float h = amp * (s + 0.24 * (2.0 * s * s - 1.0));
    float dh = amp * k * c * (1.0 + 0.96 * s);
    return vec3(h, dir.x * dh, dir.y * dh);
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

    // Smooth perspective LOD weights: zero far-view waffle tiling, full multi-layer waves up close
    float farSwellFade = 1.0 - smoothstep(2800.0, 9500.0, camDist);
    float midFade = 1.0 - smoothstep(1400.0, 5200.0, camDist);
    float chopFade = 1.0 - smoothstep(550.0, 2600.0, camDist);
    float fineFade = 1.0 - smoothstep(220.0, 1300.0, camDist);

    // Coastal sheltering dampens tall open-sea swells in shallow piers/inlets
    vec4 shore = texture(uShore, st);
    float shallow = shore.g;
    float openWater = mix(1.0, 0.45, smoothstep(0.35, 0.92, shallow));

    // Macro organic domain warp (breaks periodic stripe/grid patterns into wind-curved wave trains
    // and produces natural aerial wind-slick patches across Victoria Harbour at overview distance)
    vec2 warp1 = texture(uNormal, posM / 1450.0 + vec2(-uTime * 0.0022, uTime * 0.0014)).xy * 2.0 - 1.0;
    vec2 warp2 = texture(uNormal, posM / 480.0 + vec2(uTime * 0.0045, -uTime * 0.0032)).xy * 2.0 - 1.0;
    vec2 wavePos = posM + warp1 * 26.0 + warp2 * 9.0;

    // 6-layer wind-fan directional rolling swells & harbour chop (non-orthogonal, incommensurate wavelengths)
    vec3 w1 = stokesWave(wavePos, vec2(-0.940,  0.342), 142.0, 0.42 * openWater, 9.8, uTime) * (0.18 + 0.82 * farSwellFade);
    vec3 w2 = stokesWave(wavePos, vec2(-0.766,  0.643),  83.0, 0.28 * openWater, 7.6, uTime) * farSwellFade;
    vec3 w3 = stokesWave(wavePos, vec2(-0.980, -0.199),  47.0, 0.19 * openWater, 5.9, uTime) * midFade;
    vec3 w4 = stokesWave(wavePos, vec2(-0.530, -0.848),  24.0, 0.115,            4.3, uTime) * midFade;
    vec3 w5 = stokesWave(wavePos, vec2(-0.839,  0.545),  12.5, 0.070,            3.1, uTime) * chopFade;
    vec3 w6 = stokesWave(wavePos, vec2( 0.454, -0.891),   6.2, 0.036,            2.2, uTime) * fineFade;

    float waveH = w1.x + w2.x + w3.x + w4.x + w5.x + w6.x;
    vec2 waveGrad = w1.yz + w2.yz + w3.yz + w4.yz + w5.yz + w6.yz;

    // Subtle tangent-space wave parallax so rolling crests read with genuine 3D relief
    vec2 viewTB = vec2(dot(V, T), dot(V, B));
    float viewUp = max(dot(V, N0), 0.24);
    vec2 parallaxM = posM - (viewTB / viewUp) * clamp(waveH * 0.9, -1.5, 1.5) * (0.20 + 0.80 * chopFade);

    // Distance-filtered capillary normal-map ripples + organic macro harbour wind-slicks
    vec2 uvCap1 = parallaxM / 46.0 + vec2(-uTime * 0.044, uTime * 0.024);
    vec2 uvCap2 = parallaxM / 15.5 + vec2(uTime * 0.056, -uTime * 0.038);
    vec2 uvBroad = parallaxM / 260.0 + vec2(-uTime * 0.012, uTime * 0.009);
    vec2 nCap1 = texture(uNormal, uvCap1).xy * 2.0 - 1.0;
    vec2 nCap2 = texture(uNormal, uvCap2).xy * 2.0 - 1.0;
    vec2 nBroad = texture(uNormal, uvBroad).xy * 2.0 - 1.0;

    vec2 capSlope =
      nCap2 * (0.26 * fineFade) +
      nCap1 * (0.24 * chopFade + 0.06 * midFade) +
      nBroad * (0.11 * (0.35 + 0.65 * farSwellFade)) +
      warp2 * 0.045;

    // Combine analytic wave slopes with capillary ripple slopes
    vec2 totalSlope = clamp(waveGrad * 1.45 + capSlope, vec2(-0.82), vec2(0.82));
    vec3 N = normalize(N0 - T * totalSlope.x - B * totalSlope.y);

    // Real astronomical Sun / Moon direction
    vec3 L = normalize(uSunDirEC);
    float sunAbove = smoothstep(-0.04, 0.08, dot(N0, L));

    // Depth-tinted HK marine body with organic wind-patch variation, trough darkening & sunlit crest SSS
    float windPatch = 0.94 + 0.12 * clamp(warp1.x * 0.5 + 0.5, 0.0, 1.0);
    float waveNorm = clamp(waveH * 0.72 + 0.5, 0.0, 1.0);
    vec3 body = mix(uDeep.rgb, uShallow.rgb, shallow * 0.82) * windPatch;
    body *= mix(0.85, 1.13, waveNorm);

    // Subsurface emerald-turquoise glow through sunlit wave crests (zero at night)
    float crestPeak = smoothstep(0.16, 0.78, waveH);
    float backScatter = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0);
    float sssMask = crestPeak * (0.28 + 0.72 * backScatter) * sunAbove * uDayFactor;
    vec3 sssTint = mix(uShallow.rgb, vec3(0.06, 0.42, 0.44), 0.50);
    body += sssTint * sssMask * 0.32;

    // Physical Schlick Fresnel (water IOR 1.333 -> F0 = 0.0204) + sky dome reflection
    float NoV = clamp(dot(N, V), 0.0, 1.0);
    float F0 = 0.0204;
    float F = F0 + 0.9796 * pow(1.0 - NoV, 5.0);
    vec3 R = reflect(-V, N);
    float reflElev = clamp(dot(R, N0), 0.02, 1.0);
    vec3 skyRefl = mix(uSkyHorizon.rgb, uSkyZenith.rgb, pow(reflElev, 0.58));

    // Solar / lunar sky aureole along reflection vector
    float aureole = pow(clamp(dot(R, L), 0.0, 1.0), 9.0) * 0.46 * sunAbove * uSpecStrength;
    skyRefl += uSunColor.rgb * aureole;

    // GGX microfacet specular (crisp wave-crest sun path, strictly clamped at night)
    vec3 H = normalize(L + V);
    float NoL = clamp(dot(N, L), 0.0, 1.0);
    float NoH = clamp(dot(N, H), 0.0, 1.0);
    float a = mix(0.052, 0.115, 1.0 - chopFade);
    float a2 = a * a;
    float dd = NoH * NoH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * dd * dd);
    float VoH = clamp(dot(V, H), 0.0, 1.0);
    float Fs = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
    float spec = D * Fs * NoL * sunAbove * uSpecStrength;

    // Fine sunlight sparkle glints dancing along steep wave facets (daytime only)
    vec2 cell = floor(parallaxM / 10.5 + vec2(-uTime * 0.36, uTime * 0.22));
    float g = hash(cell);
    float glint = max(0.0, step(0.989, g) * (0.35 + 0.65 * sin(uTime * 2.6 + g * 61.0)));
    spec += glint * smoothstep(0.22, 0.88, min(1.0, spec * 5.0)) * 0.68 * chopFade * uSpecStrength * uDayFactor;

    float maxSpec = mix(1.2, 6.8, uDayFactor);
    vec3 col = mix(body, skyRefl, clamp(F * 0.88 + 0.04, 0.0, 0.90)) + uSunColor.rgb * min(spec, maxSpec) * 0.10;

    // Lacy wind-blown foam texture sampled in metric world space
    float foamHi = texture(uFoamTex, parallaxM / 26.0 + vec2(-uTime * 0.046, uTime * 0.022)).r;
    float foamLo = texture(uFoamTex, parallaxM / 88.0 + vec2(uTime * 0.017, -uTime * 0.014)).r;
    float foamLace = foamHi * 0.62 + foamLo * 0.38;

    // 1) Dynamic open-ocean whitecaps on steep breaking wave crests (lit by uFoamColor -> dark at night)
    float steepness = length(waveGrad);
    float crestEnergy = waveH * 0.92 + steepness * 1.55;
    float whitecapRaw = smoothstep(0.38, 0.88, crestEnergy + (foamLace - 0.46) * 0.54);
    float whitecap = whitecapRaw * (0.45 + 0.55 * foamHi) * openWater * (0.16 + 0.84 * midFade) * uWhitecapAmount;
    col = mix(col, uFoamColor.rgb, clamp(whitecap, 0.0, 0.72));

    // 2) Animated surging shoreline wave surf along Hong Kong coasts & breakwaters
    float shoreSurge = 0.5 + 0.5 * sin(shore.r * 24.0 - uTime * 2.0 + waveH * 2.2);
    float shoreBand = smoothstep(0.46, 0.94, shore.r + (foamLace - 0.48) * 0.36 + (shoreSurge - 0.5) * 0.16 * shore.r);
    col = mix(col, uFoamColor.rgb, clamp(shoreBand, 0.0, 1.0) * uFoamAmount);

    // Rich opaque harbour seawater with gentle coastal edge blending
    float alpha = mix(uAlpha, min(uAlpha, 0.82), smoothstep(0.80, 1.0, shallow));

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

export interface HkWaterHandle {
  syncSun(time: Cesium.JulianDate): void;
  setVisible(show: boolean): void;
  getSunElevationDeg(): number;
  dispose(): void;
}

function setColorRgb(target: Cesium.Color, rgb: RgbTuple): void {
  target.red = rgb.r;
  target.green = rgb.g;
  target.blue = rgb.b;
  target.alpha = 1.0;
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
        type: "HKOcean",
        uniforms: {
          uTime: 0,
          uShore: "./water/water-shore.png",
          uNormal: "./water/water-normal.png",
          uFoamTex: "./water/water-foam.png",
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
    let lastSunElDeg = 0;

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
    const stopPreRender = viewer.scene.preRender.addEventListener(() => {
      if (!primitive.show) return;
      material.uniforms.uTime = performance.now() / 1000;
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
      getSunElevationDeg: () => lastSunElDeg,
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

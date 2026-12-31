// hkWater.ts — Animated Photorealistic Hong Kong Ocean Water Shader for CesiumJS 3D Base.
//
// Features:
//   - Pre-triangulated territory-wide HK sea mesh (`113.8°E..114.6°E, 22.05°N..22.65°N`, 3,456 tris)
//   - Real-time astronomical Sun & Moon directions derived directly from `viewer.clock.currentTime`
//     (100% consistent with Cesium `scene.sun`, `SunLight`, and 4D time-machine scrubbing)
//   - Multi-octave animated wave normal perturbation with distance anti-aliasing
//   - Physical Schlick Fresnel sky dome reflection (horizon -> zenith gradient + solar sky aureole)
//   - GGX microfacet specular + sun/moon glint sparkle path
//   - Shoreline depth-feathered coastal blending & ambient-lit lace foam (`water-shore.png`, `water-foam.png`)
//   - Zero per-frame heap allocations & zero extra DataSource entities

import * as Cesium from "cesium";
import { computeOceanPalette, type RgbTuple } from "./hkSun.ts";

// Align with Terrain3D harbour sea level (~0.5 m MSL quantization) + 0.55 m clearance
// so depth-tested water ripples render across Victoria Harbour while coastal land (>=3 m) stays dry.
const HEIGHT = 1.05;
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
  uniform float uAlpha;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material m = czm_getDefaultMaterial(materialInput);
    vec2 st = materialInput.st;
    vec3 N0 = normalize(materialInput.normalEC);
    vec3 toEye = materialInput.positionToEyeEC;
    float camDist = length(toEye);
    vec3 V = toEye / max(camDist, 1.0);

    // Distance-attenuated 3-octave wave normals: macro harbour swell + medium chop + fine close ripples
    float nearDetail = 1.0 - smoothstep(1000.0, 9000.0, camDist);
    vec2 uv1 = st * 680.0 + vec2(uTime * 0.011, uTime * 0.007);
    vec2 uv2 = st * 155.0 - vec2(uTime * 0.0045, -uTime * 0.0075);
    vec2 uv3 = st * 34.0 + vec2(-uTime * 0.0018, uTime * 0.0026);
    vec2 s1 = texture(uNormal, uv1).xy * 2.0 - 1.0;
    vec2 s2 = texture(uNormal, uv2).xy * 2.0 - 1.0;
    vec2 s3 = texture(uNormal, uv3).xy * 2.0 - 1.0;
    vec2 slope = (s1 * (0.42 * nearDetail + 0.10) + s2 * 0.42 + s3 * 0.34) * 0.82;

    vec3 helper = abs(N0.z) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 T = normalize(cross(N0, helper));
    vec3 B = cross(N0, T);
    vec3 N = normalize(N0 + T * slope.x + B * slope.y);

    // Depth-tinted refracted ocean body (deep Victoria Harbour vs coastal shallows)
    vec4 shore = texture(uShore, st);
    float shallow = shore.g;
    vec3 body = mix(uDeep.rgb, uShallow.rgb, shallow * 0.88);

    // Physical Schlick Fresnel + horizon-to-zenith sky reflection aligned to true local vertical (N0)
    float NoV = clamp(dot(N, V), 0.0, 1.0);
    float F0 = 0.025;
    float F = F0 + (0.975 - F0) * pow(1.0 - NoV, 4.5);
    vec3 R = reflect(-V, N);
    float reflElev = clamp(dot(R, N0), 0.0, 1.0);
    vec3 skyRefl = mix(uSkyHorizon.rgb, uSkyZenith.rgb, pow(reflElev, 0.55));

    // Real astronomical Sun / Moon reflection aureole & GGX microfacet specular glint
    vec3 L = normalize(uSunDirEC);
    float sunAbove = smoothstep(-0.04, 0.08, dot(N0, L));
    float aureole = pow(clamp(dot(R, L), 0.0, 1.0), 8.0) * 0.55 * sunAbove * uSpecStrength;
    skyRefl += uSunColor.rgb * aureole;

    vec3 H = normalize(L + V);
    float NoL = clamp(dot(N, L), 0.0, 1.0);
    float NoH = clamp(dot(N, H), 0.0, 1.0);
    float a = 0.072;
    float a2 = a * a;
    float dd = NoH * NoH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * dd * dd);
    float VoH = clamp(dot(V, H), 0.0, 1.0);
    float Fs = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
    float spec = D * Fs * NoL * sunAbove * uSpecStrength;

    // Fine sunlight sparkle glints along the sun reflection path
    vec2 cell = floor(st * 4200.0 + vec2(uTime * 0.24, -uTime * 0.17));
    float g = hash(cell);
    float glint = max(0.0, step(0.990, g) * (0.4 + 0.6 * sin(uTime * 2.2 + g * 61.0)));
    spec += glint * smoothstep(0.22, 0.85, min(1.0, spec * 6.0)) * 0.78 * nearDetail * uSpecStrength;

    vec3 col = mix(body, skyRefl, clamp(F * 0.94 + 0.06, 0.0, 0.96)) + uSunColor.rgb * min(spec, 7.5) * 0.105;

    // Natural ambient-lit shoreline wave foam
    float pattern = texture(uFoamTex, st * 1500.0 + vec2(uTime * 0.018, -uTime * 0.012)).r;
    float pattern2 = texture(uFoamTex, st * 480.0 - vec2(uTime * 0.009, uTime * 0.007)).r;
    float lace = pattern * 0.62 + pattern2 * 0.38;
    float band = smoothstep(0.48, 0.95, shore.r + (lace - 0.5) * 0.38);
    col = mix(col, uFoamColor.rgb, clamp(band, 0.0, 1.0) * uFoamAmount);

    // Opaque open-harbour seawater with gentle feathering at very shallow shoreline edges
    float alpha = mix(uAlpha, min(uAlpha, 0.72), smoothstep(0.78, 1.0, shallow));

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

    const uDeep = new Cesium.Color(0.034, 0.175, 0.295, 1.0);
    const uShallow = new Cesium.Color(0.086, 0.365, 0.455, 1.0);
    const uSkyHorizon = new Cesium.Color(0.70, 0.84, 0.96, 1.0);
    const uSkyZenith = new Cesium.Color(0.20, 0.48, 0.82, 1.0);
    const uSunColor = new Cesium.Color(1.0, 0.98, 0.92, 1.0);
    const uFoamColor = new Cesium.Color(0.96, 0.98, 1.0, 1.0);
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
          uFoamAmount: 0.4,
          uAlpha: 0.91,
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

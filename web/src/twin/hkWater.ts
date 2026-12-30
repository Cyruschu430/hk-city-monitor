// hkWater.ts — Animated Photorealistic Hong Kong Ocean Water Shader for CesiumJS 3D Twin.
//
// Ported and adapted from kwai-tsing-occ (`hkWater.js`) with Ultra-Water (MIT) shading:
//   - Pre-triangulated territory-wide HK sea mesh (`113.8°E..114.6°E, 22.05°N..22.65°N`, 3,456 tris)
//   - Dual scrolling detail normal maps for dynamic Victoria Harbour wave ripples
//   - Lagarde Fresnel sky reflections + GGX specular sun/moon glint sparkle path
//   - Baked coastline distance map (`water-shore.png`) driving animated lace shoreline foam
//   - Subtle cyan coastline glow lines + automatic day/night/x-ray mode adaptation

import * as Cesium from "cesium";
import type { MeshMode } from "../core/twinStore.ts";

// Align with Terrain3D harbour sea level (~0.5 m MSL quantization) + 0.55 m clearance
// so depth-tested water ripples render across Victoria Harbour while coastal land (>=3 m) stays dry.
const HEIGHT = 1.05;

const OCEAN_SOURCE = `
  uniform float uTime;
  uniform sampler2D uShore;
  uniform sampler2D uNormal;
  uniform sampler2D uFoamTex;
  uniform vec4 uDeep;
  uniform vec4 uShallow;
  uniform vec4 uSky;
  uniform vec4 uSunColor;
  uniform vec4 uFoamColor;
  uniform vec3 uSunDirEC;
  uniform float uFoamAmount;
  uniform float uAlpha;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material m = czm_getDefaultMaterial(materialInput);
    vec2 st = materialInput.st;
    vec3 N0 = normalize(materialInput.normalEC);
    vec3 V = normalize(materialInput.positionToEyeEC);

    vec2 uv1 = st * 1050.0 + vec2(uTime * 0.011, uTime * 0.007);
    vec2 uv2 = st * 260.0 - vec2(uTime * 0.004, -uTime * 0.009);
    vec2 s1 = texture(uNormal, uv1).xy * 2.0 - 1.0;
    vec2 s2 = texture(uNormal, uv2).xy * 2.0 - 1.0;
    vec2 slope = (s1 * 0.62 + s2 * 0.38) * 0.72;

    vec3 helper = abs(N0.z) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 T = normalize(cross(N0, helper));
    vec3 B = cross(N0, T);
    vec3 N = normalize(N0 + T * slope.x + B * slope.y);

    vec4 shore = texture(uShore, st);
    float shallow = shore.g;
    vec3 body = mix(uDeep.rgb, uShallow.rgb, shallow * 0.9);

    float NoV = clamp(dot(N, V), 0.0, 1.0);
    float F0 = 0.02;
    float F = F0 + (0.98 - F0) * pow(1.0 - NoV, 5.0);
    vec3 R = reflect(-V, N);
    vec3 refl = mix(uSky.rgb, uSky.rgb * 2.1, clamp(R.z * 0.5 + 0.5, 0.0, 1.0));

    vec3 L = normalize(uSunDirEC);
    vec3 H = normalize(L + V);
    float NoL = clamp(dot(N, L), 0.0, 1.0);
    float NoH = clamp(dot(N, H), 0.0, 1.0);
    float a = 0.062;
    float a2 = a * a;
    float dd = NoH * NoH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * dd * dd);
    float VoH = clamp(dot(V, H), 0.0, 1.0);
    float Fs = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
    float spec = D * Fs * NoL;

    vec2 cell = floor(st * 5200.0 + vec2(uTime * 0.28, -uTime * 0.19));
    float g = hash(cell);
    float glint = max(0.0, step(0.992, g) * (0.4 + 0.6 * sin(uTime * 2.4 + g * 61.0)));
    spec += glint * smoothstep(0.35, 0.9, min(1.0, spec * 6.0)) * 0.7;

    vec3 col = mix(body, refl, F) + uSunColor.rgb * min(spec, 7.0) * 0.078;

    float pattern = texture(uFoamTex, st * 1500.0 + vec2(uTime * 0.020, -uTime * 0.014)).r;
    float pattern2 = texture(uFoamTex, st * 480.0 - vec2(uTime * 0.010, uTime * 0.008)).r;
    float lace = pattern * 0.62 + pattern2 * 0.38;
    float band = smoothstep(0.46, 0.94, shore.r + (lace - 0.5) * 0.40);
    col = mix(col, uFoamColor.rgb, clamp(band, 0.0, 1.0) * uFoamAmount);

    m.diffuse = col;
    m.alpha = uAlpha;
    return m;
  }
`;

interface SeaMeshJson {
  bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number };
  triangleCount: number;
  coords: number[];
}

export interface HkWaterHandle {
  setMode(mode: MeshMode): void;
  setVisible(show: boolean): void;
  dispose(): void;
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

    const sunDirENU = new Cesium.Cartesian3(
      Math.cos(Cesium.Math.toRadians(28)) * Math.cos(Cesium.Math.toRadians(300)),
      Math.cos(Cesium.Math.toRadians(28)) * Math.sin(Cesium.Math.toRadians(300)),
      Math.sin(Cesium.Math.toRadians(28)),
    );
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(114.1675, 22.2905, 0));
    const sunWorld = Cesium.Matrix4.multiplyByPointAsVector(enu, sunDirENU, new Cesium.Cartesian3());
    Cesium.Cartesian3.normalize(sunWorld, sunWorld);

    const material = new Cesium.Material({
      translucent: true,
      fabric: {
        type: "HKOcean",
        uniforms: {
          uTime: 0,
          uShore: "./water/water-shore.png",
          uNormal: "./water/water-normal.png",
          uFoamTex: "./water/water-foam.png",
          uDeep: new Cesium.Color(0.01, 0.032, 0.062, 1.0),
          uShallow: new Cesium.Color(0.038, 0.135, 0.195, 1.0),
          uSky: new Cesium.Color(0.045, 0.08, 0.125, 1.0),
          uSunColor: new Cesium.Color(0.7, 0.88, 1.0, 1.0),
          uFoamColor: new Cesium.Color(0.62, 0.88, 0.96, 1.0),
          uSunDirEC: sunWorld,
          uFoamAmount: 0.52,
          uAlpha: 0.9,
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

    const m3 = new Cesium.Matrix3();
    const eyeSun = new Cesium.Cartesian3();
    const stopPreRender = viewer.scene.preRender.addEventListener(() => {
      if (!primitive.show) return;
      material.uniforms.uTime = performance.now() / 1000;
      Cesium.Matrix4.getMatrix3(viewer.camera.viewMatrix, m3);
      Cesium.Matrix3.multiplyByVector(m3, sunWorld, eyeSun);
      Cesium.Cartesian3.normalize(eyeSun, eyeSun);
      material.uniforms.uSunDirEC = eyeSun;
    });

    // Subtle luminous shoreline contour
    const shoreDs = new Cesium.CustomDataSource("hk-shoreline-glow");
    await viewer.dataSources.add(shoreDs);
    try {
      const sres = await fetch("./water/hk-water.geojson");
      if (sres.ok) {
        const gj = (await sres.json()) as GeoJSON.FeatureCollection;
        for (const f of gj.features) {
          const geom = f.geometry;
          if (!geom) continue;
          const polys =
            geom.type === "Polygon"
              ? [geom.coordinates as number[][][]]
              : geom.type === "MultiPolygon"
                ? (geom.coordinates as number[][][][])
                : [];
          for (const [, ...holes] of polys) {
            for (const hole of holes) {
              if (!hole || hole.length < 4) continue;
              shoreDs.entities.add({
                polyline: {
                  positions: Cesium.Cartesian3.fromDegreesArray(
                    hole.flatMap(([lon, lat]) => [lon!, lat!]),
                  ),
                  width: 1.8,
                  clampToGround: true,
                  material: new Cesium.PolylineGlowMaterialProperty({
                    color: new Cesium.Color(0.22, 0.86, 1.0, 0.34),
                    glowPower: 0.22,
                  }),
                },
              });
            }
          }
        }
      }
    } catch {
      /* shoreline glow is decorative */
    }

    let lastMode: MeshMode = "tilemodel";
    const setMode = (mode: MeshMode) => {
      lastMode = mode;
      if (mode === "tilemodel") {
        // Clear, natural photorealistic daytime Victoria Harbour & HK coastal waters
        material.uniforms.uDeep = new Cesium.Color(0.05, 0.22, 0.36, 1.0);
        material.uniforms.uShallow = new Cesium.Color(0.11, 0.42, 0.52, 1.0);
        material.uniforms.uSky = new Cesium.Color(0.46, 0.68, 0.88, 1.0);
        material.uniforms.uSunColor = new Cesium.Color(1.0, 0.98, 0.92, 1.0);
        material.uniforms.uFoamAmount = 0.42;
        material.uniforms.uAlpha = 0.54;
        shoreDs.show = false;
      } else if (mode === "tactical") {
        material.uniforms.uDeep = new Cesium.Color(0.006, 0.028, 0.024, 1.0);
        material.uniforms.uShallow = new Cesium.Color(0.018, 0.095, 0.075, 1.0);
        material.uniforms.uSky = new Cesium.Color(0.025, 0.09, 0.075, 1.0);
        material.uniforms.uSunColor = new Cesium.Color(0.45, 1.0, 0.78, 1.0);
        material.uniforms.uFoamAmount = 0.45;
        material.uniforms.uAlpha = 0.88;
        shoreDs.show = true;
      } else {
        material.uniforms.uDeep = new Cesium.Color(0.01, 0.032, 0.062, 1.0);
        material.uniforms.uShallow = new Cesium.Color(0.038, 0.135, 0.195, 1.0);
        material.uniforms.uSky = new Cesium.Color(0.045, 0.08, 0.125, 1.0);
        material.uniforms.uSunColor = new Cesium.Color(0.7, 0.88, 1.0, 1.0);
        material.uniforms.uFoamAmount = 0.52;
        material.uniforms.uAlpha = 0.9;
        shoreDs.show = true;
      }
    };

    return {
      setMode,
      setVisible(show: boolean) {
        primitive.show = show;
        shoreDs.show = show && lastMode !== "tilemodel";
      },
      dispose() {
        stopPreRender();
        if (!viewer.isDestroyed()) {
          viewer.scene.primitives.remove(primitive);
          void viewer.dataSources.remove(shoreDs, true);
        }
      },
    };
  } catch {
    return null;
  }
}

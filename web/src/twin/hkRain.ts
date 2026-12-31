// hkRain.ts — Lightweight HKO-driven 3D Rain Effect for CesiumJS.
//
// Zero-cost when dry: no PostProcessStage, canvas, or per-frame callback is allocated
// unless HKO live data indicates rain in Hong Kong OR a test forces rain on via
// `setOverride(...)`. Pure state logic lives alongside the Cesium controller so Node
// unit tests can verify HKO rain triggers & override transitions offline.

import * as Cesium from "cesium";
import type { TwinAtmosphere } from "../core/twinStore.ts";
import { HKO_RAIN_THRESHOLD_MM, resolveHkRainState, type HkRainState } from "./hkLive3d.ts";

export { HKO_RAIN_THRESHOLD_MM, resolveHkRainState, type HkRainState };

// Single-pass procedural screen-space rain streaks (3 slanted depth layers + subtle overcast veil).
// Zero extra textures, zero geometry, ~0.2 ms GPU cost, and completely unmounted when dry.
const RAIN_FRAGMENT_SHADER = `
  uniform sampler2D colorTexture;
  uniform float u_intensity;
  uniform float u_time;
  in vec2 v_textureCoordinates;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float rainLayer(vec2 uv, float cols, float rows, float speed, float tilt, float seed) {
    vec2 p = uv;
    p.x += p.y * tilt;
    p.y += u_time * speed;
    vec2 cell = vec2(p.x * cols, p.y * rows);
    vec2 id = floor(cell);
    vec2 f = fract(cell);

    float h = hash12(id + seed);
    // Keep only a sparse subset of cells active so the city stays crisp underneath
    if (h < 0.74) return 0.0;

    float xOff = fract(h * 17.31) * 0.6 + 0.2;
    float dx = abs(f.x - xOff);
    float width = 0.038 + 0.025 * fract(h * 9.13);
    float streakX = smoothstep(width, 0.0, dx);

    // Tapered raindrop tail along vertical cell axis
    float len = 0.35 + 0.48 * fract(h * 29.7);
    float yHead = fract(h * 5.7) * (1.0 - len);
    float yRel = (f.y - yHead) / len;
    float streakY = step(0.0, yRel) * step(yRel, 1.0) * smoothstep(0.0, 0.22, yRel) * smoothstep(1.0, 0.65, yRel);

    return streakX * streakY * (0.55 + 0.45 * fract(h * 41.2));
  }

  void main() {
    vec4 base = texture(colorTexture, v_textureCoordinates);
    vec2 uv = v_textureCoordinates;

    // 3 parallax-like layers of diagonal wind-slanted rain streaks
    float l1 = rainLayer(uv, 95.0,  5.5, 2.35, 0.13, 1.7);
    float l2 = rainLayer(uv, 155.0, 8.5, 1.75, 0.11, 13.3);
    float l3 = rainLayer(uv, 230.0, 12.0, 1.25, 0.09, 37.9);

    float streaks = clamp((l1 * 0.58 + l2 * 0.38 + l3 * 0.24) * u_intensity, 0.0, 0.85);

    // Subtle cool-slate overcast dampness so rain reads naturally in both day and night
    vec3 overcast = mix(base.rgb, vec3(0.42, 0.50, 0.60) * max(0.32, dot(base.rgb, vec3(0.299, 0.587, 0.114))), 0.14 * u_intensity);
    vec3 streakCol = vec3(0.76, 0.86, 0.96);
    vec3 finalRgb = mix(overcast, streakCol, streaks * 0.55);

    out_FragColor = vec4(finalRgb, base.a);
  }
`;

export interface HkRainController {
  setAtmosphere(atmo: TwinAtmosphere | null): void;
  setOverride(mode: boolean | number | null): void;
  isActive(): boolean;
  getState(): HkRainState;
  dispose(): void;
}

export function createHkRainEffect(viewer: Cesium.Viewer): HkRainController {
  let latestAtmo: TwinAtmosphere | null = null;
  let override: boolean | number | null = null;
  let state: HkRainState = { active: false, intensity: 0, override: null, source: "none" };
  let stage: Cesium.PostProcessStage | null = null;
  let disposed = false;
  const t0 = performance.now();

  const destroyStage = () => {
    if (!stage) return;
    if (!viewer.isDestroyed()) {
      viewer.scene.postProcessStages.remove(stage);
    }
    stage = null;
  };

  const sync = () => {
    if (disposed || viewer.isDestroyed()) return;
    state = resolveHkRainState(latestAtmo, override);
    if (!state.active) {
      destroyStage();
      return;
    }
    if (!stage) {
      stage = new Cesium.PostProcessStage({
        name: "hkcm-rain-3d",
        fragmentShader: RAIN_FRAGMENT_SHADER,
        uniforms: {
          u_intensity: () => state.intensity,
          u_time: () => (performance.now() - t0) * 0.001,
        },
      });
      viewer.scene.postProcessStages.add(stage);
    }
  };

  return {
    setAtmosphere(atmo) {
      latestAtmo = atmo;
      sync();
    },
    setOverride(mode) {
      override = mode;
      sync();
    },
    isActive: () => Boolean(stage),
    getState: () => ({ ...state }),
    dispose() {
      disposed = true;
      destroyStage();
    },
  };
}

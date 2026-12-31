// hkSun.ts — Real astronomical solar geometry, physically consistent ocean/sky/atmosphere
// palettes, night city-light fade curves, terrain solar relief parameters, and bloom FPS governor.
// Pure TypeScript (zero DOM / Cesium runtime dependency) so unit tests run directly under Node.

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface SceneSolarLighting {
  /** Direct Cesium SunLight RGB tint (warm amber at sunrise/sunset, crisp white at midday). */
  sunLightColor: RgbTuple;
  /** Direct Cesium SunLight intensity (0 at night when sun is below horizon, up to 2.25 at midday). */
  sunLightIntensity: number;
  /** Soft top-down skylight/moonlight floor so the night city stays readable without breaking real solar lighting. */
  nightLightIntensity: number;
  /** Atmospheric colour multiplier for unlit LandsD F2 photogrammetry mesh (1,1,1 at midday; warm golden hour; cool moonlit night). */
  f2Tint: RgbTuple;
  /** Smooth daylight factor (0 = full night, 1 = full sun). */
  dayFactor: number;
  /** Procedural F2 window-light intensity (strictly 0 when sun >= 0 deg; smoothly fades in at night). */
  nightWindowIntensity: number;
  /** Road street-light PointPrimitive intensity (strictly 0 when sun >= 0 deg; fades in across twilight). */
  streetLightIntensity: number;
  /** Golden-hour bell curve [0..1] peaking around sunrise/sunset (-2..+14 deg). */
  goldenFactor: number;
  /** Blue-hour / civil-twilight bell curve [0..1] peaking around -5 deg. */
  blueHourFactor: number;
}

export interface SceneAtmosphereProfile {
  /** Cesium scene.fog.density (kept restrained so foreground/midground F2 never washes out gray). */
  fogDensity: number;
  /** Cesium scene.fog.minimumBrightness (deep marine navy at night, soft horizon luminance by day). */
  fogMinBrightness: number;
  /** SkyAtmosphere adjustments matching subtropical Hong Kong daylight, golden hour, blue hour, and night. */
  skyHueShift: number;
  skySaturationShift: number;
  skyBrightnessShift: number;
  /** Cesium scene.sun.glowFactor (crisp midday disc, luminous golden-hour solar halo). */
  sunGlowFactor: number;
  /** Harmonized Esri terrain imagery controls so terrain & LandsD F2 brightness stay consistent. */
  imageryBrightness: number;
  imageryContrast: number;
  imagerySaturation: number;
  /** Real-time solar mountain relief shading controls (`globe.lambertDiffuseMultiplier` / `vertexShadowDarkness`). */
  terrainLambertMultiplier: number;
  terrainShadowDarkness: number;
  /** Distant-only (>3.6 km) Rayleigh/Mie aerial-perspective horizon tint for F2 depth separation. */
  hazeColor: RgbTuple;
  /** Distant aerial-perspective blend cap (0..0.28; zero effect on foreground/midground F2). */
  hazeStrength: number;
  /** Subtle low-sun forward-scattering glow strength on distant skyline/ridges at golden hour (0 at midday). */
  sunScatterStrength: number;
  /** Built-in Cesium bloom recommendations (disabled during bright midday, active for golden hour & night). */
  bloomDesired: boolean;
  bloomContrast: number;
  bloomBrightness: number;
  bloomSigma: number;
}

export interface OceanPalette {
  /** Deep Victoria Harbour & South China Sea absorption colour. */
  deep: RgbTuple;
  /** Shallow coastal scattering colour near piers & shorelines. */
  shallow: RgbTuple;
  /** Reflected sky colour near the horizon (grazing Fresnel angles). */
  skyHorizon: RgbTuple;
  /** Reflected sky colour toward the zenith. */
  skyZenith: RgbTuple;
  /** Direct specular glint colour (sun during day/golden hour, cool moonlight at night). */
  sunColor: RgbTuple;
  /** Ambient-lit shoreline foam colour. */
  foamColor: RgbTuple;
  /** Shoreline foam visibility (0..1). */
  foamAmount: number;
  /** Open-ocean dynamic wave crest whitecap visibility (0..1, suppressed at night). */
  whitecapAmount: number;
  /** Direct specular highlight strength (0..1.35). */
  specularStrength: number;
  /** Open-water opacity (0..1). */
  alpha: number;
  /** Smooth daylight factor (0 = full night, 1 = full sun). */
  dayFactor: number;
  /** True when sun is below civil dusk and specular should track the moon instead. */
  useMoonSpecular: boolean;
}

interface PaletteStop {
  elDeg: number;
  deep: RgbTuple;
  shallow: RgbTuple;
  skyHorizon: RgbTuple;
  skyZenith: RgbTuple;
  sunColor: RgbTuple;
  foamColor: RgbTuple;
  foamAmount: number;
  whitecapAmount: number;
  specularStrength: number;
  alpha: number;
}

const STOPS: PaletteStop[] = [
  // Deep night (sun well below horizon — dark marine, readable, zero blowout)
  {
    elDeg: -14,
    deep: { r: 0.018, g: 0.044, b: 0.082 },
    shallow: { r: 0.034, g: 0.078, b: 0.125 },
    skyHorizon: { r: 0.095, g: 0.145, b: 0.235 },
    skyZenith: { r: 0.036, g: 0.062, b: 0.112 },
    sunColor: { r: 0.58, g: 0.70, b: 0.88 },
    foamColor: { r: 0.15, g: 0.21, b: 0.30 },
    foamAmount: 0.16,
    whitecapAmount: 0.06,
    specularStrength: 0.14,
    alpha: 0.96,
  },
  // Civil / nautical twilight (blue hour)
  {
    elDeg: -4,
    deep: { r: 0.020, g: 0.055, b: 0.100 },
    shallow: { r: 0.042, g: 0.112, b: 0.160 },
    skyHorizon: { r: 0.38, g: 0.30, b: 0.35 },
    skyZenith: { r: 0.07, g: 0.13, b: 0.25 },
    sunColor: { r: 0.96, g: 0.56, b: 0.34 },
    foamColor: { r: 0.48, g: 0.48, b: 0.54 },
    foamAmount: 0.26,
    whitecapAmount: 0.20,
    specularStrength: 0.34,
    alpha: 0.96,
  },
  // Sunrise / sunset horizon (golden hour peak)
  {
    elDeg: 3,
    deep: { r: 0.028, g: 0.098, b: 0.148 },
    shallow: { r: 0.068, g: 0.195, b: 0.235 },
    skyHorizon: { r: 0.90, g: 0.60, b: 0.38 },
    skyZenith: { r: 0.20, g: 0.35, b: 0.56 },
    sunColor: { r: 1.0, g: 0.74, b: 0.42 },
    foamColor: { r: 0.90, g: 0.80, b: 0.70 },
    foamAmount: 0.36,
    whitecapAmount: 0.46,
    specularStrength: 1.12,
    alpha: 0.96,
  },
  // Morning / late afternoon sunlight (natural subtropical HK marine teal-navy)
  {
    elDeg: 16,
    deep: { r: 0.036, g: 0.155, b: 0.210 },
    shallow: { r: 0.078, g: 0.285, b: 0.325 },
    skyHorizon: { r: 0.68, g: 0.78, b: 0.86 },
    skyZenith: { r: 0.20, g: 0.42, b: 0.64 },
    sunColor: { r: 1.0, g: 0.94, b: 0.82 },
    foamColor: { r: 0.92, g: 0.95, b: 0.97 },
    foamAmount: 0.40,
    whitecapAmount: 0.52,
    specularStrength: 1.04,
    alpha: 0.96,
  },
  // Bright midday Hong Kong sun (realistic Victoria Harbour emerald-navy)
  {
    elDeg: 45,
    deep: { r: 0.034, g: 0.172, b: 0.228 },
    shallow: { r: 0.075, g: 0.315, b: 0.355 },
    skyHorizon: { r: 0.68, g: 0.80, b: 0.89 },
    skyZenith: { r: 0.18, g: 0.42, b: 0.66 },
    sunColor: { r: 1.0, g: 0.98, b: 0.92 },
    foamColor: { r: 0.94, g: 0.97, b: 0.99 },
    foamAmount: 0.42,
    whitecapAmount: 0.55,
    specularStrength: 1.0,
    alpha: 0.96,
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  return {
    r: lerp(a.r, b.r, t),
    g: lerp(a.g, b.g, t),
    b: lerp(a.b, b.b, t),
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Compute physically coherent ocean body, sky reflection, specular glint, and foam colours
 * from the real astronomical solar elevation (and optional lunar elevation at night).
 */
export function computeOceanPalette(sunElevationDeg: number, moonElevationDeg = -10): OceanPalette {
  let lo = STOPS[0]!;
  let hi = STOPS[STOPS.length - 1]!;
  let t = 0;

  if (sunElevationDeg <= lo.elDeg) {
    hi = lo;
    t = 0;
  } else if (sunElevationDeg >= hi.elDeg) {
    lo = hi;
    t = 1;
  } else {
    for (let i = 0; i < STOPS.length - 1; i++) {
      const a = STOPS[i]!;
      const b = STOPS[i + 1]!;
      if (sunElevationDeg >= a.elDeg && sunElevationDeg <= b.elDeg) {
        lo = a;
        hi = b;
        t = (sunElevationDeg - a.elDeg) / (b.elDeg - a.elDeg);
        break;
      }
    }
  }

  const useMoonSpecular = sunElevationDeg < -4;
  let specularStrength = lerp(lo.specularStrength, hi.specularStrength, t);
  if (useMoonSpecular) {
    // Only render gentle lunar reflection path when the moon is actually above the horizon.
    const moonVis = smoothstep(-2, 12, moonElevationDeg);
    specularStrength = 0.03 + 0.20 * moonVis;
  }

  return {
    deep: lerpRgb(lo.deep, hi.deep, t),
    shallow: lerpRgb(lo.shallow, hi.shallow, t),
    skyHorizon: lerpRgb(lo.skyHorizon, hi.skyHorizon, t),
    skyZenith: lerpRgb(lo.skyZenith, hi.skyZenith, t),
    sunColor: lerpRgb(lo.sunColor, hi.sunColor, t),
    foamColor: lerpRgb(lo.foamColor, hi.foamColor, t),
    foamAmount: lerp(lo.foamAmount, hi.foamAmount, t),
    whitecapAmount: lerp(lo.whitecapAmount, hi.whitecapAmount, t),
    specularStrength,
    alpha: lerp(lo.alpha, hi.alpha, t),
    dayFactor: smoothstep(-8, 12, sunElevationDeg),
    useMoonSpecular,
  };
}

/**
 * Compute cohesive astronomical scene lighting for Cesium SunLight, LandsD F2
 * photogrammetry mesh, and night city lights from the real solar elevation angle at Hong Kong.
 * Daytime (sun >= 0 deg) keeps procedural window & street lights strictly at 0.0.
 */
export function computeSceneSolarLighting(sunElevationDeg: number): SceneSolarLighting {
  const dayFactor = smoothstep(-8, 14, sunElevationDeg);
  const sunAbove = smoothstep(-2, 8, sunElevationDeg);
  const goldenFactor = smoothstep(-3.5, 4.5, sunElevationDeg) * (1 - smoothstep(6.5, 20, sunElevationDeg));
  const blueHourFactor = smoothstep(-11, -4.5, sunElevationDeg) * (1 - smoothstep(-2.5, 2.5, sunElevationDeg));

  // SunLight colour: warm amber-gold near horizon -> natural daylight white at higher elevation
  const middaySun: RgbTuple = { r: 1.0, g: 0.985, b: 0.955 };
  const goldenSun: RgbTuple = { r: 1.0, g: 0.64, b: 0.34 };
  const sunLightColor = lerpRgb(middaySun, goldenSun, goldenFactor * 0.94);
  const sunLightIntensity = lerp(0.0, lerp(1.88, 2.25, smoothstep(8, 35, sunElevationDeg)), sunAbove);

  // Soft moonlight floor so night hills & harbour architecture stay legible (never pitch black)
  const nightLightIntensity = 0.54 * (1 - dayFactor);

  // F2 photogrammetry mesh (unlit aerial textures):
  //   - Midday: pure neutral (1, 1, 1) — zero daytime degradation
  //   - Golden hour: luminous warm amber-peach architectural glow
  //   - Blue hour: cool indigo-violet dusk tint
  //   - Deep night: balanced moonlit slate-blue (0.24..0.44) so warm window lights & street lamps pop cleanly
  const nightTint: RgbTuple = { r: 0.24, g: 0.30, b: 0.44 };
  const blueHourTint: RgbTuple = { r: 0.42, g: 0.52, b: 0.74 };
  const dayTint: RgbTuple = { r: 1.0, g: 1.0, b: 1.0 };
  const goldenTint: RgbTuple = { r: 1.10, g: 0.84, b: 0.60 };

  let f2Tint = lerpRgb(nightTint, dayTint, dayFactor);
  f2Tint = lerpRgb(f2Tint, blueHourTint, blueHourFactor * 0.58);
  f2Tint = lerpRgb(f2Tint, goldenTint, goldenFactor * 0.78);

  // Procedural window lights & road street lights: strictly 0 during daytime (sun >= 0 deg),
  // smoothly fading in with (1 - dayFactor) as sun dips below the horizon.
  const belowHorizonRamp = sunElevationDeg < 0 ? smoothstep(0, -7.5, sunElevationDeg) : 0;
  const nightWindowIntensity = belowHorizonRamp * (0.35 + 0.65 * (1 - dayFactor));
  const streetLightIntensity = belowHorizonRamp * (0.40 + 0.60 * (1 - dayFactor));

  return {
    sunLightColor,
    sunLightIntensity,
    nightLightIntensity,
    f2Tint,
    dayFactor,
    nightWindowIntensity,
    streetLightIntensity,
    goldenFactor,
    blueHourFactor,
  };
}

/**
 * Compute cohesive Hong Kong atmospheric depth, fog, sky tint, sun glow, terrain relief shading,
 * and bloom recommendations from real solar elevation, live HKO visibility (km), and rainfall [0..1].
 * Designed to give authentic subtropical HK depth separation without ever degrading daytime F2.
 */
export function computeSceneAtmosphere(
  sunElevationDeg: number,
  visibilityKm: number | null = null,
  rainIntensity = 0,
): SceneAtmosphereProfile {
  const dayFactor = smoothstep(-8, 14, sunElevationDeg);
  const goldenFactor = smoothstep(-3.5, 4.5, sunElevationDeg) * (1 - smoothstep(6.5, 20, sunElevationDeg));
  const blueHourFactor = smoothstep(-11, -4.5, sunElevationDeg) * (1 - smoothstep(-2.5, 2.5, sunElevationDeg));
  const rain = Math.max(0, Math.min(1, Number.isFinite(rainIntensity) ? rainIntensity : 0));

  // Subtropical HK visibility moisture factor (clear >= 15km -> 0, hazy <= 4km -> 1)
  const visKm = typeof visibilityKm === "number" && Number.isFinite(visibilityKm) ? visibilityKm : 15;
  const visHaze = 1 - smoothstep(4, 16, visKm);
  const humidity = Math.max(visHaze * 0.65, rain * 0.85);

  // Restrained fog density: adds coastal aerial perspective while keeping foreground F2 crisp
  const baseFog = lerp(0.000046, 0.000056, dayFactor) + goldenFactor * 0.000014 + blueHourFactor * 0.000010;
  const fogDensity = baseFog + humidity * 0.000034;
  const fogMinBrightness = (lerp(0.024, 0.085, dayFactor) + blueHourFactor * 0.022) * (1 - rain * 0.25);

  // SkyAtmosphere shifts: warm golden sunset, rich sapphire blue hour, crisp HK daylight, deep readable night
  const skyHueShift = -0.028 * goldenFactor + 0.025 * blueHourFactor;
  const skySaturationShift = lerp(-0.02, 0.08, dayFactor) + goldenFactor * 0.18 + blueHourFactor * 0.14 - rain * 0.10;
  const skyBrightnessShift = lerp(-0.08, 0.02, dayFactor) + goldenFactor * 0.06 + blueHourFactor * 0.03 - rain * 0.07;

  // Solar disc halo: crisp midday, dramatic warm glow near sunrise/sunset
  const sunGlowFactor = lerp(1.5, 3.2, goldenFactor);

  // Harmonize Esri World Imagery with F2 photogrammetry across day / golden / blue hour / night
  const imageryBrightness = lerp(0.56, 1.03, dayFactor) + blueHourFactor * 0.06 - rain * 0.06;
  const imageryContrast = lerp(1.12, 1.06, dayFactor) + goldenFactor * 0.04;
  const imagerySaturation = lerp(0.86, 1.07, dayFactor) + goldenFactor * 0.08 + blueHourFactor * 0.06 - rain * 0.08;

  // Real-time solar mountain relief shading (uses Cesium's real SunLight + terrain vertex normals; zero fake lights)
  // Daytime: crisp sunlit slopes + rich shadow side; Golden hour: sculptural low-angle relief; Night: soft floor
  const terrainLambertMultiplier = lerp(0.65, 1.28, dayFactor) + goldenFactor * 0.44;
  const terrainShadowDarkness = lerp(0.34, 0.28, dayFactor) - goldenFactor * 0.05;

  // Distant-only (>3.6 km) aerial-perspective haze colour & restrained blend
  const nightHaze: RgbTuple = { r: 0.065, g: 0.105, b: 0.195 };
  const blueHourHaze: RgbTuple = { r: 0.18, g: 0.27, b: 0.48 };
  const dayHaze: RgbTuple = { r: 0.56, g: 0.72, b: 0.86 };
  const goldenHaze: RgbTuple = { r: 0.90, g: 0.58, b: 0.36 };
  const rainyHaze: RgbTuple = { r: 0.40, g: 0.49, b: 0.58 };
  let baseHaze = lerpRgb(nightHaze, dayHaze, dayFactor);
  baseHaze = lerpRgb(baseHaze, blueHourHaze, blueHourFactor * 0.75);
  baseHaze = lerpRgb(baseHaze, goldenHaze, goldenFactor * 0.78);
  const hazeColor = lerpRgb(baseHaze, lerpRgb(nightHaze, rainyHaze, dayFactor), rain * 0.60);
  const hazeStrength = Math.min(0.26, lerp(0.13, 0.15, dayFactor) + goldenFactor * 0.06 + blueHourFactor * 0.04 + humidity * 0.07);
  const sunScatterStrength = goldenFactor * 0.22 * (1 - rain * 0.7);

  // Cesium built-in Bloom: OFF during bright midday (sun > 12 deg), softly ON for golden hour, blue hour & night
  const bloomDesired = sunElevationDeg <= 12.0;
  const bloomContrast = lerp(146, 134, goldenFactor);
  const bloomBrightness = lerp(-0.42, -0.52, Math.max(goldenFactor, dayFactor * 0.8));
  const bloomSigma = lerp(2.8, 2.5, goldenFactor);

  return {
    fogDensity,
    fogMinBrightness,
    skyHueShift,
    skySaturationShift,
    skyBrightnessShift,
    sunGlowFactor,
    imageryBrightness,
    imageryContrast,
    imagerySaturation,
    terrainLambertMultiplier,
    terrainShadowDarkness,
    hazeColor,
    hazeStrength,
    sunScatterStrength,
    bloomDesired,
    bloomContrast,
    bloomBrightness,
    bloomSigma,
  };
}

export type BloomOverride = boolean | null;

/**
 * Pure FPS watchdog for Cesium's built-in bloom stage.
 * Automatically disables bloom if sustained FPS drops below `minFps` (default 45) across
 * consecutive measurement windows, while ignoring warmup and background-tab frame gaps.
 */
export class BloomFpsGovernor {
  private readonly minFps: number;
  private readonly warmupMs: number;
  private readonly windowMs: number;
  private readonly requiredSlowWindows: number;
  private activeSinceMs: number | null = null;
  private winStartMs = 0;
  private winFrames = 0;
  private slowStreak = 0;
  private _autoDisabled = false;
  private _override: BloomOverride = null;
  private _lastFps = 60;

  constructor(opts?: {
    minFps?: number;
    warmupMs?: number;
    windowMs?: number;
    requiredSlowWindows?: number;
  }) {
    this.minFps = opts?.minFps ?? 45;
    this.warmupMs = opts?.warmupMs ?? 2500;
    this.windowMs = opts?.windowMs ?? 1000;
    this.requiredSlowWindows = opts?.requiredSlowWindows ?? 2;
  }

  get autoDisabled(): boolean {
    return this._autoDisabled;
  }

  get lastFps(): number {
    return this._lastFps;
  }

  get override(): BloomOverride {
    return this._override;
  }

  setOverride(mode: BloomOverride): void {
    this._override = mode;
    if (mode === true) {
      this._autoDisabled = false;
      this.resetSampling();
    } else if (mode === null) {
      this.resetSampling();
    }
  }

  resetSampling(): void {
    this.activeSinceMs = null;
    this.winStartMs = 0;
    this.winFrames = 0;
    this.slowStreak = 0;
  }

  shouldEnable(desiredBySun: boolean, isSoftwareGl: boolean): boolean {
    if (this._override !== null) return this._override;
    if (isSoftwareGl || this._autoDisabled) return false;
    return desiredBySun;
  }

  /**
   * Record one rendered frame timestamp (ms). Returns `true` if bloom was just auto-disabled
   * on this frame so the caller can immediately turn off `scene.postProcessStages.bloom.enabled`.
   */
  recordFrame(nowMs: number, bloomCurrentlyEnabled: boolean): boolean {
    if (!bloomCurrentlyEnabled || this._override !== null || this._autoDisabled) {
      this.activeSinceMs = null;
      this.winFrames = 0;
      this.slowStreak = 0;
      return false;
    }

    if (this.activeSinceMs === null) {
      this.activeSinceMs = nowMs;
      this.winStartMs = nowMs;
      this.winFrames = 0;
      this.slowStreak = 0;
      return false;
    }

    if (nowMs - this.activeSinceMs < this.warmupMs) {
      this.winStartMs = nowMs;
      this.winFrames = 0;
      return false;
    }

    const elapsed = nowMs - this.winStartMs;
    // Ignore tab-background pauses
    if (elapsed > this.windowMs * 4) {
      this.winStartMs = nowMs;
      this.winFrames = 0;
      this.slowStreak = 0;
      return false;
    }

    this.winFrames++;
    if (elapsed >= this.windowMs) {
      const fps = (this.winFrames * 1000) / Math.max(1, elapsed);
      this._lastFps = Math.round(fps * 10) / 10;
      this.winStartMs = nowMs;
      this.winFrames = 0;
      if (fps < this.minFps) {
        this.slowStreak++;
        if (this.slowStreak >= this.requiredSlowWindows) {
          this._autoDisabled = true;
          return true;
        }
      } else {
        this.slowStreak = 0;
      }
    }
    return false;
  }
}

/**
 * Pure astronomical solar elevation & azimuth (degrees) at a given UTC Date & geographic location.
 * Defaults to Victoria Harbour, Hong Kong (22.2905°N, 114.1675°E). Accurate within ~0.02° of
 * Cesium's Simon1994PlanetaryPositions, and testable without Cesium/WebGL.
 */
export function computeSolarAngles(
  date: Date,
  latDeg = 22.2905,
  lonDeg = 114.1675,
): { elevationDeg: number; azimuthDeg: number } {
  const rad = Math.PI / 180;
  const jd = date.getTime() / 86_400_000 + 2440587.5;
  const d = jd - 2451545.0;

  const g = ((357.529 + 0.98560028 * d) % 360 + 360) % 360;
  const q = ((280.459 + 0.98564736 * d) % 360 + 360) % 360;
  const L = ((q + 1.915 * Math.sin(g * rad) + 0.020 * Math.sin(2 * g * rad)) % 360 + 360) % 360;
  const e = 23.439 - 0.00000036 * d;

  const sinL = Math.sin(L * rad);
  const cosL = Math.cos(L * rad);
  const sinE = Math.sin(e * rad);
  const cosE = Math.cos(e * rad);

  const ra = Math.atan2(cosE * sinL, cosL); // radians
  const dec = Math.asin(Math.max(-1, Math.min(1, sinE * sinL))); // radians

  const gmstDeg = ((280.46061837 + 360.98564736629 * d) % 360 + 360) % 360;
  const lstRad = (gmstDeg + lonDeg) * rad;
  const ha = lstRad - ra;

  const lat = latDeg * rad;
  const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const elRad = Math.asin(Math.max(-1, Math.min(1, sinEl)));

  const y = -Math.sin(ha) * Math.cos(dec);
  const x = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(ha);
  const azDeg = ((Math.atan2(y, x) / rad) % 360 + 360) % 360;

  return {
    elevationDeg: elRad / rad,
    azimuthDeg: azDeg,
  };
}

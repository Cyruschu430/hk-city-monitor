// hkSun.ts — Real astronomical solar geometry & physically consistent ocean/sky palettes for Hong Kong.
// Pure TypeScript (zero DOM / Cesium runtime dependency) so unit tests run directly under Node.

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface SceneSolarLighting {
  /** Direct Cesium SunLight RGB tint (warm amber at sunrise/sunset, crisp white at midday). */
  sunLightColor: RgbTuple;
  /** Direct Cesium SunLight intensity (0 at night when sun is below horizon, up to 2.2 at midday). */
  sunLightIntensity: number;
  /** Soft top-down skylight/moonlight floor so the night city stays readable without breaking real solar lighting. */
  nightLightIntensity: number;
  /** Atmospheric colour multiplier for unlit LandsD F2 photogrammetry mesh (1,1,1 at midday; warm golden hour; cool moonlit night). */
  f2Tint: RgbTuple;
  /** Smooth daylight factor (0 = full night, 1 = full sun). */
  dayFactor: number;
}

export interface SceneAtmosphereProfile {
  /** Cesium scene.fog.density (kept restrained so foreground/midground F2 never washes out gray). */
  fogDensity: number;
  /** Cesium scene.fog.minimumBrightness (deep marine navy at night, soft horizon luminance by day). */
  fogMinBrightness: number;
  /** SkyAtmosphere adjustments matching subtropical Hong Kong daylight, golden hour, and night. */
  skyHueShift: number;
  skySaturationShift: number;
  skyBrightnessShift: number;
  /** Harmonized Esri terrain imagery controls so terrain & LandsD F2 brightness stay consistent. */
  imageryBrightness: number;
  imageryContrast: number;
  imagerySaturation: number;
  /** Distant-only (>3.8 km) Rayleigh aerial-perspective horizon tint for F2 depth separation. */
  hazeColor: RgbTuple;
  /** Distant aerial-perspective blend cap (0..0.24; zero effect on foreground/midground F2). */
  hazeStrength: number;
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
 * Compute cohesive astronomical scene lighting for Cesium SunLight and LandsD F2
 * photogrammetry mesh from the real solar elevation angle at Hong Kong.
 */
export function computeSceneSolarLighting(sunElevationDeg: number): SceneSolarLighting {
  const dayFactor = smoothstep(-8, 14, sunElevationDeg);
  const sunAbove = smoothstep(-2, 8, sunElevationDeg);
  const goldenBand = smoothstep(-5, 4, sunElevationDeg) * (1 - smoothstep(6, 22, sunElevationDeg));

  // SunLight colour: warm amber-gold near horizon -> natural daylight white at higher elevation
  const middaySun: RgbTuple = { r: 1.0, g: 0.985, b: 0.955 };
  const goldenSun: RgbTuple = { r: 1.0, g: 0.68, b: 0.38 };
  const sunLightColor = lerpRgb(middaySun, goldenSun, goldenBand * 0.9);
  const sunLightIntensity = lerp(0.0, lerp(1.85, 2.25, smoothstep(8, 35, sunElevationDeg)), sunAbove);

  const nightLightIntensity = 0.6 * (1 - dayFactor);

  // F2 photogrammetry mesh (unlit aerial textures): neutral 1.0 at midday, golden at sunset, cool moonlit night
  const nightTint: RgbTuple = { r: 0.72, g: 0.80, b: 0.98 };
  const dayTint: RgbTuple = { r: 1.0, g: 1.0, b: 1.0 };
  const goldenTint: RgbTuple = { r: 1.08, g: 0.86, b: 0.66 };
  const baseF2 = lerpRgb(nightTint, dayTint, dayFactor);
  const f2Tint = lerpRgb(baseF2, goldenTint, goldenBand * 0.72);

  return {
    sunLightColor,
    sunLightIntensity,
    nightLightIntensity,
    f2Tint,
    dayFactor,
  };
}

/**
 * Compute cohesive Hong Kong atmospheric depth, fog, sky tint, and terrain imagery balance
 * from real solar elevation, live HKO visibility (km), and active rainfall intensity [0..1].
 * Designed to give authentic subtropical HK depth separation without ever graying LandsD F2.
 */
export function computeSceneAtmosphere(
  sunElevationDeg: number,
  visibilityKm: number | null = null,
  rainIntensity = 0,
): SceneAtmosphereProfile {
  const dayFactor = smoothstep(-8, 14, sunElevationDeg);
  const goldenBand = smoothstep(-5, 4, sunElevationDeg) * (1 - smoothstep(6, 22, sunElevationDeg));
  const rain = Math.max(0, Math.min(1, Number.isFinite(rainIntensity) ? rainIntensity : 0));

  // Subtropical HK visibility moisture factor (clear >= 15km -> 0, hazy <= 4km -> 1)
  const visKm = typeof visibilityKm === "number" && Number.isFinite(visibilityKm) ? visibilityKm : 15;
  const visHaze = 1 - smoothstep(4, 16, visKm);
  const humidity = Math.max(visHaze * 0.65, rain * 0.85);

  // Restrained fog density: adds horizon depth while keeping F2 crisp & saturated
  const baseFog = lerp(0.000042, 0.000054, dayFactor);
  const fogDensity = baseFog + humidity * 0.000034;
  const fogMinBrightness = lerp(0.015, 0.085, dayFactor) * (1 - rain * 0.25);

  // SkyAtmosphere shifts: warm luminous golden hour, crisp HK blue day, clean deep night
  const skyHueShift = lerp(0.0, -0.02, goldenBand);
  const skySaturationShift = lerp(-0.04, 0.08, dayFactor) + goldenBand * 0.14 - rain * 0.10;
  const skyBrightnessShift = lerp(-0.10, 0.02, dayFactor) + goldenBand * 0.05 - rain * 0.07;

  // Harmonize Esri World Imagery with F2 photogrammetry across day/golden/night
  const imageryBrightness = lerp(0.84, 1.03, dayFactor) - rain * 0.06;
  const imageryContrast = lerp(1.10, 1.06, dayFactor) + goldenBand * 0.03;
  const imagerySaturation = lerp(0.92, 1.07, dayFactor) + goldenBand * 0.05 - rain * 0.08;

  // Distant-only (>3.8 km) aerial-perspective haze colour & restrained blend
  const nightHaze: RgbTuple = { r: 0.055, g: 0.095, b: 0.175 };
  const dayHaze: RgbTuple = { r: 0.56, g: 0.72, b: 0.86 };
  const goldenHaze: RgbTuple = { r: 0.86, g: 0.60, b: 0.42 };
  const rainyHaze: RgbTuple = { r: 0.40, g: 0.49, b: 0.58 };
  const baseHaze = lerpRgb(lerpRgb(nightHaze, dayHaze, dayFactor), goldenHaze, goldenBand * 0.72);
  const hazeColor = lerpRgb(baseHaze, lerpRgb(nightHaze, rainyHaze, dayFactor), rain * 0.60);
  const hazeStrength = Math.min(0.24, lerp(0.11, 0.15, dayFactor) + humidity * 0.08);

  return {
    fogDensity,
    fogMinBrightness,
    skyHueShift,
    skySaturationShift,
    skyBrightnessShift,
    imageryBrightness,
    imageryContrast,
    imagerySaturation,
    hazeColor,
    hazeStrength,
  };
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

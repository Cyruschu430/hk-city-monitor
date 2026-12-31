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
  /** Image-Based Lighting scale for LandsD F1 PBR buildings (prevents glowing white buildings at night). */
  f1IblFactor: number;
  /** Soft top-down skylight/moonlight floor so the night city stays readable without breaking real solar lighting. */
  nightLightIntensity: number;
  /** Atmospheric colour multiplier for unlit LandsD F2 photogrammetry mesh (1,1,1 at midday; warm golden hour; cool moonlit night). */
  f2Tint: RgbTuple;
  /** Smooth daylight factor (0 = full night, 1 = full sun). */
  dayFactor: number;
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
  specularStrength: number;
  alpha: number;
}

const STOPS: PaletteStop[] = [
  // Deep night (sun well below horizon)
  {
    elDeg: -14,
    deep: { r: 0.022, g: 0.050, b: 0.098 },
    shallow: { r: 0.045, g: 0.105, b: 0.170 },
    skyHorizon: { r: 0.10, g: 0.15, b: 0.26 },
    skyZenith: { r: 0.035, g: 0.062, b: 0.125 },
    sunColor: { r: 0.62, g: 0.74, b: 0.92 },
    foamColor: { r: 0.22, g: 0.30, b: 0.40 },
    foamAmount: 0.20,
    specularStrength: 0.18,
    alpha: 0.92,
  },
  // Civil / nautical twilight (blue hour)
  {
    elDeg: -4,
    deep: { r: 0.022, g: 0.058, b: 0.118 },
    shallow: { r: 0.045, g: 0.125, b: 0.185 },
    skyHorizon: { r: 0.38, g: 0.30, b: 0.36 },
    skyZenith: { r: 0.07, g: 0.14, b: 0.28 },
    sunColor: { r: 0.96, g: 0.56, b: 0.34 },
    foamColor: { r: 0.52, g: 0.52, b: 0.58 },
    foamAmount: 0.28,
    specularStrength: 0.35,
    alpha: 0.92,
  },
  // Sunrise / sunset horizon (golden hour peak)
  {
    elDeg: 3,
    deep: { r: 0.032, g: 0.105, b: 0.185 },
    shallow: { r: 0.072, g: 0.215, b: 0.275 },
    skyHorizon: { r: 0.92, g: 0.62, b: 0.38 },
    skyZenith: { r: 0.22, g: 0.38, b: 0.62 },
    sunColor: { r: 1.0, g: 0.74, b: 0.42 },
    foamColor: { r: 0.92, g: 0.82, b: 0.72 },
    foamAmount: 0.36,
    specularStrength: 1.15,
    alpha: 0.92,
  },
  // Morning / late afternoon sunlight
  {
    elDeg: 16,
    deep: { r: 0.036, g: 0.155, b: 0.265 },
    shallow: { r: 0.088, g: 0.325, b: 0.405 },
    skyHorizon: { r: 0.72, g: 0.83, b: 0.93 },
    skyZenith: { r: 0.24, g: 0.50, b: 0.80 },
    sunColor: { r: 1.0, g: 0.94, b: 0.82 },
    foamColor: { r: 0.94, g: 0.96, b: 0.98 },
    foamAmount: 0.40,
    specularStrength: 1.05,
    alpha: 0.91,
  },
  // Bright midday Hong Kong sun
  {
    elDeg: 45,
    deep: { r: 0.034, g: 0.175, b: 0.295 },
    shallow: { r: 0.086, g: 0.365, b: 0.455 },
    skyHorizon: { r: 0.70, g: 0.84, b: 0.96 },
    skyZenith: { r: 0.20, g: 0.48, b: 0.82 },
    sunColor: { r: 1.0, g: 0.98, b: 0.92 },
    foamColor: { r: 0.96, g: 0.98, b: 1.0 },
    foamAmount: 0.42,
    specularStrength: 1.0,
    alpha: 0.90,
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
    // Only render lunar reflection path when the moon is actually above the horizon.
    const moonVis = smoothstep(-2, 12, moonElevationDeg);
    specularStrength = 0.04 + 0.28 * moonVis;
  }

  return {
    deep: lerpRgb(lo.deep, hi.deep, t),
    shallow: lerpRgb(lo.shallow, hi.shallow, t),
    skyHorizon: lerpRgb(lo.skyHorizon, hi.skyHorizon, t),
    skyZenith: lerpRgb(lo.skyZenith, hi.skyZenith, t),
    sunColor: lerpRgb(lo.sunColor, hi.sunColor, t),
    foamColor: lerpRgb(lo.foamColor, hi.foamColor, t),
    foamAmount: lerp(lo.foamAmount, hi.foamAmount, t),
    specularStrength,
    alpha: lerp(lo.alpha, hi.alpha, t),
    dayFactor: smoothstep(-8, 12, sunElevationDeg),
    useMoonSpecular,
  };
}

/**
 * Compute cohesive astronomical scene lighting for Cesium SunLight, F1 PBR buildings,
 * and F2 photogrammetry mesh from the real solar elevation angle at Hong Kong.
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

  // F1 PBR buildings: suppress Cesium's default daytime IBL at night so buildings don't glow white
  const f1IblFactor = lerp(0.32, 1.0, dayFactor);
  const nightLightIntensity = 0.42 * (1 - dayFactor);

  // F2 photogrammetry mesh (unlit aerial textures): neutral 1.0 at midday, golden at sunset, cool moonlit night
  const nightTint: RgbTuple = { r: 0.58, g: 0.66, b: 0.86 };
  const dayTint: RgbTuple = { r: 1.0, g: 1.0, b: 1.0 };
  const goldenTint: RgbTuple = { r: 1.08, g: 0.86, b: 0.66 };
  const baseF2 = lerpRgb(nightTint, dayTint, dayFactor);
  const f2Tint = lerpRgb(baseF2, goldenTint, goldenBand * 0.72);

  return {
    sunLightColor,
    sunLightIntensity,
    f1IblFactor,
    nightLightIntensity,
    f2Tint,
    dayFactor,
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

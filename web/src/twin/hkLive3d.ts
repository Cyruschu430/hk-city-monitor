// hkLive3d.ts — Pure TypeScript helpers & constants for 3D Live Streams LOD
// (2D overview billboard sprites -> single clicked GLB model + god's-eye chase + MTR F2 X-ray).
// Zero DOM / Cesium runtime imports so Node unit tests verify all rules directly.

import type { AssetKind, TwinAtmosphere } from "../core/twinStore.ts";

export interface VehicleGlbSpec {
  uri: string;
  scale: number;
  minimumPixelSize: number;
  maximumScale: number;
  /** God's-eye chase range in metres. */
  chaseRangeM: number;
  /** God's-eye chase pitch in degrees (negative = looking down). */
  chasePitchDeg: number;
  /** Heading offset from travel bearing in degrees for a crisp 3/4 side-overhead silhouette. */
  chaseHeadingOffsetDeg: number;
  /** Vertical billboard stem height above vehicle elevation in metres. */
  stemHeightM: number;
}

export const VEHICLE_GLB_SPECS: Record<AssetKind, VehicleGlbSpec> = {
  aircraft: {
    uri: "./models/aircraft.glb",
    scale: 1.8,
    minimumPixelSize: 58,
    maximumScale: 160,
    chaseRangeM: 760,
    chasePitchDeg: -42,
    chaseHeadingOffsetDeg: 32,
    stemHeightM: 60,
  },
  ferry: {
    uri: "./models/ferry.glb",
    scale: 1.5,
    minimumPixelSize: 50,
    maximumScale: 120,
    chaseRangeM: 210,
    chasePitchDeg: -48,
    chaseHeadingOffsetDeg: 35,
    stemHeightM: 28,
  },
  train: {
    uri: "./models/mtr_train.glb",
    scale: 1.65,
    minimumPixelSize: 58,
    maximumScale: 145,
    chaseRangeM: 230,
    chasePitchDeg: -50,
    chaseHeadingOffsetDeg: 34,
    stemHeightM: 46,
  },
  bus: {
    uri: "./models/hk_bus.glb",
    scale: 2.2,
    minimumPixelSize: 48,
    maximumScale: 115,
    chaseRangeM: 155,
    chasePitchDeg: -52,
    chaseHeadingOffsetDeg: 32,
    stemHeightM: 34,
  },
};

/** LandsD F2 tileset opacity: 0.2 (80% transparent) while tracking an MTR train, 1.0 otherwise. */
export const MTR_TRACKING_F2_OPACITY = 0.2;

export function resolveF2OpacityForLock(lockedKind: AssetKind | null): number {
  return lockedKind === "train" ? MTR_TRACKING_F2_OPACITY : 1.0;
}

/** God's-eye camera Heading/Pitch/Range parameters (degrees & metres) for a tracked vehicle. */
export function computeGodsEyeChaseParams(
  kind: AssetKind,
  bearingDeg: number,
  underground = false,
): { headingDeg: number; pitchDeg: number; rangeM: number } {
  const spec = VEHICLE_GLB_SPECS[kind];
  const headingDeg = (((bearingDeg + spec.chaseHeadingOffsetDeg) % 360) + 360) % 360;
  const pitchDeg = kind === "train" && underground ? -54 : spec.chasePitchDeg;
  const rangeM = kind === "train" && underground ? 250 : spec.chaseRangeM;
  return { headingDeg, pitchDeg, rangeM };
}

/** Quantized ~50m spatial cell key for caching ground heights outside per-frame loops. */
export function groundCacheKey(lat: number, lon: number): string {
  return `${Math.round(lat * 2000)},${Math.round(lon * 2000)}`;
}

/** Check whether a WGS84 point falls within greater Hong Kong airspace/territory bounds for 3D display. */
export function isInHkLiveBounds(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= 22.06 &&
    lat <= 22.62 &&
    lon >= 113.76 &&
    lon <= 114.50
  );
}

/** Parse a vehicle billboard/model pick ID of the form `<kind>:<id>` safely. */
export function parseVehiclePickId(raw: unknown): { kind: AssetKind; id: string } | null {
  if (typeof raw !== "string") return null;
  const sep = raw.indexOf(":");
  if (sep <= 0) return null;
  const kind = raw.slice(0, sep);
  const id = raw.slice(sep + 1);
  if (!id) return null;
  if (kind === "aircraft" || kind === "ferry" || kind === "train" || kind === "bus") {
    return { kind, id };
  }
  return null;
}

export function formatVehiclePickId(kind: AssetKind, id: string): string {
  return `${kind}:${id}`;
}

export interface HkRainState {
  active: boolean;
  intensity: number;
  override: boolean | number | null;
  source: "override" | "hko" | "none";
}

export const HKO_RAIN_THRESHOLD_MM = 0.5;
const DEFAULT_FORCED_RAIN_INTENSITY = 0.72;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Pure helper: determine whether 3D rain should render and at what intensity [0..1]. */
export function resolveHkRainState(
  atmo: TwinAtmosphere | null | undefined,
  override: boolean | number | null = null,
): HkRainState {
  if (override !== null) {
    if (override === false || (typeof override === "number" && (!Number.isFinite(override) || override <= 0))) {
      return { active: false, intensity: 0, override, source: "override" };
    }
    const intensity =
      typeof override === "number" ? clamp01(override) : DEFAULT_FORCED_RAIN_INTENSITY;
    return { active: true, intensity, override, source: "override" };
  }

  if (!atmo) {
    return { active: false, intensity: 0, override: null, source: "none" };
  }

  const mm = Number.isFinite(atmo.maxDistrictRainMm) ? atmo.maxDistrictRainMm : 0;
  const warnings = Array.isArray(atmo.warnings) ? atmo.warnings : [];
  const hasBlack = warnings.some((w) => /^WRAINB/i.test(w));
  const hasRed = warnings.some((w) => /^WRAINR/i.test(w));
  const hasAmberOrGeneric = warnings.some((w) => /^WRAIN/i.test(w));

  if (mm < HKO_RAIN_THRESHOLD_MM && !hasAmberOrGeneric) {
    return { active: false, intensity: 0, override: null, source: "none" };
  }

  let intensity = 0.38;
  if (hasBlack || mm >= 70) intensity = 1.0;
  else if (hasRed || mm >= 50) intensity = 0.88;
  else if (hasAmberOrGeneric || mm >= 30) intensity = 0.76;
  else if (mm >= 10) intensity = 0.62;
  else if (mm >= 2) intensity = 0.48;
  else intensity = 0.38;

  return { active: true, intensity, override: null, source: "hko" };
}

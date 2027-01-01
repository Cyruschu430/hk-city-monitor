// hkLive3d.ts — Pure TypeScript helpers & constants for 3D Live Streams LOD
// (high-res 2D overview billboard sprites + screen-space decollision/fade -> single clicked GLB
//  model + god's-eye chase + MTR F2 X-ray).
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

/**
 * Select up to `cap` spatially distributed vehicles from a stop-grouped list so a single
 * busy interchange stop never monopolizes all slots while Central/Kowloon/CTB buses get dropped.
 */
export function selectDistributedVehicles<T extends { lat: number; lon: number }>(
  items: readonly T[],
  cap = 120,
): T[] {
  if (items.length <= cap) return [...items];
  const cellCounts = new Map<string, number>();
  const firstPass: T[] = [];
  const overflow: T[] = [];
  for (const item of items) {
    // ~150m spatial cell
    const key = `${Math.round(item.lat * 700)},${Math.round(item.lon * 700)}`;
    const seen = cellCounts.get(key) ?? 0;
    if (seen < 2) {
      cellCounts.set(key, seen + 1);
      firstPass.push(item);
    } else {
      overflow.push(item);
    }
  }
  if (firstPass.length >= cap) {
    const out: T[] = [];
    const stride = firstPass.length / cap;
    for (let i = 0; i < cap; i++) out.push(firstPass[Math.floor(i * stride)]!);
    return out;
  }
  const need = cap - firstPass.length;
  const stride = overflow.length / Math.max(1, need);
  for (let i = 0; i < need && i < overflow.length; i++) {
    firstPass.push(overflow[Math.floor(i * stride)]!);
  }
  return firstPass;
}

export interface VehicleScreenCandidate {
  pickId: string;
  kind: AssetKind;
  screenX: number;
  screenY: number;
  distM: number;
  /** Approximate on-screen icon size (px) after scaleByDistance. */
  sizePx: number;
}

export interface VehicleVisibilityDecision {
  visible: boolean;
  alpha: number;
}

export interface VehicleDeclutterOptions {
  topSafePx?: number;
  bottomSafePx?: number;
  sideSafePx?: number;
  maxVisible?: number;
  /** Minimum centre-to-centre padding factor relative to average icon size (default 0.92). */
  spacingFactor?: number;
}

const VEHICLE_PRIORITY: Record<AssetKind, number> = {
  aircraft: 1,
  ferry: 2,
  train: 3,
  bus: 4,
};

function maxVehicleDistM(kind: AssetKind, cameraAltM: number): number {
  if (kind === "aircraft") return 38_000;
  if (kind === "ferry") return 24_000;
  if (kind === "train") return cameraAltM > 6_500 ? 15_000 : 20_000;
  // Buses are dense (100+ street vehicles): tighten horizon in high overview so icons stay crisp
  return cameraAltM > 6_500 ? 6_000 : cameraAltM > 3_200 ? 9_000 : 12_500;
}

function maxBusVisibleForAlt(cameraAltM: number): number {
  if (cameraAltM > 6_500) return 14;
  if (cameraAltM > 3_200) return 24;
  return 40;
}

/**
 * Pure screen-space decollision + distance fade for 200+ 3D vehicle billboards.
 * Prevents icon piles while guaranteeing higher-priority & nearer vehicles remain crisp.
 */
export function computeVehicleDeclutter(
  candidates: readonly VehicleScreenCandidate[],
  viewportW: number,
  viewportH: number,
  cameraAltM: number,
  opts?: VehicleDeclutterOptions,
): Map<string, VehicleVisibilityDecision> {
  const out = new Map<string, VehicleVisibilityDecision>();
  if (viewportW <= 0 || viewportH <= 0) return out;

  const topSafePx = opts?.topSafePx ?? 78;
  const bottomSafePx = opts?.bottomSafePx ?? 34;
  const sideSafePx = opts?.sideSafePx ?? 16;
  const maxVisible = opts?.maxVisible ?? 76;
  const spacingFactor = opts?.spacingFactor ?? 0.92;
  const busLimit = maxBusVisibleForAlt(cameraAltM);

  // Sort by priority (aircraft > ferry > train > bus), then nearest to camera first
  const sorted = [...candidates].sort(
    (a, b) => VEHICLE_PRIORITY[a.kind] - VEHICLE_PRIORITY[b.kind] || a.distM - b.distM,
  );

  interface PlacedIcon {
    cx: number;
    cy: number;
    r: number;
  }
  const placed: PlacedIcon[] = [];
  let visibleCount = 0;
  let busCount = 0;

  for (const c of sorted) {
    if (!Number.isFinite(c.screenX) || !Number.isFinite(c.screenY) || !Number.isFinite(c.distM)) {
      out.set(c.pickId, { visible: false, alpha: 0 });
      continue;
    }

    const maxDist = maxVehicleDistM(c.kind, cameraAltM);
    if (c.distM < 20 || c.distM > maxDist) {
      out.set(c.pickId, { visible: false, alpha: 0 });
      continue;
    }

    const half = Math.max(12, c.sizePx * 0.5);
    // Billboard anchor is BOTTOM-CENTER, so visual centre sits half a height above screenY
    const cx = c.screenX;
    const cy = c.screenY - half;

    if (
      cx + half < sideSafePx ||
      cx - half > viewportW - sideSafePx ||
      cy - half < topSafePx ||
      c.screenY > viewportH - bottomSafePx
    ) {
      out.set(c.pickId, { visible: false, alpha: 0 });
      continue;
    }

    if (visibleCount >= maxVisible || (c.kind === "bus" && busCount >= busLimit)) {
      out.set(c.pickId, { visible: false, alpha: 0 });
      continue;
    }

    // Screen-space decollision: reject overlapping icons so 200+ markers never merge into a blob
    const r = half * spacingFactor;
    let collides = false;
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!;
      const minDist = r + p.r;
      const dx = cx - p.cx;
      const dy = cy - p.cy;
      if (dx * dx + dy * dy < minDist * minDist) {
        collides = true;
        break;
      }
    }

    if (collides) {
      out.set(c.pickId, { visible: false, alpha: 0 });
      continue;
    }

    // Smooth distance fade so foreground vehicles are vibrant and distant ones recede cleanly
    const fadeStart = maxDist * 0.25;
    const fadeT = clamp01((c.distM - fadeStart) / Math.max(1, maxDist - fadeStart));
    const alpha = Math.round((1.0 - fadeT * 0.45) * 100) / 100;

    placed.push({ cx, cy, r });
    visibleCount++;
    if (c.kind === "bus") busCount++;
    out.set(c.pickId, { visible: true, alpha });
  }

  return out;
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

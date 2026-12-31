// trafficIntel3dData.ts — Pure logic for 3D-only Traffic Intel overlays:
//   1. Cross-harbour tunnel (CH / EH / WH) live journey-time badges (TD Journeytimev2.xml)
//   2. 8 ImmD land border control point waiting-time 3D pillars (CPQueueTimeR.json)
//
// Zero DOM / Cesium runtime dependencies so Node unit tests verify every rule.

import type { CameraPose } from "../core/twinStore.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import type { JourneyTimeReading } from "../lib/parsers.ts";
import { clampHkTargetPose } from "./hkBounds.ts";

// ── 1. Cross-Harbour Tunnels (CH / EH / WH) ──────────────────────────────────

export type TunnelDestId = "CH" | "EH" | "WH";
export type TrafficSeverityBand = "smooth" | "busy" | "slow" | "unknown";

export interface TunnelBadgeDef {
  destId: TunnelDestId;
  shortName: { tc: string; en: string };
  fullName: { tc: string; en: string };
  /** Tunnel entrance coordinates (WGS84, Hong Kong Island approach portal). */
  lat: number;
  lon: number;
  /** Vertical leader pin length in metres above cached ground elevation. */
  pinHeightM: number;
  /** Matching VIEWPOINTS preset ID when one exists. */
  viewpointId?: string;
  /** Fallback 3D fly-to pose when no VIEWPOINTS preset exists. */
  pose: CameraPose;
}

/**
 * Fixed preferred TD journey-time gantry origin (`H2`: Canal Road Flyover NB near Aberdeen Tunnel exit),
 * which reports all three cross-harbour tunnels (`CH`, `EH`, `WH`) from one consistent HK Island reference.
 * Secondary fallbacks are only consulted if `H2|<dest>` is absent from a live XML snapshot.
 */
export const TUNNEL_REFERENCE_LOCATIONS: readonly string[] = ["H2", "H4", "H5", "K03", "H1"];

export const TUNNEL_REFERENCE_META: Record<string, { tc: string; en: string }> = {
  H2: { tc: "堅拿道天橋北行近香港仔隧道出口", en: "Canal Road Flyover NB near Aberdeen Tunnel" },
  H4: { tc: "黃泥涌道北行近皇后大道東", en: "Wong Nai Chung Road NB near Queen's Road East" },
  H5: { tc: "興發街北行近維多利亞公園", en: "Hing Fat Street NB near Victoria Park" },
  K03: { tc: "窩打老道南行近九龍醫院", en: "Waterloo Road SB near Kowloon Hospital" },
  H1: { tc: "告士打道東行近稅務大樓", en: "Gloucester Road EB near Revenue Tower" },
};

/**
 * Three Hong Kong cross-harbour tunnel entrance badges.
 * Anchored at the HK Island approach portals so CH (Causeway Bay entrance) stays visually clear
 * of the Hung Hom landmark pill while aligning with the northbound H2 reference gantry.
 */
export const CROSS_HARBOUR_TUNNELS: readonly TunnelBadgeDef[] = [
  {
    destId: "CH",
    shortName: { tc: "紅隧", en: "CHT" },
    fullName: { tc: "紅磡海底隧道", en: "Cross-Harbour Tunnel" },
    lat: 22.2838,
    lon: 114.1816,
    pinHeightM: 56,
    viewpointId: "tunnels",
    pose: { lat: 22.2935, lon: 114.1812, zoom: 14.3, pitch: 54, bearing: 12, altitudeM: 1450 },
  },
  {
    destId: "EH",
    shortName: { tc: "東隧", en: "EHC" },
    fullName: { tc: "東區海底隧道", en: "Eastern Harbour Crossing" },
    lat: 22.2896,
    lon: 114.2176,
    pinHeightM: 58,
    pose: { lat: 22.2938, lon: 114.2210, zoom: 14.2, pitch: 54, bearing: 22, altitudeM: 1550 },
  },
  {
    destId: "WH",
    shortName: { tc: "西隧", en: "WHC" },
    fullName: { tc: "西區海底隧道", en: "Western Harbour Crossing" },
    lat: 22.2894,
    lon: 114.1422,
    pinHeightM: 58,
    pose: { lat: 22.2952, lon: 114.1475, zoom: 14.2, pitch: 54, bearing: -14, altitudeM: 1550 },
  },
];

export const TRAFFIC_BAND_COLORS: Record<TrafficSeverityBand, string> = {
  smooth: "#10b981",
  busy: "#f59e0b",
  slow: "#ff3b5c",
  unknown: "#94a3b8",
};

/**
 * Grade tunnel journey time in minutes:
 *   <= 5 min  -> smooth (green)
 *   <= 10 min -> busy   (amber)
 *   > 10 min  -> slow   (red)
 *   null/NaN  -> unknown (neutral slate)
 */
export function gradeTunnelMinutes(minutes: number | null | undefined): TrafficSeverityBand {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) {
    return "unknown";
  }
  if (minutes <= 5) return "smooth";
  if (minutes <= 10) return "busy";
  return "slow";
}

export function formatTunnelBadgeText(
  def: Pick<TunnelBadgeDef, "shortName">,
  minutes: number | null | undefined,
  isTc: boolean,
): string {
  const name = isTc ? def.shortName.tc : def.shortName.en;
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) {
    return `${name} —`;
  }
  const rounded = Math.round(minutes);
  return isTc ? `${name} ${rounded} 分鐘` : `${name} ${rounded} min`;
}

export interface TunnelLiveReading {
  destId: TunnelDestId;
  minutes: number | null;
  band: TrafficSeverityBand;
  colorHex: string;
  locationId: string | null;
}

/**
 * Extract live readings for CH / EH / WH from parsed TD Journeytimev2 readings,
 * preferring the fixed reference location `H2` (with deterministic fallback list).
 * Returns `minutes: null` honestly when no reading is available.
 */
export function extractTunnelReadings(
  readings: ReadonlyMap<string, JourneyTimeReading> | null | undefined,
  preferredLocations: readonly string[] = TUNNEL_REFERENCE_LOCATIONS,
): Record<TunnelDestId, TunnelLiveReading> {
  const resolveOne = (destId: TunnelDestId): TunnelLiveReading => {
    if (readings && readings.size > 0) {
      for (const locId of preferredLocations) {
        const hit = readings.get(`${locId}|${destId}`);
        if (hit && Number.isFinite(hit.minutes) && hit.minutes >= 0) {
          const band = gradeTunnelMinutes(hit.minutes);
          return {
            destId,
            minutes: Math.round(hit.minutes),
            band,
            colorHex: TRAFFIC_BAND_COLORS[band],
            locationId: locId,
          };
        }
      }
    }
    return {
      destId,
      minutes: null,
      band: "unknown",
      colorHex: TRAFFIC_BAND_COLORS.unknown,
      locationId: null,
    };
  };

  return {
    CH: resolveOne("CH"),
    EH: resolveOne("EH"),
    WH: resolveOne("WH"),
  };
}

/** Resolve target 3D CameraPose for a tunnel entrance badge (preferring its VIEWPOINTS preset). */
export function resolveTunnelPose(def: TunnelBadgeDef): CameraPose {
  if (def.viewpointId) {
    const vp = VIEWPOINTS.find((v) => v.id === def.viewpointId);
    if (vp) return clampHkTargetPose(vp.pose);
  }
  return clampHkTargetPose(def.pose);
}

// ── 2. Border Control Point 3D Waiting-Time Pillars (8 ImmD codes) ───────────

export const BORDER_IMMD_CODES = [
  "HYW",
  "HZM",
  "LMC",
  "LSC",
  "LWS",
  "MKT",
  "SBC",
  "STK",
] as const;

export type BorderImmdCode = (typeof BORDER_IMMD_CODES)[number];

const BORDER_IMMD_CODE_SET: ReadonlySet<string> = new Set(BORDER_IMMD_CODES);

export const BORDER_SHORT_NAMES: Record<BorderImmdCode, { tc: string; en: string }> = {
  HYW: { tc: "香園圍", en: "Heung Yuen Wai" },
  HZM: { tc: "港珠澳", en: "HZMB" },
  LMC: { tc: "落馬洲", en: "Lok Ma Chau" },
  LSC: { tc: "落馬洲支線", en: "LMC Spur" },
  LWS: { tc: "羅湖", en: "Lo Wu" },
  MKT: { tc: "文錦渡", en: "Man Kam To" },
  SBC: { tc: "深圳灣", en: "Shenzhen Bay" },
  STK: { tc: "沙頭角", en: "Sha Tau Kok" },
};

export interface ControlPointRef {
  code: string;
  name: { tc: string; en: string };
  kind?: string;
  lat: number;
  lng: number;
}

export interface BorderControlPointGeo {
  code: BorderImmdCode;
  shortName: { tc: string; en: string };
  fullName: { tc: string; en: string };
  lat: number;
  lon: number;
}

export interface RawImmdQueueEntry {
  arrQueue?: number | null;
  depQueue?: number | null;
}

export type RawImmdQueuePayload = Record<string, RawImmdQueueEntry | undefined>;

export interface BorderPillarDatum {
  code: BorderImmdCode;
  shortName: { tc: string; en: string };
  fullName: { tc: string; en: string };
  lat: number;
  lon: number;
  /** Worst active queue time across arrival & departure (minutes, >= 0). */
  waitMinutes: number;
  arrMinutes: number | null;
  depMinutes: number | null;
  band: Exclude<TrafficSeverityBand, "unknown">;
  colorHex: string;
  /** Pillar height above local terrain in metres (sqrt-scaled). */
  heightM: number;
}

/** ImmD queue sentinel >= 95 (99 in live feed) means the crossing is CLOSED / inactive. */
export const IMMD_CLOSED_SENTINEL = 95;

/** Pillar height bounds (metres above local terrain) using sqrt scaling over [0, 60] min. */
export const BORDER_PILLAR_MIN_HEIGHT_M = 85;
export const BORDER_PILLAR_MAX_HEIGHT_M = 620;
export const BORDER_PILLAR_MAX_WAIT_MIN = 60;

/**
 * Filter `data/control_points.json` points to the 8 ImmD land crossing codes with valid coordinates.
 * When two distinct crossings share identical coordinates in the reference file (LMC & LSC),
 * apply a small deterministic eastward separation (~245 m) to the second one so their 3D cylinders
 * and top DOM labels do not z-fight or overlap.
 */
export function selectBorderControlPoints(points: readonly ControlPointRef[]): BorderControlPointGeo[] {
  const out: BorderControlPointGeo[] = [];
  const seenCoords = new Set<string>();

  for (const pt of points) {
    if (!BORDER_IMMD_CODE_SET.has(pt.code)) continue;
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;
    const code = pt.code as BorderImmdCode;
    let lon = pt.lng;
    const coordKey = `${pt.lat.toFixed(5)},${pt.lng.toFixed(5)}`;
    if (seenCoords.has(coordKey)) {
      lon = Number((pt.lng + 0.0024).toFixed(5));
    }
    seenCoords.add(coordKey);
    out.push({
      code,
      shortName: BORDER_SHORT_NAMES[code],
      fullName: {
        tc: pt.name?.tc || BORDER_SHORT_NAMES[code].tc,
        en: pt.name?.en || BORDER_SHORT_NAMES[code].en,
      },
      lat: pt.lat,
      lon,
    });
  }

  return out;
}

/**
 * Normalise one ImmD queue reading (arrQueue or depQueue).
 * Returns null for missing values, non-finite numbers, negative numbers, or the >=95 closed sentinel.
 */
export function parseImmdWaitMinute(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw >= IMMD_CLOSED_SENTINEL) {
    return null;
  }
  return Math.round(raw);
}

/**
 * Grade border crossing wait time (minutes), aligned with ImmD bands in `parsers.ts`:
 *   <= 15 min -> smooth (green)
 *   <= 30 min -> busy   (amber)
 *   > 30 min  -> slow   (red)
 *   null/NaN  -> unknown
 */
export function gradeBorderWaitMinutes(minutes: number | null | undefined): TrafficSeverityBand {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) {
    return "unknown";
  }
  if (minutes <= 15) return "smooth";
  if (minutes <= 30) return "busy";
  return "slow";
}

/**
 * Sqrt-scaled 3D pillar height (metres above terrain) for a border crossing wait time in minutes:
 *   heightM = 85 + (620 - 85) * sqrt(clamp(minutes, 0, 60) / 60)
 *
 * Sqrt scaling keeps short queues (0–15 min) clearly legible from 3.8 km border-overview altitude
 * while still distinguishing 15 min (353 m), 30 min (463 m), and 60+ min (620 m) cleanly.
 */
export function computeBorderPillarHeightM(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return BORDER_PILLAR_MIN_HEIGHT_M;
  }
  const clamped = Math.min(BORDER_PILLAR_MAX_WAIT_MIN, minutes);
  const ratio = Math.sqrt(clamped / BORDER_PILLAR_MAX_WAIT_MIN);
  return Math.round(
    BORDER_PILLAR_MIN_HEIGHT_M + (BORDER_PILLAR_MAX_HEIGHT_M - BORDER_PILLAR_MIN_HEIGHT_M) * ratio,
  );
}

export function formatBorderPillarLabel(
  shortName: { tc: string; en: string },
  waitMinutes: number,
  isTc: boolean,
): string {
  const name = isTc ? shortName.tc : shortName.en;
  const rounded = Math.max(0, Math.round(waitMinutes));
  return isTc ? `${name} ${rounded} 分鐘` : `${name} ${rounded} min`;
}

/**
 * Join live ImmD `CPQueueTimeR` payload onto the reference border control points.
 * Honest empty state: crossings with missing readings or the >=95 closed sentinel on both directions
 * are OMITTED so closed/unavailable crossings never display a fabricated pillar.
 */
export function buildBorderPillarData(
  points: readonly BorderControlPointGeo[],
  payload: RawImmdQueuePayload | null | undefined,
): BorderPillarDatum[] {
  if (!payload || typeof payload !== "object") return [];
  const out: BorderPillarDatum[] = [];

  for (const pt of points) {
    const raw = payload[pt.code];
    if (!raw || typeof raw !== "object") continue;
    const arrMinutes = parseImmdWaitMinute(raw.arrQueue);
    const depMinutes = parseImmdWaitMinute(raw.depQueue);
    if (arrMinutes === null && depMinutes === null) continue;

    const waitMinutes =
      arrMinutes !== null && depMinutes !== null
        ? Math.max(arrMinutes, depMinutes)
        : (arrMinutes ?? depMinutes)!;

    const band = gradeBorderWaitMinutes(waitMinutes);
    if (band === "unknown") continue;

    out.push({
      code: pt.code,
      shortName: pt.shortName,
      fullName: pt.fullName,
      lat: pt.lat,
      lon: pt.lon,
      waitMinutes,
      arrMinutes,
      depMinutes,
      band,
      colorHex: TRAFFIC_BAND_COLORS[band],
      heightM: computeBorderPillarHeightM(waitMinutes),
    });
  }

  return out;
}

/** Resolve target 3D CameraPose when clicking a border control point pillar label. */
export function resolveBorderPillarPose(pt: Pick<BorderControlPointGeo, "lat" | "lon">): CameraPose {
  return clampHkTargetPose({
    lat: pt.lat,
    lon: pt.lon,
    zoom: 13.6,
    pitch: 50,
    bearing: 10,
    altitudeM: 2200,
  });
}

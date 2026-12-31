// hkLandmarksData.ts — Real-coordinate Hong Kong 3D landmark definitions, viewpoint resolution,
// and screen-space LOD / toolbar safe-zone / anti-overlap declutter logic.
// Pure TypeScript (zero DOM / Cesium runtime dependency) so Node unit tests verify every rule.

import type { CameraPose } from "../core/twinStore.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import { clampHkTargetPose } from "./hkBounds.ts";

export type LandmarkCategory = "harbour" | "peak" | "airport" | "bridge" | "tunnel" | "border" | "tower" | "culture";
export type LandmarkTier = 1 | 2 | 3;

export interface HkLandmarkDef {
  id: string;
  label: { tc: string; en: string };
  lat: number;
  lon: number;
  /** Real ground/rooftop anchor elevation in metres above sea level. */
  anchorAltM: number;
  /** Vertical leader pin length in metres above the anchor. */
  pinHeightM: number;
  category: LandmarkCategory;
  /** LOD tier: 1 = territory-wide primary, 2 = harbour skyline & key crossings, 3 = close-up detail. */
  tier: LandmarkTier;
  /** Display priority (lower number wins screen-space declutter). */
  priority: number;
  /** Maximum camera-to-landmark distance (metres) at which this landmark may display. */
  maxDistM: number;
  /** Matching VIEWPOINTS preset ID when one exists. */
  viewpointId?: string;
  /** Calibrated 3D fly-to pose when no VIEWPOINTS preset exists. */
  pose?: CameraPose;
}

export const LANDMARK_CATEGORY_ACCENT: Record<LandmarkCategory, string> = {
  harbour: "#38bdf8",
  peak: "#34d399",
  airport: "#60a5fa",
  bridge: "#2dd4bf",
  tunnel: "#fbbf24",
  border: "#a78bfa",
  tower: "#f8fafc",
  culture: "#f472b6",
};

/** Authentic Hong Kong 3D landmarks with real WGS84 coordinates & rooftop/structure elevations. */
export const HK_LANDMARKS: readonly HkLandmarkDef[] = [
  {
    id: "harbour",
    label: { tc: "維港", en: "Victoria Harbour" },
    lat: 22.2905,
    lon: 114.1675,
    anchorAltM: 8,
    pinHeightM: 44,
    category: "harbour",
    tier: 1,
    priority: 1,
    maxDistM: 28_000,
    viewpointId: "harbour",
  },
  {
    id: "peak",
    label: { tc: "太平山", en: "The Peak" },
    lat: 22.2712,
    lon: 114.1499,
    anchorAltM: 405,
    pinHeightM: 56,
    category: "peak",
    tier: 1,
    priority: 2,
    maxDistM: 28_000,
    viewpointId: "peak",
  },
  {
    id: "hkia",
    label: { tc: "機場", en: "HKIA" },
    lat: 22.3080,
    lon: 113.9185,
    anchorAltM: 26,
    pinHeightM: 58,
    category: "airport",
    tier: 1,
    priority: 3,
    maxDistM: 28_000,
    viewpointId: "hkia",
  },
  {
    id: "kwai_tsing",
    label: { tc: "昂船洲大橋", en: "Stonecutters Bridge" },
    lat: 22.3238,
    lon: 114.1292,
    anchorAltM: 150,
    pinHeightM: 56,
    category: "bridge",
    tier: 1,
    priority: 4,
    maxDistM: 28_000,
    viewpointId: "kwai_tsing",
  },
  {
    id: "border",
    label: { tc: "落馬洲口岸", en: "Lok Ma Chau" },
    lat: 22.5150,
    lon: 114.0760,
    anchorAltM: 22,
    pinHeightM: 58,
    category: "border",
    tier: 1,
    priority: 5,
    maxDistM: 28_000,
    viewpointId: "border",
  },
  {
    id: "tsing_ma",
    label: { tc: "青馬大橋", en: "Tsing Ma Bridge" },
    lat: 22.3514,
    lon: 114.0741,
    anchorAltM: 138,
    pinHeightM: 56,
    category: "bridge",
    tier: 1,
    priority: 6,
    maxDistM: 28_000,
    pose: { lat: 22.3514, lon: 114.0741, zoom: 13.8, pitch: 54, bearing: -52, altitudeM: 2200 },
  },
  {
    id: "icc",
    label: { tc: "ICC", en: "ICC" },
    lat: 22.3034,
    lon: 114.1602,
    anchorAltM: 486,
    pinHeightM: 42,
    category: "tower",
    tier: 2,
    priority: 7,
    maxDistM: 9_600,
    pose: { lat: 22.3034, lon: 114.1602, zoom: 15.1, pitch: 55, bearing: 26, altitudeM: 1280 },
  },
  {
    id: "ifc",
    label: { tc: "IFC", en: "IFC" },
    lat: 22.2855,
    lon: 114.1583,
    anchorAltM: 414,
    pinHeightM: 42,
    category: "tower",
    tier: 2,
    priority: 8,
    maxDistM: 9_600,
    pose: { lat: 22.2855, lon: 114.1583, zoom: 15.1, pitch: 55, bearing: -24, altitudeM: 1250 },
  },
  {
    id: "tunnels",
    label: { tc: "紅隧", en: "CHT" },
    lat: 22.2995,
    lon: 114.1818,
    anchorAltM: 18,
    pinHeightM: 46,
    category: "tunnel",
    tier: 2,
    priority: 9,
    maxDistM: 9_000,
    viewpointId: "tunnels",
  },
  {
    id: "mplus",
    label: { tc: "M+", en: "M+" },
    lat: 22.3009,
    lon: 114.1592,
    anchorAltM: 68,
    pinHeightM: 40,
    category: "culture",
    tier: 2,
    priority: 10,
    maxDistM: 7_200,
    pose: { lat: 22.3009, lon: 114.1592, zoom: 15.6, pitch: 54, bearing: 18, altitudeM: 940 },
  },
  {
    id: "hkcec",
    label: { tc: "會展", en: "HKCEC" },
    lat: 22.2833,
    lon: 114.1731,
    anchorAltM: 48,
    pinHeightM: 38,
    category: "culture",
    tier: 3,
    priority: 11,
    maxDistM: 3_600,
    pose: { lat: 22.2833, lon: 114.1731, zoom: 15.7, pitch: 54, bearing: -15, altitudeM: 900 },
  },
  {
    id: "boc",
    label: { tc: "中銀大廈", en: "BOC Tower" },
    lat: 22.2793,
    lon: 114.1615,
    anchorAltM: 368,
    pinHeightM: 38,
    category: "tower",
    tier: 3,
    priority: 12,
    maxDistM: 3_600,
    pose: { lat: 22.2793, lon: 114.1615, zoom: 15.5, pitch: 55, bearing: -30, altitudeM: 1050 },
  },
];

export const LANDMARK_PICK_PREFIX = "landmark:";

export function formatLandmarkPickId(id: string): string {
  return `${LANDMARK_PICK_PREFIX}${id}`;
}

export function parseLandmarkPickId(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith(LANDMARK_PICK_PREFIX)) return null;
  const id = raw.slice(LANDMARK_PICK_PREFIX.length);
  return id.length > 0 ? id : null;
}

export function getLandmarkById(id: string): HkLandmarkDef | null {
  return HK_LANDMARKS.find((lm) => lm.id === id) ?? null;
}

/** Resolve the target 3D CameraPose for a landmark (preferring its linked VIEWPOINTS preset). */
export function resolveLandmarkPose(lm: HkLandmarkDef): CameraPose {
  if (lm.viewpointId) {
    const vp = VIEWPOINTS.find((v) => v.id === lm.viewpointId);
    if (vp) return clampHkTargetPose(vp.pose);
  }
  if (lm.pose) return clampHkTargetPose(lm.pose);
  return clampHkTargetPose({
    lat: lm.lat,
    lon: lm.lon,
    zoom: 15.0,
    pitch: 54,
    bearing: -18,
    altitudeM: 1300,
  });
}

export interface LandmarkScreenCandidate {
  id: string;
  tier: LandmarkTier;
  priority: number;
  maxDistM: number;
  distM: number;
  screenX: number;
  screenY: number;
  widthPx: number;
  heightPx: number;
}

export interface SafeZoneMargins {
  /** Reserved top bar height (mapHead + v2Presets + expandable 4D timeline). */
  topPx: number;
  /** Reserved bottom strip (TD road speed legend + LandsD credit). */
  bottomPx: number;
  leftPx: number;
  rightPx: number;
}

export const DEFAULT_LANDMARK_SAFE_ZONE: SafeZoneMargins = {
  topPx: 92,
  bottomPx: 62,
  leftPx: 20,
  rightPx: 20,
};

/**
 * Determine which landmark labels should be visible for the current camera frame.
 * Enforces:
 *   1. Camera altitude & distance LOD per tier (hides dense harbour tags when zoomed far out)
 *   2. Top toolbar / 4D timeline & bottom legend safe-zone exclusion (never obscures UI chrome)
 *   3. Priority-ordered 2D screen-space AABB declutter with breathing room
 */
export function computeLandmarkVisibility(
  candidates: readonly LandmarkScreenCandidate[],
  viewportW: number,
  viewportH: number,
  cameraAltM: number,
  safeZone: SafeZoneMargins = DEFAULT_LANDMARK_SAFE_ZONE,
  paddingPx = 10,
): Set<string> {
  const visible = new Set<string>();
  if (viewportW <= 0 || viewportH <= 0) return visible;

  // Altitude-based tier gating: keep distant territory overviews uncluttered
  const maxTierAllowed: LandmarkTier =
    cameraAltM > 8_800 ? 1 : cameraAltM > 2_600 ? 2 : 3;

  // Sort by priority (lower first), breaking ties by closer distance
  const sorted = [...candidates].sort((a, b) => a.priority - b.priority || a.distM - b.distM);

  interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }
  const placed: Box[] = [];

  for (const c of sorted) {
    if (c.tier > maxTierAllowed) continue;
    if (!Number.isFinite(c.distM) || c.distM > c.maxDistM || c.distM < 25) continue;
    if (!Number.isFinite(c.screenX) || !Number.isFinite(c.screenY)) continue;

    // Billboard is bottom-centered above the leader pin tip (`screenX`, `screenY`)
    const halfW = c.widthPx * 0.5;
    const box: Box = {
      left: c.screenX - halfW,
      right: c.screenX + halfW,
      top: c.screenY - c.heightPx,
      bottom: c.screenY,
    };

    // Exclude any label encroaching into the top toolbar/timeline or outside safe viewport bounds
    if (
      box.top < safeZone.topPx ||
      box.bottom > viewportH - safeZone.bottomPx ||
      box.left < safeZone.leftPx ||
      box.right > viewportW - safeZone.rightPx
    ) {
      continue;
    }

    // Screen-space AABB collision check against already accepted higher-priority landmarks
    let overlaps = false;
    for (const p of placed) {
      if (
        box.left - paddingPx < p.right &&
        box.right + paddingPx > p.left &&
        box.top - paddingPx < p.bottom &&
        box.bottom + paddingPx > p.top
      ) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    placed.push(box);
    visible.add(c.id);
  }

  return visible;
}

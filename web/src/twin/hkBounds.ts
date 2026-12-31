// hkBounds.ts — Hong Kong territory camera bounds & clamping for CesiumJS 3D view.
// Pure TypeScript (zero DOM / Cesium runtime dependency) so unit tests run directly under Node.

import type { CameraPose } from "../core/twinStore.ts";

export interface GeoBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Core Hong Kong territory bounds (target / look-at envelope). */
export const HK_CORE_BOUNDS: GeoBounds = {
  minLat: 22.13,
  maxLat: 22.57,
  minLon: 113.83,
  maxLon: 114.44,
};

/**
 * Padded 3D camera position envelope (~4 km buffer around core Hong Kong) so pitched
 * orbital views of border/outlying landmarks (e.g. HKIA, Lo Wu, Sai Kung, Lamma) stay
 * unobstructed while preventing panning out into wider South China.
 */
export const HK_3D_CAMERA_BOUNDS: GeoBounds = {
  minLat: 22.09,
  maxLat: 22.60,
  minLon: 113.79,
  maxLon: 114.48,
};

/** Minimum 3D camera zoom distance in metres (prevents clipping into terrain/buildings). */
export const HK_3D_MIN_ZOOM_M = 45;

/** Maximum 3D camera zoom distance / altitude in metres (~28 km keeps view within HK). */
export const HK_3D_MAX_ZOOM_M = 28_000;

/** Maximum flyTo bounding-sphere range in metres. */
export const HK_3D_MAX_FLY_RANGE_M = 24_000;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface ClampedCameraCoords {
  latDeg: number;
  lonDeg: number;
  heightM: number;
  clamped: boolean;
}

/** Clamp a Cesium camera cartographic position (degrees + metres) inside Hong Kong 3D bounds. */
export function clampHkCameraPosition(
  latDeg: number,
  lonDeg: number,
  heightM: number,
): ClampedCameraCoords {
  const nextLat = clamp(latDeg, HK_3D_CAMERA_BOUNDS.minLat, HK_3D_CAMERA_BOUNDS.maxLat);
  const nextLon = clamp(lonDeg, HK_3D_CAMERA_BOUNDS.minLon, HK_3D_CAMERA_BOUNDS.maxLon);
  const nextHeight = clamp(heightM, HK_3D_MIN_ZOOM_M, HK_3D_MAX_ZOOM_M);
  const clamped =
    nextLat !== latDeg || nextLon !== lonDeg || nextHeight !== heightM;
  return { latDeg: nextLat, lonDeg: nextLon, heightM: nextHeight, clamped };
}

/** Clamp a requested 3D CameraPose target into core Hong Kong bounds and zoom range. */
export function clampHkTargetPose(pose: CameraPose): CameraPose {
  return {
    ...pose,
    lat: clamp(pose.lat, HK_CORE_BOUNDS.minLat, HK_CORE_BOUNDS.maxLat),
    lon: clamp(pose.lon, HK_CORE_BOUNDS.minLon, HK_CORE_BOUNDS.maxLon),
    altitudeM: clamp(pose.altitudeM, 120, HK_3D_MAX_FLY_RANGE_M),
  };
}

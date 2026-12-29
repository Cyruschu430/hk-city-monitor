// cameraDeclutter.ts — Spatial & screen-space decluttering for 3D CCTV billboards.
//
// Hong Kong has >1,000 TD & HKO cameras, many clustered 30–80 m apart at major
// interchanges (Central, Causeway Bay, Mong Kok, Hung Hom). Plotting the N nearest
// cameras raw stacks billboards directly on top of one another.
//
// Two-stage pure decluttering (zero DOM/Cesium imports so Node tests verify it):
//   1. Geographic greedy separation: pick cameras closest to the viewport center
//      that are at least `minSpacingM(altitudeM)` apart on the ground.
//   2. Screen-space AABB collision filter: given projected (x, y, width, height)
//      rectangles, reject any billboard that overlaps an already-accepted box
//      (with configurable pixel padding) so 3D camera tiles never stack.

export interface GeoCameraPoint {
  id: string;
  lat: number;
  lon: number;
}

export interface ScreenBox {
  id: string;
  /** Anchor bottom-center X in viewport pixels. */
  x: number;
  /** Anchor bottom-center Y in viewport pixels (billboard extends upward from y - height to y). */
  y: number;
  width: number;
  height: number;
}

const M_PER_LAT = 110_950;
const M_PER_LON_HK = 111_320 * Math.cos((22.3193 * Math.PI) / 180);

export function geoDistanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dx = (lon2 - lon1) * M_PER_LON_HK;
  const dy = (lat2 - lat1) * M_PER_LAT;
  return Math.hypot(dx, dy);
}

/** Adaptive ground separation in metres based on current 3D camera altitude. */
export function adaptiveCameraSpacingM(altitudeM: number): number {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0) return 260;
  return Math.max(200, Math.min(1400, Math.round(altitudeM * 0.16)));
}

/** Select up to `maxCount` geographically separated cameras near `(centerLat, centerLon)`. */
export function selectDeclutteredCameras<T extends GeoCameraPoint>(
  cameras: readonly T[],
  centerLat: number,
  centerLon: number,
  altitudeM: number,
  maxCount = 14,
  maxRadiusM?: number,
): T[] {
  const minSpacingM = adaptiveCameraSpacingM(altitudeM);
  const searchRadiusM = maxRadiusM ?? Math.max(1800, Math.min(12_000, altitudeM * 2.2));

  const ranked = cameras
    .map((cam) => ({ cam, d: geoDistanceM(centerLat, centerLon, cam.lat, cam.lon) }))
    .filter((entry) => entry.d <= searchRadiusM)
    .sort((a, b) => a.d - b.d);

  const chosen: T[] = [];
  for (const { cam } of ranked) {
    if (chosen.length >= maxCount) break;
    const tooClose = chosen.some((other) => geoDistanceM(cam.lat, cam.lon, other.lat, other.lon) < minSpacingM);
    if (!tooClose) chosen.push(cam);
  }
  return chosen;
}

/** Reject screen-space billboards whose bounding boxes overlap already-accepted ones. */
export function filterNonOverlappingBoxes<T extends ScreenBox>(
  boxes: readonly T[],
  viewportW: number,
  viewportH: number,
  padPx = 10,
): T[] {
  const accepted: T[] = [];
  const halfPad = padPx / 2;

  for (const b of boxes) {
    const left = b.x - b.width / 2 - halfPad;
    const right = b.x + b.width / 2 + halfPad;
    const top = b.y - b.height - halfPad;
    const bottom = b.y + halfPad;

    // Skip billboards outside the visible viewport frame
    if (right < 0 || left > viewportW || bottom < 0 || top > viewportH) continue;

    let overlaps = false;
    for (const a of accepted) {
      const aLeft = a.x - a.width / 2 - halfPad;
      const aRight = a.x + a.width / 2 + halfPad;
      const aTop = a.y - a.height - halfPad;
      const aBottom = a.y + halfPad;
      if (left < aRight && right > aLeft && top < aBottom && bottom > aTop) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) accepted.push(b);
  }
  return accepted;
}

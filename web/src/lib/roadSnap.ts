// roadSnap.ts — Spatial road-network snapping & polyline advancement for HK vehicles.
//
// Projects live bus/vehicle positions onto Hong Kong's official 4,512 Transport Department
// road centerlines (`data/traffic_roads.geojson`), matching carriageway travel direction so
// double-decker buses follow exact street curves and intersections instead of cutting across
// buildings. Pure TypeScript (zero DOM imports) so Node unit tests verify it offline.

export interface RoadPolyline {
  id: string;
  nameTc: string;
  nameEn: string;
  speedKmh: number;
  coords: [number, number][]; // [lon, lat]
  cumDistM: number[];
  totalLenM: number;
}

export interface RoadSnapResult {
  lat: number;
  lon: number;
  bearingDeg: number;
  snapped: boolean;
  distM: number;
  roadName?: string;
  speedKmh?: number;
  road?: RoadPolyline;
  distAlongM?: number;
  reversed?: boolean;
}

export interface RoadSnapper {
  readonly roadCount: number;
  snap(lat: number, lon: number, approxBearingDeg: number, maxDistM?: number): RoadSnapResult;
}

const CELL_DEG = 0.004; // ~420 m grid cell at 22.3°N
const M_PER_LAT = 110_950;
const M_PER_LON_HK = 111_320 * Math.cos((22.3193 * Math.PI) / 180);

function cellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

function segBearingDeg(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * M_PER_LON_HK;
  const dy = (lat2 - lat1) * M_PER_LAT;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/** Build a fast grid-indexed road snapper from `traffic_roads.geojson` (or live speed FC). */
export function createRoadSnapper(fc: GeoJSON.FeatureCollection | null): RoadSnapper {
  const roads: RoadPolyline[] = [];
  const grid = new Map<string, number[]>();

  const addRoad = (id: string, nameTc: string, nameEn: string, speedKmh: number, raw: number[][]) => {
    const coords: [number, number][] = [];
    for (const pt of raw) {
      if (pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        coords.push([pt[0]!, pt[1]!]);
      }
    }
    if (coords.length < 2) return;
    const cumDistM: number[] = [0];
    for (let i = 1; i < coords.length; i++) {
      const dx = (coords[i]![0] - coords[i - 1]![0]) * M_PER_LON_HK;
      const dy = (coords[i]![1] - coords[i - 1]![1]) * M_PER_LAT;
      cumDistM.push(cumDistM[i - 1]! + Math.hypot(dx, dy));
    }
    const totalLenM = cumDistM[cumDistM.length - 1]!;
    if (totalLenM < 5) return;

    const rIdx = roads.length;
    roads.push({ id, nameTc, nameEn, speedKmh, coords, cumDistM, totalLenM });

    const seen = new Set<string>();
    for (const [lon, lat] of coords) {
      const k = cellKey(Math.floor(lon / CELL_DEG), Math.floor(lat / CELL_DEG));
      if (seen.has(k)) continue;
      seen.add(k);
      let bucket = grid.get(k);
      if (!bucket) {
        bucket = [];
        grid.set(k, bucket);
      }
      bucket.push(rIdx);
    }
  };

  if (fc) {
    for (const f of fc.features) {
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const id = String(p["id"] ?? "");
      const nameTc = String(p["tc"] ?? "");
      const nameEn = String(p["en"] ?? "");
      const speedKmh = Number.isFinite(Number(p["speed"])) && Number(p["speed"]) > 0 ? Number(p["speed"]) : 30;
      if (f.geometry?.type === "LineString") {
        addRoad(id, nameTc, nameEn, speedKmh, f.geometry.coordinates as number[][]);
      } else if (f.geometry?.type === "MultiLineString") {
        const segs = f.geometry.coordinates as number[][][];
        for (let s = 0; s < segs.length; s++) {
          addRoad(`${id}-${s}`, nameTc, nameEn, speedKmh, segs[s]!);
        }
      }
    }
  }

  return {
    roadCount: roads.length,
    snap(lat: number, lon: number, approxBearingDeg: number, maxDistM = 140): RoadSnapResult {
      const normBearing = ((approxBearingDeg % 360) + 360) % 360;
      if (roads.length === 0) {
        return { lat, lon, bearingDeg: normBearing, snapped: false, distM: Infinity };
      }
      const cx0 = Math.floor(lon / CELL_DEG);
      const cy0 = Math.floor(lat / CELL_DEG);

      let bestScore = Infinity;
      let best: RoadSnapResult | null = null;
      const visited = new Set<number>();

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(cellKey(cx0 + dx, cy0 + dy));
          if (!bucket) continue;
          for (const rIdx of bucket) {
            if (visited.has(rIdx)) continue;
            visited.add(rIdx);
            const road = roads[rIdx]!;
            const pts = road.coords;
            for (let i = 0; i < pts.length - 1; i++) {
              const [lonA, latA] = pts[i]!;
              const [lonB, latB] = pts[i + 1]!;
              const ax = (lonA - lon) * M_PER_LON_HK;
              const ay = (latA - lat) * M_PER_LAT;
              const bx = (lonB - lon) * M_PER_LON_HK;
              const by = (latB - lat) * M_PER_LAT;
              const vx = bx - ax;
              const vy = by - ay;
              const len2 = vx * vx + vy * vy;
              const t = len2 > 1e-6 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2)) : 0;
              const px = ax + vx * t;
              const py = ay + vy * t;
              const distM = Math.hypot(px, py);
              if (distM > maxDistM) continue;

              const fwdBearing = segBearingDeg(lonA, latA, lonB, latB);
              const revBearing = (fwdBearing + 180) % 360;
              const diffFwd = angleDiffDeg(normBearing, fwdBearing);
              const diffRev = angleDiffDeg(normBearing, revBearing);
              const reversed = diffRev < diffFwd;
              const angDiff = Math.min(diffFwd, diffRev);
              // Prefer road segments that match travel direction (penalize perpendicular cross-streets)
              const score = distM + (angDiff / 90) * 32;
              if (score < bestScore) {
                bestScore = score;
                const snapLon = lonA + (lonB - lonA) * t;
                const snapLat = latA + (latB - latA) * t;
                const segLen = road.cumDistM[i + 1]! - road.cumDistM[i]!;
                best = {
                  lat: snapLat,
                  lon: snapLon,
                  bearingDeg: reversed ? revBearing : fwdBearing,
                  snapped: true,
                  distM: Math.round(distM * 10) / 10,
                  roadName: road.nameTc || road.nameEn || undefined,
                  speedKmh: road.speedKmh,
                  road,
                  distAlongM: road.cumDistM[i]! + segLen * t,
                  reversed,
                };
              }
            }
          }
        }
      }

      return best ?? { lat, lon, bearingDeg: normBearing, snapped: false, distM: Infinity };
    },
  };
}

/** Sample a point + exact road tangent at `distM` along a RoadPolyline. */
export function sampleRoadAtDistance(
  road: RoadPolyline,
  distM: number,
  reversed = false,
): { lat: number; lon: number; bearingDeg: number; clampedDistM: number } {
  const clamped = Math.max(0, Math.min(road.totalLenM, distM));
  const cum = road.cumDistM;
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1]! < clamped) i++;
  const segStart = cum[i]!;
  const segLen = Math.max(1e-6, cum[i + 1]! - segStart);
  const t = Math.max(0, Math.min(1, (clamped - segStart) / segLen));
  const [lonA, latA] = road.coords[i]!;
  const [lonB, latB] = road.coords[i + 1]!;
  const fwd = segBearingDeg(lonA, latA, lonB, latB);
  return {
    lat: latA + (latB - latA) * t,
    lon: lonA + (lonB - lonA) * t,
    bearingDeg: reversed ? (fwd + 180) % 360 : fwd,
    clampedDistM: clamped,
  };
}

/** Advance a road-snapped vehicle smoothly along its TD road polyline for `dtSec` seconds. */
export function advanceAlongRoad(
  snap: RoadSnapResult,
  dtSec: number,
  fallbackSpeedKmh = 26,
): RoadSnapResult {
  if (!snap.snapped || !snap.road || snap.distAlongM === undefined) return snap;
  const speedKmh = Math.max(6, Math.min(75, snap.speedKmh ?? fallbackSpeedKmh));
  const deltaM = (speedKmh / 3.6) * dtSec * (snap.reversed ? -1 : 1);
  let nextDist = snap.distAlongM + deltaM;
  // Smoothly wrap within long segments or clamp gently at road end until next ETA refresh
  if (nextDist < 0) nextDist = 0;
  if (nextDist > snap.road.totalLenM) nextDist = snap.road.totalLenM;
  const pt = sampleRoadAtDistance(snap.road, nextDist, snap.reversed);
  return {
    ...snap,
    lat: pt.lat,
    lon: pt.lon,
    bearingDeg: pt.bearingDeg,
    distAlongM: pt.clampedDistM,
  };
}

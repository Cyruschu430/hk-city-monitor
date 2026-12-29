// mtrTrack.ts — Curved MTR railway track projection & interpolation.
//
// Replaces straight station-to-station chords with real curved track geometry
// from `data/mtr_lines.json` (OSM ODbL route alignments for all 10 heavy-rail
// lines + LMC/LHP spurs). Given a line code, two station coordinates, and
// progress `t ∈ [0, 1]`, samples the exact point & tangent heading along the
// railway curve. Pure TypeScript (zero DOM imports) for offline Node unit tests.

export interface MtrTrackPolyline {
  line: string;
  branch?: string;
  color: string;
  coords: [number, number][]; // [lon, lat]
  cumDistM: number[];
  totalLenM: number;
}

export interface MtrTrackIndex {
  readonly lineCount: number;
  readonly polylines: readonly MtrTrackPolyline[];
  sampleBetween(
    line: string,
    fromLat: number,
    fromLon: number,
    toLat: number,
    toLon: number,
    t: number,
  ): { lat: number; lon: number; bearingDeg: number; onTrack: boolean };
}

const M_PER_LAT = 110_950;
const M_PER_LON_HK = 111_320 * Math.cos((22.3193 * Math.PI) / 180);

function segBearingDeg(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * M_PER_LON_HK;
  const dy = (lat2 - lat1) * M_PER_LAT;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

function projectOntoPolyline(
  poly: MtrTrackPolyline,
  lon: number,
  lat: number,
): { distAlongM: number; distM: number } {
  let bestDistM = Infinity;
  let bestAlongM = 0;
  const pts = poly.coords;
  for (let i = 0; i < pts.length - 1; i++) {
    const [lonA, latA] = pts[i]!;
    const [lonB, latB] = pts[i + 1]!;
    const ax = (lonA - lon) * M_PER_LON_HK;
    const ay = (latA - lat) * M_PER_LAT;
    const bx = (lonB - lon) * M_PER_LON_HK;
    const by = (latB - lat) * M_PER_LAT;
    const vx = bx - ax;
    const vy = by - ay;
    const l2 = vx * vx + vy * vy;
    const t = l2 > 1e-6 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / l2)) : 0;
    const d = Math.hypot(ax + vx * t, ay + vy * t);
    if (d < bestDistM) {
      bestDistM = d;
      const segLen = poly.cumDistM[i + 1]! - poly.cumDistM[i]!;
      bestAlongM = poly.cumDistM[i]! + segLen * t;
    }
  }
  return { distAlongM: bestAlongM, distM: bestDistM };
}

function samplePolylineAt(
  poly: MtrTrackPolyline,
  distM: number,
  reversed: boolean,
): { lat: number; lon: number; bearingDeg: number } {
  const clamped = Math.max(0, Math.min(poly.totalLenM, distM));
  const cum = poly.cumDistM;
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1]! < clamped) i++;
  const segStart = cum[i]!;
  const segLen = Math.max(1e-6, cum[i + 1]! - segStart);
  const t = Math.max(0, Math.min(1, (clamped - segStart) / segLen));
  const [lonA, latA] = poly.coords[i]!;
  const [lonB, latB] = poly.coords[i + 1]!;
  const fwd = segBearingDeg(lonA, latA, lonB, latB);
  return {
    lat: latA + (latB - latA) * t,
    lon: lonA + (lonB - lonA) * t,
    bearingDeg: reversed ? (fwd + 180) % 360 : fwd,
  };
}

/** Build an index of curved MTR polylines from `data/mtr_lines.json`. */
export function createMtrTrackIndex(fc: GeoJSON.FeatureCollection | null): MtrTrackIndex {
  const byLine = new Map<string, MtrTrackPolyline[]>();
  const all: MtrTrackPolyline[] = [];

  if (fc) {
    for (const f of fc.features) {
      if (f.geometry?.type !== "LineString") continue;
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const line = String(p["line"] ?? "");
      if (!line) continue;
      const raw = f.geometry.coordinates as number[][];
      const coords: [number, number][] = [];
      for (const pt of raw) {
        if (pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          coords.push([pt[0]!, pt[1]!]);
        }
      }
      if (coords.length < 2) continue;
      const cumDistM: number[] = [0];
      for (let i = 1; i < coords.length; i++) {
        const dx = (coords[i]![0] - coords[i - 1]![0]) * M_PER_LON_HK;
        const dy = (coords[i]![1] - coords[i - 1]![1]) * M_PER_LAT;
        cumDistM.push(cumDistM[i - 1]! + Math.hypot(dx, dy));
      }
      const totalLenM = cumDistM[cumDistM.length - 1]!;
      if (totalLenM < 50) continue;

      const poly: MtrTrackPolyline = {
        line,
        branch: typeof p["branch"] === "string" ? p["branch"] : undefined,
        color: String(p["color"] ?? "#38bdf8"),
        coords,
        cumDistM,
        totalLenM,
      };
      all.push(poly);
      const list = byLine.get(line) ?? [];
      list.push(poly);
      byLine.set(line, list);
    }
  }

  return {
    lineCount: byLine.size,
    polylines: all,
    sampleBetween(line, fromLat, fromLon, toLat, toLon, tRaw) {
      const t = Math.max(0, Math.min(1, tRaw));
      const fallback = () => ({
        lat: fromLat + (toLat - fromLat) * t,
        lon: fromLon + (toLon - fromLon) * t,
        bearingDeg: segBearingDeg(fromLon, fromLat, toLon, toLat),
        onTrack: false,
      });

      const candidates = byLine.get(line);
      if (!candidates || candidates.length === 0) return fallback();

      // Pick the track polyline (main or spur) where BOTH endpoints lie closest to the track.
      let bestPoly: MtrTrackPolyline | null = null;
      let bestFrom = { distAlongM: 0, distM: Infinity };
      let bestTo = { distAlongM: 0, distM: Infinity };
      let bestScore = Infinity;

      for (const poly of candidates) {
        const pf = projectOntoPolyline(poly, fromLon, fromLat);
        const pt = projectOntoPolyline(poly, toLon, toLat);
        const score = Math.max(pf.distM, pt.distM);
        if (score < bestScore) {
          bestScore = score;
          bestPoly = poly;
          bestFrom = pf;
          bestTo = pt;
        }
      }

      // If either station is >450m from the polyline or endpoints collapse, fall back safely
      if (!bestPoly || bestScore > 450 || Math.abs(bestTo.distAlongM - bestFrom.distAlongM) < 10) {
        return fallback();
      }

      const reversed = bestTo.distAlongM < bestFrom.distAlongM;
      const targetDist = bestFrom.distAlongM + (bestTo.distAlongM - bestFrom.distAlongM) * t;
      const pt = samplePolylineAt(bestPoly, targetDist, reversed);
      return { ...pt, onTrack: true };
    },
  };
}

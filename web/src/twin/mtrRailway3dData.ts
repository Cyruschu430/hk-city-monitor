// mtrRailway3dData.ts — Pure MTR 3D railway track builder & surface/tunnel classifier.
//
// Consumes the exact same 2.5D MTR track GeoJSON (`data/mtr_lines.json` via `mtrTrack.ts`)
// and station metadata (`data/mtr_stations.json`), partitioning every curved alignment into
// contiguous surface, elevated-viaduct, and underground-tunnel 3D polylines using
// `classifyMtrSection()` from `mtr_elevation.ts`. Pure TypeScript (zero DOM/Cesium imports).

import { classifyMtrSection, type MtrTrackGrade } from "../data/mtr_elevation.ts";
import { createMtrTrackIndex, type MtrTrackPolyline } from "../lib/mtrTrack.ts";
import type { MtrStationsData } from "../lib/parsers.ts";
import { mtrLineColor } from "./transitIcons.ts";

export interface PreparedMtrTrackSegment {
  id: string;
  line: string;
  branch?: string;
  colorHex: string;
  grade: MtrTrackGrade;
  underground: boolean;
  /** Offset in metres relative to DTM terrain elevation (+surface/+viaduct, -tunnel). */
  groundOffsetM: number;
  /** Minimum absolute height (m) for high over-water spans such as Tsing Ma Bridge. */
  minAbsHeightM: number;
  coords: [number, number][];
}

const M_PER_LAT = 110_950;
const M_PER_LON_HK = 111_320 * Math.cos((22.3193 * Math.PI) / 180);

function projectStationAlongPolyline(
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

function collectLineStationCodes(line: string, branch: string | undefined, stationsData: MtrStationsData | null): string[] {
  if (!stationsData?.lines) return [];
  const def = stationsData.lines[line];
  if (!def) return [];
  const set = new Set<string>();
  const addList = (arr?: string[]) => {
    if (!Array.isArray(arr)) return;
    for (const c of arr) set.add(c);
  };
  if (branch && Array.isArray(def.branches)) {
    // Include branch stops matching the spur (e.g. LMC or LHP)
    for (const b of def.branches) {
      if (b.stops.includes(branch)) addList(b.stops);
    }
  }
  if (set.size === 0) {
    addList(def.DT);
    addList(def.UT);
    if (Array.isArray(def.branches)) {
      for (const b of def.branches) addList(b.stops);
    }
  }
  return [...set];
}

/**
 * Partition `data/mtr_lines.json` into classified surface, elevated, and underground 3D track
 * polylines. Consecutive spans with identical `(grade, underground, groundOffsetM)` merge cleanly.
 */
export function buildPreparedMtrTrackSegments(
  linesFc: GeoJSON.FeatureCollection | null,
  stationsData: MtrStationsData | null,
): PreparedMtrTrackSegment[] {
  if (!linesFc) return [];
  const idx = createMtrTrackIndex(linesFc);
  const out: PreparedMtrTrackSegment[] = [];

  for (let pi = 0; pi < idx.polylines.length; pi++) {
    const poly = idx.polylines[pi]!;
    const colorHex = poly.color || mtrLineColor(poly.line);
    const codes = collectLineStationCodes(poly.line, poly.branch, stationsData);

    // Project stations belonging to this line/branch onto the curved polyline and sort by chainage
    const milestones: { code: string; distAlongM: number }[] = [];
    if (stationsData?.stations) {
      for (const code of codes) {
        const st = stationsData.stations[code];
        if (!st || typeof st.lat !== "number" || typeof st.lon !== "number" || !Number.isFinite(st.lat) || !Number.isFinite(st.lon)) {
          continue;
        }
        const proj = projectStationAlongPolyline(poly, st.lon, st.lat);
        if (proj.distM <= 550) {
          milestones.push({ code, distAlongM: proj.distAlongM });
        }
      }
      milestones.sort((a, b) => a.distAlongM - b.distAlongM);
    }

    let current: PreparedMtrTrackSegment | null = null;
    let segCounter = 0;

    for (let i = 0; i < poly.coords.length - 1; i++) {
      const a = poly.coords[i]!;
      const b = poly.coords[i + 1]!;
      const midDist = 0.5 * (poly.cumDistM[i]! + poly.cumDistM[i + 1]!);

      let fromSta: string | undefined;
      let toSta: string | undefined;
      if (milestones.length >= 2) {
        let mIdx = 0;
        while (mIdx < milestones.length - 1 && milestones[mIdx + 1]!.distAlongM < midDist) {
          mIdx++;
        }
        fromSta = milestones[mIdx]?.code;
        toSta = milestones[Math.min(milestones.length - 1, mIdx + 1)]?.code;
        if (fromSta === toSta && mIdx > 0) {
          fromSta = milestones[mIdx - 1]?.code;
        }
      } else if (milestones.length === 1) {
        fromSta = milestones[0]!.code;
        toSta = milestones[0]!.code;
      }

      const info = classifyMtrSection(poly.line, fromSta, toSta);
      // Surface & elevated lines sit visibly above DTM & street surface; tunnels sit subsurface
      const groundOffsetM = info.underground ? -12 : info.grade === "elevated" ? Math.max(12, info.altM) : 5.5;
      const minAbsHeightM = info.underground ? -18 : info.altM >= 35 ? info.altM : 4.5;

      const sameBucket =
        current !== null &&
        current.underground === info.underground &&
        current.grade === info.grade &&
        current.groundOffsetM === groundOffsetM &&
        current.minAbsHeightM === minAbsHeightM;

      if (sameBucket && current) {
        current.coords.push([b[0], b[1]]);
      } else {
        if (current && current.coords.length >= 2) out.push(current);
        current = {
          id: `${poly.line}${poly.branch ? `-${poly.branch}` : ""}-${pi}-${segCounter++}`,
          line: poly.line,
          branch: poly.branch,
          colorHex,
          grade: info.grade,
          underground: info.underground,
          groundOffsetM,
          minAbsHeightM,
          coords: [
            [a[0], a[1]],
            [b[0], b[1]],
          ],
        };
      }
    }

    if (current && current.coords.length >= 2) out.push(current);
  }

  return out;
}

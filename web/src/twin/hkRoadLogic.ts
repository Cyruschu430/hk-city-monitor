// hkRoadLogic.ts — Pure TypeScript road geometry sampling, flyover/bridge height classification,
// street-light placement (<=4000 cap), and 3D traffic flow culling/chunking helpers.
// Zero DOM / Cesium runtime dependencies so Node unit tests verify every invariant directly.

const M_PER_LON_HK = 102_900;
const M_PER_LAT = 110_540;

const MAJOR_BRIDGE_RE =
  /青馬大橋|昂船洲大橋|汀九橋|汲水門大橋|青衣北橋|青衣南橋|青荃橋|港珠澳大橋|跨灣|TSING MA|STONECUTTERS|TING KAU|KAP SHUI MUN|LANTAU LINK|CROSS BAY/i;

const ELEVATED_ROAD_RE =
  /天橋|高架|大橋|橋|走廊|繞道|幹線|公路|快速公路|幹道|FLYOVER|VIADUCT|BRIDGE|ELEVATED|CORRIDOR|BYPASS|HIGHWAY|EXPRESSWAY|TRUNK/i;

const TUNNEL_RE = /隧道|TUNNEL/i;

/** Returns true when a TD road name identifies a tunnel segment (Chinese or English). */
export function isTunnelRoadName(tcName = "", enName = ""): boolean {
  const combined = `${tcName} ${enName}`.trim();
  return combined.length > 0 && TUNNEL_RE.test(combined);
}

/** Count how many features in a TD GeoJSON feed are tunnel segments (skipped in 3D streaming layer). */
export function countTunnelTrafficFeatures(fc: GeoJSON.FeatureCollection): number {
  let count = 0;
  for (let i = 0; i < fc.features.length; i++) {
    const p = (fc.features[i]?.properties ?? {}) as Record<string, unknown>;
    if (isTunnelRoadName(String(p["tc"] ?? ""), String(p["en"] ?? ""))) {
      count++;
    }
  }
  return count;
}

export type RoadElevationClass = "ground" | "elevated" | "major_bridge" | "tunnel";

export interface RoadOffsetSpec {
  kind: RoadElevationClass;
  /** Offset in metres above exaggerated DTM ground surface. */
  groundOffsetM: number;
  /** Minimum absolute floor in metres above sea level (keeps cross-harbour bridges/links clear of water). */
  minAbsHeightM: number;
}

/**
 * Classify a TD road segment's vertical offset above the DTM surface so flyovers, viaducts,
 * elevated expressway corridors, and cross-harbour bridges sit cleanly above road decks
 * without ever calling `clampToGround`.
 */
export function classifyRoadHeightOffset(
  tcName = "",
  enName = "",
  routeNo = "",
): RoadOffsetSpec {
  const combined = `${tcName} ${enName}`.trim();
  if (MAJOR_BRIDGE_RE.test(combined)) {
    return { kind: "major_bridge", groundOffsetM: 14.0, minAbsHeightM: 54.0 };
  }
  if (TUNNEL_RE.test(combined)) {
    return { kind: "tunnel", groundOffsetM: 3.6, minAbsHeightM: 5.5 };
  }
  if (ELEVATED_ROAD_RE.test(combined)) {
    return { kind: "elevated", groundOffsetM: 11.0, minAbsHeightM: 12.5 };
  }
  // Strategic numbered HK expressway routes (Routes 1..10) carry frequent grade-separated sections
  if (routeNo.trim().length > 0) {
    return { kind: "elevated", groundOffsetM: 7.5, minAbsHeightM: 9.0 };
  }
  return { kind: "ground", groundOffsetM: 4.0, minAbsHeightM: 5.2 };
}

export interface SampledStreetLight {
  lon: number;
  lat: number;
  isMajor: boolean;
  isElevated: boolean;
  groundOffsetM: number;
  minAbsHeightM: number;
  warmVariant: number; // 0..1 deterministic tint variation
}

function approxDistM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  return Math.hypot((lon2 - lon1) * M_PER_LON_HK, (lat2 - lat1) * M_PER_LAT);
}

/**
 * Sample cached night street-light positions along TD road geometry every ~`spacingM` metres,
 * prioritizing urban harbour / Kowloon / HK Island corridors and major routes, strictly capped
 * at `maxPoints` (default 4,000) so `PointPrimitiveCollection` renders in a single draw call.
 */
export function sampleStreetLightPoints(
  fc: GeoJSON.FeatureCollection,
  spacingM = 40,
  maxPoints = 4000,
): SampledStreetLight[] {
  const stepM = Math.max(15, spacingM);
  const cap = Math.max(1, Math.floor(maxPoints));

  interface ScoredLine {
    coords: number[][];
    lenM: number;
    score: number;
    isMajor: boolean;
    spec: RoadOffsetSpec;
    seed: number;
  }

  const lines: ScoredLine[] = [];
  const harbourLon = 114.1675;
  const harbourLat = 22.2905;

  for (let i = 0; i < fc.features.length; i++) {
    const f = fc.features[i]!;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = String(p["tc"] ?? "");
    const en = String(p["en"] ?? "");
    const rt = String(p["rt"] ?? "");
    const spec = classifyRoadHeightOffset(tc, en, rt);
    // Skip underwater harbour tunnel lines for street lights
    if (spec.kind === "tunnel") continue;

    const rawLines =
      f.geometry?.type === "LineString"
        ? [f.geometry.coordinates as number[][]]
        : f.geometry?.type === "MultiLineString"
          ? (f.geometry.coordinates as number[][][])
          : [];

    for (const coords of rawLines) {
      if (!coords || coords.length < 2) continue;
      let lenM = 0;
      let sumLon = 0;
      let sumLat = 0;
      for (let k = 0; k < coords.length; k++) {
        sumLon += coords[k]![0]!;
        sumLat += coords[k]![1]!;
        if (k > 0) {
          lenM += approxDistM(coords[k - 1]![0]!, coords[k - 1]![1]!, coords[k]![0]!, coords[k]![1]!);
        }
      }
      if (lenM < 25) continue;
      const midLon = sumLon / coords.length;
      const midLat = sumLat / coords.length;
      const distToHarbourKm = approxDistM(midLon, midLat, harbourLon, harbourLat) / 1000;
      const isMajor = rt.length > 0 || spec.kind === "elevated" || spec.kind === "major_bridge";
      // Favor Victoria Harbour urban core & numbered arteries so dense city skylines glow richly
      const urbanBonus = Math.max(0, 12 - distToHarbourKm) * 90;
      const score = (isMajor ? 750 : 0) + urbanBonus + Math.min(lenM, 900);
      lines.push({ coords, lenM, score, isMajor, spec, seed: i });
    }
  }

  lines.sort((a, b) => b.score - a.score);

  // Deduplicate nearby overlapping carriageway lamps using a ~28 m spatial hash grid
  const occupied = new Set<string>();
  const out: SampledStreetLight[] = [];

  for (const line of lines) {
    if (out.length >= cap) break;
    const { coords, isMajor, spec, seed } = line;
    let carryM = stepM * 0.5;
    let lampIdx = 0;

    for (let k = 1; k < coords.length && out.length < cap; k++) {
      const lon1 = coords[k - 1]![0]!;
      const lat1 = coords[k - 1]![1]!;
      const lon2 = coords[k]![0]!;
      const lat2 = coords[k]![1]!;
      const segM = approxDistM(lon1, lat1, lon2, lat2);
      if (segM < 1e-3) continue;

      let d = carryM;
      while (d <= segM && out.length < cap) {
        const t = d / segM;
        const lon = lon1 + (lon2 - lon1) * t;
        const lat = lat1 + (lat2 - lat1) * t;
        const cellKey = `${Math.round(lon * 3600)}:${Math.round(lat * 3900)}`;
        if (!occupied.has(cellKey)) {
          occupied.add(cellKey);
          const hash = Math.abs(Math.sin((seed * 12.9898 + lampIdx * 78.233) * 43758.5453)) % 1;
          out.push({
            lon,
            lat,
            isMajor,
            isElevated: spec.kind === "elevated" || spec.kind === "major_bridge",
            groundOffsetM: spec.groundOffsetM + 4.8, // lamp post height clearing curbs & F2 street mesh
            minAbsHeightM: spec.minAbsHeightM + 4.8,
            warmVariant: hash,
          });
        }
        lampIdx++;
        d += stepM;
      }
      carryM = d - segM;
    }
  }

  return out;
}

export type TrafficSpeedBandId = "slow" | "busy" | "smooth";

export interface PreparedTrafficSegment {
  id: string;
  band: TrafficSpeedBandId;
  speedKmh: number;
  isRoute: boolean;
  offset: RoadOffsetSpec;
  coords: [number, number][];
  midLon: number;
  midLat: number;
  lenM: number;
}

/**
 * Extract all valid live-speed road polylines from the shared 2.5D/3D TD GeoJSON feed,
 * preserving exact segment vertex order so streaming dashes flow in the segment's direction.
 */
export function prepareTrafficSegments(fc: GeoJSON.FeatureCollection): PreparedTrafficSegment[] {
  const out: PreparedTrafficSegment[] = [];
  for (let i = 0; i < fc.features.length; i++) {
    const f = fc.features[i]!;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const rawBand = String(p["band"] ?? "smooth");
    const band: TrafficSpeedBandId = rawBand === "slow" ? "slow" : rawBand === "busy" ? "busy" : "smooth";
    const speedKmh = Number.isFinite(Number(p["speed"])) ? Number(p["speed"]) : band === "slow" ? 12 : band === "busy" ? 32 : 60;
    const tc = String(p["tc"] ?? "");
    const en = String(p["en"] ?? "");
    // Skip tunnel segments in 3D streaming traffic so mountain/harbour tunnels are never drawn
    // across terrain or water (2.5D MapLibre still renders them from the raw GeoJSON).
    if (isTunnelRoadName(tc, en)) continue;
    const rt = String(p["rt"] ?? "");
    const id = String(p["id"] ?? i);
    const offset = classifyRoadHeightOffset(tc, en, rt);
    if (offset.kind === "tunnel") continue;

    const rawLines =
      f.geometry?.type === "LineString"
        ? [f.geometry.coordinates as number[][]]
        : f.geometry?.type === "MultiLineString"
          ? (f.geometry.coordinates as number[][][])
          : [];

    for (let li = 0; li < rawLines.length; li++) {
      const raw = rawLines[li]!;
      if (!raw || raw.length < 2) continue;
      const coords: [number, number][] = [];
      let prevLon = Number.NaN;
      let prevLat = Number.NaN;
      for (const pt of raw) {
        const lon = pt[0];
        const lat = pt[1];
        if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) {
          continue;
        }
        if (Math.abs(lon - prevLon) < 1e-6 && Math.abs(lat - prevLat) < 1e-6) continue;
        coords.push([lon, lat]);
        prevLon = lon;
        prevLat = lat;
      }
      if (coords.length < 2) continue;

      let lenM = 0;
      let sumLon = 0;
      let sumLat = 0;
      for (let k = 0; k < coords.length; k++) {
        sumLon += coords[k]![0];
        sumLat += coords[k]![1];
        if (k > 0) {
          lenM += approxDistM(coords[k - 1]![0], coords[k - 1]![1], coords[k]![0], coords[k]![1]);
        }
      }
      if (lenM < 12) continue;

      out.push({
        id: li === 0 ? id : `${id}:${li}`,
        band,
        speedKmh,
        isRoute: rt.length > 0,
        offset,
        coords,
        midLon: sumLon / coords.length,
        midLat: sumLat / coords.length,
        lenM,
      });
    }
  }
  return out;
}

/**
 * Cull ~4,439 territory-wide TD road segments down to the highest-priority visible set around
 * the active camera focus point, guaranteeing <= `maxSegments` for >= 45 FPS GPU rendering.
 */
export function cullTrafficSegments(
  segments: readonly PreparedTrafficSegment[],
  focusLon: number,
  focusLat: number,
  cameraAltM: number,
  maxSegmentsOverride?: number,
): PreparedTrafficSegment[] {
  if (segments.length === 0) return [];

  const alt = Math.max(80, Number.isFinite(cameraAltM) ? cameraAltM : 2200);
  // Generous dynamic radius around camera focus so edges of tilted views stay populated
  const radiusM = Math.max(2600, Math.min(20_000, alt * 2.8 + 2400));
  const defaultCap = alt > 7500 ? 680 : alt > 3000 ? 850 : 950;
  const maxSegments = Math.max(1, maxSegmentsOverride ?? defaultCap);

  const scored: { seg: PreparedTrafficSegment; score: number }[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const distM = approxDistM(seg.midLon, seg.midLat, focusLon, focusLat);
    // Allow long expressway segments whose center is slightly beyond radius if they reach inside
    if (distM - seg.lenM * 0.5 > radiusM) continue;

    // When high up, skip tiny <45m local stubs so arteries stay crisp
    if (alt > 4500 && !seg.isRoute && seg.band !== "slow" && seg.lenM < 45) continue;

    const proximity = Math.max(0, 1 - distM / radiusM);
    const bandPriority = seg.band === "slow" ? 420 : seg.band === "busy" ? 180 : 0;
    const routePriority = seg.isRoute ? 320 : 0;
    const lengthBonus = Math.min(260, seg.lenM * 0.45);
    const score = proximity * 1000 + bandPriority + routePriority + lengthBonus;
    scored.push({ seg, score });
  }

  if (scored.length <= maxSegments) {
    return scored.map((x) => x.seg);
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxSegments).map((x) => x.seg);
}

/**
 * Split long polylines into roughly uniform ~`targetChunkM` metre sub-polylines (keeping
 * original vertex direction) so GPU `st.s` streaming dashes maintain consistent visual length
 * across both 60 m city blocks and 2 km expressways.
 */
export function chunkPolylineForStreaming(
  coords: readonly [number, number][],
  targetChunkM = 180,
): [number, number][][] {
  if (coords.length < 2) return [];
  const limit = Math.max(40, targetChunkM);
  const chunks: [number, number][][] = [];
  let current: [number, number][] = [coords[0]!];
  let accumM = 0;

  for (let i = 1; i < coords.length; i++) {
    let p0 = coords[i - 1]!;
    const p1 = coords[i]!;
    let remM = approxDistM(p0[0], p0[1], p1[0], p1[1]);
    if (remM < 1e-3) continue;

    while (accumM + remM > limit * 1.35) {
      const needM = Math.max(1, limit - accumM);
      const t = Math.min(1, needM / remM);
      const mid: [number, number] = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
      current.push(mid);
      chunks.push(current);
      current = [mid];
      p0 = mid;
      remM -= needM;
      accumM = 0;
      if (remM < 1) break;
    }

    if (remM >= 0.5) {
      current.push(p1);
      accumM += remM;
    }
  }

  if (current.length >= 2) {
    chunks.push(current);
  }
  return chunks;
}

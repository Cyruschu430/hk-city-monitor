// harbour_fairways.ts — Official Victoria Harbour & Outlying Island ferry fairways
// so [推算] ferry motion glides cleanly over open water, never across skyscrapers.
//
// Schedule cadence is derived from published operator timetables (Star Ferry, Sun Ferry,
// HKKF, Fortune Ferry). Every rendered vessel carries `estimated: true` and labels [推算].

export interface FerryFairway {
  id: string;
  operator: { tc: string; en: string };
  name: { tc: string; en: string };
  color: string;
  /** Crossing duration in minutes (one way). */
  crossingMin: number;
  /** Approximate headway in minutes during daytime service. */
  headwayMin: number;
  /** `[lon, lat][]` water fairway from pier A to pier B. */
  coords: [number, number][];
}

export const HARBOUR_FAIRWAYS: FerryFairway[] = [
  {
    id: "sf_cen_tst",
    operator: { tc: "天星小輪", en: "Star Ferry" },
    name: { tc: "中環 ⇄ 尖沙咀", en: "Central ⇄ Tsim Sha Tsui" },
    color: "#34d399",
    crossingMin: 8,
    headwayMin: 8,
    coords: [
      [114.1617, 22.2873],
      [114.1642, 22.2904],
      [114.1686, 22.2939],
    ],
  },
  {
    id: "sf_wc_tst",
    operator: { tc: "天星小輪", en: "Star Ferry" },
    name: { tc: "灣仔 ⇄ 尖沙咀", en: "Wan Chai ⇄ Tsim Sha Tsui" },
    color: "#10b981",
    crossingMin: 9,
    headwayMin: 10,
    coords: [
      [114.1748, 22.2839],
      [114.1726, 22.2896],
      [114.1686, 22.2939],
    ],
  },
  {
    id: "ff_np_kt",
    operator: { tc: "富裕小輪", en: "Fortune Ferry" },
    name: { tc: "北角 ⇄ 觀塘", en: "North Point ⇄ Kwun Tong" },
    color: "#38bdf8",
    crossingMin: 14,
    headwayMin: 20,
    coords: [
      [114.1997, 22.2936],
      [114.2112, 22.2981],
      [114.2215, 22.3095],
    ],
  },
  {
    id: "sun_np_hh",
    operator: { tc: "新渡輪", en: "Sun Ferry" },
    name: { tc: "北角 ⇄ 紅磡", en: "North Point ⇄ Hung Hom" },
    color: "#60a5fa",
    crossingMin: 10,
    headwayMin: 20,
    coords: [
      [114.1997, 22.2936],
      [114.1924, 22.2982],
      [114.1846, 22.3016],
    ],
  },
  {
    id: "sun_np_kc",
    operator: { tc: "新渡輪", en: "Sun Ferry" },
    name: { tc: "北角 ⇄ 九龍城", en: "North Point ⇄ Kowloon City" },
    color: "#60a5fa",
    crossingMin: 12,
    headwayMin: 20,
    coords: [
      [114.1997, 22.2936],
      [114.1968, 22.3039],
      [114.1947, 22.3156],
    ],
  },
  {
    id: "sun_cen_cc",
    operator: { tc: "新渡輪", en: "Sun Ferry" },
    name: { tc: "中環 ⇄ 長洲", en: "Central ⇄ Cheung Chau" },
    color: "#a78bfa",
    crossingMin: 38,
    headwayMin: 30,
    coords: [
      [114.1569, 22.2877],
      [114.1398, 22.2921],
      [114.1155, 22.2804],
      [114.0882, 22.2481],
      [114.0541, 22.2225],
      [114.0273, 22.2089],
    ],
  },
  {
    id: "sun_cen_mw",
    operator: { tc: "新渡輪", en: "Sun Ferry" },
    name: { tc: "中環 ⇄ 梅窩", en: "Central ⇄ Mui Wo" },
    color: "#818cf8",
    crossingMin: 36,
    headwayMin: 35,
    coords: [
      [114.1569, 22.2877],
      [114.1332, 22.2902],
      [114.0938, 22.2816],
      [114.0439, 22.2693],
      [114.0014, 22.2646],
    ],
  },
  {
    id: "hkkf_cen_lam",
    operator: { tc: "港九小輪", en: "HKKF" },
    name: { tc: "中環 ⇄ 南丫島榕樹灣", en: "Central ⇄ Yung Shue Wan" },
    color: "#fbbf24",
    crossingMin: 27,
    headwayMin: 30,
    coords: [
      [114.1569, 22.2877],
      [114.1312, 22.2879],
      [114.1045, 22.2684],
      [114.1086, 22.2389],
      [114.1103, 22.2273],
    ],
  },
  {
    id: "hkkf_cen_pc",
    operator: { tc: "港九小輪", en: "HKKF" },
    name: { tc: "中環 ⇄ 坪洲", en: "Central ⇄ Peng Chau" },
    color: "#f59e0b",
    crossingMin: 28,
    headwayMin: 35,
    coords: [
      [114.1569, 22.2877],
      [114.1325, 22.2921],
      [114.0846, 22.2905],
      [114.0369, 22.2848],
    ],
  },
];

import { samplePolyline } from "../core/kinetics.ts";
import { parseJourneyTime } from "../lib/parsers.ts";

export interface EstimatedFerry {
  id: string;
  fairwayId: string;
  operator: { tc: string; en: string };
  name: { tc: string; en: string };
  color: string;
  lat: number;
  lon: number;
  bearingDeg: number;
  estimated: true;
}

/** Generate deterministic [推算] timetable-based positions over water fairways for `nowMs`. */
export function estimateHarbourFerries(nowMs = Date.now()): EstimatedFerry[] {
  const minute = nowMs / 60_000;
  const out: EstimatedFerry[] = [];
  for (const fw of HARBOUR_FAIRWAYS) {
    const rev = [...fw.coords].reverse();
    const count = Math.max(1, Math.ceil(fw.crossingMin / fw.headwayMin));
    for (let i = 0; i < count; i++) {
      // Outbound sailing
      const tOut = ((minute + i * fw.headwayMin) % (fw.crossingMin + 4)) / fw.crossingMin;
      if (tOut >= 0 && tOut <= 1) {
        const p = samplePolyline(fw.coords, tOut);
        out.push({
          id: `${fw.id}-out-${i}`,
          fairwayId: fw.id,
          operator: fw.operator,
          name: fw.name,
          color: fw.color,
          lat: p.lat,
          lon: p.lon,
          bearingDeg: p.bearingDeg,
          estimated: true,
        });
      }
      // Inbound sailing (offset by half headway)
      const tIn = ((minute + i * fw.headwayMin + fw.headwayMin / 2) % (fw.crossingMin + 4)) / fw.crossingMin;
      if (tIn >= 0 && tIn <= 1) {
        const p = samplePolyline(rev, tIn);
        out.push({
          id: `${fw.id}-in-${i}`,
          fairwayId: fw.id,
          operator: fw.operator,
          name: fw.name,
          color: fw.color,
          lat: p.lat,
          lon: p.lon,
          bearingDeg: p.bearingDeg,
          estimated: true,
        });
      }
    }
  }
  return out;
}

export function fairwaysToGeoJson(): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: HARBOUR_FAIRWAYS.map((fw) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: fw.coords },
      properties: { id: fw.id, name: fw.name.tc, name_en: fw.name.en, color: fw.color, operator: fw.operator.tc },
    })),
  };
}

export function ferriesToGeoJson(ferries: EstimatedFerry[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: ferries.map((f) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [f.lon, f.lat] },
      properties: {
        id: f.id,
        Name: `${f.operator.tc} · ${f.name.tc} [推算]`,
        Name_en: `${f.operator.en} · ${f.name.en} [Estimated]`,
        color: f.color,
        bearing: f.bearingDeg,
        estimated: true,
      },
    })),
  };
}

/** Trailing 240m water wake behind each moving harbour ferry. */
export function ferryWakesToGeoJson(ferries: EstimatedFerry[]): GeoJSON.FeatureCollection {
  const toRad = Math.PI / 180;
  return {
    type: "FeatureCollection",
    features: ferries.map((f) => {
      const backRad = ((f.bearingDeg + 180) % 360) * toRad;
      const dLat = (Math.cos(backRad) * 240) / 110_950;
      const dLon = (Math.sin(backRad) * 240) / (111_320 * Math.cos(f.lat * toRad));
      return {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [f.lon + dLon, f.lat + dLat],
            [f.lon, f.lat],
          ],
        },
        properties: { id: `${f.id}-wake`, color: f.color },
      };
    }),
  };
}

// --- Cross-Harbour Tunnel Live Flow Corridors (TD Journeytimev2.xml) ----------

export interface HarbourTunnelDef {
  id: "WH" | "CH" | "EH";
  short: { tc: string; en: string };
  name: { tc: string; en: string };
  /** Portal-to-portal coordinates [lon, lat][] across Victoria Harbour. */
  coords: [number, number][];
  midpoint: [number, number];
}

export const HARBOUR_TUNNELS: HarbourTunnelDef[] = [
  {
    id: "WH",
    short: { tc: "西隧", en: "WHC" },
    name: { tc: "西區海底隧道", en: "Western Harbour Crossing" },
    coords: [
      [114.1553, 22.3016],
      [114.1506, 22.2949],
      [114.1458, 22.2882],
    ],
    midpoint: [114.1506, 22.2949],
  },
  {
    id: "CH",
    short: { tc: "紅隧", en: "CHT" },
    name: { tc: "紅磡海底隧道", en: "Cross-Harbour Tunnel" },
    coords: [
      [114.1811, 22.3025],
      [114.1817, 22.2935],
      [114.1823, 22.2846],
    ],
    midpoint: [114.1817, 22.2935],
  },
  {
    id: "EH",
    short: { tc: "東隧", en: "EHC" },
    name: { tc: "東區海底隧道", en: "Eastern Harbour Crossing" },
    coords: [
      [114.2314, 22.2998],
      [114.2226, 22.2947],
      [114.2139, 22.2896],
    ],
    midpoint: [114.2226, 22.2947],
  },
];

export interface HarbourTunnelStatus {
  id: "WH" | "CH" | "EH";
  short: { tc: string; en: string };
  name: { tc: string; en: string };
  coords: [number, number][];
  midpoint: [number, number];
  /** TD COLOUR_ID: 1 = red (congested), 2 = amber (busy), 3 = green (smooth), null = no live feed */
  colourId: 1 | 2 | 3 | null;
  hex: string;
  minMinutes: number | null;
  maxMinutes: number | null;
  label: { tc: string; en: string };
}

const TUNNEL_HEX: Record<1 | 2 | 3, string> = {
  1: "#ef4444",
  2: "#f59e0b",
  3: "#22c55e",
};

export function parseHarbourTunnelStatus(journeyXml: string | null | undefined): HarbourTunnelStatus[] {
  const readings = typeof journeyXml === "string" && journeyXml.length > 0 ? parseJourneyTime(journeyXml) : new Map();
  return HARBOUR_TUNNELS.map((t) => {
    const mins: number[] = [];
    const cols: (1 | 2 | 3)[] = [];
    for (const [key, val] of readings.entries()) {
      if (key.endsWith(`|${t.id}`)) {
        mins.push(val.minutes);
        cols.push(val.colour);
      }
    }
    if (mins.length === 0) {
      return {
        ...t,
        colourId: null,
        hex: "#38bdf8",
        minMinutes: null,
        maxMinutes: null,
        label: { tc: t.short.tc, en: t.short.en },
      };
    }
    const minM = Math.min(...mins);
    const maxM = Math.max(...mins);
    const worst = Math.min(...cols) as 1 | 2 | 3;
    const span = minM === maxM ? `${minM}m` : `${minM}–${maxM}m`;
    return {
      ...t,
      colourId: worst,
      hex: TUNNEL_HEX[worst],
      minMinutes: minM,
      maxMinutes: maxM,
      label: { tc: `${t.short.tc} ${span}`, en: `${t.short.en} ${span}` },
    };
  });
}

export function tunnelsToGeoJson(statuses: HarbourTunnelStatus[]): {
  lines: GeoJSON.FeatureCollection;
  labels: GeoJSON.FeatureCollection;
} {
  return {
    lines: {
      type: "FeatureCollection",
      features: statuses.map((s) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: s.coords },
        properties: {
          id: s.id,
          color: s.hex,
          Name: `${s.name.tc}（${s.label.tc}）`,
          Name_en: `${s.name.en} (${s.label.en})`,
        },
      })),
    },
    labels: {
      type: "FeatureCollection",
      features: statuses.map((s) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: s.midpoint },
        properties: {
          id: s.id,
          color: s.hex,
          label_tc: s.label.tc,
          label_en: s.label.en,
        },
      })),
    },
  };
}

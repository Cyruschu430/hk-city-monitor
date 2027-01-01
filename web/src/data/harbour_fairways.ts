// harbour_fairways.ts — Official Victoria Harbour & Outlying Island ferry fairways
// so [推算] ferry motion glides cleanly over open water, never across skyscrapers or piers.
//
// Schedule cadence is derived from published operator timetables (Star Ferry, Sun Ferry,
// HKKF, Fortune Ferry). Every rendered vessel carries `estimated: true` and labels [推算].
// All fairway vertices are calibrated strictly into open water and further guarded by a
// static coastline offshore clamp (`hk_coastline.ts`) with zero runtime network calls.

import { samplePolyline } from "../core/kinetics.ts";
import { clampPointOffshore } from "./hk_coastline.ts";

export interface FerryFairway {
  id: string;
  operator: { tc: string; en: string };
  name: { tc: string; en: string };
  color: string;
  /** Crossing duration in minutes (one way). */
  crossingMin: number;
  /** Approximate headway in minutes during daytime service. */
  headwayMin: number;
  /** `[lon, lat][]` open-water fairway from pier A berth to pier B berth. */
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
      [114.1619, 22.2884],
      [114.1645, 22.2906],
      [114.1684, 22.2929],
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
      [114.1753, 22.2857],
      [114.1726, 22.2896],
      [114.1689, 22.2928],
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
      [114.2002, 22.2958],
      [114.2128, 22.2974],
      [114.2188, 22.3022],
      [114.2194, 22.3062],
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
      [114.2002, 22.2958],
      [114.1924, 22.2984],
      [114.1854, 22.3007],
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
      [114.2002, 22.2958],
      [114.1972, 22.3042],
      [114.195, 22.3156],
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
      [114.1568, 22.2896],
      [114.1455, 22.2934],
      [114.1292, 22.2926],
      [114.1045, 22.2882],
      [114.0882, 22.2481],
      [114.0541, 22.2265],
      [114.022, 22.2255],
      [114.0175, 22.2135],
      [114.0212, 22.2092],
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
      [114.1568, 22.2896],
      [114.1455, 22.2934],
      [114.1292, 22.2926],
      [114.0938, 22.282],
      [114.0585, 22.2695],
      [114.0275, 22.263],
      [114.0165, 22.261],
      [114.0068, 22.2652],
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
      [114.1568, 22.2896],
      [114.1455, 22.2934],
      [114.1292, 22.2926],
      [114.1065, 22.2885],
      [114.1015, 22.2684],
      [114.1002, 22.2385],
      [114.1052, 22.2268],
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
      [114.1568, 22.2896],
      [114.1455, 22.2934],
      [114.1292, 22.2928],
      [114.0846, 22.2932],
      [114.046, 22.2942],
      [114.0315, 22.2905],
      [114.0338, 22.2854],
    ],
  },
];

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

/** Generate deterministic [推算] timetable-based positions over open-water fairways for `nowMs`. */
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
        const safe = clampPointOffshore(p.lon, p.lat, 30);
        out.push({
          id: `${fw.id}-out-${i}`,
          fairwayId: fw.id,
          operator: fw.operator,
          name: fw.name,
          color: fw.color,
          lat: safe.lat,
          lon: safe.lon,
          bearingDeg: p.bearingDeg,
          estimated: true,
        });
      }
      // Inbound sailing (offset by half headway)
      const tIn = ((minute + i * fw.headwayMin + fw.headwayMin / 2) % (fw.crossingMin + 4)) / fw.crossingMin;
      if (tIn >= 0 && tIn <= 1) {
        const p = samplePolyline(rev, tIn);
        const safe = clampPointOffshore(p.lon, p.lat, 30);
        out.push({
          id: `${fw.id}-in-${i}`,
          fairwayId: fw.id,
          operator: fw.operator,
          name: fw.name,
          color: fw.color,
          lat: safe.lat,
          lon: safe.lon,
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

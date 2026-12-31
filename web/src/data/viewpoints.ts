// viewpoints.ts — Curated iconic 3D camera viewpoints for Hong Kong (calibrated for MapLibre 2.5D & CesiumJS Open3D HK F2).
import type { CameraPose } from "../core/twinStore.ts";

export interface Viewpoint {
  id: string;
  label: { tc: string; en: string };
  /** Target look-at centre + pitch (0=nadir..85=horizon), bearing (deg CW from N), and range (altitudeM). */
  pose: CameraPose;
}

export const VIEWPOINTS: Viewpoint[] = [
  {
    id: "harbour",
    label: { tc: "維港", en: "Harbour" },
    pose: { lat: 22.2905, lon: 114.1675, zoom: 13.4, pitch: 54, bearing: -20, altitudeM: 3100 },
  },
  {
    id: "peak",
    label: { tc: "太平山", en: "The Peak" },
    // Target is Central / IFC (22.2845, 114.1585), camera looks NE (bearing 36°) from above the Peak!
    pose: { lat: 22.2845, lon: 114.1585, zoom: 14.4, pitch: 60, bearing: 36, altitudeM: 1750 },
  },
  {
    id: "hkia",
    label: { tc: "機場", en: "HKIA" },
    pose: { lat: 22.3115, lon: 113.9165, zoom: 12.6, pitch: 50, bearing: 70, altitudeM: 4200 },
  },
  {
    id: "tunnels",
    label: { tc: "紅隧", en: "CHT" },
    pose: { lat: 22.2935, lon: 114.1812, zoom: 14.3, pitch: 54, bearing: 12, altitudeM: 1450 },
  },
  {
    id: "kwai_tsing",
    label: { tc: "昂船洲大橋", en: "Stonecutters Bridge" },
    pose: { lat: 22.3325, lon: 114.1225, zoom: 13.5, pitch: 54, bearing: -48, altitudeM: 2600 },
  },
  {
    id: "border",
    label: { tc: "落馬洲口岸", en: "Lok Ma Chau" },
    pose: { lat: 22.5225, lon: 114.1135, zoom: 12.7, pitch: 48, bearing: 8, altitudeM: 3800 },
  },
];

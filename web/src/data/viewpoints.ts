// viewpoints.ts — Curated iconic 3D camera viewpoints for Hong Kong (calibrated for both MapLibre 3D & CesiumJS 3dsd).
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
    label: { tc: "維港天際", en: "Harbour" },
    pose: { lat: 22.2905, lon: 114.1675, zoom: 13.4, pitch: 54, bearing: -20, altitudeM: 3100 },
  },
  {
    id: "peak",
    label: { tc: "太平山巔", en: "The Peak" },
    // Target is Central / IFC (22.2845, 114.1585), camera looks NE (bearing 36°) from above the Peak!
    pose: { lat: 22.2845, lon: 114.1585, zoom: 14.4, pitch: 60, bearing: 36, altitudeM: 1750 },
  },
  {
    id: "hkia",
    label: { tc: "機場三跑", en: "HKIA" },
    pose: { lat: 22.3115, lon: 113.9165, zoom: 12.6, pitch: 50, bearing: 70, altitudeM: 4200 },
  },
  {
    id: "tunnels",
    label: { tc: "紅隧過海", en: "CHT" },
    pose: { lat: 22.2935, lon: 114.1812, zoom: 14.3, pitch: 54, bearing: 12, altitudeM: 1450 },
  },
  {
    id: "kwai_tsing",
    label: { tc: "昂船洲橋", en: "Kwai Tsing" },
    pose: { lat: 22.3325, lon: 114.1225, zoom: 13.5, pitch: 54, bearing: -48, altitudeM: 2600 },
  },
  {
    id: "border",
    label: { tc: "深港口岸", en: "Borders" },
    pose: { lat: 22.5225, lon: 114.1135, zoom: 12.7, pitch: 48, bearing: 8, altitudeM: 3800 },
  },
  {
    id: "apac_globe",
    label: { tc: "亞太態勢", en: "APAC Globe" },
    pose: { lat: 22.8, lon: 118.5, zoom: 4.5, pitch: 26, bearing: 0, altitudeM: 2_600_000 },
  },
];

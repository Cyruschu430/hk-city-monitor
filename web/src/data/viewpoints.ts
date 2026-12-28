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
    pose: { lat: 22.2895, lon: 114.1655, zoom: 13.8, pitch: 56, bearing: -24, altitudeM: 2100 },
  },
  {
    id: "peak",
    label: { tc: "太平山俯瞰", en: "The Peak" },
    // Target is Central / IFC (22.2845, 114.1585), camera looks NE (bearing 36°) from above the Peak!
    pose: { lat: 22.2845, lon: 114.1585, zoom: 14.4, pitch: 60, bearing: 36, altitudeM: 1750 },
  },
  {
    id: "hkia",
    label: { tc: "赤鱲角三跑", en: "HKIA" },
    pose: { lat: 22.3115, lon: 113.9165, zoom: 12.6, pitch: 50, bearing: 70, altitudeM: 4200 },
  },
  {
    id: "tunnels",
    label: { tc: "紅隧過海", en: "Cross-Harbour" },
    pose: { lat: 22.2935, lon: 114.1812, zoom: 14.3, pitch: 54, bearing: 12, altitudeM: 1450 },
  },
  {
    id: "kwai_tsing",
    label: { tc: "葵青及昂船洲", en: "Kwai Tsing" },
    pose: { lat: 22.3325, lon: 114.1225, zoom: 13.5, pitch: 54, bearing: -48, altitudeM: 2600 },
  },
  {
    id: "border",
    label: { tc: "深港陸路口岸", en: "Borders" },
    pose: { lat: 22.5225, lon: 114.1135, zoom: 12.7, pitch: 48, bearing: 8, altitudeM: 3800 },
  },
];

/** HKIA official 3-runway system centreline coordinates for 3D approach corridor ribbons. */
export const HKIA_RUNWAYS = [
  { id: "07L/25R", name: "North Runway (07L/25R)", coords: [[113.884, 22.3136], [113.930, 22.3264]] as [number, number][] },
  { id: "07C/25C", name: "Centre Runway (07C/25C)", coords: [[113.886, 22.3049], [113.932, 22.3177]] as [number, number][] },
  { id: "07R/25L", name: "South Runway (07R/25L)", coords: [[113.893, 22.2974], [113.939, 22.3102]] as [number, number][] },
];

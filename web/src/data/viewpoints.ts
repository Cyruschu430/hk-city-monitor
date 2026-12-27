// viewpoints.ts — Curated iconic 3D camera viewpoints for Hong Kong (Director Mode / Kiosk Tour).
import type { CameraPose } from "../core/twinStore.ts";

export interface Viewpoint {
  id: string;
  label: { tc: string; en: string };
  pose: CameraPose;
}

export const VIEWPOINTS: Viewpoint[] = [
  {
    id: "harbour",
    label: { tc: "維多利亞港", en: "Victoria Harbour" },
    pose: { lat: 22.2935, lon: 114.1715, zoom: 13.6, pitch: 58, bearing: -35, altitudeM: 1250 },
  },
  {
    id: "hkia",
    label: { tc: "赤鱲角機場", en: "HKIA Runways" },
    pose: { lat: 22.308, lon: 113.9185, zoom: 12.8, pitch: 52, bearing: 68, altitudeM: 2200 },
  },
  {
    id: "tunnels",
    label: { tc: "過海幹線", en: "Cross-Harbour" },
    pose: { lat: 22.294, lon: 114.181, zoom: 14.1, pitch: 54, bearing: 15, altitudeM: 980 },
  },
  {
    id: "kwai_tsing",
    label: { tc: "葵青貨櫃碼頭", en: "Kwai Tsing Port" },
    pose: { lat: 22.345, lon: 114.119, zoom: 13.4, pitch: 55, bearing: -42, altitudeM: 1600 },
  },
  {
    id: "border",
    label: { tc: "羅湖／落馬洲", en: "Border Crossings" },
    pose: { lat: 22.521, lon: 114.095, zoom: 12.6, pitch: 48, bearing: 5, altitudeM: 3100 },
  },
  {
    id: "peak",
    label: { tc: "太平山→中環", en: "Peak → Central" },
    pose: { lat: 22.2755, lon: 114.1505, zoom: 14.3, pitch: 65, bearing: 26, altitudeM: 860 },
  },
];

/** HKIA official runway centreline coordinates for 3D approach corridor ribbons. */
export const HKIA_RUNWAYS = [
  { id: "07L/25R", name: "North Runway (07L/25R)", coords: [[113.884, 22.3136], [113.930, 22.3264]] as [number, number][] },
  { id: "07C/25C", name: "Centre Runway (07C/25C)", coords: [[113.886, 22.3049], [113.932, 22.3177]] as [number, number][] },
  { id: "07R/25L", name: "South Runway (07R/25L)", coords: [[113.893, 22.2974], [113.939, 22.3102]] as [number, number][] },
];

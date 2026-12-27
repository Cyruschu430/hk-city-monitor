// cameraMeta.ts — Honest camera orientation extractor.
//
// ONLY returns a directional 3D viewing frustum when the publisher's own title
// explicitly states a compass azimuth (HKO weather cams) or carriageway direction
// (TD directional AID* cameras). PTZ cameras with unstated azimuth return
// `mode: "ptz360"` so we never invent a confident wrong field-of-view cone.

import type { Camera } from "../map/cameras.ts";

export type CameraOrientation =
  | { mode: "directional"; bearingDeg: number; fovDeg: number; rangeM: number; source: "publisher_title" }
  | { mode: "ptz360"; rangeM: number };

const COMPASS: [RegExp, number][] = [
  [/西北|(?:\(|（|\b)NW(?:\)|）|\b)/i, 315],
  [/東北|(?:\(|（|\b)NE(?:\)|）|\b)/i, 45],
  [/西南|(?:\(|（|\b)SW(?:\)|）|\b)/i, 225],
  [/東南|(?:\(|（|\b)SE(?:\)|）|\b)/i, 135],
  [/北東北|(?:\(|（|\b)NNE(?:\)|）|\b)/i, 22.5],
  [/北西北|(?:\(|（|\b)NNW(?:\)|）|\b)/i, 337.5],
  [/東|(?:\(|（|\b)E(?:\)|）|\b)/i, 90],
  [/南|(?:\(|（|\b)S(?:\)|）|\b)/i, 180],
  [/西|(?:\(|（|\b)W(?:\)|）|\b)/i, 270],
  [/北|(?:\(|（|\b)N(?:\)|）|\b)/i, 0],
];

const TRAFFIC_DIR: [RegExp, number][] = [
  [/北行|northbound/i, 0],
  [/東行|eastbound/i, 90],
  [/南行|southbound/i, 180],
  [/西行|westbound/i, 270],
];

export function cameraOrientation(cam: Pick<Camera, "id" | "name" | "name_en" | "kind">): CameraOrientation {
  const label = `${cam.name} ${cam.name_en ?? ""}`;
  if (cam.kind === "hko") {
    for (const [re, deg] of COMPASS) {
      if (re.test(label)) {
        return { mode: "directional", bearingDeg: deg, fovDeg: 62, rangeM: 1800, source: "publisher_title" };
      }
    }
    return { mode: "ptz360", rangeM: 900 };
  }
  // TD directional AID* cameras explicitly report carriageway travel direction.
  for (const [re, deg] of TRAFFIC_DIR) {
    if (re.test(label)) {
      return { mode: "directional", bearingDeg: deg, fovDeg: 44, rangeM: 280, source: "publisher_title" };
    }
  }
  return { mode: "ptz360", rangeM: 120 };
}

/** Build a WGS84 ground polygon triangle representing a camera's FOV cone (for MapLibre/Cesium). */
export function cameraFovPolygon(lat: number, lon: number, bearingDeg: number, fovDeg: number, rangeM: number): [number, number][] {
  const toRad = Math.PI / 180;
  const kx = 111_320 * Math.cos(lat * toRad);
  const ky = 110_950;
  const pts: [number, number][] = [[lon, lat]];
  const steps = 8;
  const start = bearingDeg - fovDeg / 2;
  for (let i = 0; i <= steps; i++) {
    const a = (start + (fovDeg * i) / steps) * toRad;
    pts.push([lon + (Math.sin(a) * rangeM) / kx, lat + (Math.cos(a) * rangeM) / ky]);
  }
  pts.push([lon, lat]);
  return pts;
}

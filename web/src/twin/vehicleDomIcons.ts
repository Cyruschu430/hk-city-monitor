// vehicleDomIcons.ts — Pure TypeScript inline SVG silhouettes, styling palettes, and
// device-pixel-snapped DOM overlay placement for 3D Live Vehicles (aircraft, ferry, MTR train, bus).
// Zero DOM / Cesium runtime imports so Node unit tests verify every rule directly.

import type { AssetKind } from "../core/twinStore.ts";
import { snapToDevicePixel } from "./hkLandmarksData.ts";
import { busOperatorStyle, mtrLineColor } from "./transitIcons.ts";

export interface VehicleDomIconSize {
  /** Badge body width in CSS px (smaller than landmark pills, crisp & easy to click). */
  width: number;
  /** Badge body height in CSS px. */
  height: number;
  /** Pointer caret height in CSS px below the badge body. */
  caretPx: number;
  /** Combined height (height + caretPx) from bottom tip to top edge. */
  totalHeight: number;
  /** Inner SVG viewport rendered size in CSS px. */
  svgPx: number;
}

/**
 * Compact CSS pixel sizes for 3D vehicle DOM medallions.
 * Deliberately smaller in footprint than landmark text pills (52-168 x 27 px) while remaining
 * unmistakably legible and clickable at 1x/2x DPR.
 */
export const VEHICLE_DOM_ICON_SIZES: Record<AssetKind, VehicleDomIconSize> = {
  aircraft: { width: 28, height: 28, caretPx: 4, totalHeight: 32, svgPx: 16 },
  ferry: { width: 28, height: 28, caretPx: 4, totalHeight: 32, svgPx: 16 },
  train: { width: 26, height: 26, caretPx: 4, totalHeight: 30, svgPx: 15 },
  bus: { width: 25, height: 25, caretPx: 4, totalHeight: 29, svgPx: 15 },
};

export interface VehicleIconVisualSpec {
  kind: AssetKind;
  accentHex: string;
  innerFillHex: string;
  rimHex: string;
  underground: boolean;
  frozen: boolean;
  operator?: string;
  lineCode?: string;
}

/** Resolve cohesive per-vehicle glass medallion palette (4 distinct visual languages). */
export function resolveVehicleVisualSpec(opts: {
  kind: AssetKind;
  accentHex?: string;
  underground?: boolean;
  frozen?: boolean;
  operator?: string;
  lineCode?: string;
}): VehicleIconVisualSpec {
  const underground = Boolean(opts.underground);
  const frozen = Boolean(opts.frozen);

  if (opts.kind === "aircraft") {
    return {
      kind: "aircraft",
      accentHex: frozen ? "#94a3b8" : "#38bdf8",
      innerFillHex: frozen ? "#334155" : "#0369a1",
      rimHex: frozen ? "#cbd5e1" : "#7dd3fc",
      underground: false,
      frozen,
    };
  }

  if (opts.kind === "ferry") {
    const col = opts.accentHex || "#10b981";
    return {
      kind: "ferry",
      accentHex: col,
      innerFillHex: col,
      rimHex: "#d1fae5",
      underground: false,
      frozen: false,
    };
  }

  if (opts.kind === "train") {
    const lineCol = opts.lineCode ? mtrLineColor(opts.lineCode) : opts.accentHex || "#e2231a";
    return {
      kind: "train",
      accentHex: underground ? "#38bdf8" : lineCol,
      innerFillHex: lineCol,
      rimHex: underground ? "#38bdf8" : "#f8fafc",
      underground,
      frozen: false,
      lineCode: opts.lineCode,
    };
  }

  const op = busOperatorStyle(opts.operator);
  return {
    kind: "bus",
    accentHex: op.bg,
    innerFillHex: op.bg,
    rimHex: op.accent,
    underground: false,
    frozen: false,
    operator: op.code,
  };
}

/** Stable visual cache key so pooled DOM nodes skip style/SVG mutations when unchanged. */
export function vehicleVisualKey(spec: VehicleIconVisualSpec): string {
  return `${spec.kind}|${spec.innerFillHex.toLowerCase()}|${spec.rimHex.toLowerCase()}|${spec.underground ? 1 : 0}|${spec.frozen ? 1 : 0}`;
}

/**
 * Pure inline SVG silhouette markup (24x24 viewBox, zero bitmap/canvas, razor-sharp at any DPR).
 * Four immediately distinct shapes:
 *   - aircraft: swept-wing top-down jet airliner
 *   - ferry:    Hong Kong double-deck Star Ferry + wave crest
 *   - train:    MTR railcar front with windscreen, twin golden headlights & diverging tracks
 *   - bus:      HK double-decker bus front with upper/lower windscreens & headlights
 */
export function buildVehicleIconSvg(kind: AssetKind, accentForDetails?: string): string {
  const sz = VEHICLE_DOM_ICON_SIZES[kind].svgPx;

  if (kind === "aircraft") {
    return (
      `<svg class="hk-veh-svg" viewBox="0 0 24 24" width="${sz}" height="${sz}" aria-hidden="true" focusable="false">` +
      `<path fill="#ffffff" d="M12 2.2L13.5 8.2L21.4 12.6V14.8L13.5 12.7L13.2 17.8L16.3 19.9V21.5L12 20.1L7.7 21.5V19.9L10.8 17.8L10.5 12.7L2.6 14.8V12.6L10.5 8.2Z"/>` +
      `</svg>`
    );
  }

  if (kind === "ferry") {
    return (
      `<svg class="hk-veh-svg" viewBox="0 0 24 24" width="${sz}" height="${sz}" aria-hidden="true" focusable="false">` +
      `<rect x="10.2" y="3.2" width="3.6" height="3.2" rx="0.9" fill="#ffffff"/>` +
      `<rect x="5.4" y="6.2" width="13.2" height="4.8" rx="1.4" fill="#ffffff"/>` +
      `<rect x="7.1" y="7.5" width="2.4" height="2.1" rx="0.4" fill="#062024"/>` +
      `<rect x="10.8" y="7.5" width="2.4" height="2.1" rx="0.4" fill="#062024"/>` +
      `<rect x="14.5" y="7.5" width="2.4" height="2.1" rx="0.4" fill="#062024"/>` +
      `<path fill="#ffffff" d="M3.2 12.1H20.8L18.4 16.8H5.6Z"/>` +
      `<path fill="none" stroke="#062024" stroke-width="1.6" stroke-linecap="round" d="M4.2 19.2Q8.1 17.4 12 19.2T19.8 19.2"/>` +
      `</svg>`
    );
  }

  if (kind === "train") {
    return (
      `<svg class="hk-veh-svg" viewBox="0 0 24 24" width="${sz}" height="${sz}" aria-hidden="true" focusable="false">` +
      `<rect x="5.6" y="3.0" width="12.8" height="13.6" rx="3.6" fill="#ffffff"/>` +
      `<rect x="7.4" y="5.1" width="9.2" height="4.9" rx="1.4" fill="#0f172a"/>` +
      `<circle cx="8.9" cy="13.2" r="1.25" fill="#fde047"/>` +
      `<circle cx="15.1" cy="13.2" r="1.25" fill="#fde047"/>` +
      `<path fill="none" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" d="M8.5 17.8L6.6 21.1M15.5 17.8L17.4 21.1M7.7 19.6H16.3"/>` +
      `</svg>`
    );
  }

  // HK double-decker bus
  const lampHex = accentForDetails || "#fef2f2";
  return (
    `<svg class="hk-veh-svg" viewBox="0 0 24 24" width="${sz}" height="${sz}" aria-hidden="true" focusable="false">` +
    `<rect x="5.2" y="2.6" width="13.6" height="16.2" rx="2.5" fill="#ffffff"/>` +
    `<rect x="7.0" y="4.5" width="10.0" height="4.4" rx="0.9" fill="#0f172a"/>` +
    `<rect x="7.0" y="10.1" width="10.0" height="3.8" rx="0.9" fill="#0f172a"/>` +
    `<circle cx="8.5" cy="16.3" r="1.15" fill="${lampHex}"/>` +
    `<circle cx="15.5" cy="16.3" r="1.15" fill="${lampHex}"/>` +
    `<rect x="6.5" y="18.8" width="3.0" height="2.4" rx="0.7" fill="#0f172a"/>` +
    `<rect x="14.5" y="18.8" width="3.0" height="2.4" rx="0.7" fill="#0f172a"/>` +
    `</svg>`
  );
}

export interface VehicleDomPlacement {
  leftPx: number;
  topPx: number;
  opacity: number;
  transform: string;
}

/**
 * Compute crisp device-pixel-snapped DOM placement for a bottom-centered vehicle medallion whose
 * pointer caret meets `(screenX, screenY)` (projected tip of its 3D vertical stem).
 * Never applies CSS `scale()` so inline SVG edges remain razor-sharp at any zoom / DPR.
 */
export function computeVehicleDomPlacement(
  screenX: number,
  screenY: number,
  widthPx: number,
  totalHeightPx: number,
  alpha: number,
  dpr = 1,
): VehicleDomPlacement {
  const leftPx = snapToDevicePixel(screenX - widthPx * 0.5, dpr);
  const topPx = snapToDevicePixel(screenY - totalHeightPx, dpr);
  const clampedAlpha = Math.max(0.45, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const opacity = Math.round(clampedAlpha * 100) / 100;
  return {
    leftPx,
    topPx,
    opacity,
    transform: `translate3d(${leftPx}px, ${topPx}px, 0)`,
  };
}

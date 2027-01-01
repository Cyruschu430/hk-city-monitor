// transitIcons.ts — Crisp HiDPI 2D silhouette billboard sprites (aircraft, ferry, MTR train,
// HK bus, TD/HKO CCTV) and incident beacon sprites for the 3D Digital Twin.
//
// Vehicle & CCTV sprites are rendered at high resolution (120 px × DPR, zero upscaling)
// with four immediately distinct silhouettes + colour palettes and ZERO baked text
// (rich metadata lives in hover tooltips and click interactions).

export interface BusOperatorStyle {
  code: string;
  bg: string;
  accent: string;
  text: string;
  label: string;
}

export const BUS_OPERATOR_STYLES: Record<string, BusOperatorStyle> = {
  KMB: { code: "KMB", bg: "#dc2626", accent: "#fef2f2", text: "#ffffff", label: "KMB" },
  LWB: { code: "LWB", bg: "#ea580c", accent: "#ffedd5", text: "#ffffff", label: "LWB" },
  CTB: { code: "CTB", bg: "#1d4ed8", accent: "#facc15", text: "#ffffff", label: "CTB" },
  NLB: { code: "NLB", bg: "#0f766e", accent: "#ccfbf1", text: "#ffffff", label: "NLB" },
  GMB: { code: "GMB", bg: "#15803d", accent: "#fef08a", text: "#ffffff", label: "GMB" },
};

export const MTR_LINE_COLORS: Record<string, string> = {
  ISL: "#0071ce",
  TWL: "#e2231a",
  KTL: "#00ab4e",
  TKL: "#7d499d",
  TCL: "#f7943e",
  AEL: "#00888a",
  EAL: "#53b7e8",
  TML: "#9a3b26",
  SIL: "#bac429",
  DRL: "#f173ac",
};

/** Logical canvas base size (px) multiplied by DPR (clamped 1..2) for razor-sharp WebGL billboards. */
export const VEHICLE_ICON_BASE_PX = 120;
export const VEHICLE_ICON_BASE_H = 132;

/** Crisp on-screen CSS pixel sizes (before scaleByDistance) for 3D vehicle & CCTV billboards. */
export const VEHICLE_ICON_DISPLAY_SIZE = {
  aircraft: { width: 42, height: 46 },
  ferry: { width: 42, height: 46 },
  train: { width: 40, height: 44 },
  bus: { width: 38, height: 42 },
  cctv: { width: 36, height: 40 },
} as const;

export function resolveSpriteDpr(explicitDpr?: number): number {
  const raw =
    explicitDpr !== undefined
      ? explicitDpr
      : typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1;
  return Math.max(1, Math.min(2, Math.ceil(raw)));
}

export function busOperatorStyle(operator?: string): BusOperatorStyle {
  const key = (operator ?? "KMB").trim().toUpperCase();
  return BUS_OPERATOR_STYLES[key] ?? BUS_OPERATOR_STYLES["KMB"]!;
}

export function mtrLineColor(lineCode?: string): string {
  const key = (lineCode ?? "").trim().toUpperCase();
  return MTR_LINE_COLORS[key] ?? "#e2231a";
}

/** Parse operator and route from a bus title such as "KMB 1A" or "CTB 969". */
export function parseBusTitle(title: string, operator?: string, route?: string): { operator: string; route: string } {
  const parts = title.trim().split(/\s+/);
  const op = (operator || parts[0] || "KMB").toUpperCase();
  const rt = (route || parts.slice(1).join(" ") || parts[0] || "BUS").toUpperCase();
  return { operator: op, route: rt };
}

/** Parse MTR line code (e.g. "TWL", "ISL", "EAL") from title or explicit code. */
export function parseMtrLineCode(title: string, lineCode?: string): string {
  if (lineCode && lineCode.trim()) return lineCode.trim().toUpperCase();
  const first = title.trim().split(/\s+/)[0] ?? "MTR";
  return /^[A-Z]{2,4}$/.test(first) ? first : "MTR";
}

export interface IncidentPulseState {
  /** Normalized oscillation in [0, 1] for smooth glow/flash modulation. */
  wave: number;
  /** Expanding radar ripple progress in [0, 1]. */
  ripple: number;
  /** Billboard scale multiplier. */
  haloScale: number;
  /** Core pixel size for the flashing point. */
  corePixelSize: number;
  /** Halo alpha in [0, 1]. */
  haloAlpha: number;
  /** Ground ripple alpha in [0, 1]. */
  rippleAlpha: number;
  /** Ground ripple radius multiplier in [0.3, 1.0]. */
  rippleRadiusRatio: number;
}

/** Deterministic pulse & flash kinematics for live incident beacons. */
export function incidentPulseState(timeMs: number, phaseOffsetRad = 0, focused = false): IncidentPulseState {
  const tSec = timeMs / 1000;
  const wave = 0.5 + 0.5 * Math.sin(tSec * Math.PI * 2.7 + phaseOffsetRad);
  const ripple = (((tSec * 0.65 + phaseOffsetRad / (Math.PI * 2)) % 1) + 1) % 1;
  return {
    wave,
    ripple,
    haloScale: (focused ? 1.08 : 0.85) + wave * (focused ? 0.5 : 0.42),
    corePixelSize: (focused ? 12 : 9) + wave * (focused ? 7 : 5.5),
    haloAlpha: 0.48 + wave * 0.52,
    rippleAlpha: (1 - ripple) * (focused ? 0.55 : 0.42),
    rippleRadiusRatio: 0.25 + ripple * 0.85,
  };
}

const cctvIconCache = new Map<string, string>();

/** Shorten a ferry operator name for compact hover/tooltip badges. */
export function shortFerryOperator(operator?: string): string {
  const s = (operator ?? "渡輪").trim();
  if (/天星|star/i.test(s)) return "天星";
  if (/新渡輪|sun/i.test(s)) return "新渡輪";
  if (/港九|hkkf/i.test(s)) return "港九";
  if (/富裕|fortune/i.test(s)) return "富裕";
  return s.slice(0, 4) || "渡輪";
}

/** Format aircraft altitude for hover tooltips (e.g. FL120 or GND). */
export function formatAircraftAltBadge(altFt: number | null | undefined, onGround = false): string {
  if (onGround) return "GND";
  if (typeof altFt === "number" && Number.isFinite(altFt) && altFt > 0) {
    return altFt >= 1000 ? `FL${Math.round(altFt / 100)}` : `${Math.round(altFt)}ft`;
  }
  return "ADS-B";
}

function createHiDpiSpriteCanvas(dpr: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
} {
  const canvas = document.createElement("canvas");
  canvas.width = VEHICLE_ICON_BASE_PX * dpr;
  canvas.height = VEHICLE_ICON_BASE_H * dpr;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(dpr, dpr);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
  }
  return { canvas, ctx };
}

function drawPointerTip(ctx: CanvasRenderingContext2D, accent: string): void {
  ctx.beginPath();
  ctx.moveTo(49, 108);
  ctx.lineTo(71, 108);
  ctx.lineTo(60, 126);
  ctx.closePath();
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(4, 10, 20, 0.9)";
  ctx.stroke();
}

/**
 * High-res 2D 3D-CCTV billboard sprite (TD cyan traffic camera / HKO violet weather camera, ZERO text).
 */
export function makeCctvBillboardIcon(kind: "td" | "hko"): string {
  const dpr = resolveSpriteDpr();
  const key = `${kind}:${dpr}`;
  const cached = cctvIconCache.get(key);
  if (cached) return cached;

  const { canvas, ctx } = createHiDpiSpriteCanvas(dpr);
  if (ctx) {
    const accent = kind === "hko" ? "#a855f7" : "#22d3ee";
    const fillInner = kind === "hko" ? "#581c87" : "#0e7490";

    drawPointerTip(ctx, accent);

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.beginPath();
    ctx.roundRect(12, 10, 96, 96, 22);
    ctx.fillStyle = "rgba(5, 12, 24, 0.94)";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(19, 17, 82, 82, 16);
    ctx.fillStyle = fillInner;
    ctx.fill();

    ctx.beginPath();
    ctx.roundRect(12, 10, 96, 96, 22);
    ctx.lineWidth = 5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Crisp CCTV camera body + lens silhouette
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(28, 39, 44, 34, 7);
    ctx.fill();
    // Telephoto / housing cone pointing right
    ctx.beginPath();
    ctx.moveTo(72, 46);
    ctx.lineTo(91, 36);
    ctx.lineTo(91, 76);
    ctx.lineTo(72, 66);
    ctx.closePath();
    ctx.fill();
    // Glowing lens aperture dot
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(49, 56, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#04111f";
    ctx.beginPath();
    ctx.arc(49, 56, 4, 0, Math.PI * 2);
    ctx.fill();
    // Small live-rec status indicator dot at top-left of camera body
    ctx.fillStyle = kind === "hko" ? "#e9d5ff" : "#67e8f9";
    ctx.beginPath();
    ctx.arc(36, 47, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  const url = canvas.toDataURL("image/png");
  cctvIconCache.set(key, url);
  return url;
}

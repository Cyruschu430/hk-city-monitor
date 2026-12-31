// transitIcons.ts — 2D live-tracking monitor icons (HK Bus / KMB & MTR) and
// glowing/flashing incident beacon sprites for the 3D Digital Twin.
//
// Buses and MTR trains render as crisp, instantly readable 2D tracking-monitor
// icons (operator livery + route/line badge) rather than 3D .glb meshes, while
// live incidents pulse and flash with luminous radial halos.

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
  // Crisp ~1.35 Hz pulse wave so live incidents visibly glow and flash without harsh strobe.
  const wave = 0.5 + 0.5 * Math.sin(tSec * Math.PI * 2.7 + phaseOffsetRad);
  const ripple = ((tSec * 0.65 + phaseOffsetRad / (Math.PI * 2)) % 1 + 1) % 1;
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

const busIconCache = new Map<string, string>();
const mtrIconCache = new Map<string, string>();
const aircraftIconCache = new Map<string, string>();
const ferryIconCache = new Map<string, string>();
const glowIconCache = new Map<string, string>();

/** Shorten a ferry operator name for compact 2D billboard pills. */
export function shortFerryOperator(operator?: string): string {
  const s = (operator ?? "渡輪").trim();
  if (/天星|star/i.test(s)) return "天星";
  if (/新渡輪|sun/i.test(s)) return "新渡輪";
  if (/港九|hkkf/i.test(s)) return "港九";
  if (/富裕|fortune/i.test(s)) return "富裕";
  return s.slice(0, 4) || "渡輪";
}

/** Format aircraft altitude for compact 2D billboard pills (e.g. FL120 or 地面). */
export function formatAircraftAltBadge(altFt: number | null | undefined, onGround = false): string {
  if (onGround) return "GND";
  if (typeof altFt === "number" && Number.isFinite(altFt) && altFt > 0) {
    return altFt >= 1000 ? `FL${Math.round(altFt / 100)}` : `${Math.round(altFt)}ft`;
  }
  return "ADS-B";
}

/**
 * Draw a crisp 2D live-tracking aircraft monitor icon (ADS-B cyan badge + callsign + altitude).
 * Cached by callsign + altBand + frozen state so updates incur zero canvas allocations.
 */
export function makeAircraftMonitorIcon(callsign: string, altBadge = "ADS-B", frozen = false): string {
  const cleanId = (callsign.trim() || "AC").slice(0, 7).toUpperCase();
  const cleanAlt = altBadge.slice(0, 6);
  const key = `${cleanId}:${cleanAlt}:${frozen ? "1" : "0"}`;
  const cached = aircraftIconCache.get(key);
  if (cached) return cached;

  const w = 132;
  const h = 58;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) {
    const accent = frozen ? "#94a3b8" : "#38bdf8";
    const badgeBg = frozen ? "#475569" : "#0284c7";

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.fillStyle = "rgba(7, 15, 28, 0.92)";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Pointer triangle
    ctx.beginPath();
    ctx.moveTo(w / 2 - 7, 46);
    ctx.lineTo(w / 2 + 7, 46);
    ctx.lineTo(w / 2, 55);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.fill();

    // Left sky-blue badge with white airliner silhouette
    ctx.beginPath();
    ctx.roundRect(7, 7, 36, 36, 9);
    ctx.fillStyle = badgeBg;
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    // Top-down airliner silhouette centered at (25, 25)
    ctx.moveTo(25, 11);
    ctx.lineTo(27.5, 19);
    ctx.lineTo(38, 25);
    ctx.lineTo(38, 28);
    ctx.lineTo(27.5, 25.5);
    ctx.lineTo(27, 33);
    ctx.lineTo(31, 36.5);
    ctx.lineTo(31, 38.5);
    ctx.lineTo(25, 36.5);
    ctx.lineTo(19, 38.5);
    ctx.lineTo(19, 36.5);
    ctx.lineTo(23, 33);
    ctx.lineTo(22.5, 25.5);
    ctx.lineTo(12, 28);
    ctx.lineTo(12, 25);
    ctx.lineTo(22.5, 19);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = frozen ? "#cbd5e1" : "#7dd3fc";
    ctx.font = "700 10px JetBrains Mono, monospace";
    ctx.textBaseline = "top";
    ctx.fillText(frozen ? `${cleanAlt} 舊` : cleanAlt, 49, 9);

    ctx.fillStyle = "#ffffff";
    ctx.font = cleanId.length > 5 ? "800 14px JetBrains Mono, sans-serif" : "800 16px JetBrains Mono, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(cleanId, 49, 41);
  }

  const url = c.toDataURL("image/png");
  if (aircraftIconCache.size > 160) aircraftIconCache.clear();
  aircraftIconCache.set(key, url);
  return url;
}

/**
 * Draw a crisp 2D live-tracking harbour ferry monitor icon (operator colour + vessel silhouette + 推算 badge).
 * Cached by operator + colour so updates incur zero canvas allocations.
 */
export function makeFerryMonitorIcon(operator: string, colorHex = "#10b981"): string {
  const shortOp = shortFerryOperator(operator);
  const key = `${shortOp}:${colorHex.toLowerCase()}`;
  const cached = ferryIconCache.get(key);
  if (cached) return cached;

  const w = 128;
  const h = 58;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.fillStyle = "rgba(6, 20, 24, 0.92)";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = colorHex;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(w / 2 - 7, 46);
    ctx.lineTo(w / 2 + 7, 46);
    ctx.lineTo(w / 2, 55);
    ctx.closePath();
    ctx.fillStyle = colorHex;
    ctx.fill();

    // Left coloured badge with white Star Ferry silhouette
    ctx.beginPath();
    ctx.roundRect(7, 7, 36, 36, 9);
    ctx.fillStyle = colorHex;
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    // Funnel
    ctx.fillRect(22.5, 13, 5, 5);
    // Upper cabin
    ctx.beginPath();
    ctx.roundRect(15, 18, 20, 7, 2);
    ctx.fill();
    // Hull
    ctx.beginPath();
    ctx.moveTo(11, 26);
    ctx.lineTo(39, 26);
    ctx.lineTo(35, 34);
    ctx.lineTo(15, 34);
    ctx.closePath();
    ctx.fill();
    // Cabin windows
    ctx.fillStyle = "#062024";
    ctx.fillRect(18, 20, 4, 3);
    ctx.fillRect(23.5, 20, 4, 3);
    ctx.fillRect(29, 20, 4, 3);

    // "推算" tag + operator name
    ctx.fillStyle = "#a7f3d0";
    ctx.font = "700 10px JetBrains Mono, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("渡輪·推算", 49, 9);

    ctx.fillStyle = "#ffffff";
    ctx.font = "800 16px sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(shortOp, 49, 41);
  }

  const url = c.toDataURL("image/png");
  ferryIconCache.set(key, url);
  return url;
}

/**
 * Draw a crisp 2D live-tracking HK bus monitor icon (KMB/CTB/LWB double-decker badge + route pill).
 * Cached by operator+route so frame updates incur zero canvas allocations.
 */
export function makeBusMonitorIcon(operator: string, route: string): string {
  const style = busOperatorStyle(operator);
  const cleanRoute = route.slice(0, 6);
  const key = `${style.code}:${cleanRoute}`;
  const cached = busIconCache.get(key);
  if (cached) return cached;

  const w = 132;
  const h = 58;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) {
    // Drop shadow + dark crisp casing
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    // Outer pill body
    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.fillStyle = "rgba(10, 15, 24, 0.92)";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 12);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = style.bg;
    ctx.stroke();

    // Pointer triangle at bottom center
    ctx.beginPath();
    ctx.moveTo(w / 2 - 7, 46);
    ctx.lineTo(w / 2 + 7, 46);
    ctx.lineTo(w / 2, 55);
    ctx.closePath();
    ctx.fillStyle = style.bg;
    ctx.fill();

    // Left livery badge with 2D double-decker bus front silhouette (KMB red / CTB blue / LWB orange)
    ctx.beginPath();
    ctx.roundRect(7, 7, 36, 36, 9);
    ctx.fillStyle = style.bg;
    ctx.fill();

    // Double-decker bus silhouette in crisp white
    ctx.fillStyle = style.text;
    ctx.beginPath();
    ctx.roundRect(14, 11, 22, 24, 4);
    ctx.fill();
    // Upper deck windscreen
    ctx.fillStyle = style.bg;
    ctx.fillRect(16.5, 13.5, 17, 6.5);
    // Lower deck windscreen
    ctx.fillRect(16.5, 22, 17, 5.5);
    // Headlights
    ctx.fillStyle = style.accent;
    ctx.beginPath();
    ctx.arc(18.5, 31.2, 1.8, 0, Math.PI * 2);
    ctx.arc(31.5, 31.2, 1.8, 0, Math.PI * 2);
    ctx.fill();
    // Wheels
    ctx.fillStyle = "#111827";
    ctx.fillRect(16, 35, 4.5, 3);
    ctx.fillRect(29.5, 35, 4.5, 3);

    // Operator micro-tag + bold route number (explicitly marks 推算 / estimated)
    ctx.fillStyle = style.accent;
    ctx.font = "700 9.5px JetBrains Mono, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(`${style.label}·推算`, 50, 9);

    ctx.fillStyle = "#ffffff";
    ctx.font = cleanRoute.length > 4 ? "800 17px JetBrains Mono, sans-serif" : "800 20px JetBrains Mono, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(cleanRoute, 50, 41);
  }

  const url = c.toDataURL("image/png");
  busIconCache.set(key, url);
  return url;
}

/**
 * Draw a crisp 2D live-tracking MTR monitor icon (official line colour + train silhouette + line code).
 * Cached by lineCode + underground state.
 */
export function makeMtrMonitorIcon(lineCode: string, underground = false): string {
  const code = lineCode.trim().toUpperCase().slice(0, 4) || "MTR";
  const key = `${code}:${underground ? "ug" : "ag"}`;
  const cached = mtrIconCache.get(key);
  if (cached) return cached;

  const lineCol = mtrLineColor(code);
  const w = 136;
  const h = 58;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 21);
    ctx.fillStyle = underground ? "rgba(6, 20, 34, 0.88)" : "rgba(10, 15, 24, 0.94)";
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, 42, 21);
    ctx.lineWidth = 3;
    if (underground) ctx.setLineDash([6, 4]);
    ctx.strokeStyle = underground ? "#38bdf8" : lineCol;
    ctx.stroke();
    ctx.setLineDash([]);

    // Pointer triangle
    ctx.beginPath();
    ctx.moveTo(w / 2 - 7, 46);
    ctx.lineTo(w / 2 + 7, 46);
    ctx.lineTo(w / 2, 55);
    ctx.closePath();
    ctx.fillStyle = underground ? "#38bdf8" : lineCol;
    ctx.fill();

    // Line-coloured circle housing white 2D MTR train-front icon
    ctx.beginPath();
    ctx.arc(25, 25, 16, 0, Math.PI * 2);
    ctx.fillStyle = lineCol;
    ctx.fill();

    // Sleek 2D railcar front glyph
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(17, 14, 16, 19, 5);
    ctx.fill();
    // Cab windscreen
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.roundRect(19.5, 16.5, 11, 7.5, 2);
    ctx.fill();
    // Dual headlights
    ctx.fillStyle = "#fef08a";
    ctx.beginPath();
    ctx.arc(21, 28.5, 1.8, 0, Math.PI * 2);
    ctx.arc(29, 28.5, 1.8, 0, Math.PI * 2);
    ctx.fill();
    // Rail track ticks underneath
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(20, 34);
    ctx.lineTo(18, 37.5);
    ctx.moveTo(30, 34);
    ctx.lineTo(32, 37.5);
    ctx.stroke();

    // MTR tag + Line code (explicitly marks 推算 / estimated)
    ctx.fillStyle = underground ? "#67e8f9" : "#cbd5e1";
    ctx.font = "700 9.5px JetBrains Mono, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(underground ? "MTR 地下·推算" : "MTR·推算", 48, 9);

    ctx.fillStyle = "#ffffff";
    ctx.font = "800 19px JetBrains Mono, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillText(code, 48, 41);
  }

  const url = c.toDataURL("image/png");
  mtrIconCache.set(key, url);
  return url;
}

/**
 * Radial luminous glow sprite used behind live incident points so they visibly glow and flash.
 */
export function makeIncidentGlowIcon(hex: string): string {
  const key = hex.toLowerCase();
  const cached = glowIconCache.get(key);
  if (cached) return cached;

  const size = 96;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, cx);
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.2, hex);
    grad.addColorStop(0.5, `${hex}99`);
    grad.addColorStop(0.78, `${hex}33`);
    grad.addColorStop(1, `${hex}00`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, cx, 0, Math.PI * 2);
    ctx.fill();

    // Crisp inner ring
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  const url = c.toDataURL("image/png");
  glowIconCache.set(key, url);
  return url;
}

// slopeRisk.ts — TypeScript Rain-on-Slope / Landslide Hint (D2) types, deterministic builder, and helpers.
//
// Mirrors worker/src/slopeRisk.js so the front end can consume `pulse.derived.slope_risk`
// directly (zero extra upstream calls) OR compute deterministically in tests / forks.
//
// Epistemic honesty:
//   - Always labelled 推算 / Estimated (`estimated: true`).
//   - Wording is strictly "歷史紀錄 + 今日雨量" (historical records + today's rainfall),
//     NEVER predicting a collapse or presenting as an official CEDD/HKO forecast.
//   - Carries exact input source ids, verbatim observation timestamps, and declared thresholds.
//   - No rain (<= 0 mm) or missing rainfall feed -> zero features (`features: []`), never fake risk.

export const SLOPE_GRID_CELL_M = 500;
export const SLOPE_ORIGIN_LAT = 22.15;
export const SLOPE_ORIGIN_LON = 113.82;
export const SLOPE_MEDIUM_RAIN_MM = 30;
export const SLOPE_HIGH_RAIN_MM = 100;
export const SLOPE_MEDIUM_ELEVATED_RAIN_MM = 15;
export const SLOPE_HIGH_ELEVATED_RAIN_MM = 70;
export const SLOPE_DENSE_INCIDENTS = 5;

export const SLOPE_RISK_METHOD_ID = "d2_slope_risk_v1";
export const SLOPE_RISK_METHOD_URL =
  "https://github.com/Cyruschu430/hk-city-monitor/blob/master/docs/DERIVED_LAYERS.md#d2-rain-on-slope--landslide-hint";

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);
const DLAT_CELL = SLOPE_GRID_CELL_M / M_PER_DEG_LAT;
const DLON_CELL = SLOPE_GRID_CELL_M / M_PER_DEG_LON_HK;

export type SlopeRiskLevel = "low" | "medium" | "high";

export interface SlopeGridCellInput {
  cell_id: string;
  gx?: number;
  gy?: number;
  lat: number;
  lon: number;
  incidents_total: number;
  last_year: number | null;
  district_tc: string;
  district_en: string;
  sample_location?: string;
}

export interface SlopeGridMeta {
  cell_m: number;
  origin_lat: number;
  origin_lon: number;
  dlat: number;
  dlon: number;
}

export interface SlopeGridFile {
  fetched_at: string;
  grid?: SlopeGridMeta;
  sources?: {
    cedd_landslide_incidents?: { observedAt?: string | null; count?: number; dataset_id?: string; url?: string };
    cedd_man_made_slopes?: { observedAt?: string | null; count?: number | null; dataset_id?: string; package_id?: string };
  };
  cells: SlopeGridCellInput[];
}

export interface SlopeRiskInputStamp {
  id: string;
  observedAt: string | null;
  incidentCount?: number;
  gridCellCount?: number;
  slopeCount?: number;
  windowHours?: number;
  districtCount?: number;
}

export interface SlopeRiskMethod {
  id: string;
  cell_m: number;
  rain_window_hours: number;
  medium_threshold_mm: number;
  high_threshold_mm: number;
  dense_incidents_threshold: number;
  medium_dense_threshold_mm: number;
  high_dense_threshold_mm: number;
  description_tc: string;
  description_en: string;
}

export interface SlopeRiskCellItem {
  cell_id: string;
  gx?: number;
  gy?: number;
  lat: number;
  lon: number;
  district_tc: string;
  district_en: string;
  sample_location: string;
  incidents_total: number;
  last_year: number | null;
  rain_24h_mm: number;
  rain_window_hours: number;
  level: SlopeRiskLevel;
  fill: string;
  stroke: string;
  landslip_warning_active: boolean;
  computed_at: string;
  estimated: true;
  label: { tc: string; en: string };
  notice: { tc: string; en: string };
  inputs: { id: string; observedAt: string | null }[];
  method: string;
  method_url: string;
}

export interface SlopeRiskCollection {
  type: "FeatureCollection";
  estimated: true;
  label: { tc: string; en: string };
  notice: { tc: string; en: string };
  status: "ok" | "no_rain" | "no_rainfall" | "no_grid";
  computed_at: string;
  method: SlopeRiskMethod;
  method_url: string;
  inputs: SlopeRiskInputStamp[];
  landslip_warning_active: boolean;
  summary: {
    total: number;
    emitted?: number;
    high: number;
    medium: number;
    low: number;
    max_rain_24h_mm: number | null;
    rain_window_hours: number;
  };
  cells: SlopeRiskCellItem[];
  features: GeoJSON.Feature[];
}

export interface RollingRainHourEntry {
  updatedAt: string;
  observedAt?: string | null;
  districts: Record<string, number>;
}

export interface RollingRainStore {
  v: number;
  updatedAt: string;
  hours: Record<string, RollingRainHourEntry>;
}

interface RhrreadLike {
  updateTime?: string;
  recordTime?: string;
  rainfall?: { endTime?: string; data?: { place?: string; max?: number }[] };
}

export interface BuildSlopeRiskInput {
  grid?: SlopeGridCellInput[] | SlopeGridFile | null;
  gridObservedAt?: string | null;
  rhrread?: RhrreadLike | null;
  rhrreadObservedAt?: string | null;
  rollingRain24h?: RollingRainStore | null;
  warnsum?: Record<string, unknown> | null;
  warnsumObservedAt?: string | null;
  nowIso?: string;
  maxCells?: number;
}

const LEVEL_RANK: Record<SlopeRiskLevel, number> = { high: 3, medium: 2, low: 1 };
const LEVEL_COLORS: Record<SlopeRiskLevel, { fill: string; stroke: string }> = {
  high: { fill: "#ef4444", stroke: "#fca5a5" },
  medium: { fill: "#f97316", stroke: "#fdba74" },
  low: { fill: "#eab308", stroke: "#fde047" },
};

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round5(n: number): number {
  return Math.round(n * 100_000) / 100_000;
}

/** Normalize HKO district names so `中西區`, `灣仔`, `灣仔區` match cleanly. */
export function normalizeDistrictKey(name: string | null | undefined): string {
  return String(name ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/區$/, "")
    .toLowerCase();
}

/** Extract per-district rainfall (mm) from HKO `rhrread`. */
export function extractDistrictRainfall(rhrread: RhrreadLike | null | undefined): {
  observedAt: string | null;
  byDistrict: Record<string, number>;
  hasFeed: boolean;
} {
  const rows = rhrread?.rainfall?.data;
  const byDistrict: Record<string, number> = {};
  if (!Array.isArray(rows)) {
    return { observedAt: null, byDistrict, hasFeed: false };
  }
  const observedAt =
    rhrread?.rainfall?.endTime ?? rhrread?.updateTime ?? rhrread?.recordTime ?? null;
  for (const r of rows) {
    const place = String(r?.place ?? "").trim();
    const val = Number(r?.max);
    if (!place || !Number.isFinite(val) || val < 0) continue;
    const key = normalizeDistrictKey(place);
    if (!key) continue;
    byDistrict[key] = Math.max(byDistrict[key] ?? 0, round1(val));
  }
  return { observedAt, byDistrict, hasFeed: Object.keys(byDistrict).length > 0 };
}

/** Sum rolling 24 h rainfall per normalized district key from a bucket store. */
export function sumRollingRain24h(
  store: RollingRainStore | null | undefined,
  now = new Date(),
): { byDistrict: Record<string, number>; windowHours: number; latestObservedAt: string | null } {
  if (!store || typeof store.hours !== "object" || !store.hours) {
    return { byDistrict: {}, windowHours: 0, latestObservedAt: null };
  }
  const cutoffMs = now.getTime() - 24 * 3600_000;
  const byDistrict: Record<string, number> = {};
  let windowHours = 0;
  let latestObservedAt: string | null = null;
  for (const entry of Object.values(store.hours)) {
    const ts = Date.parse(entry?.updatedAt ?? "");
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    windowHours += 1;
    if (entry.observedAt && (!latestObservedAt || String(entry.observedAt) > String(latestObservedAt))) {
      latestObservedAt = entry.observedAt;
    }
    for (const [k, v] of Object.entries(entry.districts ?? {})) {
      const mm = Number(v);
      if (Number.isFinite(mm) && mm >= 0) {
        byDistrict[k] = round1((byDistrict[k] ?? 0) + mm);
      }
    }
  }
  return { byDistrict, windowHours, latestObservedAt };
}

/** Deterministic classification from rolling 24 h rainfall (mm) and historical incident count.
 *  Returns null when rain_24h_mm <= 0 or incidents_total <= 0 (no rain -> no feature). */
export function classifySlopeRisk(rain24hMm: number, incidentsTotal: number): SlopeRiskLevel | null {
  const rain = Number(rain24hMm);
  const inc = Number(incidentsTotal);
  if (!Number.isFinite(rain) || rain <= 0 || !Number.isFinite(inc) || inc <= 0) {
    return null;
  }
  if (rain >= SLOPE_HIGH_RAIN_MM || (rain >= SLOPE_HIGH_ELEVATED_RAIN_MM && inc >= SLOPE_DENSE_INCIDENTS)) {
    return "high";
  }
  if (rain >= SLOPE_MEDIUM_RAIN_MM || (rain >= SLOPE_MEDIUM_ELEVATED_RAIN_MM && inc >= SLOPE_DENSE_INCIDENTS)) {
    return "medium";
  }
  return "low";
}

/** Build the 500 m x 500 m GeoJSON Polygon ring coordinates for a grid cell. */
export function cellPolygonCoordinates(
  cell: Pick<SlopeGridCellInput, "gx" | "gy" | "lat" | "lon">,
  gridMeta?: SlopeGridMeta | null,
): number[][][] {
  const dlat = Number(gridMeta?.dlat) || DLAT_CELL;
  const dlon = Number(gridMeta?.dlon) || DLON_CELL;
  const originLat = Number.isFinite(Number(gridMeta?.origin_lat)) ? Number(gridMeta!.origin_lat) : SLOPE_ORIGIN_LAT;
  const originLon = Number.isFinite(Number(gridMeta?.origin_lon)) ? Number(gridMeta!.origin_lon) : SLOPE_ORIGIN_LON;

  let minLat: number;
  let maxLat: number;
  let minLon: number;
  let maxLon: number;
  if (Number.isInteger(cell.gx) && Number.isInteger(cell.gy)) {
    minLat = originLat + cell.gy! * dlat;
    maxLat = minLat + dlat;
    minLon = originLon + cell.gx! * dlon;
    maxLon = minLon + dlon;
  } else {
    minLat = cell.lat - dlat / 2;
    maxLat = cell.lat + dlat / 2;
    minLon = cell.lon - dlon / 2;
    maxLon = cell.lon + dlon / 2;
  }
  const x0 = round5(minLon);
  const x1 = round5(maxLon);
  const y0 = round5(minLat);
  const y1 = round5(maxLat);
  return [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
}

/** Build the deterministic D2 Rain-on-Slope GeoJSON FeatureCollection.
 *  No rain -> zero features (`features: []`, `cells: []`). */
export function buildSlopeRisk(input: BuildSlopeRiskInput = {}): SlopeRiskCollection {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const maxCells = input.maxCells ?? 400;
  const rawGrid = input.grid;
  const rawCells: SlopeGridCellInput[] = Array.isArray(rawGrid)
    ? rawGrid
    : rawGrid && Array.isArray(rawGrid.cells)
      ? rawGrid.cells
      : [];
  const gridObj = !Array.isArray(rawGrid) && rawGrid ? rawGrid : null;
  const gridMeta = gridObj?.grid ?? null;

  const ceddObs =
    input.gridObservedAt ??
    gridObj?.sources?.cedd_landslide_incidents?.observedAt ??
    gridObj?.fetched_at ??
    null;
  const ceddCount =
    gridObj?.sources?.cedd_landslide_incidents?.count ??
    rawCells.reduce((s, c) => s + (Number(c.incidents_total) || 0), 0);
  const slopesInfo = gridObj?.sources?.cedd_man_made_slopes ?? null;

  const nowDate = new Date(nowIso);
  const directRain = extractDistrictRainfall(input.rhrread);
  const rolling = sumRollingRain24h(input.rollingRain24h, Number.isFinite(nowDate.getTime()) ? nowDate : new Date());

  const rainByDistrict: Record<string, number> = { ...rolling.byDistrict };
  for (const [k, mm] of Object.entries(directRain.byDistrict)) {
    rainByDistrict[k] = Math.max(rainByDistrict[k] ?? 0, mm);
  }
  const hasRainfallFeed = directRain.hasFeed || rolling.windowHours > 0;
  const rainWindowHours = rolling.windowHours > 0 ? rolling.windowHours : directRain.hasFeed ? 1 : 0;
  const effectiveRainObs = input.rhrreadObservedAt ?? directRain.observedAt ?? rolling.latestObservedAt ?? null;
  const hasLandslipWarning = Boolean(input.warnsum && typeof input.warnsum === "object" && input.warnsum["WL"]);

  const method: SlopeRiskMethod = {
    id: SLOPE_RISK_METHOD_ID,
    cell_m: SLOPE_GRID_CELL_M,
    rain_window_hours: rainWindowHours,
    medium_threshold_mm: SLOPE_MEDIUM_RAIN_MM,
    high_threshold_mm: SLOPE_HIGH_RAIN_MM,
    dense_incidents_threshold: SLOPE_DENSE_INCIDENTS,
    medium_dense_threshold_mm: SLOPE_MEDIUM_ELEVATED_RAIN_MM,
    high_dense_threshold_mm: SLOPE_HIGH_ELEVATED_RAIN_MM,
    description_tc:
      `歷史紀錄 + 今日雨量（推算）：以全港 ${SLOPE_GRID_CELL_M} 米格網匯總土力工程處歷史山泥傾瀉紀錄（宗數及最近年份），` +
      `配對天文台各區過去 24 小時累積雨量（若無降雨則不顯示任何格網）。` +
      `門檻：雨量 >0 且 <${SLOPE_MEDIUM_RAIN_MM} mm 為低；≥${SLOPE_MEDIUM_RAIN_MM} mm（或 ≥${SLOPE_MEDIUM_ELEVATED_RAIN_MM} mm 且 ≥${SLOPE_DENSE_INCIDENTS} 宗紀錄）為中；` +
      `≥${SLOPE_HIGH_RAIN_MM} mm（或 ≥${SLOPE_HIGH_ELEVATED_RAIN_MM} mm 且 ≥${SLOPE_DENSE_INCIDENTS} 宗紀錄）為高。非官方山泥傾瀉警告或預報。`,
    description_en:
      `Historical records + today's rainfall (estimated): 500 m Hong Kong grid aggregating CEDD historical landslide incidents ` +
      `(total count and most recent year) paired with HKO district rolling 24 h rainfall (zero rain emits no cells). ` +
      `Thresholds: >0 to <${SLOPE_MEDIUM_RAIN_MM} mm = low; >=${SLOPE_MEDIUM_RAIN_MM} mm (or >=${SLOPE_MEDIUM_ELEVATED_RAIN_MM} mm with >=${SLOPE_DENSE_INCIDENTS} historical incidents) = medium; ` +
      `>=${SLOPE_HIGH_RAIN_MM} mm (or >=${SLOPE_HIGH_ELEVATED_RAIN_MM} mm with >=${SLOPE_DENSE_INCIDENTS} incidents) = high. Not an official CEDD or HKO landslide warning.`,
  };

  const inputs: SlopeRiskInputStamp[] = [
    {
      id: "cedd_landslide_incidents",
      observedAt: ceddObs,
      incidentCount: ceddCount,
      gridCellCount: rawCells.length,
    },
    ...(slopesInfo
      ? [
          {
            id: "cedd_man_made_slopes",
            observedAt: slopesInfo.observedAt ?? ceddObs,
            ...(typeof slopesInfo.count === "number" ? { slopeCount: slopesInfo.count } : {}),
          },
        ]
      : []),
    {
      id: "hko_rhrread",
      observedAt: effectiveRainObs,
      windowHours: rainWindowHours,
      districtCount: Object.keys(rainByDistrict).length,
    },
  ];
  if (input.warnsum && typeof input.warnsum === "object") {
    inputs.push({ id: "hko_warnsum", observedAt: input.warnsumObservedAt ?? null });
  }

  const label = { tc: "推算", en: "Estimated" };
  const notice = {
    tc: "歷史紀錄 + 今日雨量（推算，僅供參考，非官方山泥傾瀉預報）",
    en: "Historical records + today's rainfall (estimated reference only, not an official landslide forecast)",
  };

  const baseEmpty = (status: SlopeRiskCollection["status"]): SlopeRiskCollection => ({
    type: "FeatureCollection",
    estimated: true,
    label,
    notice,
    status,
    computed_at: nowIso,
    method,
    method_url: SLOPE_RISK_METHOD_URL,
    inputs,
    landslip_warning_active: hasLandslipWarning,
    summary: {
      total: 0,
      high: 0,
      medium: 0,
      low: 0,
      max_rain_24h_mm: hasRainfallFeed
        ? Math.max(0, ...Object.values(rainByDistrict).map((n) => Number(n) || 0))
        : null,
      rain_window_hours: rainWindowHours,
    },
    cells: [],
    features: [],
  });

  if (rawCells.length === 0) return baseEmpty("no_grid");
  if (!hasRainfallFeed) return baseEmpty("no_rainfall");

  const maxDistrictRain = Math.max(0, ...Object.values(rainByDistrict).map((n) => Number(n) || 0));
  if (maxDistrictRain <= 0) return baseEmpty("no_rain");

  const itemInputs = inputs.map((i) => ({ id: i.id, observedAt: i.observedAt }));
  const scored: SlopeRiskCellItem[] = [];

  for (const c of rawCells) {
    const incTotal = Number(c.incidents_total) || 0;
    if (incTotal <= 0) continue;
    const dKey = normalizeDistrictKey(c.district_tc || c.district_en || "");
    const rain24h = Number(rainByDistrict[dKey] ?? 0);
    const level = classifySlopeRisk(rain24h, incTotal);
    if (!level) continue;

    const colors = LEVEL_COLORS[level];
    scored.push({
      cell_id: String(c.cell_id),
      gx: c.gx,
      gy: c.gy,
      lat: Number(c.lat),
      lon: Number(c.lon),
      district_tc: String(c.district_tc || ""),
      district_en: String(c.district_en || ""),
      sample_location: String(c.sample_location || ""),
      incidents_total: incTotal,
      last_year: typeof c.last_year === "number" ? c.last_year : null,
      rain_24h_mm: round1(rain24h),
      rain_window_hours: rainWindowHours,
      level,
      fill: colors.fill,
      stroke: colors.stroke,
      landslip_warning_active: hasLandslipWarning,
      computed_at: nowIso,
      estimated: true,
      label,
      notice,
      inputs: itemInputs,
      method: SLOPE_RISK_METHOD_ID,
      method_url: SLOPE_RISK_METHOD_URL,
    });
  }

  if (scored.length === 0) return baseEmpty("no_rain");

  scored.sort(
    (a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
      b.rain_24h_mm - a.rain_24h_mm ||
      b.incidents_total - a.incidents_total ||
      a.cell_id.localeCompare(b.cell_id),
  );

  const high = scored.filter((s) => s.level === "high").length;
  const medium = scored.filter((s) => s.level === "medium").length;
  const low = scored.filter((s) => s.level === "low").length;
  const maxRain = scored.reduce((mx, s) => Math.max(mx, s.rain_24h_mm), 0);

  const emitted = maxCells > 0 ? scored.slice(0, maxCells) : scored;
  const features: GeoJSON.Feature[] = emitted.map((cell) => ({
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: cellPolygonCoordinates(cell, gridMeta),
    },
    properties: {
      cell_id: cell.cell_id,
      lat: cell.lat,
      lon: cell.lon,
      district_tc: cell.district_tc,
      district_en: cell.district_en,
      sample_location: cell.sample_location,
      incidents_total: cell.incidents_total,
      last_year: cell.last_year,
      rain_24h_mm: cell.rain_24h_mm,
      rain_window_hours: cell.rain_window_hours,
      level: cell.level,
      fill: cell.fill,
      stroke: cell.stroke,
      landslip_warning_active: cell.landslip_warning_active,
      computed_at: cell.computed_at,
      estimated: true,
      label: cell.label,
      inputs: cell.inputs,
      method: cell.method,
      method_url: cell.method_url,
    },
  }));

  return {
    type: "FeatureCollection",
    estimated: true,
    label,
    notice,
    status: "ok",
    computed_at: nowIso,
    method,
    method_url: SLOPE_RISK_METHOD_URL,
    inputs,
    landslip_warning_active: hasLandslipWarning,
    summary: {
      total: scored.length,
      emitted: emitted.length,
      high,
      medium,
      low,
      max_rain_24h_mm: round1(maxRain),
      rain_window_hours: rainWindowHours,
    },
    cells: emitted,
    features,
  };
}

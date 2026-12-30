// floodRisk.ts — TypeScript Flood Risk (D1) types, deterministic builder, and UI helpers.
//
// Mirrors worker/src/floodRisk.js so the front end can consume `pulse.derived.flood_risk`
// directly (zero extra upstream calls) OR compute deterministically in tests / forks.
//
// Epistemic honesty:
//   - Always labelled 推算 / Estimated (`estimated: true`).
//   - Carries exact input source ids, verbatim observation timestamps, and declared thresholds.
//   - Missing/empty nowcast -> zero features (`status: "no_nowcast"`), never fabricated zeros.

export const FLOOD_RISK_BUFFER_M = 500;
export const FLOOD_RISK_MAX_CELL_DIST_M = 3000;
export const FLOOD_RISK_HORIZON_HOURS = 2;
export const FLOOD_RISK_MEDIUM_MM = 20;
export const FLOOD_RISK_HIGH_MM = 60;
export const FLOOD_RISK_CADENCE_MS = 12 * 60_000;

export const FLOOD_RISK_METHOD_ID = "d1_flood_risk_v1";
export const FLOOD_RISK_METHOD_URL =
  "https://github.com/Cyruschu430/hk-city-monitor/blob/master/docs/DERIVED_LAYERS.md#d1-flood-risk--rain-nowcast--dsd-blackspots--low-lying-areas";

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);

const HK_MIN_LAT = 22.1;
const HK_MAX_LAT = 22.62;
const HK_MIN_LON = 113.78;
const HK_MAX_LON = 114.5;

const RAIN_WARNING_CODES = new Set(["WRAINA", "WRAINR", "WRAINB", "WFNTSA", "WL"]);

export type FloodRiskLevel = "low" | "medium" | "high";
export type FloodSiteKind = "blackspot" | "low_lying";

export interface FloodRiskInputStamp {
  id: string;
  observedAt: string | null;
  horizons?: number;
  cellCount?: number;
  featureCount?: number;
}

export interface FloodRiskMethod {
  id: string;
  buffer_m: number;
  horizon_hours: number;
  medium_threshold_mm: number;
  high_threshold_mm: number;
  description_tc: string;
  description_en: string;
}

export interface FloodSiteInput {
  blackspot_id: string;
  site_kind: FloodSiteKind;
  source_id?: string;
  record_id?: string;
  name_en: string;
  name_tc: string;
  district_en?: string;
  district_tc?: string;
  lat: number;
  lon: number;
  scale?: string;
  cause_en?: string;
  cause_tc?: string;
  measures_en?: string;
  measures_tc?: string;
}

export interface FloodSitesFile {
  fetched_at: string;
  sources?: {
    dsd_flooding_blackspots?: { observedAt?: string | null; count?: number; dataset_id?: string; url?: string };
    dsd_low_lying_areas?: { observedAt?: string | null; count?: number; dataset_id?: string; url?: string };
  };
  sites: FloodSiteInput[];
}

export interface FloodRiskItem {
  blackspot_id: string;
  site_kind: FloodSiteKind;
  source_id: string;
  name_en: string;
  name_tc: string;
  district_en: string;
  district_tc: string;
  lat: number;
  lon: number;
  level: FloodRiskLevel;
  risk_score: number;
  rain_2h_mm: number;
  scale: string;
  cause: string;
  cause_tc: string;
  cause_en: string;
  cell_count: number;
  cell_distance_m: number;
  district_rain_mm: number | null;
  active_rain_warnings: string[];
  computed_at: string;
  estimated: true;
  label: { tc: string; en: string };
  inputs: { id: string; observedAt: string | null }[];
  method: string;
  method_url: string;
}

export interface FloodRiskCollection {
  type: "FeatureCollection";
  estimated: true;
  label: { tc: string; en: string };
  status: "ok" | "no_nowcast" | "no_sites";
  computed_at: string;
  method: FloodRiskMethod;
  method_url: string;
  inputs: FloodRiskInputStamp[];
  summary: {
    total: number;
    high: number;
    medium: number;
    low: number;
    max_rain_2h_mm: number | null;
  };
  sites: FloodRiskItem[];
  features: GeoJSON.Feature[];
}

export interface Nowcast2hCell {
  lat: number;
  lon: number;
  rain2hMm: number;
}

export interface ParsedNowcast2hGrid {
  observedAt: string | null;
  updatedRaw: string | null;
  endings: string[];
  cells: Nowcast2hCell[];
}

const LEVEL_RANK: Record<FloodRiskLevel, number> = { high: 3, medium: 2, low: 1 };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function distMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dy = (lat2 - lat1) * M_PER_DEG_LAT;
  const dx = (lon2 - lon1) * M_PER_DEG_LON_HK;
  return Math.hypot(dx, dy);
}

/** Convert HKO compact HKT timestamp (`YYYYMMDDHHMM`) to ISO-8601 `+08:00`. */
export function parseHkoStampToIso(stamp: string | null | undefined): string | null {
  const s = String(stamp ?? "").trim();
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`;
}

/** Parse HKO Gridded_rainfall_nowcast.csv and accumulate +0..+2 h rainfall per HK grid cell. */
export function parseNowcast2hGrid(csv: string | null | undefined): ParsedNowcast2hGrid {
  if (typeof csv !== "string" || csv.trim().length === 0) {
    return { observedAt: null, updatedRaw: null, endings: [], cells: [] };
  }
  const lines = csv.split(/\r?\n/);
  const byEnding = new Map<string, Map<string, { lat: number; lon: number; mm: number }>>();
  let updatedRaw: string | null = null;

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw || raw.length < 18) continue;
    const cols = raw.split(",");
    if (cols.length < 5) continue;
    const updated = cols[0]!.trim();
    const ending = cols[1]!.trim();
    const lat = Number(cols[2]);
    const lon = Number(cols[3]);
    const mm = Number(cols[4]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(mm) || mm < 0) continue;
    if (lat < HK_MIN_LAT || lat > HK_MAX_LAT || lon < HK_MIN_LON || lon > HK_MAX_LON) continue;
    if (!updatedRaw && updated) updatedRaw = updated;
    let frame = byEnding.get(ending);
    if (!frame) {
      frame = new Map();
      byEnding.set(ending, frame);
    }
    const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    frame.set(key, { lat, lon, mm });
  }

  if (byEnding.size === 0) {
    return { observedAt: null, updatedRaw: null, endings: [], cells: [] };
  }

  const endings = [...byEnding.keys()].sort().slice(0, 4);
  const accum = new Map<string, { lat: number; lon: number; rain2hMm: number }>();

  for (const ending of endings) {
    const frame = byEnding.get(ending)!;
    for (const [key, cell] of frame.entries()) {
      const existing = accum.get(key);
      if (existing) {
        existing.rain2hMm += cell.mm;
      } else {
        accum.set(key, { lat: cell.lat, lon: cell.lon, rain2hMm: cell.mm });
      }
    }
  }

  const cells: Nowcast2hCell[] = [...accum.values()].map((c) => ({
    lat: c.lat,
    lon: c.lon,
    rain2hMm: round2(c.rain2hMm),
  }));

  return {
    observedAt: parseHkoStampToIso(updatedRaw),
    updatedRaw,
    endings,
    cells,
  };
}

/** Deterministic risk classification from +0..+2 h accumulated rainfall (mm). */
export function classifyFloodRisk(rain2hMm: number): { level: FloodRiskLevel; risk_score: number } {
  const mm = Math.max(0, Number(rain2hMm) || 0);
  const riskScore = round3(Math.max(0, Math.min(1, mm / FLOOD_RISK_HIGH_MM)));
  const level: FloodRiskLevel =
    mm >= FLOOD_RISK_HIGH_MM ? "high" : mm >= FLOOD_RISK_MEDIUM_MM ? "medium" : "low";
  return { level, risk_score: riskScore };
}

/** Sample a point against the +0..+2 h nowcast cells (500 m buffer mean, else nearest cell within 3 km). */
export function sampleNowcastAtPoint(
  lat: number,
  lon: number,
  cells: Nowcast2hCell[],
  bufferM = FLOOD_RISK_BUFFER_M,
  maxDistM = FLOOD_RISK_MAX_CELL_DIST_M,
): { rain2hMm: number; cellCount: number; cellDistanceM: number } | null {
  if (!Array.isArray(cells) || cells.length === 0) return null;
  let inBufSum = 0;
  let inBufCount = 0;
  let nearestCell: Nowcast2hCell | null = null;
  let nearestDist = Infinity;

  for (const c of cells) {
    const d = distMeters(lat, lon, c.lat, c.lon);
    if (d <= bufferM) {
      inBufSum += c.rain2hMm;
      inBufCount += 1;
    }
    if (d < nearestDist) {
      nearestDist = d;
      nearestCell = c;
    }
  }

  if (inBufCount > 0) {
    return {
      rain2hMm: round2(inBufSum / inBufCount),
      cellCount: inBufCount,
      cellDistanceM: Math.round(nearestDist),
    };
  }
  if (nearestCell && nearestDist <= maxDistM) {
    return {
      rain2hMm: round2(nearestCell.rain2hMm),
      cellCount: 1,
      cellDistanceM: Math.round(nearestDist),
    };
  }
  return null;
}

function cleanText(v: unknown): string {
  if (v == null) return "";
  return String(v)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" / ");
}

/** Normalize raw CSDI GeoJSON FeatureCollections for DSD blackspots & coastal low-lying areas. */
export function parseDsdSites(
  blackspotsFc: GeoJSON.FeatureCollection | null | undefined,
  lowLyingFc: GeoJSON.FeatureCollection | null | undefined,
): FloodSiteInput[] {
  const sites: FloodSiteInput[] = [];
  const bsFeats = Array.isArray(blackspotsFc?.features) ? blackspotsFc.features : [];
  for (let i = 0; i < bsFeats.length; i++) {
    const f = bsFeats[i];
    if (!f || f.geometry?.type !== "Point") continue;
    const coords = f.geometry.coordinates;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const recId = String(p["RECORD_ID"] ?? p["OBJECTID"] ?? i + 1).trim();
    sites.push({
      blackspot_id: `dsd-blackspot-${recId}`,
      site_kind: "blackspot",
      source_id: "dsd_flooding_blackspots",
      record_id: recId,
      name_en: cleanText(p["LOCATION_EN"]),
      name_tc: cleanText(p["LOCATION_TC"]),
      district_en: cleanText(p["DISTRICT_EN"]),
      district_tc: cleanText(p["DISTRICT_TC"]),
      lat,
      lon,
      scale: cleanText(p["FLOODING_BLACKSPOT_SCALE"]),
      cause_en: cleanText(p["CAUSE_OF_FLOODING_EN"]),
      cause_tc: cleanText(p["CAUSE_OF_FLOODING_TC"]),
      measures_en: cleanText(p["SHORT_TERM_MITIGATION_MEASURES_EN"]),
      measures_tc: cleanText(p["SHORT_TERM_MITIGATION_MEASURES_TC"]),
    });
  }

  const llFeats = Array.isArray(lowLyingFc?.features) ? lowLyingFc.features : [];
  for (let i = 0; i < llFeats.length; i++) {
    const f = llFeats[i];
    if (!f || f.geometry?.type !== "Point") continue;
    const coords = f.geometry.coordinates;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const recId = String(p["RECORD_ID"] ?? p["OBJECTID"] ?? i + 1).trim();
    sites.push({
      blackspot_id: `dsd-lowlying-${recId}`,
      site_kind: "low_lying",
      source_id: "dsd_low_lying_areas",
      record_id: recId,
      name_en: cleanText(p["LOCATION_EN"]),
      name_tc: cleanText(p["LOCATION_TC"]),
      district_en: cleanText(p["DISTRICT_EN"]),
      district_tc: cleanText(p["DISTRICT_TC"]),
      lat,
      lon,
      scale: "",
      cause_en: "Coastal low-lying or windy residential area (DSD)",
      cause_tc: "沿岸低窪或當風住宅地區（渠務署）",
      measures_en: cleanText(p["IMPROVEMENT_MEASURES_EN"]),
      measures_tc: cleanText(p["IMPROVEMENT_MEASURES_TC"]),
    });
  }
  return sites;
}

interface RhrreadLike {
  updateTime?: string;
  recordTime?: string;
  rainfall?: { data?: { place?: string; max?: number }[] };
}

function matchDistrictRain(rhrread: RhrreadLike | null | undefined, districtTc: string, districtEn: string): number | null {
  const rows = rhrread?.rainfall?.data;
  if (!Array.isArray(rows) || (!districtTc && !districtEn)) return null;
  const tc = districtTc.replace(/區$/, "");
  const en = districtEn.toLowerCase();
  for (const r of rows) {
    const place = String(r?.place ?? "");
    if ((tc && place.includes(tc)) || (en && place.toLowerCase().includes(en))) {
      const val = Number(r?.max);
      if (Number.isFinite(val)) return round1(val);
    }
  }
  return null;
}

function extractRainWarnings(warnsum: Record<string, unknown> | null | undefined): string[] {
  if (!warnsum || typeof warnsum !== "object") return [];
  return Object.keys(warnsum).filter((code) => RAIN_WARNING_CODES.has(code));
}

export interface BuildFloodRiskInput {
  nowcastCsv?: string | null;
  sites?: FloodSiteInput[] | FloodSitesFile | null;
  sitesObservedAt?: string | null;
  blackspotsObservedAt?: string | null;
  lowLyingObservedAt?: string | null;
  rhrread?: RhrreadLike | null;
  rhrreadObservedAt?: string | null;
  warnsum?: Record<string, unknown> | null;
  warnsumObservedAt?: string | null;
  nowIso?: string;
}

/** Build the deterministic D1 Flood Risk GeoJSON FeatureCollection. */
export function buildFloodRisk(input: BuildFloodRiskInput = {}): FloodRiskCollection {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const rawSites = input.sites;
  const siteList: FloodSiteInput[] = Array.isArray(rawSites)
    ? rawSites
    : rawSites && Array.isArray(rawSites.sites)
      ? rawSites.sites
      : [];

  const fileObj = !Array.isArray(rawSites) && rawSites ? rawSites : null;
  const bsObs =
    input.blackspotsObservedAt ??
    fileObj?.sources?.dsd_flooding_blackspots?.observedAt ??
    input.sitesObservedAt ??
    fileObj?.fetched_at ??
    null;
  const llObs =
    input.lowLyingObservedAt ??
    fileObj?.sources?.dsd_low_lying_areas?.observedAt ??
    input.sitesObservedAt ??
    fileObj?.fetched_at ??
    null;

  const nowcast = parseNowcast2hGrid(input.nowcastCsv);
  const rainWarnings = extractRainWarnings(input.warnsum);

  const bsCount = siteList.filter((s) => s.site_kind === "blackspot").length;
  const llCount = siteList.filter((s) => s.site_kind === "low_lying").length;

  const method: FloodRiskMethod = {
    id: FLOOD_RISK_METHOD_ID,
    buffer_m: FLOOD_RISK_BUFFER_M,
    horizon_hours: FLOOD_RISK_HORIZON_HOURS,
    medium_threshold_mm: FLOOD_RISK_MEDIUM_MM,
    high_threshold_mm: FLOOD_RISK_HIGH_MM,
    description_tc:
      `推算方法：取天文台格網降雨臨近預報未來 0–${FLOOD_RISK_HORIZON_HOURS} 小時累積雨量` +
      `（各點 ${FLOOD_RISK_BUFFER_M} 米內網格均值，無則取最近網格），按 ${FLOOD_RISK_HIGH_MM} 毫米標準化至 0–1；` +
      `<${FLOOD_RISK_MEDIUM_MM} 毫米為低（low）、${FLOOD_RISK_MEDIUM_MM}–<${FLOOD_RISK_HIGH_MM} 毫米為中（medium）、` +
      `≥${FLOOD_RISK_HIGH_MM} 毫米為高（high）。非渠務署或天文台官方水浸預報。`,
    description_en:
      `Estimated method: sums HKO gridded rainfall nowcast over +0–${FLOOD_RISK_HORIZON_HOURS} h ` +
      `(mean of grid cells within ${FLOOD_RISK_BUFFER_M} m, falling back to nearest cell) normalised 0–1 against ` +
      `${FLOOD_RISK_HIGH_MM} mm; <${FLOOD_RISK_MEDIUM_MM} mm = low, ` +
      `${FLOOD_RISK_MEDIUM_MM}–<${FLOOD_RISK_HIGH_MM} mm = medium, ` +
      `>=${FLOOD_RISK_HIGH_MM} mm = high. Not an official DSD or HKO flood forecast.`,
  };

  const methodSummary =
    `${FLOOD_RISK_METHOD_ID}: +0–${FLOOD_RISK_HORIZON_HOURS}h HKO gridded nowcast ` +
    `(${FLOOD_RISK_BUFFER_M} m buffer mean / nearest cell); ` +
    `<${FLOOD_RISK_MEDIUM_MM} mm low, ${FLOOD_RISK_MEDIUM_MM}–<${FLOOD_RISK_HIGH_MM} mm medium, >=${FLOOD_RISK_HIGH_MM} mm high`;

  const inputs: FloodRiskInputStamp[] = [
    {
      id: "hko_rain_nowcast",
      observedAt: nowcast.observedAt,
      horizons: nowcast.endings.length,
      cellCount: nowcast.cells.length,
    },
    {
      id: "dsd_flooding_blackspots",
      observedAt: bsObs,
      featureCount: bsCount,
    },
    {
      id: "dsd_low_lying_areas",
      observedAt: llObs,
      featureCount: llCount,
    },
  ];
  if (input.rhrread != null || input.rhrreadObservedAt) {
    inputs.push({
      id: "hko_rhrread",
      observedAt: input.rhrreadObservedAt ?? input.rhrread?.updateTime ?? input.rhrread?.recordTime ?? null,
    });
  }
  if (input.warnsum != null || input.warnsumObservedAt) {
    inputs.push({
      id: "hko_warnsum",
      observedAt: input.warnsumObservedAt ?? null,
    });
  }

  if (nowcast.cells.length === 0 || siteList.length === 0) {
    return {
      type: "FeatureCollection",
      estimated: true,
      label: { tc: "推算", en: "Estimated" },
      status: nowcast.cells.length === 0 ? "no_nowcast" : "no_sites",
      computed_at: nowIso,
      method,
      method_url: FLOOD_RISK_METHOD_URL,
      inputs,
      summary: { total: 0, high: 0, medium: 0, low: 0, max_rain_2h_mm: null },
      sites: [],
      features: [],
    };
  }

  const assessed: FloodRiskItem[] = [];
  for (const s of siteList) {
    const sample = sampleNowcastAtPoint(s.lat, s.lon, nowcast.cells);
    if (!sample) continue;
    const { level, risk_score } = classifyFloodRisk(sample.rain2hMm);
    const siteSourceId = s.source_id ?? (s.site_kind === "blackspot" ? "dsd_flooding_blackspots" : "dsd_low_lying_areas");
    const siteObs = siteSourceId === "dsd_flooding_blackspots" ? bsObs : llObs;
    const pointInputs: { id: string; observedAt: string | null }[] = [
      { id: "hko_rain_nowcast", observedAt: nowcast.observedAt },
      { id: siteSourceId, observedAt: siteObs },
    ];
    if (input.rhrread != null || input.rhrreadObservedAt) {
      pointInputs.push({
        id: "hko_rhrread",
        observedAt: input.rhrreadObservedAt ?? input.rhrread?.updateTime ?? input.rhrread?.recordTime ?? null,
      });
    }
    if (input.warnsum != null || input.warnsumObservedAt) {
      pointInputs.push({ id: "hko_warnsum", observedAt: input.warnsumObservedAt ?? null });
    }

    const districtTc = s.district_tc ?? "";
    const districtEn = s.district_en ?? "";
    const districtRainMm = matchDistrictRain(input.rhrread, districtTc, districtEn);
    const causeTc = s.cause_tc ?? "";
    const causeEn = s.cause_en ?? "";

    assessed.push({
      blackspot_id: s.blackspot_id,
      site_kind: s.site_kind,
      source_id: siteSourceId,
      name_en: s.name_en || s.name_tc || s.blackspot_id,
      name_tc: s.name_tc || s.name_en || s.blackspot_id,
      district_en: districtEn,
      district_tc: districtTc,
      lat: s.lat,
      lon: s.lon,
      level,
      risk_score,
      rain_2h_mm: round1(sample.rain2hMm),
      scale: s.scale ?? "",
      cause: causeEn || causeTc,
      cause_tc: causeTc,
      cause_en: causeEn,
      cell_count: sample.cellCount,
      cell_distance_m: sample.cellDistanceM,
      district_rain_mm: districtRainMm,
      active_rain_warnings: rainWarnings,
      computed_at: nowIso,
      estimated: true,
      label: { tc: "推算", en: "Estimated" },
      inputs: pointInputs,
      method: methodSummary,
      method_url: FLOOD_RISK_METHOD_URL,
    });
  }

  assessed.sort((a, b) => {
    const lr = LEVEL_RANK[b.level] - LEVEL_RANK[a.level];
    if (lr !== 0) return lr;
    if (b.rain_2h_mm !== a.rain_2h_mm) return b.rain_2h_mm - a.rain_2h_mm;
    const kr = (a.site_kind === "blackspot" ? 0 : 1) - (b.site_kind === "blackspot" ? 0 : 1);
    if (kr !== 0) return kr;
    return a.blackspot_id.localeCompare(b.blackspot_id);
  });

  let high = 0;
  let medium = 0;
  let low = 0;
  let maxRain = 0;
  for (const item of assessed) {
    if (item.level === "high") high += 1;
    else if (item.level === "medium") medium += 1;
    else low += 1;
    if (item.rain_2h_mm > maxRain) maxRain = item.rain_2h_mm;
  }

  const features: GeoJSON.Feature[] = assessed.map((item) => ({
    type: "Feature",
    id: item.blackspot_id,
    geometry: {
      type: "Point",
      coordinates: [item.lon, item.lat],
    },
    properties: {
      blackspot_id: item.blackspot_id,
      site_kind: item.site_kind,
      source_id: item.source_id,
      name_en: item.name_en,
      name_tc: item.name_tc,
      district_en: item.district_en,
      district_tc: item.district_tc,
      level: item.level,
      risk_score: item.risk_score,
      rain_2h_mm: item.rain_2h_mm,
      scale: item.scale,
      cause: item.cause,
      cause_tc: item.cause_tc,
      cause_en: item.cause_en,
      cell_count: item.cell_count,
      cell_distance_m: item.cell_distance_m,
      district_rain_mm: item.district_rain_mm,
      active_rain_warnings: item.active_rain_warnings,
      computed_at: item.computed_at,
      estimated: true,
      label: item.label,
      inputs: item.inputs,
      method: item.method,
      method_url: item.method_url,
    },
  }));

  return {
    type: "FeatureCollection",
    estimated: true,
    label: { tc: "推算", en: "Estimated" },
    status: assessed.length > 0 ? "ok" : "no_nowcast",
    computed_at: nowIso,
    method,
    method_url: FLOOD_RISK_METHOD_URL,
    inputs,
    summary: {
      total: assessed.length,
      high,
      medium,
      low,
      max_rain_2h_mm: assessed.length > 0 ? round1(maxRain) : null,
    },
    sites: assessed,
    features,
  };
}

// floodRisk.js — Deterministic Flood Risk derived layer (D1).
//
// Combines official HKSAR open datasets:
//   1. HKO Gridded Rainfall Nowcast (`hko_rain_nowcast`, 4 half-hourly horizons = +0..+2 h)
//   2. DSD Flooding Blackspots (`dsd_flooding_blackspots`, CSDI dsd_rcd_1728891975004_392, 4 sites)
//   3. DSD Coastal Low-lying / Windy Residential Areas (`dsd_low_lying_areas`, CSDI dsd_rcd_1728893209259_45363, 26 sites)
//   4. Optional context timestamps from HKO `hko_rhrread` and `hko_warnsum`
//
// Honesty guarantee:
//   - Deterministic only (zero LLM calls).
//   - Every output carries `estimated: true`, `label: { tc: "推算", en: "Estimated" }`,
//     declared thresholds in `method`, `computed_at`, and verbatim `inputs` (`id` + `observedAt`).
//   - Never presented as an official DSD or HKO flood forecast.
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

export const HKO_RAIN_NOWCAST_URL =
  "https://data.weather.gov.hk/weatherAPI/hko_data/F3/Gridded_rainfall_nowcast.csv";

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);

// Hong Kong bounding box with small margin for the ~2 km HKO nowcast grid.
const HK_MIN_LAT = 22.1;
const HK_MAX_LAT = 22.62;
const HK_MIN_LON = 113.78;
const HK_MAX_LON = 114.5;

const RAIN_WARNING_CODES = new Set(["WRAINA", "WRAINR", "WRAINB", "WFNTSA", "WL"]);

const LEVEL_RANK = { high: 3, medium: 2, low: 1 };

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function distMeters(lat1, lon1, lat2, lon2) {
  const dy = (lat2 - lat1) * M_PER_DEG_LAT;
  const dx = (lon2 - lon1) * M_PER_DEG_LON_HK;
  return Math.hypot(dx, dy);
}

/** Convert HKO compact HKT timestamp (`YYYYMMDDHHMM`) to ISO-8601 `+08:00`. */
export function parseHkoStampToIso(stamp) {
  const s = String(stamp || "").trim();
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`;
}

/** Parse HKO Gridded_rainfall_nowcast.csv and accumulate +0..+2 h rainfall per HK grid cell. */
export function parseNowcast2hGrid(csv) {
  if (typeof csv !== "string" || csv.trim().length === 0) {
    return { observedAt: null, updatedRaw: null, endings: [], cells: [] };
  }
  const lines = csv.split(/\r?\n/);
  const byEnding = new Map();
  let updatedRaw = null;

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw || raw.length < 18) continue;
    const cols = raw.split(",");
    if (cols.length < 5) continue;
    const updated = cols[0].trim();
    const ending = cols[1].trim();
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

  // Up to the first 4 chronological half-hourly horizons (+30, +60, +90, +120 min = 0..2 h).
  const endings = [...byEnding.keys()].sort().slice(0, 4);
  const accum = new Map();

  for (const ending of endings) {
    const frame = byEnding.get(ending);
    for (const [key, cell] of frame.entries()) {
      const existing = accum.get(key);
      if (existing) {
        existing.rain2hMm += cell.mm;
      } else {
        accum.set(key, { lat: cell.lat, lon: cell.lon, rain2hMm: cell.mm });
      }
    }
  }

  const cells = [...accum.values()].map((c) => ({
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
export function classifyFloodRisk(rain2hMm) {
  const mm = Math.max(0, Number(rain2hMm) || 0);
  const riskScore = round3(Math.max(0, Math.min(1, mm / FLOOD_RISK_HIGH_MM)));
  const level =
    mm >= FLOOD_RISK_HIGH_MM ? "high" : mm >= FLOOD_RISK_MEDIUM_MM ? "medium" : "low";
  return { level, risk_score: riskScore };
}

/** Sample a point against the +0..+2 h nowcast cells:
 *  mean of all cells within 500 m buffer; if none lie within 500 m (since HKO grid spacing is ~2 km),
 *  fall back to the nearest cell within 3 km. Returns null if no grid cell is within 3 km. */
export function sampleNowcastAtPoint(lat, lon, cells, bufferM = FLOOD_RISK_BUFFER_M, maxDistM = FLOOD_RISK_MAX_CELL_DIST_M) {
  if (!Array.isArray(cells) || cells.length === 0) return null;
  let inBufSum = 0;
  let inBufCount = 0;
  let nearestCell = null;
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

function cleanText(v) {
  if (v == null) return "";
  return String(v)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" / ");
}

/** Normalize raw CSDI GeoJSON FeatureCollections for DSD blackspots & coastal low-lying areas. */
export function parseDsdSites(blackspotsFc, lowLyingFc) {
  const sites = [];
  const bsFeats = Array.isArray(blackspotsFc?.features) ? blackspotsFc.features : [];
  for (let i = 0; i < bsFeats.length; i++) {
    const f = bsFeats[i];
    const coords = f?.geometry?.coordinates;
    if (f?.geometry?.type !== "Point" || !Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = f.properties || {};
    const recId = String(p.RECORD_ID ?? p.OBJECTID ?? i + 1).trim();
    sites.push({
      blackspot_id: `dsd-blackspot-${recId}`,
      site_kind: "blackspot",
      source_id: "dsd_flooding_blackspots",
      record_id: recId,
      name_en: cleanText(p.LOCATION_EN),
      name_tc: cleanText(p.LOCATION_TC),
      district_en: cleanText(p.DISTRICT_EN),
      district_tc: cleanText(p.DISTRICT_TC),
      lat,
      lon,
      scale: cleanText(p.FLOODING_BLACKSPOT_SCALE),
      cause_en: cleanText(p.CAUSE_OF_FLOODING_EN),
      cause_tc: cleanText(p.CAUSE_OF_FLOODING_TC),
      measures_en: cleanText(p.SHORT_TERM_MITIGATION_MEASURES_EN),
      measures_tc: cleanText(p.SHORT_TERM_MITIGATION_MEASURES_TC),
    });
  }

  const llFeats = Array.isArray(lowLyingFc?.features) ? lowLyingFc.features : [];
  for (let i = 0; i < llFeats.length; i++) {
    const f = llFeats[i];
    const coords = f?.geometry?.coordinates;
    if (f?.geometry?.type !== "Point" || !Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = f.properties || {};
    const recId = String(p.RECORD_ID ?? p.OBJECTID ?? i + 1).trim();
    sites.push({
      blackspot_id: `dsd-lowlying-${recId}`,
      site_kind: "low_lying",
      source_id: "dsd_low_lying_areas",
      record_id: recId,
      name_en: cleanText(p.LOCATION_EN),
      name_tc: cleanText(p.LOCATION_TC),
      district_en: cleanText(p.DISTRICT_EN),
      district_tc: cleanText(p.DISTRICT_TC),
      lat,
      lon,
      scale: "",
      cause_en: "Coastal low-lying or windy residential area (DSD)",
      cause_tc: "沿岸低窪或當風住宅地區（渠務署）",
      measures_en: cleanText(p.IMPROVEMENT_MEASURES_EN),
      measures_tc: cleanText(p.IMPROVEMENT_MEASURES_TC),
    });
  }
  return sites;
}

function matchDistrictRain(rhrread, districtTc, districtEn) {
  const rows = rhrread?.rainfall?.data;
  if (!Array.isArray(rows) || (!districtTc && !districtEn)) return null;
  const tc = (districtTc || "").replace(/區$/, "");
  const en = (districtEn || "").toLowerCase();
  for (const r of rows) {
    const place = String(r?.place || "");
    if ((tc && place.includes(tc)) || (en && place.toLowerCase().includes(en))) {
      const val = Number(r?.max);
      if (Number.isFinite(val)) return round1(val);
    }
  }
  return null;
}

function extractRainWarnings(warnsum) {
  if (!warnsum || typeof warnsum !== "object") return [];
  return Object.keys(warnsum).filter((code) => RAIN_WARNING_CODES.has(code));
}

/** Decide whether Worker pulse should recompute D1 flood risk on its 12-minute cadence. */
export function shouldRecomputeFloodRisk(previousFloodRisk, nowDate = new Date(), cadenceMs = FLOOD_RISK_CADENCE_MS) {
  if (!previousFloodRisk || typeof previousFloodRisk !== "object") return true;
  const prevMs = Date.parse(previousFloodRisk.computed_at || "");
  if (!Number.isFinite(prevMs)) return true;
  const nowMs = nowDate instanceof Date ? nowDate.getTime() : Date.parse(String(nowDate));
  if (!Number.isFinite(nowMs)) return true;
  return nowMs - prevMs >= cadenceMs;
}

/** Build the deterministic D1 Flood Risk GeoJSON FeatureCollection. */
export function buildFloodRisk({
  nowcastCsv = "",
  sites = [],
  sitesObservedAt = null,
  blackspotsObservedAt = null,
  lowLyingObservedAt = null,
  rhrread = null,
  rhrreadObservedAt = null,
  warnsum = null,
  warnsumObservedAt = null,
  nowIso = new Date().toISOString(),
} = {}) {
  const siteList = Array.isArray(sites) ? sites : Array.isArray(sites?.sites) ? sites.sites : [];
  const bsObs =
    blackspotsObservedAt ??
    sites?.sources?.dsd_flooding_blackspots?.observedAt ??
    sitesObservedAt ??
    sites?.fetched_at ??
    null;
  const llObs =
    lowLyingObservedAt ??
    sites?.sources?.dsd_low_lying_areas?.observedAt ??
    sitesObservedAt ??
    sites?.fetched_at ??
    null;

  const nowcast = parseNowcast2hGrid(nowcastCsv);
  const rainWarnings = extractRainWarnings(warnsum);

  const bsCount = siteList.filter((s) => s.site_kind === "blackspot").length;
  const llCount = siteList.filter((s) => s.site_kind === "low_lying").length;

  const method = {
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

  const inputs = [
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
  if (rhrread !== null || rhrreadObservedAt) {
    inputs.push({
      id: "hko_rhrread",
      observedAt: rhrreadObservedAt ?? rhrread?.updateTime ?? rhrread?.recordTime ?? null,
    });
  }
  if (warnsum !== null || warnsumObservedAt) {
    inputs.push({
      id: "hko_warnsum",
      observedAt: warnsumObservedAt ?? null,
    });
  }

  // Epistemic honesty: missing nowcast or missing sites -> empty output, never fabricated lows.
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

  const assessed = [];
  for (const s of siteList) {
    const sample = sampleNowcastAtPoint(s.lat, s.lon, nowcast.cells);
    if (!sample) continue;
    const { level, risk_score } = classifyFloodRisk(sample.rain2hMm);
    const siteSourceId = s.source_id || (s.site_kind === "blackspot" ? "dsd_flooding_blackspots" : "dsd_low_lying_areas");
    const siteObs = siteSourceId === "dsd_flooding_blackspots" ? bsObs : llObs;
    const pointInputs = [
      { id: "hko_rain_nowcast", observedAt: nowcast.observedAt },
      { id: siteSourceId, observedAt: siteObs },
    ];
    if (rhrread !== null || rhrreadObservedAt) {
      pointInputs.push({
        id: "hko_rhrread",
        observedAt: rhrreadObservedAt ?? rhrread?.updateTime ?? rhrread?.recordTime ?? null,
      });
    }
    if (warnsum !== null || warnsumObservedAt) {
      pointInputs.push({ id: "hko_warnsum", observedAt: warnsumObservedAt ?? null });
    }

    const districtRainMm = matchDistrictRain(rhrread, s.district_tc, s.district_en);
    const causeTc = s.cause_tc || "";
    const causeEn = s.cause_en || "";

    assessed.push({
      blackspot_id: s.blackspot_id,
      site_kind: s.site_kind,
      source_id: siteSourceId,
      name_en: s.name_en || s.name_tc || s.blackspot_id,
      name_tc: s.name_tc || s.name_en || s.blackspot_id,
      district_en: s.district_en || "",
      district_tc: s.district_tc || "",
      lat: s.lat,
      lon: s.lon,
      level,
      risk_score,
      rain_2h_mm: round1(sample.rain2hMm),
      scale: s.scale || "",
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

  // Deterministic ordering: high -> medium -> low, then higher 2h rain, then blackspots first, then id.
  assessed.sort((a, b) => {
    const lr = (LEVEL_RANK[b.level] || 0) - (LEVEL_RANK[a.level] || 0);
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

  const features = assessed.map((item) => ({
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

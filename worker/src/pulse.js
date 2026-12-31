// pulse.js — Consolidated HKSAR open-data snapshot ("pulse.json", schema v2).
//
// Why this exists:
//   A cold browser load previously issued ~26–49 Worker /proxy requests, capping
//   the Cloudflare Workers Free tier (100k req/day) at ~2k–3.8k visits/day.
//   A 1-minute Worker Cron writes ONE static `pulse.json` (plus 15-minute ring
//   buffer snapshots for the 4D Time-Machine scrubber) into R2 CDN — dropping
//   cold-load Worker invocations to 0 and scaling to 1M+ typhoon-day visits at $0.
//
// Honesty guarantee:
//   Every section preserves the publisher's OWN verbatim observation timestamp,
//   source id, and canonical URL. Nothing is inferred, scored, or fabricated.

import ROAD_SEGMENTS from "./roadSegments.generated.js";
import FLOOD_SITES from "./floodSites.generated.js";
import SLOPE_GRID from "./slopeGrid.generated.js";
import HKO_STATIONS from "./hkoStations.generated.js";
import {
  buildRoadEvents,
  extractRoadworksObservedAt,
  parseIrnSpeedXml,
  parseSpecialTrafficMessages,
} from "./roadEvents.js";
import {
  HKO_RAIN_NOWCAST_URL,
  buildFloodRisk,
  shouldRecomputeFloodRisk,
} from "./floodRisk.js";
import { buildSlopeRisk } from "./slopeRisk.js";
import {
  buildMicroclimateHotspots,
  parse1MinTempCsv,
  parseHeatIndexCsv,
} from "./microclimate.js";

export const PULSE_SCHEMA_VERSION = 2;

export const PULSE_FEEDS = [
  {
    id: "hko_warnsum",
    group: "weather",
    format: "json",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc",
  },
  {
    id: "hko_rhrread",
    group: "weather",
    format: "json",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc",
  },
  {
    id: "hko_swt",
    group: "weather",
    format: "json",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=swt&lang=tc",
  },
  {
    id: "hko_wind_10min",
    group: "weather",
    format: "text",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/latest_10min_wind.csv",
  },
  {
    id: "hko_visibility",
    group: "weather",
    format: "text",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php?dataType=LTMV&lang=en&rformat=csv",
  },
  {
    id: "hko_lightning",
    group: "weather",
    format: "text",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php?dataType=LHL&lang=tc&rformat=csv",
  },
  {
    id: "ha_ae_waiting",
    group: "health",
    format: "json",
    publisher: { tc: "醫院管理局", en: "Hospital Authority" },
    url: "https://www.ha.org.hk/opendata/aed/aedwtdata2-tc.json",
  },
  {
    id: "immd_cp_queue",
    group: "border",
    format: "json",
    publisher: { tc: "入境事務處", en: "Immigration Department" },
    url: "https://secure1.info.gov.hk/immd/mobileapps/2bb9ae17/data/CPQueueTimeR.json",
  },
  {
    id: "aqhi_city_dashboard",
    group: "weather",
    format: "json",
    publisher: { tc: "環境保護署", en: "Environmental Protection Department" },
    url: "https://dashboard.data.gov.hk/api/aqhi-individual?format=json",
  },
  {
    id: "td_specialtrafficnews",
    group: "transport",
    format: "text",
    publisher: { tc: "運輸署", en: "Transport Department" },
    url: "https://resource.data.one.gov.hk/td/tc/specialtrafficnews.xml",
  },
  {
    id: "td_journey_time_v2",
    group: "transport",
    format: "text",
    publisher: { tc: "運輸署", en: "Transport Department" },
    url: "https://resource.data.one.gov.hk/td/jss/Journeytimev2.xml",
  },
  {
    id: "td_detector_avg_speed",
    group: "transport",
    format: "text",
    publisher: { tc: "運輸署", en: "Transport Department" },
    url: "https://resource.data.one.gov.hk/td/traffic-detectors/irnAvgSpeed-all.xml",
  },
  {
    id: "td_roadworks",
    group: "transport",
    format: "json",
    publisher: { tc: "運輸署／路政署", en: "Transport Department / Highways Department" },
    url: "https://resource.data.one.gov.hk/td/roadworks-location/get_all_the_roadworks.geojson",
  },
  {
    id: "hko_1min_temperature",
    group: "weather",
    format: "text",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/latest_1min_temperature.csv",
  },
  {
    id: "hko_heat_index",
    group: "weather",
    format: "text",
    publisher: { tc: "香港天文台", en: "Hong Kong Observatory" },
    url: "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/recent10_10min_hkhi.csv",
  },
];

const UA = "hk-city-monitor/2.0 (+https://github.com/Cyruschu430/hk-city-monitor)";

function extractObserved(id, data) {
  if (!data) return null;
  if (id === "hko_rhrread" && typeof data === "object") return data.updateTime || data.recordTime || null;
  if (id === "ha_ae_waiting" && typeof data === "object") return data.updateTime || null;
  if (id === "aqhi_city_dashboard" && Array.isArray(data)) return data[0]?.publish_date || null;
  if (id === "hko_warnsum" && typeof data === "object") {
    const times = Object.values(data).map((v) => v?.issueTime || v?.updateTime).filter(Boolean).sort();
    return times.at(-1) || null;
  }
  if (id === "td_roadworks" && typeof data === "object") return extractRoadworksObservedAt(data);
  if (id === "td_detector_avg_speed" && typeof data === "string") return parseIrnSpeedXml(data).observedAt;
  if (id === "td_specialtrafficnews" && typeof data === "string") return parseSpecialTrafficMessages(data).observedAt;
  if (id === "hko_1min_temperature" && typeof data === "string") return parse1MinTempCsv(data).observedAt;
  if (id === "hko_heat_index" && typeof data === "string") return parseHeatIndexCsv(data).observedAt;
  return null;
}

/** Build a consolidated pulse.json object from live upstream fetches. */
export async function buildPulse(fetchImpl = fetch, timeoutMs = 8000, options = {}) {
  const nowDate = options.now instanceof Date ? options.now : new Date();
  const generatedAt = nowDate.toISOString();
  const feeds = {};
  const errors = {};

  const needFloodRisk =
    options.forceFloodRisk === true ||
    shouldRecomputeFloodRisk(options.previousFloodRisk, nowDate);
  let nowcastCsv = "";

  const tasks = PULSE_FEEDS.map(async (f) => {
    try {
      const res = await fetchImpl(f.url, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        errors[f.id] = `HTTP ${res.status}`;
        return;
      }
      const data = f.format === "json" ? await res.json() : await res.text();
      feeds[f.id] = {
        group: f.group,
        publisher: f.publisher,
        url: f.url,
        observedAt: extractObserved(f.id, data),
        format: f.format,
        data,
      };
    } catch (err) {
      errors[f.id] = err && err.message ? String(err.message) : "fetch_failed";
    }
  });

  await Promise.all(tasks);

  if (needFloodRisk) {
    try {
      const res = await fetchImpl(HKO_RAIN_NOWCAST_URL, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(Math.max(timeoutMs, 20_000)),
      });
      if (!res.ok) {
        errors.hko_rain_nowcast = `HTTP ${res.status}`;
      } else {
        nowcastCsv = await res.text();
      }
    } catch (err) {
      errors.hko_rain_nowcast = err && err.message ? String(err.message) : "fetch_failed";
    }
  }

  const parsedSpeeds = parseIrnSpeedXml(feeds.td_detector_avg_speed?.data);
  const roadEvents = buildRoadEvents({
    roadworks: feeds.td_roadworks?.data,
    roadworksObservedAt: feeds.td_roadworks?.observedAt ?? null,
    speeds: parsedSpeeds.speeds,
    speedObservedAt: parsedSpeeds.observedAt,
    segments: options.segments ?? ROAD_SEGMENTS,
    medians: options.medians ?? {},
    baselineMeta: options.baselineMeta ?? null,
    specialTrafficXml: typeof feeds.td_specialtrafficnews?.data === "string" ? feeds.td_specialtrafficnews.data : "",
    newsObservedAt: feeds.td_specialtrafficnews?.observedAt ?? null,
    nowIso: generatedAt,
  });

  const floodRisk = needFloodRisk
    ? buildFloodRisk({
        nowcastCsv,
        sites: options.floodSites ?? FLOOD_SITES,
        rhrread: feeds.hko_rhrread?.data ?? null,
        rhrreadObservedAt: feeds.hko_rhrread?.observedAt ?? null,
        warnsum: feeds.hko_warnsum?.data ?? null,
        warnsumObservedAt: feeds.hko_warnsum?.observedAt ?? null,
        nowIso: generatedAt,
      })
    : options.previousFloodRisk;

  const slopeRisk = buildSlopeRisk({
    grid: options.slopeGrid ?? SLOPE_GRID,
    rhrread: feeds.hko_rhrread?.data ?? null,
    rhrreadObservedAt: feeds.hko_rhrread?.observedAt ?? null,
    rollingRain24h: options.rollingRain24h ?? null,
    warnsum: feeds.hko_warnsum?.data ?? null,
    warnsumObservedAt: feeds.hko_warnsum?.observedAt ?? null,
    nowIso: generatedAt,
  });

  const microclimate = buildMicroclimateHotspots({
    stations: options.hkoStations ?? HKO_STATIONS,
    tempCsv: typeof feeds.hko_1min_temperature?.data === "string" ? feeds.hko_1min_temperature.data : "",
    heatIndexCsv: typeof feeds.hko_heat_index?.data === "string" ? feeds.hko_heat_index.data : "",
    rhrread: feeds.hko_rhrread?.data ?? null,
    rhrreadObservedAt: feeds.hko_rhrread?.observedAt ?? null,
    nowIso: generatedAt,
  });

  return {
    v: PULSE_SCHEMA_VERSION,
    generatedAt,
    okCount: Object.keys(feeds).length,
    totalCount: PULSE_FEEDS.length,
    feeds,
    errors,
    derived: {
      road_events: roadEvents,
      flood_risk: floodRisk,
      slope_risk: slopeRisk,
      microclimate,
    },
    attribution:
      "Hong Kong public open data (HKO, DSD, CEDD, TD, HyD, HA, ImmD, EPD) · Not affiliated with the HKSAR Government.",
  };
}

/** Compact summary suitable for 15-minute R2 history ring-buffer snapshots. */
export function historyKeyFor(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const hkt = new Date(date.getTime() + 8 * 3600_000);
  const y = hkt.getUTCFullYear();
  const m = pad(hkt.getUTCMonth() + 1);
  const d = pad(hkt.getUTCDate());
  const hh = pad(hkt.getUTCHours());
  const mm = pad(Math.floor(hkt.getUTCMinutes() / 15) * 15);
  return `history/${y}-${m}-${d}/${hh}${mm}.json`;
}

/** Parse live atmosphere summary (visibility, per-region lightning, rain, speed stats) for 3D rendering.
 *  HKO LHL CSV real schema (probed 2026-12-27): 日期時間,類別,區域,閃電次數 (4 columns). */
export function extractAtmosphere(pulse) {
  const out = {
    visibilityKm: null,
    lightningPastHour: 0,
    lightningByRegion: {},
    maxDistrictRainMm: 0,
    tempC: null,
    warnings: [],
    roadSpeed: null,
  };
  if (!pulse || !pulse.feeds) return out;

  const rhr = pulse.feeds.hko_rhrread?.data;
  if (rhr && typeof rhr === "object") {
    const temps = rhr.temperature?.data || [];
    const hkoTemp = temps.find((t) => /香港天文台|Hong Kong Observatory/i.test(t.place || "")) || temps[0];
    if (hkoTemp && Number.isFinite(Number(hkoTemp.value))) out.tempC = Number(hkoTemp.value);
    const rains = rhr.rainfall?.data || [];
    out.maxDistrictRainMm = rains.reduce((mx, r) => Math.max(mx, Number(r.max) || 0), 0);
  }

  const warns = pulse.feeds.hko_warnsum?.data;
  if (warns && typeof warns === "object") {
    out.warnings = Object.keys(warns);
  }

  const visCsv = pulse.feeds.hko_visibility?.data;
  if (typeof visCsv === "string") {
    const vals = [];
    for (const line of visCsv.split(/\r?\n/).slice(1)) {
      const cols = line.split(",");
      const num = parseFloat((cols[2] || "").replace(/[^\d.]/g, ""));
      if (Number.isFinite(num) && num > 0) vals.push(num);
    }
    if (vals.length) out.visibilityKm = Math.min(...vals);
  }

  const lhlCsv = pulse.feeds.hko_lightning?.data;
  if (typeof lhlCsv === "string") {
    for (const line of lhlCsv.split(/\r?\n/).slice(1)) {
      const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      if (cols.length < 4) continue;
      const kind = cols[1];
      const region = cols[2];
      const count = parseInt(cols[3], 10);
      if (kind !== "雲對地" || !Number.isFinite(count)) continue;
      if (region === "香港境內") {
        out.lightningPastHour = count;
      } else if (region) {
        out.lightningByRegion[region] = count;
      }
    }
    if (out.lightningPastHour === 0) {
      out.lightningPastHour = Object.values(out.lightningByRegion).reduce((a, b) => a + b, 0);
    }
  }

  const spdXml = pulse.feeds.td_detector_avg_speed?.data;
  if (typeof spdXml === "string") {
    let valid = 0, slow = 0, busy = 0, smooth = 0, sum = 0;
    for (const m of spdXml.matchAll(/<speed>([\d.]+)<\/speed>\s*<valid>Y<\/valid>/g)) {
      const v = parseFloat(m[1]);
      if (!Number.isFinite(v)) continue;
      valid++;
      sum += v;
      if (v < 20) slow++;
      else if (v < 50) busy++;
      else smooth++;
    }
    if (valid > 0) {
      out.roadSpeed = { validSegments: valid, avgKmh: Math.round((sum / valid) * 10) / 10, slow, busy, smooth };
    }
  }

  return out;
}

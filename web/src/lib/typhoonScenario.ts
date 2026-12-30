// typhoonScenario.ts — D4 Typhoon Scenario Panel (pure assembly, no new derived computation).
//
// Assembles ONLY registered sources:
//   - hko_warnsum (HKO Weather Warnings)
//   - hko_swt (HKO Special Weather Tips)
//   - dsd_low_lying_areas (26 DSD coastal low-lying / windy areas from data/dsd_flood_sites.json)
//     + optional pre-computed D1 flood_risk output (always retaining 推算 / Estimated label)
//   - mardep_typhoon_shelters (14 MD designated typhoon shelters, hk-md-hydro-typhoon-shelters)
//   - hkkf_eta / sunferry_eta (Ferry ETA)
//   - hkia_flights (HKIA flight disruptions)
//   - ha_ae_waiting (Hospital Authority A&E waiting times)
//
// Epistemic honesty rules:
//   - Pure assembly: zero new predictive / interpolated scores.
//   - If D1 derived flood-risk output is displayed, every mention keeps 推算 / Estimated.
//   - Every card keeps its own publisher timestamp verbatim (HKT YYYY-MM-DD HH:mm).
//   - Empty or failed feeds render honest empty / unavailable states — never fabricated zeros.

import { HK_DISTRICTS, type HkDistrict } from "../data/hk_districts.ts";
import { hkWallTime } from "./format.ts";
import { parseHkChineseDate, type AeRow, type WarnEntry } from "./parsers.ts";
import type { FloodRiskCollection, FloodRiskItem, FloodSitesFile } from "./floodRisk.ts";
import type { ListItem } from "./render.ts";

// --- Official lookups for deterministic assembly (no guessing) ---------------

/** Official Traditional Chinese names for the 14 Marine Department typhoon shelters
 *  designated under Cap. 313D (CSDI mardep_rcd_1730971403590_9667 only publishes OBJNAM in EN). */
export const TYPHOON_SHELTER_TC: Record<string, string> = {
  "Aberdeen West Typhoon Shelter": "香港仔西避風塘",
  "Aberdeen South Typhoon Shelter": "香港仔南避風塘",
  "Causeway Bay Typhoon Shelter": "銅鑼灣避風塘",
  "Shau Kei Wan Typhoon Shelter": "筲箕灣避風塘",
  "Cheung Chau Typhoon Shelter": "長洲避風塘",
  "Hei Ling Chau Typhoon Shelter": "喜靈洲避風塘",
  "Kwun Tong Typhoon Shelter": "觀塘避風塘",
  "New Yau Ma Tei Typhoon Shelter": "新油麻地避風塘",
  "Rambler Channel Typhoon Shelter": "藍巴勒海峽避風塘",
  "Sam Ka Tsuen Typhoon Shelter": "三家村避風塘",
  "Shuen Wan Typhoon Shelter": "船灣避風塘",
  "To Kwa Wan Typhoon Shelter": "土瓜灣避風塘",
  "Tuen Mun Typhoon Shelter": "屯門避風塘",
  "Yim Tin Tsai Typhoon Shelter": "鹽田仔避風塘",
};

/** Official HKSAR district assignment for the 26 DSD coastal low-lying / windy areas
 *  (CSDI dsd_rcd_1728893209259_45363 omits a DISTRICT column). */
export const LOW_LYING_DISTRICT_TC: Record<string, string> = {
  "dsd-lowlying-1": "屯門區",
  "dsd-lowlying-2": "屯門區",
  "dsd-lowlying-3": "元朗區",
  "dsd-lowlying-4": "元朗區",
  "dsd-lowlying-5": "北區",
  "dsd-lowlying-6": "北區",
  "dsd-lowlying-7": "荃灣區",
  "dsd-lowlying-8": "沙田區",
  "dsd-lowlying-9": "大埔區",
  "dsd-lowlying-10": "大埔區",
  "dsd-lowlying-11": "西貢區",
  "dsd-lowlying-12": "西貢區",
  "dsd-lowlying-13": "西貢區",
  "dsd-lowlying-14": "觀塘區",
  "dsd-lowlying-15": "東區",
  "dsd-lowlying-16": "南區",
  "dsd-lowlying-17": "南區",
  "dsd-lowlying-18": "南區",
  "dsd-lowlying-19": "離島區",
  "dsd-lowlying-20": "離島區",
  "dsd-lowlying-21": "離島區",
  "dsd-lowlying-22": "離島區",
  "dsd-lowlying-23": "離島區",
  "dsd-lowlying-24": "中西區",
  "dsd-lowlying-25": "離島區",
  "dsd-lowlying-26": "離島區",
};

/** Official HKSAR district for each Hospital Authority public A&E hospital. */
export const HA_HOSPITAL_DISTRICT_TC: Record<string, string> = {
  "雅麗氏何妙齡那打素醫院": "大埔區",
  "明愛醫院": "深水埗區",
  "廣華醫院": "油尖旺區",
  "北區醫院": "北區",
  "北大嶼山醫院": "離島區",
  "東區尤德夫人那打素醫院": "東區",
  "博愛醫院": "元朗區",
  "威爾斯親王醫院": "沙田區",
  "瑪嘉烈醫院": "葵青區",
  "伊利沙伯醫院": "油尖旺區",
  "瑪麗醫院": "南區",
  "律敦治醫院": "灣仔區",
  "長洲醫院": "離島區",
  "天水圍醫院": "元朗區",
  "將軍澳醫院": "西貢區",
  "屯門醫院": "屯門區",
  "基督教聯合醫院": "觀塘區",
  "仁濟醫院": "荃灣區",
};

/** Bilingual English names for HA hospitals (for EN mode). */
const HA_HOSPITAL_EN: Record<string, string> = {
  "雅麗氏何妙齡那打素醫院": "Alice Ho Miu Ling Nethersole Hosp.",
  "明愛醫院": "Caritas Medical Centre",
  "廣華醫院": "Kwong Wah Hospital",
  "北區醫院": "North District Hospital",
  "北大嶼山醫院": "North Lantau Hospital",
  "東區尤德夫人那打素醫院": "Pamela Youde Nethersole Eastern",
  "博愛醫院": "Pok Oi Hospital",
  "威爾斯親王醫院": "Prince of Wales Hospital",
  "瑪嘉烈醫院": "Princess Margaret Hospital",
  "伊利沙伯醫院": "Queen Elizabeth Hospital",
  "瑪麗醫院": "Queen Mary Hospital",
  "律敦治醫院": "Ruttonjee Hospital",
  "長洲醫院": "St John Hospital",
  "天水圍醫院": "Tin Shui Wai Hospital",
  "將軍澳醫院": "Tseung Kwan O Hospital",
  "屯門醫院": "Tuen Mun Hospital",
  "基督教聯合醫院": "United Christian Hospital",
  "仁濟醫院": "Yan Chai Hospital",
};

// --- Input & Output Types ----------------------------------------------------

export interface SwtItem {
  desc: string;
  updateTime?: string;
}

export interface TyphoonShelter {
  id: string;
  name_en: string;
  name_tc: string;
  inform: string;
  lat: number;
  lon: number;
}

export interface HkkfRouteStatus {
  route_id: number;
  name_tc: string;
  name_en: string;
  origin_tc: string;
  origin_en: string;
  destination_tc: string;
  destination_en: string;
  nextEtaIso: string | null;
  etaCount: number;
  generatedTimestamp: string | null;
}

export interface HkiaFlightEntry {
  time: string;
  flight: { no: string }[];
  status: string;
  origin?: string[];
  destination?: string[];
}

export interface HkiaDayPayload {
  date: string;
  list: HkiaFlightEntry[];
  lastUpdatedTime?: string;
}

export interface FeedState<T> {
  status: "ok" | "unavailable" | "error";
  data: T | null;
  observedAt?: string | null;
  error?: string;
}

export interface TyphoonScenarioInputs {
  warnsum: FeedState<Record<string, WarnEntry>>;
  swt: FeedState<SwtItem[]>;
  dsdSites: FeedState<FloodSitesFile>;
  /** Optional pre-computed D1 derived flood-risk output (never recomputed here). */
  floodRisk?: FloodRiskCollection | null;
  shelters: FeedState<GeoJSON.FeatureCollection>;
  hkkf: FeedState<HkkfRouteStatus[]>;
  sunferry: {
    status: "ok" | "empty" | "unavailable" | "error";
    activeCount?: number;
    observedAt?: string | null;
    note?: string;
  };
  flights: FeedState<HkiaDayPayload[]>;
  aeWaiting: FeedState<{ waitTime: AeRow[]; updateTime?: string }>;
  districtQuery?: string;
  lang: "tc" | "en";
}

export interface TyphoonScenarioCard {
  id: string;
  kind: "warnings" | "swt" | "low_lying" | "shelters" | "ferry" | "flights" | "ae" | "district";
  sourceIds: string[];
  title: string;
  sub: string;
  time: string;
  observedAt: string | null;
  empty: boolean;
  estimated: boolean;
  ok: boolean;
  icon: string;
  href?: string;
}

export interface TyphoonDistrictRow {
  district_tc: string;
  district_en: string;
  lowLyingCount: number;
  lowLyingNames: string[];
  d1High: number;
  d1Medium: number;
  d1Present: boolean;
  nearestShelter: { name_tc: string; name_en: string; distanceKm: number } | null;
  aeHospitals: { name_tc: string; name_en: string; wait: string }[];
  ferryRoutes: { name_tc: string; name_en: string; nextEta: string | null; etaCount: number }[];
}

export interface TyphoonScenarioOutput {
  cards: TyphoonScenarioCard[];
  districts: TyphoonDistrictRow[];
  items: ListItem[];
  observedAt: Date | null;
  shelters: TyphoonShelter[];
}

// --- Pure Helpers ------------------------------------------------------------

export function parseTimestamp(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const zh = parseHkChineseDate(s);
  if (zh) return zh;
  let norm = s;
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(norm)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(norm);
    if (m) norm = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}+08:00`;
  }
  const d = new Date(norm);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatPublisherStamp(publisher: string, raw: string | Date | null | undefined, emptyLabel: string): string {
  const d = raw instanceof Date ? raw : parseTimestamp(raw);
  if (!d) return `${publisher} · ${emptyLabel}`;
  return `${publisher} · ${hkWallTime(d)}`;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Extract centroid [lat, lon] from GeoJSON Point, Polygon, or MultiPolygon. */
export function geometryCentroid(geom: GeoJSON.Geometry | null | undefined): { lat: number; lon: number } | null {
  if (!geom) return null;
  if (geom.type === "Point") {
    const lon = geom.coordinates[0];
    const lat = geom.coordinates[1];
    return typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon)
      ? { lat, lon }
      : null;
  }
  let sumLon = 0;
  let sumLat = 0;
  let n = 0;
  const addRing = (ring: GeoJSON.Position[]) => {
    const first = ring[0];
    const last = ring[ring.length - 1];
    const len =
      ring.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]
        ? ring.length - 1
        : ring.length;
    for (let i = 0; i < len; i++) {
      const pt = ring[i];
      if (!pt) continue;
      const lon = pt[0];
      const lat = pt[1];
      if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      sumLon += lon;
      sumLat += lat;
      n++;
    }
  };
  if (geom.type === "Polygon" && geom.coordinates[0]) {
    addRing(geom.coordinates[0]);
  } else if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      if (poly[0]) addRing(poly[0]);
    }
  }
  if (n === 0) return null;
  return { lat: sumLat / n, lon: sumLon / n };
}

export function extractTyphoonShelters(fc: GeoJSON.FeatureCollection | null | undefined): TyphoonShelter[] {
  const out: TyphoonShelter[] = [];
  for (const f of fc?.features ?? []) {
    const c = geometryCentroid(f.geometry);
    if (!c) continue;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const nameEn = String(p["OBJNAM"] ?? p["name_en"] ?? p["Name_en"] ?? "").trim();
    if (!nameEn) continue;
    const nameTc = String(p["name_tc"] ?? p["Name_tc"] ?? TYPHOON_SHELTER_TC[nameEn] ?? nameEn).trim();
    const id = String(p["OBJECTID"] ?? f.id ?? out.length + 1);
    const inform = String(p["INFORM"] ?? "").trim();
    out.push({ id, name_en: nameEn, name_tc: nameTc, inform, lat: c.lat, lon: c.lon });
  }
  return out;
}

export function findNearestShelter(
  lat: number,
  lon: number,
  shelters: TyphoonShelter[],
): { shelter: TyphoonShelter; distanceKm: number } | null {
  if (shelters.length === 0) return null;
  let best: TyphoonShelter = shelters[0]!;
  let bestDist = haversineKm(lat, lon, best.lat, best.lon);
  for (let i = 1; i < shelters.length; i++) {
    const s = shelters[i]!;
    const d = haversineKm(lat, lon, s.lat, s.lon);
    if (d < bestDist) {
      best = s;
      bestDist = d;
    }
  }
  return { shelter: best, distanceKm: Math.round(bestDist * 10) / 10 };
}

function nearestDistrict(lat: number, lon: number): HkDistrict {
  let best = HK_DISTRICTS[0]!;
  let bestDist = haversineKm(lat, lon, best.lat, best.lon);
  for (let i = 1; i < HK_DISTRICTS.length; i++) {
    const d = HK_DISTRICTS[i]!;
    const km = haversineKm(lat, lon, d.lat, d.lon);
    if (km < bestDist) {
      best = d;
      bestDist = km;
    }
  }
  return best;
}

function districtForLowLying(site: { blackspot_id: string; district_tc?: string; lat: number; lon: number }): HkDistrict {
  const mappedTc = LOW_LYING_DISTRICT_TC[site.blackspot_id] ?? site.district_tc ?? "";
  if (mappedTc) {
    const hit = HK_DISTRICTS.find((d) => d.tc === mappedTc || d.tc.replace(/區$/, "") === mappedTc.replace(/區$/, ""));
    if (hit) return hit;
  }
  return nearestDistrict(site.lat, site.lon);
}

function districtsForFerryRoute(route: HkkfRouteStatus): string[] {
  const joined = `${route.origin_tc} ${route.destination_tc} ${route.origin_en} ${route.destination_en}`;
  const out = new Set<string>();
  if (/中環|Central/i.test(joined)) out.add("中西區");
  if (/榕樹灣|索罟灣|坪洲|喜靈洲|長洲|梅窩|大澳|Yung Shue Wan|Sok Kwu Wan|Peng Chau|Hei Ling Chau|Cheung Chau|Mui Wo/i.test(joined)) {
    out.add("離島區");
  }
  return [...out];
}

const DISRUPTION_RE = /cancel|delay|divert|suspend|取消|延誤|轉飛|暫停/i;

export function summarizeFlightDisruptions(days: HkiaDayPayload[] | null | undefined): {
  totalChecked: number;
  cancelled: number;
  delayed: number;
  otherDisrupted: number;
  samples: string[];
  observedAt: Date | null;
} {
  let totalChecked = 0;
  let cancelled = 0;
  let delayed = 0;
  let otherDisrupted = 0;
  const samples: string[] = [];
  let latest: Date | null = null;

  for (const day of days ?? []) {
    const lu = parseTimestamp(day.lastUpdatedTime);
    if (lu && (!latest || lu > latest)) latest = lu;
    for (const f of day.list ?? []) {
      totalChecked++;
      const status = (f.status ?? "").trim();
      if (!status || !DISRUPTION_RE.test(status)) continue;
      if (/cancel|取消/i.test(status)) cancelled++;
      else if (/delay|延誤/i.test(status)) delayed++;
      else otherDisrupted++;
      if (samples.length < 3) {
        const code = (f.flight ?? []).map((x) => x.no).filter(Boolean).join("/");
        samples.push(`${code || "—"} (${status})`);
      }
    }
  }
  return { totalChecked, cancelled, delayed, otherDisrupted, samples, observedAt: latest };
}

function fmtShortEta(iso: string | null): string | null {
  const d = parseTimestamp(iso);
  if (!d) return null;
  return hkWallTime(d).slice(11, 16);
}

// --- Main Assembly Function --------------------------------------------------

export function buildTyphoonScenario(inputs: TyphoonScenarioInputs): TyphoonScenarioOutput {
  const tc = inputs.lang === "tc";
  const estBadge = tc ? "推算" : "Estimated";
  const cards: TyphoonScenarioCard[] = [];
  const allDates: Date[] = [];
  const pushDate = (d: Date | null) => {
    if (d && Number.isFinite(d.getTime())) allDates.push(d);
  };

  // 1. HKO Weather Warnings (hko_warnsum)
  const warnPub = tc ? "天文台 warnsum" : "HKO warnsum";
  const warnEntries =
    inputs.warnsum.status === "ok" && inputs.warnsum.data ? Object.values(inputs.warnsum.data) : [];
  const warnTimes = warnEntries
    .map((w) => parseTimestamp(w.updateTime ?? w.issueTime))
    .filter((d): d is Date => d !== null);
  const warnLatest = warnTimes.length ? new Date(Math.max(...warnTimes.map((d) => d.getTime()))) : null;
  pushDate(warnLatest);

  if (inputs.warnsum.status !== "ok") {
    cards.push({
      id: "warnsum",
      kind: "warnings",
      sourceIds: ["hko_warnsum"],
      title: tc ? "天氣警告：未能讀取" : "Weather Warnings: unavailable",
      sub: inputs.warnsum.error ?? (tc ? "天文台來源暫無回應" : "HKO warnings feed unavailable"),
      time: `${warnPub} · ${tc ? "來源無回應" : "feed unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "warn",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/warning.html",
    });
  } else if (warnEntries.length === 0) {
    cards.push({
      id: "warnsum",
      kind: "warnings",
      sourceIds: ["hko_warnsum"],
      title: tc ? "天氣警告：現時無生效天氣警告" : "Weather Warnings: None in force",
      sub: tc ? "天文台未有發出熱帶氣旋、暴雨或其他天氣警告" : "No tropical cyclone, rainstorm, or other weather warnings active",
      time: `${warnPub} · ${tc ? "無生效警告（來源無時間戳）" : "no active warning (no stamp)"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "typhoon",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/warning.html",
    });
  } else {
    const names = warnEntries.map((w) => (w.type ? `${w.name}（${w.type}）` : w.name));
    const hasTc = warnEntries.some((w) => /TC|熱帶氣旋|風球|烈風|暴風|颶風/i.test(`${w.code} ${w.name} ${w.type ?? ""}`));
    cards.push({
      id: "warnsum",
      kind: "warnings",
      sourceIds: ["hko_warnsum"],
      title: tc ? `天氣警告（${warnEntries.length} 項生效）：${names.join("、")}` : `Weather Warnings (${warnEntries.length} active): ${names.join(", ")}`,
      sub: tc ? "資料來源：香港天文台實時天氣警告一覽" : "Source: Hong Kong Observatory live warnings summary",
      time: formatPublisherStamp(warnPub, warnLatest, tc ? "無發佈時間" : "no timestamp"),
      observedAt: warnLatest ? warnLatest.toISOString() : null,
      empty: false,
      estimated: false,
      ok: false,
      icon: hasTc ? "typhoon" : "warn",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/warning.html",
    });
  }

  // 2. HKO Special Weather Tips (hko_swt)
  const swtPub = tc ? "天文台 swt" : "HKO swt";
  const swtItems = inputs.swt.status === "ok" && Array.isArray(inputs.swt.data) ? inputs.swt.data : [];
  const swtTimes = swtItems
    .map((s) => parseTimestamp(s.updateTime))
    .filter((d): d is Date => d !== null);
  const swtLatest = swtTimes.length ? new Date(Math.max(...swtTimes.map((d) => d.getTime()))) : null;
  pushDate(swtLatest);

  if (inputs.swt.status !== "ok") {
    cards.push({
      id: "swt",
      kind: "swt",
      sourceIds: ["hko_swt"],
      title: tc ? "特別天氣提示：未能讀取" : "Special Weather Tips: unavailable",
      sub: inputs.swt.error ?? (tc ? "天文台特別天氣提示來源暫無回應" : "HKO SWT feed unavailable"),
      time: `${swtPub} · ${tc ? "來源無回應" : "feed unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "warn",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/swt.htm",
    });
  } else if (swtItems.length === 0) {
    cards.push({
      id: "swt",
      kind: "swt",
      sourceIds: ["hko_swt"],
      title: tc ? "特別天氣提示：現時無特別天氣提示" : "Special Weather Tips: None active",
      sub: tc ? "天文台現時未有發出特別天氣提示" : "No Special Weather Tips issued by HKO",
      time: `${swtPub} · ${tc ? "無生效提示（來源無時間戳）" : "none active (no stamp)"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wind",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/swt.htm",
    });
  } else {
    const first = swtItems[0]!.desc;
    const more = swtItems.length > 1 ? (tc ? `（另 ${swtItems.length - 1} 項）` : ` (+${swtItems.length - 1} more)`) : "";
    cards.push({
      id: "swt",
      kind: "swt",
      sourceIds: ["hko_swt"],
      title: tc ? `特別天氣提示（${swtItems.length} 項）${more}` : `Special Weather Tips (${swtItems.length})${more}`,
      sub: first,
      time: formatPublisherStamp(swtPub, swtLatest, tc ? "無發佈時間" : "no timestamp"),
      observedAt: swtLatest ? swtLatest.toISOString() : null,
      empty: false,
      estimated: false,
      ok: false,
      icon: "warn",
      href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/swt.htm",
    });
  }

  // 3. DSD Coastal Low-lying / Windy Residential Areas (26 points) + optional D1 flood_risk
  const dsdPub = tc ? "渠務署 CSDI" : "DSD CSDI";
  const allSites = inputs.dsdSites.status === "ok" && inputs.dsdSites.data ? inputs.dsdSites.data.sites ?? [] : [];
  const lowLyingSites = allSites.filter((s) => s.site_kind === "low_lying");
  const dsdRawTs =
    inputs.dsdSites.data?.sources?.dsd_low_lying_areas?.observedAt ??
    inputs.dsdSites.data?.fetched_at ??
    inputs.dsdSites.observedAt ??
    null;
  const dsdObserved = parseTimestamp(dsdRawTs);
  pushDate(dsdObserved);

  const d1 = inputs.floodRisk && inputs.floodRisk.status === "ok" ? inputs.floodRisk : null;
  const d1ById = new Map<string, FloodRiskItem>();
  if (d1) {
    for (const s of d1.sites ?? []) {
      if (s.site_kind === "low_lying") d1ById.set(s.blackspot_id, s);
    }
  }
  const d1NowcastTs = d1
    ? parseTimestamp(d1.inputs.find((i) => i.id === "hko_rain_nowcast")?.observedAt ?? d1.computed_at)
    : null;
  pushDate(d1NowcastTs);

  if (inputs.dsdSites.status !== "ok" || lowLyingSites.length === 0) {
    cards.push({
      id: "low_lying",
      kind: "low_lying",
      sourceIds: ["dsd_low_lying_areas"],
      title: tc ? "沿岸低窪／當風住宅區：未有資料" : "Coastal Low-lying Areas: no data",
      sub: inputs.dsdSites.error ?? (tc ? "未能載入渠務署沿岸低窪地點清單" : "DSD coastal low-lying dataset unavailable"),
      time: `${dsdPub} · ${tc ? "無資料" : "unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wave",
    });
  } else if (d1 && d1ById.size > 0) {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const s of d1ById.values()) {
      if (s.level === "high") high++;
      else if (s.level === "medium") medium++;
      else low++;
    }
    const nowcastStamp = formatPublisherStamp(
      tc ? `D1 ${estBadge} HKO nowcast` : `D1 ${estBadge} HKO nowcast`,
      d1NowcastTs,
      tc ? "無時間" : "n/a",
    );
    cards.push({
      id: "low_lying",
      kind: "low_lying",
      sourceIds: ["dsd_low_lying_areas", "hko_rain_nowcast"],
      title: tc
        ? `沿岸低窪／當風區（${lowLyingSites.length} 點）· [${estBadge}] 高 ${high} · 中 ${medium} · 低 ${low}`
        : `Coastal Low-lying (${lowLyingSites.length} sites) · [${estBadge}] High ${high} · Med ${medium} · Low ${low}`,
      sub: tc
        ? `引用 D1 降雨臨近預報水浸風險（${estBadge}，非官方預報）；下方按分區列出各點與最近避風塘`
        : `Shows pre-computed D1 rain-nowcast flood risk (${estBadge}, not an official forecast); grouped by district below`,
      time: `${formatPublisherStamp(dsdPub, dsdObserved, tc ? "靜態快照" : "snapshot")} · ${nowcastStamp}`,
      observedAt: (d1NowcastTs ?? dsdObserved)?.toISOString() ?? null,
      empty: false,
      estimated: true,
      ok: high === 0 && medium === 0,
      icon: high > 0 ? "warn" : "wave",
    });
  } else {
    cards.push({
      id: "low_lying",
      kind: "low_lying",
      sourceIds: ["dsd_low_lying_areas"],
      title: tc
        ? `沿岸低窪／當風區：${lowLyingSites.length} 個渠務署參考點`
        : `Coastal Low-lying Areas: ${lowLyingSites.length} DSD reference sites`,
      sub: tc
        ? "未有 D1 降雨推算資料（僅列出渠務署官方低窪點，不作風險推算）"
        : "No D1 rainfall nowcast estimate loaded (showing official DSD sites only; no risk invented)",
      time: formatPublisherStamp(dsdPub, dsdObserved, tc ? "靜態快照" : "snapshot"),
      observedAt: dsdObserved ? dsdObserved.toISOString() : null,
      empty: false,
      estimated: false,
      ok: true,
      icon: "wave",
    });
  }

  // 4. Marine Department Typhoon Shelters (mardep_typhoon_shelters / hk-md-hydro-typhoon-shelters)
  const mdPub = tc ? "海事處 CSDI" : "MD CSDI";
  const shelters = inputs.shelters.status === "ok" ? extractTyphoonShelters(inputs.shelters.data) : [];
  const shelterObs = parseTimestamp(inputs.shelters.observedAt);
  pushDate(shelterObs);

  if (inputs.shelters.status !== "ok" || shelters.length === 0) {
    cards.push({
      id: "shelters",
      kind: "shelters",
      sourceIds: ["mardep_typhoon_shelters"],
      title: tc ? "海事處避風塘：未能讀取" : "MD Typhoon Shelters: unavailable",
      sub: inputs.shelters.error ?? (tc ? "未能載入海事處避風塘空間數據（hk-md-hydro-typhoon-shelters）" : "Unable to load Marine Dept. typhoon shelters (hk-md-hydro-typhoon-shelters)"),
      time: `${mdPub} · ${tc ? "來源無回應" : "feed unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wave",
      href: "https://data.gov.hk/en-data/dataset/hk-md-hydro-typhoon-shelters",
    });
  } else {
    cards.push({
      id: "shelters",
      kind: "shelters",
      sourceIds: ["mardep_typhoon_shelters"],
      title: tc
        ? `海事處指定避風塘：${shelters.length} 個（靜態空間參考）`
        : `Marine Dept. Typhoon Shelters: ${shelters.length} designated sites (static)`,
      sub: tc
        ? "已按直線距離配對各分區最近避風塘（最高限速 5 節；可於圖層清單開啟「海事處避風塘」）"
        : "Matched to each district by nearest centroid (5-knot speed limit; toggle Typhoon shelters layer on map)",
      time: formatPublisherStamp(mdPub, shelterObs, tc ? "靜態參考（CSDI）" : "static reference (CSDI)"),
      observedAt: shelterObs ? shelterObs.toISOString() : null,
      empty: false,
      estimated: false,
      ok: true,
      icon: "wave",
      href: "https://data.gov.hk/en-data/dataset/hk-md-hydro-typhoon-shelters",
    });
  }

  // 5. Ferry ETA (hkkf_eta + sunferry_eta)
  const hkkfPub = tc ? "港九小輪" : "HKKF";
  const hkkfRoutes = inputs.hkkf.status === "ok" && Array.isArray(inputs.hkkf.data) ? inputs.hkkf.data : [];
  const hkkfDates = [
    parseTimestamp(inputs.hkkf.observedAt),
    ...hkkfRoutes.map((r) => parseTimestamp(r.generatedTimestamp)),
  ].filter((d): d is Date => d !== null);
  const hkkfLatest = hkkfDates.length ? new Date(Math.max(...hkkfDates.map((d) => d.getTime()))) : null;
  pushDate(hkkfLatest);

  const sfObs = parseTimestamp(inputs.sunferry.observedAt);
  pushDate(sfObs);
  const sfNote =
    inputs.sunferry.status === "ok"
      ? tc
        ? `新渡輪 ${inputs.sunferry.activeCount ?? 0} 班 ETA`
        : `Sun Ferry ${inputs.sunferry.activeCount ?? 0} ETAs`
      : inputs.sunferry.note ??
        (tc ? "新渡輪（sunferry_eta）：無實時資料" : "Sun Ferry (sunferry_eta): unavailable");

  if (inputs.hkkf.status !== "ok" && inputs.sunferry.status !== "ok") {
    const hkkfReason =
      inputs.hkkf.status === "unavailable"
        ? tc
          ? "需要 Worker 代理（未設定 VITE_WORKER_BASE）"
          : "Worker proxy required (VITE_WORKER_BASE not set)"
        : inputs.hkkf.error ?? (tc ? "未能讀取" : "unavailable");
    cards.push({
      id: "ferry",
      kind: "ferry",
      sourceIds: ["hkkf_eta", "sunferry_eta"],
      title: tc ? "渡輪實時 ETA：現時無資料" : "Ferry ETA: unavailable",
      sub: `${tc ? "港九小輪" : "HKKF"}: ${hkkfReason} · ${sfNote}`,
      time: `${hkkfPub} · ${inputs.hkkf.status === "unavailable" ? (tc ? "未能讀取" : "unavailable") : (tc ? "來源無回應" : "feed unavailable")}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wave",
    });
  } else {
    const withEta = hkkfRoutes.filter((r) => r.etaCount > 0);
    const routeSummary = hkkfRoutes
      .map((r) => {
        const nm = tc ? r.name_tc : r.name_en;
        const tStr = fmtShortEta(r.nextEtaIso);
        return tStr ? `${nm} ${tStr}` : `${nm} (${tc ? "無即將班次" : "no upcoming"})`;
      })
      .join(" · ");
    const stampParts = [formatPublisherStamp(hkkfPub, hkkfLatest, tc ? "無時間戳" : "no timestamp")];
    if (inputs.sunferry.status === "ok") {
      stampParts.push(formatPublisherStamp(tc ? "新渡輪" : "Sun Ferry", sfObs, tc ? "無時間戳" : "no timestamp"));
    }
    cards.push({
      id: "ferry",
      kind: "ferry",
      sourceIds: ["hkkf_eta", "sunferry_eta"],
      title: tc
        ? `渡輪 ETA：港九小輪 ${withEta.length}/${hkkfRoutes.length} 條線有即將班次`
        : `Ferry ETA: HKKF ${withEta.length}/${hkkfRoutes.length} routes with upcoming sailings`,
      sub: `${routeSummary || (tc ? "港九小輪現時無班次資料" : "No HKKF route data")} · ${sfNote}`,
      time: stampParts.join(" · "),
      observedAt: (hkkfLatest ?? sfObs)?.toISOString() ?? null,
      empty: hkkfRoutes.length === 0 && inputs.sunferry.status !== "ok",
      estimated: false,
      ok: withEta.length > 0 || hkkfRoutes.length === 0,
      icon: "wave",
      href: "https://www.hkkfeta.com/opendata/route",
    });
  }

  // 6. HKIA Flights (hkia_flights)
  const hkiaPub = tc ? "機管局 HKIA" : "HKIA";
  if (inputs.flights.status !== "ok" || !inputs.flights.data) {
    const reason =
      inputs.flights.status === "unavailable"
        ? tc
          ? "需要 Worker 代理（未設定 VITE_WORKER_BASE）"
          : "Worker proxy required (VITE_WORKER_BASE not set)"
        : inputs.flights.error ?? (tc ? "機管局航班來源暫無回應" : "HKIA flights feed unavailable");
    cards.push({
      id: "flights",
      kind: "flights",
      sourceIds: ["hkia_flights"],
      title: tc ? "機場航班受影響情況：未有實時資料" : "Airport Flight Disruptions: unavailable",
      sub: reason,
      time: `${hkiaPub} · ${tc ? "未能讀取" : "unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wind",
      href: "https://www.hongkongairport.com/tc/flights/arrivals/passenger.page",
    });
  } else {
    const fsum = summarizeFlightDisruptions(inputs.flights.data);
    pushDate(fsum.observedAt);
    const disrupted = fsum.cancelled + fsum.delayed + fsum.otherDisrupted;
    const isEmpty = fsum.totalChecked === 0;
    cards.push({
      id: "flights",
      kind: "flights",
      sourceIds: ["hkia_flights"],
      title: isEmpty
        ? tc
          ? "機場航班受影響情況：現時無航班紀錄"
          : "Airport Flight Disruptions: no flights listed"
        : disrupted > 0
          ? tc
            ? `機場航班受影響：取消 ${fsum.cancelled} · 延誤 ${fsum.delayed}${fsum.otherDisrupted ? ` · 其他 ${fsum.otherDisrupted}` : ""}（已查 ${fsum.totalChecked} 班）`
            : `Flight Disruptions: ${fsum.cancelled} cancelled · ${fsum.delayed} delayed${fsum.otherDisrupted ? ` · ${fsum.otherDisrupted} other` : ""} (${fsum.totalChecked} checked)`
          : tc
            ? `機場航班：未見取消或延誤（已查 ${fsum.totalChecked} 班）`
            : `Airport Flights: No cancellations/delays (${fsum.totalChecked} checked)`,
      sub:
        fsum.samples.length > 0
          ? `${tc ? "例子" : "Examples"}: ${fsum.samples.join(" · ")}`
          : tc
            ? "資料來源：香港國際機場實時航班資訊"
            : "Source: Hong Kong International Airport live flight feed",
      time: formatPublisherStamp(hkiaPub, fsum.observedAt, tc ? "無發佈時間" : "no timestamp"),
      observedAt: fsum.observedAt ? fsum.observedAt.toISOString() : null,
      empty: isEmpty,
      estimated: false,
      ok: disrupted === 0,
      icon: disrupted > 0 ? "warn" : "wind",
      href: "https://www.hongkongairport.com/tc/flights/arrivals/passenger.page",
    });
  }

  // 7. Hospital Authority A&E Waiting Times (ha_ae_waiting)
  const haPub = tc ? "醫管局 HA" : "HA A&E";
  const haRows = inputs.aeWaiting.status === "ok" && inputs.aeWaiting.data ? inputs.aeWaiting.data.waitTime ?? [] : [];
  const haObs = parseTimestamp(inputs.aeWaiting.data?.updateTime ?? inputs.aeWaiting.observedAt);
  pushDate(haObs);

  if (inputs.aeWaiting.status !== "ok" || haRows.length === 0) {
    cards.push({
      id: "ae",
      kind: "ae",
      sourceIds: ["ha_ae_waiting"],
      title: tc ? "急症室輪候時間：未能讀取" : "A&E Waiting Times: unavailable",
      sub: inputs.aeWaiting.error ?? (tc ? "醫管局急症室來源暫無回應或無紀錄" : "HA A&E waiting feed unavailable or empty"),
      time: `${haPub} · ${tc ? "來源無回應" : "feed unavailable"}`,
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "warn",
      href: "https://www.ha.org.hk/visitor/ha_visitor_index.asp?Content_ID=235504&Lang=CHIB5",
    });
  } else {
    const parseMins = (s: string): number => {
      const h = /([\d.]+)\s*小時/.exec(s);
      if (h) return Math.round(Number(h[1]) * 60);
      const m = /(\d+)\s*分鐘/.exec(s);
      if (m) return Number(m[1]);
      return 0;
    };
    const sorted = [...haRows].sort((a, b) => parseMins(b.t45p50) - parseMins(a.t45p50));
    const top = sorted.slice(0, 3);
    const maxMins = top[0] ? parseMins(top[0].t45p50) : 0;
    const topTxt = top
      .map((r) => `${tc ? r.hospName : HA_HOSPITAL_EN[r.hospName] ?? r.hospName} ${r.t45p50}`)
      .join(" · ");
    cards.push({
      id: "ae",
      kind: "ae",
      sourceIds: ["ha_ae_waiting"],
      title: tc
        ? `急症室輪候（${haRows.length} 間公立醫院，最長 ${top[0]?.t45p50 ?? "—"}）`
        : `A&E Waiting (${haRows.length} public hospitals, longest ${top[0]?.t45p50 ?? "—"})`,
      sub: `${tc ? "輪候最長" : "Longest"}: ${topTxt}`,
      time: formatPublisherStamp(haPub, haObs, tc ? "無發佈時間" : "no timestamp"),
      observedAt: haObs ? haObs.toISOString() : null,
      empty: false,
      estimated: false,
      ok: maxMins <= 120,
      icon: maxMins > 240 ? "warn" : "wind",
      href: "https://www.ha.org.hk/visitor/ha_visitor_index.asp?Content_ID=235504&Lang=CHIB5",
    });
  }

  // --- Per-District Assembly -------------------------------------------------
  const lowByDistrict = new Map<string, typeof lowLyingSites>();
  for (const s of lowLyingSites) {
    const d = districtForLowLying(s);
    const arr = lowByDistrict.get(d.tc) ?? [];
    arr.push(s);
    lowByDistrict.set(d.tc, arr);
  }

  const aeByDistrict = new Map<string, { name_tc: string; name_en: string; wait: string }[]>();
  for (const r of haRows) {
    const dtc = HA_HOSPITAL_DISTRICT_TC[r.hospName];
    if (!dtc) continue;
    const arr = aeByDistrict.get(dtc) ?? [];
    arr.push({ name_tc: r.hospName, name_en: HA_HOSPITAL_EN[r.hospName] ?? r.hospName, wait: r.t45p50 });
    aeByDistrict.set(dtc, arr);
  }

  const ferryByDistrict = new Map<string, { name_tc: string; name_en: string; nextEta: string | null; etaCount: number }[]>();
  for (const r of hkkfRoutes) {
    for (const dtc of districtsForFerryRoute(r)) {
      const arr = ferryByDistrict.get(dtc) ?? [];
      arr.push({ name_tc: r.name_tc, name_en: r.name_en, nextEta: fmtShortEta(r.nextEtaIso), etaCount: r.etaCount });
      ferryByDistrict.set(dtc, arr);
    }
  }

  const districtRows: TyphoonDistrictRow[] = [];
  for (const dist of HK_DISTRICTS) {
    const spots = lowByDistrict.get(dist.tc) ?? [];
    const aeHosp = aeByDistrict.get(dist.tc) ?? [];
    const ferries = ferryByDistrict.get(dist.tc) ?? [];
    // Compute nearest shelter relative to the mean of this district's low-lying sites (if any) or district centroid
    const refLat = spots.length ? spots.reduce((a, s) => a + s.lat, 0) / spots.length : dist.lat;
    const refLon = spots.length ? spots.reduce((a, s) => a + s.lon, 0) / spots.length : dist.lon;
    const nearest = findNearestShelter(refLat, refLon, shelters);

    let d1High = 0;
    let d1Medium = 0;
    let d1Present = false;
    const lowNames: string[] = [];
    for (const s of spots) {
      const baseName = tc ? s.name_tc || s.name_en : s.name_en || s.name_tc;
      const d1Item = d1ById.get(s.blackspot_id);
      if (d1Item) {
        d1Present = true;
        if (d1Item.level === "high") d1High++;
        else if (d1Item.level === "medium") d1Medium++;
        const lvl =
          d1Item.level === "high"
            ? tc ? "高" : "HIGH"
            : d1Item.level === "medium"
              ? tc ? "中" : "MED"
              : tc ? "低" : "LOW";
        lowNames.push(`${baseName} [${estBadge}:${lvl} ${d1Item.rain_2h_mm.toFixed(1)}mm]`);
      } else {
        lowNames.push(baseName);
      }
    }

    // Only emit district rows when at least one source has data for this district
    if (spots.length === 0 && !nearest && aeHosp.length === 0 && ferries.length === 0) continue;

    districtRows.push({
      district_tc: dist.tc,
      district_en: dist.en,
      lowLyingCount: spots.length,
      lowLyingNames: lowNames,
      d1High,
      d1Medium,
      d1Present,
      nearestShelter: nearest
        ? {
            name_tc: nearest.shelter.name_tc,
            name_en: nearest.shelter.name_en,
            distanceKm: nearest.distanceKm,
          }
        : null,
      aeHospitals: aeHosp,
      ferryRoutes: ferries,
    });
  }

  // Sort: D1 high/medium estimated risk first, then most DSD coastal low-lying spots, then ferry/A&E presence
  districtRows.sort(
    (a, b) =>
      b.d1High - a.d1High ||
      b.d1Medium - a.d1Medium ||
      b.lowLyingCount - a.lowLyingCount ||
      b.ferryRoutes.length - a.ferryRoutes.length ||
      b.aeHospitals.length - a.aeHospitals.length ||
      a.district_en.localeCompare(b.district_en),
  );

  const q = (inputs.districtQuery ?? "").trim().toLowerCase();
  const filteredDistricts = q
    ? districtRows.filter((d) => {
        const hay = [
          d.district_tc,
          d.district_en,
          ...d.lowLyingNames,
          d.nearestShelter?.name_tc ?? "",
          d.nearestShelter?.name_en ?? "",
          ...d.aeHospitals.map((h) => `${h.name_tc} ${h.name_en}`),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
    : districtRows;

  for (const d of filteredDistricts) {
    const dName = tc ? d.district_tc : d.district_en;
    const headParts: string[] = [dName];
    if (d.lowLyingCount > 0) {
      const riskTag = d.d1Present
        ? tc
          ? `（${estBadge} 高${d.d1High}/中${d.d1Medium}）`
          : ` (${estBadge} H${d.d1High}/M${d.d1Medium})`
        : "";
      headParts.push(tc ? `低窪 ${d.lowLyingCount} 點${riskTag}` : `${d.lowLyingCount} low-lying${riskTag}`);
    }
    if (d.nearestShelter) {
      const shName = tc ? d.nearestShelter.name_tc : d.nearestShelter.name_en;
      headParts.push(tc ? `最近避風塘：${shName} (${d.nearestShelter.distanceKm} km)` : `Nearest shelter: ${shName} (${d.nearestShelter.distanceKm} km)`);
    }

    const subParts: string[] = [];
    if (d.lowLyingNames.length > 0) {
      const shown = d.lowLyingNames.slice(0, 3).join(tc ? "、" : ", ");
      const extra = d.lowLyingNames.length > 3 ? (tc ? ` 等 ${d.lowLyingNames.length} 點` : ` +${d.lowLyingNames.length - 3}`) : "";
      subParts.push(`${tc ? "低窪區" : "Low-lying"}: ${shown}${extra}`);
    }
    if (d.ferryRoutes.length > 0) {
      const fTxt = d.ferryRoutes
        .slice(0, 2)
        .map((r) => `${tc ? r.name_tc : r.name_en} ${r.nextEta ?? (tc ? "無即將班次" : "no ETA")}`)
        .join(" / ");
      subParts.push(`${tc ? "渡輪" : "Ferry"}: ${fTxt}`);
    }
    if (d.aeHospitals.length > 0) {
      const aTxt = d.aeHospitals.map((h) => `${tc ? h.name_tc : h.name_en} ${h.wait}`).join(" / ");
      subParts.push(`${tc ? "急症室" : "A&E"}: ${aTxt}`);
    }

    const stampParts: string[] = [];
    const srcIds: string[] = [];
    if (d.lowLyingCount > 0) {
      srcIds.push("dsd_low_lying_areas");
      stampParts.push(formatPublisherStamp(dsdPub, dsdObserved, tc ? "靜態" : "static"));
      if (d.d1Present) {
        srcIds.push("hko_rain_nowcast");
        stampParts.push(formatPublisherStamp(`D1 ${estBadge}`, d1NowcastTs, tc ? "無時間" : "n/a"));
      }
    }
    if (d.nearestShelter) {
      srcIds.push("mardep_typhoon_shelters");
      stampParts.push(formatPublisherStamp(mdPub, shelterObs, tc ? "靜態參考" : "static"));
    }
    if (d.ferryRoutes.length > 0) {
      srcIds.push("hkkf_eta");
      stampParts.push(formatPublisherStamp(hkkfPub, hkkfLatest, tc ? "無時間" : "n/a"));
    }
    if (d.aeHospitals.length > 0) {
      srcIds.push("ha_ae_waiting");
      stampParts.push(formatPublisherStamp(haPub, haObs, tc ? "無時間" : "n/a"));
    }

    cards.push({
      id: `district-${d.district_en.toLowerCase().replace(/\s+/g, "-")}`,
      kind: "district",
      sourceIds: srcIds,
      title: headParts.join(" · "),
      sub: subParts.join(" ｜ ") || (tc ? "此區現時無低窪點或急症室紀錄" : "No low-lying spots or A&E hospital in this district"),
      time: stampParts.join(" · "),
      observedAt: (d.d1Present ? d1NowcastTs : null)?.toISOString() ?? (haObs ?? dsdObserved)?.toISOString() ?? null,
      empty: false,
      estimated: d.d1Present,
      ok: d.d1High === 0 && d.d1Medium === 0 && warnEntries.length === 0,
      icon: d.d1High > 0 ? "warn" : d.lowLyingCount > 0 ? "wave" : "typhoon",
    });
  }

  if (q && filteredDistricts.length === 0) {
    cards.push({
      id: "district-none",
      kind: "district",
      sourceIds: [],
      title: tc ? `找不到符合「${inputs.districtQuery}」嘅分區` : `No district matching "${inputs.districtQuery}"`,
      sub: tc ? "請清空搜尋框以顯示全港 18 區" : "Clear search box to show all districts",
      time: tc ? "分區篩選 · 0 結果" : "District filter · 0 matches",
      observedAt: null,
      empty: true,
      estimated: false,
      ok: true,
      icon: "wind",
    });
  }

  const items: ListItem[] = cards.map((c) => ({
    title: c.title,
    sub: c.sub,
    time: c.time,
    ok: c.ok,
    icon: c.icon,
    href: c.href,
  }));

  const observedAt = allDates.length ? new Date(Math.max(...allDates.map((d) => d.getTime()))) : null;
  return { cards, districts: filteredDistricts, items, observedAt, shelters };
}

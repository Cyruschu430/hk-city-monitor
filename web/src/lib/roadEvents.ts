// roadEvents.ts — TypeScript Road Event Chain types, deterministic builder, and UI helpers.
//
// Mirrors worker/src/roadEvents.js so the front end can consume `pulse.derived.road_events`
// directly (zero extra upstream calls) OR compute deterministically in tests / forks.
//
// Epistemic honesty:
//   - Always labelled 推算 / Estimated (`estimated: true`).
//   - Carries exact input source ids, verbatim observation timestamps, and declared thresholds.
//   - No roadworks -> no events (never invents a road closure from slow traffic alone).

import { parseIrnSpeedXml } from "./trafficSpeed.ts";

export const ROAD_EVENT_RADIUS_M = 300;
export const ROAD_EVENT_DROP_RATIO = 0.85;
export const ROAD_EVENT_MIN_DROP_KMH = 5;
export const BASELINE_WINDOW_DAYS = 7;

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);

const GENERIC_ROAD_WORDS = new Set([
  "road",
  "street",
  "avenue",
  "drive",
  "lane",
  "path",
  "highway",
  "expressway",
  "bridge",
  "tunnel",
  "bypass",
  "flyover",
  "roundabout",
  "interchange",
]);

export interface RoadEventSourceStamp {
  id: string;
  observedAt: string | null;
}

export interface RoadEventNewsItem {
  id: string;
  tc: string;
  en: string;
  time: string | null;
}

export interface RoadEventItem {
  id: string;
  kind: "roadworks";
  road_name: string;
  road_name_tc: string;
  road_name_en: string;
  district_tc: string;
  district_en: string;
  locdesc_tc: string;
  locdesc_en: string;
  works_type_tc: string;
  works_type_en: string;
  works_status_tc: string;
  works_status_en: string;
  lane_tc: string;
  lane_en: string;
  bound_tc: string;
  bound_en: string;
  starttime: string;
  endtime: string;
  lat: number;
  lon: number;
  segment_ids: string[];
  speed_before: number;
  speed_now: number;
  speed_drop_pct: number;
  news_ids: string[];
  news_items: RoadEventNewsItem[];
  sources: RoadEventSourceStamp[];
  computed_at: string;
  estimated: true;
  method: string;
}

export interface RoadEventInputSummary {
  id: string;
  observedAt?: string | null;
  featureCount?: number;
  segmentCount?: number;
  messageCount?: number;
  hourHkt?: number;
  days?: number;
  updatedAt?: string | null;
  status?: string;
}

export interface RoadEventMethod {
  id: string;
  radius_m: number;
  drop_ratio: number;
  min_drop_kmh: number;
  baseline_window_days: number;
  description_tc: string;
  description_en: string;
}

export interface RoadEventChain {
  type: "FeatureCollection";
  estimated: true;
  label: { tc: string; en: string };
  method: RoadEventMethod;
  computed_at: string;
  inputs: RoadEventInputSummary[];
  events: RoadEventItem[];
  features: GeoJSON.Feature[];
}

export interface RoadSegmentInput {
  id: string;
  tc?: string;
  en?: string;
  coords: [number, number][];
}

export interface BuildRoadEventsArgs {
  roadworks?: GeoJSON.FeatureCollection | null;
  roadworksObservedAt?: string | null;
  speeds?: Map<string, number> | Record<string, number>;
  speedObservedAt?: string | null;
  segments?: RoadSegmentInput[];
  medians?: Record<string, number>;
  baselineMeta?: { hourHkt?: number; days?: number; updatedAt?: string | null } | null;
  specialTrafficXml?: string;
  newsObservedAt?: string | null;
  nowIso?: string;
  maxDistanceM?: number;
  dropRatio?: number;
  minDropKmh?: number;
}

export function hktHourOf(date = new Date()): number {
  const hkt = new Date(date.getTime() + 8 * 3600_000);
  return hkt.getUTCHours();
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSpecialTrafficMessages(xml: string): { messages: RoadEventNewsItem[]; observedAt: string | null } {
  if (!xml || xml.length < 20) return { messages: [], observedAt: null };
  const messages: RoadEventNewsItem[] = [];
  for (const m of xml.matchAll(/<message>([\s\S]*?)<\/message>/g)) {
    const body = m[1] ?? "";
    const id = /<msgID>([^<]+)<\/msgID>/.exec(body)?.[1]?.trim() ?? "";
    const tc = decodeXmlEntities(
      /<ChinText>([\s\S]*?)<\/ChinText>/.exec(body)?.[1] ??
        /<ChinShort>([\s\S]*?)<\/ChinShort>/.exec(body)?.[1] ??
        "",
    );
    const en = decodeXmlEntities(
      /<EngText>([\s\S]*?)<\/EngText>/.exec(body)?.[1] ??
        /<EngShort>([\s\S]*?)<\/EngShort>/.exec(body)?.[1] ??
        "",
    );
    const time = decodeXmlEntities(/<ReferenceDate>([\s\S]*?)<\/ReferenceDate>/.exec(body)?.[1] ?? "");
    if (!id && !tc && !en) continue;
    messages.push({ id: id || `msg-${messages.length + 1}`, tc, en, time: time || null });
  }
  return { messages, observedAt: messages.find((x) => x.time)?.time ?? null };
}

export function extractRoadworksObservedAt(roadworks: GeoJSON.FeatureCollection | null | undefined): string | null {
  const feats = Array.isArray(roadworks?.features) ? roadworks.features : [];
  const times = feats
    .map((f) => {
      const p = (f?.properties ?? {}) as Record<string, unknown>;
      return typeof p["lastupdatetime"] === "string"
        ? p["lastupdatetime"]
        : typeof p["lastUpdateTime"] === "string"
          ? p["lastUpdateTime"]
          : null;
    })
    .filter((t): t is string => Boolean(t && t.trim()))
    .sort();
  return times.length > 0 ? times[times.length - 1]! : null;
}

export function pointToCoordsMeters(lon: number, lat: number, coords: [number, number][]): number {
  if (coords.length === 0) return Infinity;
  if (coords.length === 1) {
    const [x, y] = coords[0]!;
    return Math.hypot((x - lon) * M_PER_DEG_LON_HK, (y - lat) * M_PER_DEG_LAT);
  }
  let bestSq = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const [lonA, latA] = coords[i]!;
    const [lonB, latB] = coords[i + 1]!;
    const ax = (lonA - lon) * M_PER_DEG_LON_HK;
    const ay = (latA - lat) * M_PER_DEG_LAT;
    const bx = (lonB - lon) * M_PER_DEG_LON_HK;
    const by = (latB - lat) * M_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 0) {
      t = -(ax * dx + ay * dy) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dSq = px * px + py * py;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

function extractRoadworkPoints(
  geometry: GeoJSON.Geometry | null | undefined,
  props: Record<string, unknown>,
): [number, number][] {
  const pts: [number, number][] = [];
  const pushValid = (c: unknown) => {
    if (!Array.isArray(c) || c.length < 2) return;
    const lon = Number(c[0]);
    const lat = Number(c[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && lon >= 113.7 && lon <= 114.6 && lat >= 22.05 && lat <= 22.65) {
      pts.push([lon, lat]);
    }
  };
  if (geometry) {
    if (geometry.type === "Point") pushValid(geometry.coordinates);
    else if (geometry.type === "MultiPoint" || geometry.type === "LineString") {
      for (const c of geometry.coordinates) pushValid(c);
    } else if (geometry.type === "MultiLineString" || geometry.type === "Polygon") {
      for (const ring of geometry.coordinates) for (const c of ring) pushValid(c);
    } else if (geometry.type === "MultiPolygon") {
      for (const poly of geometry.coordinates) for (const ring of poly) for (const c of ring) pushValid(c);
    }
  }
  if (pts.length === 0) {
    const lon = Number(props["longitude"] ?? props["lon"] ?? props["lng"]);
    const lat = Number(props["latitude"] ?? props["lat"]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) pushValid([lon, lat]);
  }
  return pts;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchSpecialTrafficNews(
  messages: RoadEventNewsItem[],
  tcNames: string[],
  enNames: string[],
): RoadEventNewsItem[] {
  if (!messages.length) return [];
  const cleanTc = [...new Set(tcNames.map((n) => n.trim()).filter((n) => n.length >= 2))];
  const cleanEn = [
    ...new Set(
      enNames
        .map((n) => n.replace(/\s+/g, " ").trim().toLowerCase())
        .filter((n) => n.length >= 4 && !GENERIC_ROAD_WORDS.has(n)),
    ),
  ];
  const enRes = cleanEn.map((n) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(n)}([^a-z0-9]|$)`, "i"));
  return messages.filter((msg) => {
    const tcHit = cleanTc.some((name) => msg.tc && msg.tc.includes(name));
    if (tcHit) return true;
    return Boolean(msg.en) && enRes.some((re) => re.test(msg.en));
  });
}

/** Extract segments from `data/traffic_roads.geojson` for client-side road-event evaluation. */
export function segmentsFromTrafficRoads(fc: GeoJSON.FeatureCollection): RoadSegmentInput[] {
  const out: RoadSegmentInput[] = [];
  for (const f of fc.features) {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const id = p["id"] != null ? String(p["id"]) : "";
    if (!id || !f.geometry) continue;
    const coords: [number, number][] = [];
    if (f.geometry.type === "LineString") {
      for (const c of f.geometry.coordinates) {
        if (c.length >= 2) coords.push([c[0]!, c[1]!]);
      }
    } else if (f.geometry.type === "MultiLineString") {
      for (const ln of f.geometry.coordinates) {
        for (const c of ln) {
          if (c.length >= 2) coords.push([c[0]!, c[1]!]);
        }
      }
    }
    if (coords.length > 0) {
      out.push({ id, tc: String(p["tc"] ?? ""), en: String(p["en"] ?? ""), coords });
    }
  }
  return out;
}

/** Deterministically build the Road Event Chain. */
export function buildRoadEvents(args: BuildRoadEventsArgs = {}): RoadEventChain {
  const {
    roadworks = null,
    roadworksObservedAt = null,
    speeds,
    speedObservedAt = null,
    segments = [],
    medians = {},
    baselineMeta = null,
    specialTrafficXml = "",
    newsObservedAt = null,
    nowIso = new Date().toISOString(),
    maxDistanceM = ROAD_EVENT_RADIUS_M,
    dropRatio = ROAD_EVENT_DROP_RATIO,
    minDropKmh = ROAD_EVENT_MIN_DROP_KMH,
  } = args;

  const rwFeatures = Array.isArray(roadworks?.features) ? roadworks.features : [];
  const rwObs = roadworksObservedAt ?? extractRoadworksObservedAt(roadworks);
  const speedMap =
    speeds instanceof Map
      ? speeds
      : new Map(Object.entries(speeds ?? {}).map(([k, v]) => [k, Number(v)] as [string, number]));
  const { messages: newsMessages, observedAt: parsedNewsObs } = parseSpecialTrafficMessages(specialTrafficXml);
  const finalNewsObs = newsObservedAt ?? parsedNewsObs;
  const medianCount = Object.keys(medians).length;

  const inputs: RoadEventInputSummary[] = [
    { id: "td_roadworks", observedAt: rwObs, featureCount: rwFeatures.length, status: rwFeatures.length > 0 ? "active" : "empty" },
    { id: "td_detector_avg_speed", observedAt: speedObservedAt, segmentCount: speedMap.size },
    { id: "td_specialtrafficnews", observedAt: finalNewsObs, messageCount: newsMessages.length },
    {
      id: "td_speed_7d_median",
      hourHkt: baselineMeta?.hourHkt ?? hktHourOf(new Date(nowIso)),
      days: baselineMeta?.days ?? (medianCount > 0 ? 1 : 0),
      segmentCount: medianCount,
      updatedAt: baselineMeta?.updatedAt ?? null,
      status: medianCount > 0 ? "ready" : "warming",
    },
  ];

  const method: RoadEventMethod = {
    id: "road_event_chain_v1",
    radius_m: maxDistanceM,
    drop_ratio: dropRatio,
    min_drop_kmh: minDropKmh,
    baseline_window_days: BASELINE_WINDOW_DAYS,
    description_tc:
      "推算：路政署道路工程位置 300 米內之運輸署車速路段，若實時車速低於該時段 7 日中位數達 15%（且至少慢 5 km/h），即串聯成事件並附上相符特別交通消息。",
    description_en:
      "Estimated: TD speed segments within 300 m of HyD roadworks whose live speed is at least 15% (and >= 5 km/h) below their 7-day hourly median, linked with matching Special Traffic News.",
  };

  if (rwFeatures.length === 0 || speedMap.size === 0 || medianCount === 0) {
    return {
      type: "FeatureCollection",
      estimated: true,
      label: { tc: "推算", en: "Estimated" },
      method,
      computed_at: nowIso,
      inputs,
      events: [],
      features: [],
    };
  }

  const indexedSegs = segments.map((s) => {
    let minLon = Infinity,
      maxLon = -Infinity,
      minLat = Infinity,
      maxLat = -Infinity;
    for (const [lon, lat] of s.coords) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return { ...s, minLon, maxLon, minLat, maxLat };
  });

  const padLat = maxDistanceM / M_PER_DEG_LAT + 0.0005;
  const padLon = maxDistanceM / M_PER_DEG_LON_HK + 0.0005;

  const events: RoadEventItem[] = [];
  const features: GeoJSON.Feature[] = [];

  for (let idx = 0; idx < rwFeatures.length; idx++) {
    const feat = rwFeatures[idx]!;
    const props = (feat.properties ?? {}) as Record<string, unknown>;
    const rwPts = extractRoadworkPoints(feat.geometry, props);
    if (rwPts.length === 0) continue;

    let rwMinLon = Infinity,
      rwMaxLon = -Infinity,
      rwMinLat = Infinity,
      rwMaxLat = -Infinity;
    for (const [lon, lat] of rwPts) {
      if (lon < rwMinLon) rwMinLon = lon;
      if (lon > rwMaxLon) rwMaxLon = lon;
      if (lat < rwMinLat) rwMinLat = lat;
      if (lat > rwMaxLat) rwMaxLat = lat;
    }

    const dropped: { id: string; tc: string; en: string; speedNow: number; speedBefore: number; distM: number }[] = [];
    for (const seg of indexedSegs) {
      if (
        seg.maxLon < rwMinLon - padLon ||
        seg.minLon > rwMaxLon + padLon ||
        seg.maxLat < rwMinLat - padLat ||
        seg.minLat > rwMaxLat + padLat
      ) {
        continue;
      }
      const speedNow = speedMap.get(seg.id);
      if (speedNow === undefined) continue;
      const speedBefore = Number(medians[seg.id]);
      if (!Number.isFinite(speedBefore) || speedBefore <= 0) continue;
      if (!(speedNow < speedBefore * dropRatio && speedBefore - speedNow >= minDropKmh)) continue;

      let bestDist = Infinity;
      for (const [lon, lat] of rwPts) {
        const d = pointToCoordsMeters(lon, lat, seg.coords);
        if (d < bestDist) bestDist = d;
        if (bestDist <= maxDistanceM) break;
      }
      if (bestDist <= maxDistanceM) {
        dropped.push({
          id: seg.id,
          tc: seg.tc ?? "",
          en: seg.en ?? "",
          speedNow,
          speedBefore,
          distM: Math.round(bestDist),
        });
      }
    }

    if (dropped.length === 0) continue;

    dropped.sort((a, b) => a.distM - b.distM || a.id.localeCompare(b.id));
    const segmentIds = dropped.map((s) => s.id);
    const speedBefore = Math.round((dropped.reduce((sum, s) => sum + s.speedBefore, 0) / dropped.length) * 10) / 10;
    const speedNow = Math.round((dropped.reduce((sum, s) => sum + s.speedNow, 0) / dropped.length) * 10) / 10;
    const speedDropPct = speedBefore > 0 ? Math.max(0, Math.round(((speedBefore - speedNow) / speedBefore) * 100)) : 0;

    const roadNameTc = String(props["roadname_tc"] ?? props["roadNameTc"] ?? dropped.find((s) => s.tc)?.tc ?? "").trim();
    const roadNameEn = String(props["roadname"] ?? props["roadName"] ?? dropped.find((s) => s.en)?.en ?? "").trim();
    const roadName = roadNameTc || roadNameEn || `Segment #${segmentIds[0]}`;

    const matchedNews = matchSpecialTrafficNews(
      newsMessages,
      [roadNameTc, ...dropped.map((s) => s.tc)].filter(Boolean),
      [roadNameEn, ...dropped.map((s) => s.en)].filter(Boolean),
    );
    const newsIds = matchedNews.map((n) => n.id);
    const rawId = String(props["roadworks_id"] ?? props["id"] ?? idx + 1).trim();
    const [anchorLon, anchorLat] = rwPts[0]!;

    const sources: RoadEventSourceStamp[] = [
      { id: "td_roadworks", observedAt: typeof props["lastupdatetime"] === "string" ? props["lastupdatetime"] : rwObs },
      { id: "td_detector_avg_speed", observedAt: speedObservedAt },
      { id: "td_speed_7d_median", observedAt: baselineMeta?.updatedAt ?? null },
    ];
    if (newsIds.length > 0) {
      sources.push({ id: "td_specialtrafficnews", observedAt: matchedNews[0]?.time ?? finalNewsObs });
    }

    const ev: RoadEventItem = {
      id: `rw-${rawId}`,
      kind: "roadworks",
      road_name: roadName,
      road_name_tc: roadNameTc,
      road_name_en: roadNameEn,
      district_tc: String(props["district_tc"] ?? "").trim(),
      district_en: String(props["district"] ?? "").trim(),
      locdesc_tc: String(props["locdesc_tc"] ?? "").trim(),
      locdesc_en: String(props["locdesc"] ?? "").trim(),
      works_type_tc: String(props["workstype_tc"] ?? "").trim(),
      works_type_en: String(props["workstype"] ?? "").trim(),
      works_status_tc: String(props["worksstatus_tc"] ?? "").trim(),
      works_status_en: String(props["worksstatus"] ?? "").trim(),
      lane_tc: String(props["lane_tc"] ?? "").trim(),
      lane_en: String(props["lane"] ?? "").trim(),
      bound_tc: String(props["bound_tc"] ?? "").trim(),
      bound_en: String(props["bound"] ?? "").trim(),
      starttime: String(props["starttime"] ?? "").trim(),
      endtime: String(props["endtime"] ?? "").trim(),
      lat: Math.round(anchorLat * 100_000) / 100_000,
      lon: Math.round(anchorLon * 100_000) / 100_000,
      segment_ids: segmentIds,
      speed_before: speedBefore,
      speed_now: speedNow,
      speed_drop_pct: speedDropPct,
      news_ids: newsIds,
      news_items: matchedNews.slice(0, 3),
      sources,
      computed_at: nowIso,
      estimated: true,
      method: method.id,
    };

    events.push(ev);
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [ev.lon, ev.lat] },
      properties: {
        ...ev,
        segment_ids_csv: segmentIds.join(","),
        news_ids_csv: newsIds.join(","),
        sources_json: JSON.stringify(sources),
        news_items_json: JSON.stringify(ev.news_items),
      },
    });
  }

  events.sort((a, b) => b.speed_drop_pct - a.speed_drop_pct || a.id.localeCompare(b.id));
  features.sort(
    (a, b) =>
      Number((b.properties as Record<string, unknown>)?.["speed_drop_pct"] ?? 0) -
        Number((a.properties as Record<string, unknown>)?.["speed_drop_pct"] ?? 0) ||
      String((a.properties as Record<string, unknown>)?.["id"] ?? "").localeCompare(
        String((b.properties as Record<string, unknown>)?.["id"] ?? ""),
      ),
  );

  return {
    type: "FeatureCollection",
    estimated: true,
    label: { tc: "推算", en: "Estimated" },
    method,
    computed_at: nowIso,
    inputs,
    events,
    features,
  };
}

/** Convenience wrapper when speed input is raw TD `irnAvgSpeed-all.xml`. */
export function buildRoadEventsFromXml(
  roadworks: GeoJSON.FeatureCollection | null,
  speedXml: string,
  segments: RoadSegmentInput[],
  medians: Record<string, number>,
  specialTrafficXml = "",
  nowIso = new Date().toISOString(),
): RoadEventChain {
  const parsed = parseIrnSpeedXml(speedXml);
  return buildRoadEvents({
    roadworks,
    speeds: parsed.speeds,
    speedObservedAt: parsed.observedAt,
    segments,
    medians,
    specialTrafficXml,
    nowIso,
  });
}

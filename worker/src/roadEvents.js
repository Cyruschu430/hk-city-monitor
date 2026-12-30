// roadEvents.js — Deterministic Road Event Chain.
//
// Joins three official Transport Department / Highways Department feeds:
//   1. TD / HyD roadworks GeoJSON (`td_roadworks`)
//   2. TD road-network segment average speeds (`td_detector_avg_speed`) against
//      the 7-day rolling hourly median for the current HKT hour
//   3. TD Special Traffic News (`td_specialtrafficnews`) when its text names the road
//
// Honesty guarantee:
//   - Deterministic only (zero LLM calls).
//   - Every output carries `estimated: true`, `label: { tc: "推算", en: "Estimated" }`,
//     declared threshold metadata, and verbatim input source timestamps.
//   - No roadworks -> no events (never invents a road closure from slow traffic alone).
//   - No measured 7-day hourly baseline -> never fabricates a baseline speed.

export const ROAD_EVENT_RADIUS_M = 300;
export const ROAD_EVENT_DROP_RATIO = 0.85;
export const ROAD_EVENT_MIN_DROP_KMH = 5;
export const BASELINE_WINDOW_DAYS = 7;

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);

// Generic English words that must never trigger a road-name substring match on their own.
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

/** Deterministic Hong Kong Time (UTC+8) date and hour keys, independent of host TZ. */
export function hktDateParts(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const hkt = new Date(d.getTime() + 8 * 3600_000);
  const pad = (n) => String(n).padStart(2, "0");
  const y = hkt.getUTCFullYear();
  const m = pad(hkt.getUTCMonth() + 1);
  const day = pad(hkt.getUTCDate());
  const hour = hkt.getUTCHours();
  return {
    dateKey: `${y}-${m}-${day}`,
    hour,
    hourKey: pad(hour),
  };
}

/** R2 object key for the 7-day rolling speed baseline of a given HKT hour (0..23). */
export function baselineKeyForHour(hour) {
  const h = Math.max(0, Math.min(23, Math.floor(Number(hour) || 0)));
  return `speed-baseline/hour-${String(h).padStart(2, "0")}.json`;
}

/** Parse TD `irnAvgSpeed-all.xml` into a Map<segment_id, km/h> and verbatim observation timestamp. */
export function parseIrnSpeedXml(xml) {
  const speeds = new Map();
  if (typeof xml !== "string" || xml.length < 20) {
    return { speeds, observedAt: null };
  }
  const dMatch = /<date>([^<]+)<\/date>/.exec(xml);
  const tMatch = /<time>([^<]+)<\/time>/.exec(xml);
  const observedAt = dMatch && tMatch ? `${dMatch[1].trim()} ${tMatch[1].trim()}` : null;

  const segRe = /<segment_id>(\d+)<\/segment_id>\s*<speed>([\d.]+)<\/speed>\s*<valid>Y<\/valid>/g;
  let m;
  while ((m = segRe.exec(xml))) {
    const v = parseFloat(m[2]);
    if (Number.isFinite(v) && v >= 0 && v <= 160) {
      speeds.set(m[1], Math.round(v * 10) / 10);
    }
  }
  return { speeds, observedAt };
}

function decodeXmlEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse TD `specialtrafficnews.xml` into structured messages with verbatim `msgID` and timestamps. */
export function parseSpecialTrafficMessages(xml) {
  if (typeof xml !== "string" || xml.length < 20) {
    return { messages: [], observedAt: null };
  }
  const messages = [];
  for (const m of xml.matchAll(/<message>([\s\S]*?)<\/message>/g)) {
    const body = m[1];
    const id = /<msgID>([^<]+)<\/msgID>/.exec(body)?.[1]?.trim() || "";
    const tc = decodeXmlEntities(
      /<ChinText>([\s\S]*?)<\/ChinText>/.exec(body)?.[1] ||
        /<ChinShort>([\s\S]*?)<\/ChinShort>/.exec(body)?.[1] ||
        "",
    );
    const en = decodeXmlEntities(
      /<EngText>([\s\S]*?)<\/EngText>/.exec(body)?.[1] ||
        /<EngShort>([\s\S]*?)<\/EngShort>/.exec(body)?.[1] ||
        "",
    );
    const time = decodeXmlEntities(/<ReferenceDate>([\s\S]*?)<\/ReferenceDate>/.exec(body)?.[1] || "");
    if (!id && !tc && !en) continue;
    messages.push({ id: id || `msg-${messages.length + 1}`, tc, en, time: time || null });
  }
  const observedAt = messages.find((x) => x.time)?.time || null;
  return { messages, observedAt };
}

/** Exact statistical median rounded to 1 decimal place (null for empty input). */
export function medianOf(values) {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  const raw = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return Math.round(raw * 10) / 10;
}

/**
 * Update a 7-day rolling speed baseline for one HKT hour.
 *
 * Schema:
 *   { v: 1, hourHkt: 0..23, updatedAt: ISO, days: ["YYYY-MM-DD", ...], bySegment: { [id]: { [dateKey]: kmh } } }
 */
export function updateHourlyBaseline(existing, speeds, date = new Date(), maxDays = BASELINE_WINDOW_DAYS) {
  const d = date instanceof Date ? date : new Date(date);
  const { dateKey, hour } = hktDateParts(d);
  const prevDays = Array.isArray(existing?.days) ? existing.days.filter((x) => typeof x === "string") : [];
  const daySet = new Set(prevDays);
  daySet.add(dateKey);
  const keptDays = [...daySet].sort().slice(-maxDays);
  const keptSet = new Set(keptDays);

  const prevBySeg = existing && typeof existing.bySegment === "object" && existing.bySegment ? existing.bySegment : {};
  const bySegment = {};

  for (const [segId, map] of Object.entries(prevBySeg)) {
    if (!map || typeof map !== "object") continue;
    const pruned = {};
    for (const [day, val] of Object.entries(map)) {
      if (keptSet.has(day) && Number.isFinite(Number(val))) {
        pruned[day] = Math.round(Number(val) * 10) / 10;
      }
    }
    if (Object.keys(pruned).length > 0) bySegment[segId] = pruned;
  }

  const entries = speeds instanceof Map ? speeds.entries() : Object.entries(speeds || {});
  for (const [segId, rawVal] of entries) {
    const val = Number(rawVal);
    if (!Number.isFinite(val) || val < 0 || val > 160) continue;
    if (!bySegment[segId]) bySegment[segId] = {};
    bySegment[segId][dateKey] = Math.round(val * 10) / 10;
  }

  return {
    v: 1,
    hourHkt: hour,
    updatedAt: d.toISOString(),
    days: keptDays,
    bySegment,
  };
}

/** Derive per-segment 7-day medians from an hourly baseline document. */
export function computeHourlyMedians(baseline) {
  const medians = {};
  if (!baseline || typeof baseline !== "object" || !baseline.bySegment) {
    return {
      medians,
      meta: {
        hourHkt: typeof baseline?.hourHkt === "number" ? baseline.hourHkt : null,
        days: 0,
        segmentCount: 0,
        updatedAt: null,
        status: "warming",
      },
    };
  }
  for (const [segId, byDay] of Object.entries(baseline.bySegment)) {
    if (!byDay || typeof byDay !== "object") continue;
    const med = medianOf(Object.values(byDay).map(Number));
    if (med !== null) medians[segId] = med;
  }
  const days = Array.isArray(baseline.days) ? baseline.days.length : 0;
  const segmentCount = Object.keys(medians).length;
  return {
    medians,
    meta: {
      hourHkt: typeof baseline.hourHkt === "number" ? baseline.hourHkt : null,
      days,
      segmentCount,
      updatedAt: typeof baseline.updatedAt === "string" ? baseline.updatedAt : null,
      status: segmentCount > 0 ? "ready" : "warming",
    },
  };
}

/** Shortest distance in metres from point (lon, lat) to a flat polyline [lon0, lat0, lon1, lat1, ...]. */
export function pointToFlatPolylineMeters(lon, lat, flatCoords) {
  if (!Array.isArray(flatCoords) || flatCoords.length < 2) return Infinity;
  const nPts = Math.floor(flatCoords.length / 2);
  if (nPts === 1) {
    return Math.hypot((flatCoords[0] - lon) * M_PER_DEG_LON_HK, (flatCoords[1] - lat) * M_PER_DEG_LAT);
  }
  let bestSq = Infinity;
  for (let i = 0; i < nPts - 1; i++) {
    const ax = (flatCoords[i * 2] - lon) * M_PER_DEG_LON_HK;
    const ay = (flatCoords[i * 2 + 1] - lat) * M_PER_DEG_LAT;
    const bx = (flatCoords[(i + 1) * 2] - lon) * M_PER_DEG_LON_HK;
    const by = (flatCoords[(i + 1) * 2 + 1] - lat) * M_PER_DEG_LAT;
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

/** Extract representative WGS84 [lon, lat] points from a roadworks GeoJSON feature. */
export function extractRoadworkPoints(geometry, props = {}) {
  const pts = [];
  const pushValid = (c) => {
    if (!Array.isArray(c) || c.length < 2) return;
    const lon = Number(c[0]);
    const lat = Number(c[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && lon >= 113.7 && lon <= 114.6 && lat >= 22.05 && lat <= 22.65) {
      pts.push([lon, lat]);
    }
  };
  if (geometry && typeof geometry === "object") {
    const { type, coordinates } = geometry;
    if (type === "Point") {
      pushValid(coordinates);
    } else if (type === "MultiPoint" || type === "LineString") {
      for (const c of coordinates || []) pushValid(c);
    } else if (type === "MultiLineString" || type === "Polygon") {
      for (const ring of coordinates || []) {
        for (const c of ring || []) pushValid(c);
      }
    } else if (type === "MultiPolygon") {
      for (const poly of coordinates || []) {
        for (const ring of poly || []) {
          for (const c of ring || []) pushValid(c);
        }
      }
    }
  }
  if (pts.length === 0) {
    const lon = Number(props.longitude ?? props.lon ?? props.lng);
    const lat = Number(props.latitude ?? props.lat);
    if (Number.isFinite(lon) && Number.isFinite(lat)) pushValid([lon, lat]);
  }
  return pts;
}

/** Normalise a segment list accepting either tuple rows `[id, tc, en, flatCoords]` or objects `{ id, tc, en, coords }`. */
function normalizeSegments(segments) {
  if (!Array.isArray(segments)) return [];
  const out = [];
  for (const s of segments) {
    if (Array.isArray(s) && s.length >= 4) {
      const flat = s[3];
      if (!Array.isArray(flat) || flat.length < 2) continue;
      let minLon = Infinity,
        maxLon = -Infinity,
        minLat = Infinity,
        maxLat = -Infinity;
      for (let i = 0; i < flat.length - 1; i += 2) {
        if (flat[i] < minLon) minLon = flat[i];
        if (flat[i] > maxLon) maxLon = flat[i];
        if (flat[i + 1] < minLat) minLat = flat[i + 1];
        if (flat[i + 1] > maxLat) maxLat = flat[i + 1];
      }
      out.push({ id: String(s[0]), tc: String(s[1] || ""), en: String(s[2] || ""), flat, minLon, maxLon, minLat, maxLat });
    } else if (s && typeof s === "object") {
      const id = String(s.id ?? "");
      if (!id) continue;
      const flat = Array.isArray(s.flat)
        ? s.flat
        : Array.isArray(s.coords)
          ? s.coords.flatMap((c) => (Array.isArray(c) && c.length >= 2 ? [Number(c[0]), Number(c[1])] : []))
          : [];
      if (flat.length < 2) continue;
      let minLon = Infinity,
        maxLon = -Infinity,
        minLat = Infinity,
        maxLat = -Infinity;
      for (let i = 0; i < flat.length - 1; i += 2) {
        if (flat[i] < minLon) minLon = flat[i];
        if (flat[i] > maxLon) maxLon = flat[i];
        if (flat[i + 1] < minLat) minLat = flat[i + 1];
        if (flat[i + 1] > maxLat) maxLat = flat[i + 1];
      }
      out.push({ id, tc: String(s.tc || ""), en: String(s.en || ""), flat, minLon, maxLon, minLat, maxLat });
    }
  }
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchSpecialTrafficNews(messages, tcNames, enNames) {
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

  const matched = [];
  for (const msg of messages) {
    const tcHit = cleanTc.some((name) => msg.tc && msg.tc.includes(name));
    const enHit = !tcHit && Boolean(msg.en) && enRes.some((re) => re.test(msg.en));
    if (tcHit || enHit) matched.push(msg);
  }
  return matched;
}

/** Extract the latest verbatim `lastupdatetime` across TD roadworks features. */
export function extractRoadworksObservedAt(roadworks) {
  const feats = Array.isArray(roadworks?.features) ? roadworks.features : [];
  const times = feats
    .map((f) => f?.properties?.lastupdatetime || f?.properties?.lastUpdateTime || null)
    .filter((t) => typeof t === "string" && t.trim().length > 0)
    .sort();
  return times.length > 0 ? times[times.length - 1] : null;
}

/**
 * Deterministically build the Road Event Chain.
 *
 * Event rule:
 *   A roadworks feature within `maxDistanceM` (default 300 m) of >=1 TD speed segment
 *   whose live speed `speed_now` dropped below its 7-day hourly median `speed_before`
 *   (specifically `speed_now < speed_before * dropRatio` AND `speed_before - speed_now >= minDropKmh`).
 *   Matching Special Traffic News items whose text names the road are attached via `news_ids`.
 *   No roadworks -> no events.
 */
export function buildRoadEvents({
  roadworks,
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
} = {}) {
  const rwFeatures = Array.isArray(roadworks?.features) ? roadworks.features : [];
  const rwObs = roadworksObservedAt || extractRoadworksObservedAt(roadworks);
  const speedMap = speeds instanceof Map ? speeds : new Map(Object.entries(speeds || {}).map(([k, v]) => [k, Number(v)]));
  const { messages: newsMessages, observedAt: parsedNewsObs } = parseSpecialTrafficMessages(specialTrafficXml);
  const finalNewsObs = newsObservedAt || parsedNewsObs;
  const medianMap = medians && typeof medians === "object" ? medians : {};
  const medianCount = Object.keys(medianMap).length;

  const inputs = [
    {
      id: "td_roadworks",
      observedAt: rwObs,
      featureCount: rwFeatures.length,
      status: rwFeatures.length > 0 ? "active" : "empty",
    },
    {
      id: "td_detector_avg_speed",
      observedAt: speedObservedAt,
      segmentCount: speedMap.size,
    },
    {
      id: "td_specialtrafficnews",
      observedAt: finalNewsObs,
      messageCount: newsMessages.length,
    },
    {
      id: "td_speed_7d_median",
      hourHkt: baselineMeta?.hourHkt ?? hktDateParts(new Date(nowIso)).hour,
      days: baselineMeta?.days ?? (medianCount > 0 ? 1 : 0),
      segmentCount: medianCount,
      updatedAt: baselineMeta?.updatedAt ?? null,
      status: medianCount > 0 ? "ready" : "warming",
    },
  ];

  const method = {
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

  // Hard rule: no roadworks -> no events (never invent closures from slow traffic alone).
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

  const normSegs = normalizeSegments(segments);
  const padLat = maxDistanceM / M_PER_DEG_LAT + 0.0005;
  const padLon = maxDistanceM / M_PER_DEG_LON_HK + 0.0005;

  const events = [];
  const features = [];

  for (let idx = 0; idx < rwFeatures.length; idx++) {
    const feat = rwFeatures[idx];
    const props = (feat && typeof feat.properties === "object" && feat.properties) || {};
    const rwPts = extractRoadworkPoints(feat?.geometry, props);
    if (rwPts.length === 0) continue;

    // Bounding box of roadwork points for fast pre-filtering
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

    const droppedSegs = [];
    for (const seg of normSegs) {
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
      const speedBefore = Number(medianMap[seg.id]);
      if (!Number.isFinite(speedBefore) || speedBefore <= 0) continue;
      if (!(speedNow < speedBefore * dropRatio && speedBefore - speedNow >= minDropKmh)) continue;

      let bestDist = Infinity;
      for (const [lon, lat] of rwPts) {
        const d = pointToFlatPolylineMeters(lon, lat, seg.flat);
        if (d < bestDist) bestDist = d;
        if (bestDist <= maxDistanceM) break;
      }
      if (bestDist <= maxDistanceM) {
        droppedSegs.push({
          id: seg.id,
          tc: seg.tc,
          en: seg.en,
          speedNow,
          speedBefore,
          distanceM: Math.round(bestDist),
        });
      }
    }

    if (droppedSegs.length === 0) continue;

    droppedSegs.sort((a, b) => a.distanceM - b.distanceM || a.id.localeCompare(b.id));
    const segmentIds = droppedSegs.map((s) => s.id);
    const speedBefore =
      Math.round((droppedSegs.reduce((sum, s) => sum + s.speedBefore, 0) / droppedSegs.length) * 10) / 10;
    const speedNow =
      Math.round((droppedSegs.reduce((sum, s) => sum + s.speedNow, 0) / droppedSegs.length) * 10) / 10;
    const speedDropPct = speedBefore > 0 ? Math.max(0, Math.round(((speedBefore - speedNow) / speedBefore) * 100)) : 0;

    const roadNameTc = String(props.roadname_tc || props.roadNameTc || droppedSegs.find((s) => s.tc)?.tc || "").trim();
    const roadNameEn = String(props.roadname || props.roadName || droppedSegs.find((s) => s.en)?.en || "").trim();
    const roadName = roadNameTc || roadNameEn || `Segment #${segmentIds[0]}`;

    const tcCandidates = [roadNameTc, ...droppedSegs.map((s) => s.tc)].filter(Boolean);
    const enCandidates = [roadNameEn, ...droppedSegs.map((s) => s.en)].filter(Boolean);
    const matchedNews = matchSpecialTrafficNews(newsMessages, tcCandidates, enCandidates);
    const newsIds = matchedNews.map((n) => n.id);

    const rawId = String(props.roadworks_id || props.id || idx + 1).trim();
    const eventId = `rw-${rawId}`;
    const [anchorLon, anchorLat] = rwPts[0];

    const sources = [
      { id: "td_roadworks", observedAt: props.lastupdatetime || rwObs || null },
      { id: "td_detector_avg_speed", observedAt: speedObservedAt },
      { id: "td_speed_7d_median", observedAt: baselineMeta?.updatedAt ?? null },
    ];
    if (newsIds.length > 0) {
      sources.push({ id: "td_specialtrafficnews", observedAt: matchedNews[0]?.time || finalNewsObs });
    }

    const ev = {
      id: eventId,
      kind: "roadworks",
      road_name: roadName,
      road_name_tc: roadNameTc,
      road_name_en: roadNameEn,
      district_tc: String(props.district_tc || "").trim(),
      district_en: String(props.district || "").trim(),
      locdesc_tc: String(props.locdesc_tc || "").trim(),
      locdesc_en: String(props.locdesc || "").trim(),
      works_type_tc: String(props.workstype_tc || "").trim(),
      works_type_en: String(props.workstype || "").trim(),
      works_status_tc: String(props.worksstatus_tc || "").trim(),
      works_status_en: String(props.worksstatus || "").trim(),
      lane_tc: String(props.lane_tc || "").trim(),
      lane_en: String(props.lane || "").trim(),
      bound_tc: String(props.bound_tc || "").trim(),
      bound_en: String(props.bound || "").trim(),
      starttime: String(props.starttime || "").trim(),
      endtime: String(props.endtime || "").trim(),
      lat: Math.round(anchorLat * 100_000) / 100_000,
      lon: Math.round(anchorLon * 100_000) / 100_000,
      segment_ids: segmentIds,
      speed_before: speedBefore,
      speed_now: speedNow,
      speed_drop_pct: speedDropPct,
      news_ids: newsIds,
      news_items: matchedNews.slice(0, 3).map((n) => ({ id: n.id, tc: n.tc, en: n.en, time: n.time })),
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
      Number(b.properties.speed_drop_pct) - Number(a.properties.speed_drop_pct) ||
      String(a.properties.id).localeCompare(String(b.properties.id)),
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

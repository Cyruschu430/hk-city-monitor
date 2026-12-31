// parkingFinder.ts — Deterministic Parking & EV Finder (D5).
//
// Combines official HKSAR open datasets:
//   1. TD Real-time Car Park Vacancy (`td_carpark_vacancy` + `td_carpark_info`)
//   2. OGCIO One-stop Car Park Vacancy (`ogcio_carpark_vacancy`, api.data.gov.hk)
//   3. DEVB Energizing Kowloon East Carpark Info (`devb_ke_carparks`, sps-opendata.pilotsmartke.gov.hk)
//   4. EPD Public EV Chargers (`epd_ev_chargers`, 988 stations, static as-issued)
//
// Epistemic honesty:
//   - Vacancy unknown is ALWAYS `null` (`vacancy_known: false`, rendered "未知" / "Unknown"),
//     NEVER coerced to 0.
//   - Every carpark row retains its own verbatim publisher timestamp (`observedAt`),
//     never fabricated from fetch time.
//   - Deterministic ranking only (no LLM).

import { parseCarpark, type CarparkRow } from "./parsers.ts";

export const PARKING_DEFAULT_RADIUS_M = 3000;
export const PARKING_EV_MATCH_RADIUS_M = 150;
export const HK_DEFAULT_CENTER = { lat: 22.3027, lon: 114.1772 };

const EARTH_R_M = 6_371_000;
const toRad = (d: number) => (d * Math.PI) / 180;

export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * EARTH_R_M * Math.asin(Math.min(1, Math.sqrt(s))));
}

export type ParkingSourceId =
  | "td_carpark_vacancy"
  | "ogcio_carpark_vacancy"
  | "devb_ke_carparks";

export interface DevbKeCarparkRaw {
  _id?: string | number;
  name?: string;
  nature?: string;
  type?: string;
  privateCar?: { space?: number };
  coordinates?: [number, number]; // [lon, lat]
}

export interface OgcioVacancyEntryRaw {
  park_Id?: string | number;
  privateCar?: {
    vacancy_type?: string;
    vacancy?: number | string | null;
    vacancyEV?: number | string | null;
    vacancyDIS?: number | string | null;
    lastupdate?: string | null;
  }[];
}

export interface EvChargerPoint {
  lat: number;
  lon: number;
  location_tc: string;
  location_en: string;
  total: number;
  quick: number;
  fast: number;
  medium: number;
  std: number;
}

export interface ParkingCandidate {
  id: string;
  name: string;
  lat: number;
  lon: number;
  vacancy: number | null;
  vacancy_known: boolean;
  vacancy_ev: number | null;
  capacity_car: number | null;
  observedAt: string | null;
  observedMs: number | null;
  source: ParkingSourceId;
}

export interface RankedParkingItem extends ParkingCandidate {
  distance_m: number;
  ev_chargers_total: number;
  ev_chargers_fast: number;
  ev_distance_m: number | null;
  ev_source: "epd_ev_chargers" | null;
  vacancy_display: { tc: string; en: string };
}

export interface ParkingFinderResult {
  center: { lat: number; lon: number };
  radius_m: number;
  within_radius_count: number;
  total_candidates: number;
  ev_station_count: number;
  items: RankedParkingItem[];
  sources_used: string[];
}

/** Parse an HKT timestamp string like `2026-12-31 15:16:22` or ISO-8601 into epoch ms.
 *  Always assumes +08:00 when no timezone offset is present (safe under TZ=UTC). */
export function parseHkTimestampMs(raw: string | null | undefined): { iso: string | null; ms: number | null } {
  const s = String(raw ?? "").trim();
  if (!s) return { iso: null, ms: null };
  // YYYY-MM-DD HH:MM:SS (no timezone -> HKT +08:00)
  const plain = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(s);
  if (plain) {
    const iso = `${plain[1]}T${plain[2]!.length === 5 ? `${plain[2]}:00` : plain[2]}+08:00`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? { iso, ms } : { iso: null, ms: null };
  }
  // DD/MM/YYYY HH:MM:SS (TD format)
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (dmy) {
    const pad = (n: string) => n.padStart(2, "0");
    const iso = `${dmy[3]}-${pad(dmy[2]!)}-${pad(dmy[1]!)}T${pad(dmy[4]!)}:${dmy[5]}:${dmy[6] ?? "00"}+08:00`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? { iso, ms } : { iso: null, ms: null };
  }
  const ms = Date.parse(s);
  if (Number.isFinite(ms)) return { iso: s, ms };
  return { iso: null, ms: null };
}

/** Parse a vacancy value strictly: negative sentinels (-1) or non-finite values are UNKNOWN (null), never 0. */
export function parseVacancyStrict(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

/** Parse OGCIO `/v1/carpark-info-vacancy?data=vacancy` into a lookup map keyed by `park_Id`. */
export function parseOgcioVacancyMap(
  raw: { results?: OgcioVacancyEntryRaw[] } | null | undefined,
): Map<string, { vacancy: number | null; vacancyEv: number | null; observedAt: string | null; observedMs: number | null }> {
  const out = new Map<
    string,
    { vacancy: number | null; vacancyEv: number | null; observedAt: string | null; observedMs: number | null }
  >();
  const rows = Array.isArray(raw?.results) ? raw.results : [];
  for (const r of rows) {
    const id = String(r?.park_Id ?? "").trim();
    if (!id) continue;
    const cars = Array.isArray(r.privateCar) ? r.privateCar : [];
    const first = cars[0];
    if (!first) continue;
    // vacancy_type "B" is a boolean flag (1=available, 0=full, -1=unknown), not an exact space count.
    // Only treat vacancy_type "A" (or omitted with numeric count) as an exact space count; for "B"
    // treat 0 as 0 (full), >0 as unknown exact count unless explicitly A? Wait: OGCIO "B" means
    // availability flag, not 1 exact space — keep unknown (null) when type B and value 1 so we
    // never report "1 space left" falsely, while 0 still means full and -1 means unknown.
    const vType = String(first.vacancy_type ?? "A").toUpperCase();
    const rawNum = parseVacancyStrict(first.vacancy);
    const vacancy = vType === "B" ? (rawNum === 0 ? 0 : null) : rawNum;
    const vacancyEv = parseVacancyStrict(first.vacancyEV);
    const ts = parseHkTimestampMs(first.lastupdate);
    out.set(id, {
      vacancy,
      vacancyEv,
      observedAt: ts.iso,
      observedMs: ts.ms,
    });
  }
  return out;
}

/** Parse DEVB Kowloon East `getCarparkInfos` payload and join live vacancy from OGCIO by park id. */
export function parseDevbKeCarparks(
  devbRaw: { results?: DevbKeCarparkRaw[] } | null | undefined,
  ogcioMap?: Map<string, { vacancy: number | null; vacancyEv: number | null; observedAt: string | null; observedMs: number | null }>,
): ParkingCandidate[] {
  const rows = Array.isArray(devbRaw?.results) ? devbRaw.results : [];
  const out: ParkingCandidate[] = [];
  for (const r of rows) {
    const id = String(r?._id ?? "").trim();
    const name = String(r?.name ?? "").trim();
    const coords = r?.coordinates;
    if (!id || !name || !Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 22 || lat > 23 || lon < 113 || lon > 115) continue;

    const live = ogcioMap?.get(id);
    const vacancy = live ? live.vacancy : null;
    const cap = parseVacancyStrict(r?.privateCar?.space);
    out.push({
      id: `ke-${id}`,
      name,
      lat,
      lon,
      vacancy,
      vacancy_known: vacancy !== null,
      vacancy_ev: live?.vacancyEv ?? null,
      capacity_car: cap,
      observedAt: live?.observedAt ?? null,
      observedMs: live?.observedMs ?? null,
      source: live && live.vacancy !== null ? "ogcio_carpark_vacancy" : "devb_ke_carparks",
    });
  }
  return out;
}

/** Convert parsed TD CarparkRows into D5 ParkingCandidates (preserving unknown != 0 & per-park timestamps). */
export function tdRowsToCandidates(rows: CarparkRow[]): ParkingCandidate[] {
  const out: ParkingCandidate[] = [];
  for (const r of rows) {
    if (r.lat === null || r.lon === null || !Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    const vacancy = parseVacancyStrict(r.vacancy);
    const ms = r.updatedAt && Number.isFinite(r.updatedAt.getTime()) ? r.updatedAt.getTime() : null;
    const iso = ms !== null ? new Date(ms).toISOString() : null;
    out.push({
      id: `td-${r.id}`,
      name: r.name,
      lat: r.lat,
      lon: r.lon,
      vacancy,
      vacancy_known: vacancy !== null,
      vacancy_ev: null,
      capacity_car: null,
      observedAt: iso,
      observedMs: ms,
      source: "td_carpark_vacancy",
    });
  }
  return out;
}

/** Parse EPD `ev_chargers.geojson` into compact EV charger points. */
export function parseEvChargersGeo(fc: GeoJSON.FeatureCollection | null | undefined): EvChargerPoint[] {
  const feats = Array.isArray(fc?.features) ? fc.features : [];
  const out: EvChargerPoint[] = [];
  for (const f of feats) {
    if (f?.geometry?.type !== "Point") continue;
    const coords = f.geometry.coordinates;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const total = Number(p["total"] ?? 0);
    if (!Number.isFinite(total) || total <= 0) continue;
    out.push({
      lat,
      lon,
      location_tc: String(p["location_tc"] ?? p["location_en"] ?? ""),
      location_en: String(p["location_en"] ?? p["location_tc"] ?? ""),
      total,
      quick: Number(p["quick"] ?? 0) || 0,
      fast: Number(p["fast"] ?? 0) || 0,
      medium: Number(p["medium"] ?? 0) || 0,
      std: Number(p["std"] ?? 0) || 0,
    });
  }
  return out;
}

function normName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

/** Merge candidates across TD + DEVB Kowloon East + OGCIO, deduplicating close same-name parks. */
export function mergeParkingCandidates(
  tdCandidates: ParkingCandidate[],
  keCandidates: ParkingCandidate[],
): ParkingCandidate[] {
  const merged: ParkingCandidate[] = [...tdCandidates];
  for (const ke of keCandidates) {
    const keNorm = normName(ke.name);
    const dupIdx = merged.findIndex(
      (m) =>
        distanceMeters(m.lat, m.lon, ke.lat, ke.lon) <= 120 &&
        (normName(m.name) === keNorm ||
          (keNorm.length >= 6 && (normName(m.name).includes(keNorm) || keNorm.includes(normName(m.name))))),
    );
    if (dupIdx === -1) {
      merged.push(ke);
    } else {
      const existing = merged[dupIdx]!;
      // Prefer known live vacancy, then fresher publisher timestamp.
      const keBetter =
        (ke.vacancy_known && !existing.vacancy_known) ||
        (ke.vacancy_known === existing.vacancy_known &&
          (ke.observedMs ?? -1) > (existing.observedMs ?? -1));
      if (keBetter) merged[dupIdx] = ke;
    }
  }
  return merged;
}

export interface FindNearestParkingInput {
  center?: { lat: number; lon: number } | null;
  radiusM?: number;
  maxResults?: number;
  query?: string;
  tdVacancyRaw?: unknown;
  tdInfoRaw?: unknown;
  tdRows?: CarparkRow[];
  devbKeRaw?: { results?: DevbKeCarparkRaw[] } | null;
  ogcioVacancyRaw?: { results?: OgcioVacancyEntryRaw[] } | null;
  evChargersGeo?: GeoJSON.FeatureCollection | null;
}

/** Deterministic D5 Parking & EV Finder.
 *  Ranks carparks nearest-with-vacancy within `radiusM` of `center`.
 *  Vacancy unknown is NEVER coerced to 0 (`vacancy: null, vacancy_known: false`). */
export function findNearestParking(input: FindNearestParkingInput = {}): ParkingFinderResult {
  const center =
    input.center && Number.isFinite(input.center.lat) && Number.isFinite(input.center.lon)
      ? input.center
      : HK_DEFAULT_CENTER;
  const radiusM = Number.isFinite(input.radiusM) && (input.radiusM ?? 0) > 0 ? input.radiusM! : PARKING_DEFAULT_RADIUS_M;
  const maxResults = Number.isFinite(input.maxResults) && (input.maxResults ?? 0) > 0 ? input.maxResults! : 20;
  const query = String(input.query ?? "").trim().toLowerCase();

  const sourcesUsed: string[] = [];
  const tdRows =
    input.tdRows ??
    (input.tdVacancyRaw && input.tdInfoRaw
      ? parseCarpark(input.tdVacancyRaw, input.tdInfoRaw, Number.MAX_SAFE_INTEGER)
      : []);
  const tdCandidates = tdRowsToCandidates(tdRows);
  if (tdCandidates.length > 0) sourcesUsed.push("td_carpark_vacancy");

  const ogcioMap = parseOgcioVacancyMap(input.ogcioVacancyRaw);
  if (ogcioMap.size > 0) sourcesUsed.push("ogcio_carpark_vacancy");

  const keCandidates = parseDevbKeCarparks(input.devbKeRaw, ogcioMap);
  if (keCandidates.length > 0) sourcesUsed.push("devb_ke_carparks");

  const evPoints = parseEvChargersGeo(input.evChargersGeo);
  if (evPoints.length > 0) sourcesUsed.push("epd_ev_chargers");

  const allCandidates = mergeParkingCandidates(tdCandidates, keCandidates);

  const enriched: RankedParkingItem[] = allCandidates.map((c) => {
    const dist = distanceMeters(center.lat, center.lon, c.lat, c.lon);
    let evTotal = 0;
    let evFast = 0;
    let bestEvDist: number | null = null;
    for (const ev of evPoints) {
      const d = distanceMeters(c.lat, c.lon, ev.lat, ev.lon);
      if (d <= PARKING_EV_MATCH_RADIUS_M) {
        evTotal += ev.total;
        evFast += ev.quick + ev.fast;
        if (bestEvDist === null || d < bestEvDist) bestEvDist = d;
      }
    }
    const vacancyDisplay = !c.vacancy_known
      ? { tc: "未知", en: "Unknown" }
      : c.vacancy === 0
        ? { tc: "已滿 (0)", en: "Full (0)" }
        : { tc: String(c.vacancy), en: String(c.vacancy) };

    return {
      ...c,
      distance_m: dist,
      ev_chargers_total: evTotal,
      ev_chargers_fast: evFast,
      ev_distance_m: bestEvDist,
      ev_source: evTotal > 0 ? "epd_ev_chargers" : null,
      vacancy_display: vacancyDisplay,
    };
  });

  const evOnly = query === "ev" || query === "充電";
  let filtered = enriched;
  if (evOnly) {
    filtered = enriched.filter((p) => p.ev_chargers_total > 0 || (p.vacancy_ev ?? 0) > 0);
  } else if (query) {
    filtered = enriched.filter((p) => p.name.toLowerCase().includes(query));
  }

  const withinRadius = filtered.filter((p) => p.distance_m <= radiusM);
  const pool = query ? filtered : withinRadius;

  // Rank: 1) live vacancy > 0 (nearest first), 2) unknown vacancy (nearest first), 3) confirmed full 0 (nearest first).
  const tierOf = (p: RankedParkingItem): number => {
    if (p.vacancy_known && (p.vacancy ?? 0) > 0) return 0;
    if (!p.vacancy_known) return 1;
    return 2;
  };
  pool.sort(
    (a, b) =>
      tierOf(a) - tierOf(b) ||
      a.distance_m - b.distance_m ||
      (b.vacancy ?? -1) - (a.vacancy ?? -1) ||
      a.name.localeCompare(b.name),
  );

  return {
    center,
    radius_m: radiusM,
    within_radius_count: withinRadius.length,
    total_candidates: allCandidates.length,
    ev_station_count: evPoints.length,
    items: pool.slice(0, maxResults),
    sources_used: sourcesUsed,
  };
}

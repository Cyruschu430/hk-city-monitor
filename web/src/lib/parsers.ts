// parsers.ts — per-source DATA adapters. The renderer never sees these; they
// turn each source's real payload into the PanelData shapes render.ts draws.
// Parsing is split from fetching so every parser runs offline against the
// captured fixtures in web/test/fixtures/ (parsers.test.ts).
//
// Honesty rules honoured here:
//   - Big5 WSD notices are decoded as big5, never assumed UTF-8 (measured).
//   - XML feeds are flat machine-generated documents; the tag extractor is
//     deliberately small and named as a ceiling (a real XML parser is the
//     upgrade path if a feed grows nesting).
//   - observedAt comes from the PAYLOAD when it carries a timestamp; the
//     panel engine only falls back to fetch time when the source is silent.

import { lang } from "./i18n.ts";
// The ONE place a Date becomes the "YYYY-MM-DD HH:mm" wall string that `relTime`
// re-reads as +08:00. Building it with `toISOString()` here produced UTC and made
// every row eight hours early — see `hkWallTime` in format.ts.
import { hkWallTime } from "./format.ts";
import type { ListItem, StatusCell, Gauge } from "./render.ts";
import type { MtrTrackIndex } from "./mtrTrack.ts";

// --- tiny flat-XML helpers ---------------------------------------------------
// Ceiling: single-level tags, no attributes needed, CDATA not used by these
// feeds. Upgrade path: DOMParser (browser) once a feed grows real nesting.
function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}
function tag(xml: string, name: string): string {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return (m?.[1] ?? "").trim();
}
function ent(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

// --- time helpers -------------------------------------------------------------
/**
 * A datetime that carries no offset is Hong Kong time, and is attached here.
 *
 * `new Date("2026-05-13 09:30")` is parsed in the MACHINE's timezone, so the same
 * ferry row produced 01:30Z on a +08 machine and 09:30Z on a UTC one, and the MTR
 * `"2026-09-23 15:45:18"` stamps were eight hours out on any machine that is not in
 * HKT. The CI runner (UTC) caught it; a developer in Hong Kong would not have.
 * Every publisher's feed in this file means HKT, which the hkWallTime import above
 * already promises, so the offset is added once here instead of at each call site.
 *
 * A date-only string ("2026-05-13") is left alone: JavaScript defines it as UTC
 * midnight, and shifting it by +08:00 would move it to the previous day.
 */
function iso(s: string): Date | null {
  let v = s.trim();
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(v)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
    if (m) v = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}+08:00`;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "17-09-2026 22:00" (DD-MM-YYYY, Hong Kong time) */
export function parseHkDmY(s: string): Date | null {
  const m = /(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  return iso(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00+08:00`);
}

/** " 2026/9/19 下午 01:10:11" — the TD special-traffic feed's locale format. */
export function parseTdDate(s: string): Date | null {
  const m = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s*(上午|下午)?\s*(\d{1,2}):(\d{2}):(\d{2})/.exec(s.trim());
  if (!m) return null;
  let hh = Number(m[5]);
  if (m[4] === "下午" && hh < 12) hh += 12;
  if (m[4] === "上午" && hh === 12) hh = 0;
  const pad = (n: string | number) => String(n).padStart(2, "0");
  return iso(`${m[1]}-${pad(m[2]!)}-${pad(m[3]!)}T${pad(hh)}:${m[6]}:${m[7]}+08:00`);
}

/** "1 小時" / "2.5 小時" / "30 分鐘" / "少於 15 分鐘" → minutes (approximate
    for the level band only; the original string is what gets displayed). */
export function zhDurationMinutes(s: string): number {
  const h = /([\d.]+)\s*小時/.exec(s);
  if (h) return Math.round(Number(h[1]) * 60);
  const m = /(\d+)\s*分鐘/.exec(s);
  if (m) return Number(m[1]);
  return 0;
}

// --- HKO warnsum --------------------------------------------------------------
export interface WarnEntry { name: string; code: string; type?: string; issueTime?: string; updateTime?: string }

export function parseWarnsum(json: Record<string, WarnEntry>): { items: ListItem[]; observedAt: Date | null } {
  const entries = Object.values(json);
  const items: ListItem[] = entries.map((w) => ({
    title: w.type ? `${w.name}（${w.type}）` : w.name,
    time: w.issueTime ? `${lang() === "tc" ? "發出" : "Issued"} ${w.issueTime.slice(0, 16).replace("T", " ")}` : undefined,
    href: "https://www.hko.gov.hk/tc/wxinfo/dailywx/warning.html",
  }));
  const times = entries.map((w) => iso(w.updateTime ?? w.issueTime ?? "")).filter((d): d is Date => d !== null);
  return { items, observedAt: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null };
}

// --- TD special traffic news ---------------------------------------------------
export function parseSpecialTraffic(xml: string): { items: ListItem[]; observedAt: Date | null } {
  const items: ListItem[] = [];
  const times: Date[] = [];
  for (const b of blocks(xml, "message")) {
    const tc = ent(tag(b, "ChinShort") || tag(b, "ChinText"));
    const en = ent(tag(b, "EngShort") || tag(b, "EngText"));
    const when = parseTdDate(tag(b, "ReferenceDate"));
    if (when) times.push(when);
    const text = lang() === "tc" ? tc : en;
    if (!text) continue;
    items.push({
      title: text.replace(/\s*\n\s*/g, " "),
      time: when ? hkWallTime(when) : undefined,
    });
  }
  items.sort((a, b) => (b.time ?? "").localeCompare(a.time ?? ""));
  return { items: items.slice(0, 20), observedAt: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null };
}

// --- WSD water suspension (Big5, pipe-separated) --------------------------------
export interface WsdRecord {
  id: string;
  waterType: string;
  district: string;
  nature: string;
  suspendAt: Date | null;
  resumeAt: Date | null;
  address: string;
  cause: string;
  status: string;
}

export function decodeBig5(bytes: Uint8Array): string {
  return new TextDecoder("big5").decode(bytes);
}

/** Minimum pipe-separated columns in a well-formed WSD row. Used both as the
 *  validity check and to detect continuation lines (see parseWsd). */
const MIN_WSD_COLS = 15;

export function parseWsd(text: string): { records: WsdRecord[]; active: WsdRecord[]; items: ListItem[] } {
  // A record can be split across lines by a CRLF *inside a field* — the upstream
  // data really contains this (CSDI publishes the district as "深水埗區\r\n"), and
  // because the CSV is pipe-delimited while lines are newline-delimited, such a
  // field is indistinguishable from a row break by splitting alone.
  //
  // The recovery is to rejoin FORWARD: a fragment that is short of the 15 fields
  // is the BEGINNING of the row that continues on the next line, because the
  // split happened mid-row. Joining backwards instead (onto the previous,
  // complete line) glues the fragment to the header and destroys both.
  const rawLines = text.split(/\r?\n/);
  const lines: string[] = [];
  let pending = "";
  for (const line of rawLines) {
    if (!line.trim() && !pending) continue;
    const joined = pending + line;
    if (joined.split("|").length < MIN_WSD_COLS) {
      // Still short — this row continues on the next line.
      pending = joined;
      continue;
    }
    lines.push(joined);
    pending = "";
  }
  // A trailing fragment means the file ended mid-row; it cannot be a record.
  const records: WsdRecord[] = [];
  for (const line of lines.slice(1)) {
    const c = line.split("|");
    if (c.length < MIN_WSD_COLS) continue;
    // A rejoined line has had its CRLF removed by the split, but any other
    // control character from upstream would land inside a value; strip them so
    // the district matches the polygon layer by exact equality.
    const field = (i: number): string => (c[i] ?? "").replace(/[\r\n\t]+/g, " ").trim();
    records.push({
      id: field(0),
      waterType: field(2),
      // Trimmed at the parse boundary. The district is joined against the CSDI
      // polygon layer by exact string equality, and BOTH sides have been seen
      // carrying stray whitespace — CSDI publishes 深水埗區 with a trailing CRLF
      // (measured). Without this the map silently fails to highlight an affected
      // district, which reads as "no outage here" rather than as an error.
      district: field(4),
      nature: field(6),
      suspendAt: parseHkDmY(c[7] ?? ""),
      resumeAt: c[8] ? parseHkDmY(c[8]) : null,
      address: field(10).replace(/,\s*$/, ""),
      cause: field(12),
      status: field(14),
    });
  }
  // 「現正停水」is the live state; 「供水已恢復」stays in the feed for a while
  // and is history, not news.
  const active = records.filter((r) => r.status === "現正停水");
  const fmt = (d: Date | null) => (d ? d.toISOString().slice(5, 16).replace("T", " ") : "待定");
  const items: ListItem[] = active.map((r) => ({
    title: `${r.district} ${r.address}`,
    sub: `${r.waterType} · ${r.nature} · ${r.cause}`,
    time: `${fmt(r.suspendAt)} → ${r.resumeAt ? fmt(r.resumeAt) : lang() === "tc" ? "待定" : "TBC"}`,
  }));
  return { records, active, items };
}

// --- ImmD control-point queues ---------------------------------------------------
export const CP_STATIONS: Record<string, { tc: string; en: string }> = {
  HYW: { tc: "香園圍", en: "Heung Yuen Wai" },
  HZM: { tc: "港珠澳大橋", en: "HZMB" },
  LMC: { tc: "落馬洲", en: "Lok Ma Chau" },
  LSC: { tc: "落馬洲支線", en: "Lok Ma Chau Spur Line" },
  LWS: { tc: "羅湖", en: "Lo Wu" },
  MKT: { tc: "文錦渡", en: "Man Kam To" },
  SBC: { tc: "深圳灣", en: "Shenzhen Bay" },
  STK: { tc: "沙頭角", en: "Sha Tau Kok" },
};

export function parseImmdQueue(json: Record<string, { arrQueue: number; depQueue: number }>, stations: string[]): StatusCell[] {
  return stations
    .filter((code) => json[code])
    .map((code) => {
      const q = json[code]!;
      const worst = Math.max(q.arrQueue, q.depQueue);
      const nm = CP_STATIONS[code] ?? { tc: code, en: code };
      // MEASURED: ImmD's sentinel is 99 — the crossing is CLOSED / not
      // collecting queue data (e.g. after its daily opening hours), NOT a
      // 99-minute queue. Showing 99 分鐘 in red read as a huge queue when the
      // control point was simply shut — a truth problem, not a format one.
      if (worst >= 95) {
        return {
          label: lang() === "tc" ? nm.tc : nm.en,
          value: lang() === "tc" ? "已關閉" : "Closed",
          status: 3,
        };
      }
      // Bands: the ImmD app's own "normal" band is under 15 minutes; 30+ is
      // a genuinely long queue for a land crossing.
      const status: StatusCell["status"] = worst <= 15 ? 0 : worst <= 30 ? 1 : 2;
      // 0 minutes is ImmD's "smooth" sentinel, shown as their own 少於 15 分鐘
      // band rather than a cryptic 0′.
      const m = (mins: number) =>
        mins <= 0 ? (lang() === "tc" ? "少於 15 分鐘" : "< 15 min") : `${mins} ${lang() === "tc" ? "分鐘" : "min"}`;
      const dir = lang() === "tc" ? { arr: "入境", dep: "出境" } : { arr: "in", dep: "out" };
      return {
        label: lang() === "tc" ? nm.tc : nm.en,
        value: `${dir.arr} ${m(q.arrQueue)} · ${dir.dep} ${m(q.depQueue)}`,
        status,
      };
    });
}

// --- MarDep cross-boundary ferries (UTF-8 BOM, pipe-separated) -------------------
export function parseFerry(text: string, maxRows: number): { columns: string[]; rows: string[][]; observedAt: Date | null } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  // (the literal above is a UTF-8 BOM, U+FEFF — the feed starts with one)
  const header = (lines[0] ?? "").split("|");
  let observedAt: Date | null = null;
  const rows = lines.slice(1, maxRows + 1).map((l) => {
    const c = l.split("|");
    // Column 0 is 抵達時間 "YYYY-MM-DD HH:mm" — the row's OWN timestamp. This
    // feed is famous for lagging: a fresh fetch can still surface rows from
    // weeks ago, so the panel's honesty must come from the ROW dates, not the
    // fetch time — observedAt = latest row date, and the panel degrades to
    // stale when those dates are old even though the HTTP request was new.
    const when = iso(c[0] ?? "");
    if (when && (!observedAt || when > observedAt)) observedAt = when;
    return [c[0]?.slice(5) ?? "", c[1] ?? "", c[2] ?? "", c[3] ?? "", c[5] ?? ""];
  });
  return {
    columns: header.length >= 6 ? [header[0]!, header[1]!, header[2]!, header[3]!, header[5]!] : ["時間", "出發地", "營運公司", "碼頭", "現況"],
    rows,
    observedAt,
  };
}

// --- HKIA flights ------------------------------------------------------------------
interface HkiaFlight { time: string; flight: { no: string }[]; status: string; origin: string[] }
interface HkiaDay { date: string; list: HkiaFlight[]; lastUpdatedTime?: string }

export function parseFlights(json: HkiaDay[], maxRows: number): { columns: string[]; rows: string[][]; observedAt: Date | null } {
  const rows: string[][] = [];
  let observedAt: Date | null = null;
  for (const day of json) {
    const lu = day.lastUpdatedTime ? iso(day.lastUpdatedTime) : null;
    if (lu && (!observedAt || lu > observedAt)) observedAt = lu;
    for (const f of day.list ?? []) {
      rows.push([
        `${day.date.slice(5)} ${f.time}`,
        f.flight.map((x) => x.no).join("／"),
        (f.origin ?? []).join("／"),
        f.status || "—",
      ]);
      if (rows.length >= maxRows) break;
    }
    if (rows.length >= maxRows) break;
  }
  const columns = lang() === "tc" ? ["時間", "航班", "來自", "狀態"] : ["Time", "Flight", "From", "Status"];
  return { columns, rows, observedAt };
}

// --- HA A&E waiting ------------------------------------------------------------------
export interface AeRow { hospName: string; t45p50: string; t45p95: string }

/** "2026年9月25日 下午6時15分" — the Hospital Authority's A&E update stamp.
 *
 * MEASURED 2026-09-25 against the live feed (`ha_ae_waiting`, aedwtdata2-tc.json):
 * `updateTime` is this exact Chinese form, and `parseAeWaiting` fed it to
 * `new Date()`, which cannot parse it — so `observedAt` was **always null**.
 *
 * Not cosmetic. With no timestamp the panel never degrades, so a frozen HA feed
 * would go on looking live indefinitely — the one failure this whole app exists to
 * prevent (constraint 2, "never present stale data as live"). The fixture carries
 * the same unparseable string, so a test that had asserted the timestamp would
 * have caught it; none did.
 *
 * Handles 上午 (AM) and 下午 (PM) including the 12-hour edges: 上午12時 is 00 and
 * 下午12時 is 12, which the naive `+12` gets wrong. */
export function parseHkChineseDate(s: string): Date | null {
  const m = /(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*(上午|下午)?\s*(\d{1,2})\s*[時时](?:\s*(\d{1,2})\s*分?)?/.exec(s);
  if (!m) return null;
  const [, y, mo, d, half, hRaw, minRaw] = m;
  let h = Number(hRaw);
  if (half === "下午" && h < 12) h += 12;
  if (half === "上午" && h === 12) h = 0;
  const p = (n: number) => String(n).padStart(2, "0");
  return iso(`${y}-${p(Number(mo))}-${p(Number(d))}T${p(h)}:${p(Number(minRaw ?? 0))}:00+08:00`);
}

export function parseAeWaiting(json: { waitTime: AeRow[]; updateTime?: string }): { cells: Gauge[]; observedAt: Date | null } {
  const cells: Gauge[] = (json.waitTime ?? []).map((w) => {
    const mins = zhDurationMinutes(w.t45p50);
    // A&E triage 4/5 median: under an hour is normal for Hong Kong, over two
    // hours is a bad night. The displayed value is the source's own string.
    const level = mins <= 60 ? "ok" : mins <= 120 ? "warn" : "alert";
    return { label: w.hospName, value: w.t45p50, level };
  });
  // Fall back to the English/ISO form too, in case HA ever switches — a parser
  // that only understands one spelling of its own source is how this broke.
  const at = json.updateTime ? (parseHkChineseDate(json.updateTime) ?? iso(json.updateTime)) : null;
  return { cells, observedAt: at };
}

// --- Leave planner (prebuilt static JSON) ----------------------------------------------
interface LeaveYear { best_bridges: { from: string; to: string; days_off: number; leave_days: number; efficiency: number; note: string }[] }

export function parseLeavePlan(json: { generated: string; years: Record<string, LeaveYear> }, year: string, maxRows: number): { columns: string[]; rows: string[][]; observedAt: Date | null } {
  const y = json.years[year];
  const rows = (y?.best_bridges ?? []).slice(0, maxRows).map((b) => [
    `${b.from.slice(5)} → ${b.to.slice(5)}`,
    String(b.days_off),
    String(b.leave_days),
    `×${b.efficiency}`,
    b.note,
  ]);
  const columns = lang() === "tc" ? ["日期", "連假", "請假", "效益", "備註"] : ["Dates", "Off", "Leave", "Gain", "Note"];
  return { columns, rows, observedAt: iso(json.generated ?? "") };
}

// --- HKO gridded rainfall nowcast -------------------------------------------------
export interface NowcastGrid {
  updated: string;
  ending: string;
  step: number;
  lats: number[]; // descending
  lons: number[]; // ascending
  vals: number[][]; // [lat][lon] mm
  max: number;
}

export function parseNowcast(csv: string, bbox: [number, number, number, number]): NowcastGrid | null {
  const frames = parseNowcastFrames(csv, bbox);
  return frames.length ? frames[0]! : null;
}

/**
 * Every forecast horizon in the nowcast, in time order.
 *
 * MEASURED 2026-09-25: the CSV carries FOUR half-hourly horizons, not one —
 * `202609250824` updated, ending `0854`, `0924`, `0954`, `1024`. The old parser
 * `break`s at the first horizon change ("first forecast horizon only — the map
 * shows the next slot"), which threw away three quarters of the payload and made
 * an animation impossible.
 *
 * Frames are keyed by their own ENDING stamp rather than by position, so a
 * re-ordered or partially-published file still produces correctly labelled
 * frames instead of silently mislabelling +60min as +30min.
 */
export function parseNowcastFrames(csv: string, bbox: [number, number, number, number]): NowcastGrid[] {
  const [minLat, minLon, maxLat, maxLon] = bbox;
  const pad = 0.06;
  const lines = csv.split(/\r?\n/);
  // ending -> accumulated cells. The published file groups by horizon, but
  // keying on the stamp means a differently-ordered file cannot mislabel a frame.
  const byEnding = new Map<string, { updated: string; cells: Map<string, number> }>();
  let step = Infinity;
  let prevLat = 0;
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i]!.split(",");
    if (c.length < 5) continue;
    const updated = c[0]!;
    const ending = c[1]!;
    const lat = Number(c[2]);
    const lon = Number(c[3]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (prevLat && Math.abs(lat - prevLat) > 1e-9) step = Math.min(step, Math.abs(lat - prevLat));
    prevLat = lat;
    if (lat < minLat - pad || lat > maxLat + pad || lon < minLon - pad || lon > maxLon + pad) continue;
    let f = byEnding.get(ending);
    if (!f) {
      f = { updated, cells: new Map() };
      byEnding.set(ending, f);
    }
    f.cells.set(`${lat.toFixed(3)},${lon.toFixed(3)}`, Number(c[4]));
  }
  if (byEnding.size === 0) return [];
  if (!Number.isFinite(step) || step === Infinity) step = 0.02;

  // Ascending by stamp == ascending by time, because the format is fixed-width
  // YYYYMMDDHHMM (a lexical sort is a chronological one).
  return [...byEnding.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([ending, f]) => {
      const lats = [...new Set([...f.cells.keys()].map((k) => Number(k.split(",")[0])))].sort((a, b) => b - a);
      const lons = [...new Set([...f.cells.keys()].map((k) => Number(k.split(",")[1])))].sort((a, b) => a - b);
      let max = 0;
      const vals = lats.map((la) =>
        lons.map((lo) => {
          const v = f.cells.get(`${la.toFixed(3)},${lo.toFixed(3)}`) ?? 0;
          if (v > max) max = v;
          return v;
        }),
      );
      return { updated: f.updated, ending, step, lats, lons, vals, max };
    })
    .filter((g) => g.lats.length > 0 && g.lons.length > 0);
}

// --- Tropical cyclones -------------------------------------------------------------
export interface TcInfo { id: string; tcName: string; enName: string; trackUrl: string }

export function parseTcList(xml: string): TcInfo[] {
  return blocks(xml, "TropicalCyclone").map((b) => ({
    id: tag(b, "TropicalCycloneID"),
    tcName: tag(b, "TropicalCycloneChineseName"),
    enName: tag(b, "TropicalCycloneEnglishName"),
    trackUrl: tag(b, "TropicalCycloneURL").replace(/^http:\/\//, "https://"),
  })).filter((t) => t.id);
}

export interface TcPoint { lat: number; lon: number; time: string; intensity: string; wind: string; forecast: boolean }

function deg(s: string): number {
  const m = /([\d.]+)([NSEW])/.exec(s);
  if (!m) return 0;
  const v = Number(m[1]);
  return m[2] === "S" || m[2] === "W" ? -v : v;
}

export function parseTcTrack(xml: string): { name: string; enName: string; bulletinTime: Date | null; points: TcPoint[] } {
  const report = tag(xml, "WeatherReport") ? xml : "";
  const read = (blk: string, forecast: boolean): TcPoint => ({
    lat: deg(tag(blk, "Latitude")),
    lon: deg(tag(blk, "Longitude")),
    time: tag(blk, "Time"),
    intensity: tag(blk, "Intensity"),
    wind: tag(blk, "MaximumWind"),
    forecast,
  });
  const points = [
    ...blocks(report, "PastInformation").map((b) => read(b, false)),
    ...blocks(report, "ForecastInformation").map((b) => read(b, true)),
  ].filter((p) => p.lat !== 0 || p.lon !== 0);
  return {
    name: tag(xml, "TropicalCycloneChineseName") || tag(xml, "TropicalCycloneName"),
    enName: tag(xml, "TropicalCycloneEnglishName") || tag(xml, "TropicalCycloneName"),
    bulletinTime: iso(tag(xml, "BulletinTime")),
    points,
  };
}

// --- RSS feeds (news.gov.hk, RTHK) ----------------------------------------------
/** RFC 822-ish dates from RSS: "Fri, 19 Sep 2026 13:00:00 +0800" /
    "2026/09/19 13:00 +08". Parsed defensively; null when unrecognisable. */
export function parseRssDate(s: string): Date | null {
  const t = s.trim();
  const d = new Date(t.replace(/GMT|UTC/i, "Z").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (!Number.isNaN(d.getTime())) return d;
  const m = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(t);
  if (m) {
    const g = m.slice(1).map((x) => x ?? "");
    return iso(`${g[0]}-${g[1]!.padStart(2, "0")}-${g[2]!.padStart(2, "0")}T${g[3]!}:${g[4]!}:00+08:00`);
  }
  return null;
}

export function parseRss(xml: string, max = 25): { items: ListItem[]; observedAt: Date | null } {
  const items: ListItem[] = [];
  const times: Date[] = [];
  for (const b of blocks(xml, "item").slice(0, max)) {
    const title = ent(stripCdata(tag(b, "title")));
    const link = ent(tag(b, "link"));
    if (!title) continue;
    const when = parseRssDate(tag(b, "pubDate"));
    if (when) times.push(when);
    items.push({
      title,
      time: when ? hkWallTime(when) : undefined,
      href: link || undefined,
    });
  }
  return { items, observedAt: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null };
}

function stripCdata(s: string): string {
  const m = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(s.trim());
  return m ? m[1]! : s.trim();
}

// --- MTR next train (rt.data.gov.hk mirror; keyless) ------------------------------

/** A timestamp that is either ISO-with-offset (KMB: "2026-09-23T15:53:00+08:00")
    or bare local with no T and no timezone (MTR: "2026-09-23 15:45:18"). Both
    shapes are MEASURED from the live payloads, not assumed. `iso` attaches the
    +08:00 that the bare shape leaves out. */
function parseStamp(s: string | undefined | null): Date | null {
  return s ? iso(s) : null;
}

/** MTR destination codes → names. A code that is NOT in this table is shown AS
    the code: inventing a Chinese name for an unverified code is exactly the
    plausible-looking fabrication this project must not do.
    ponytail: ISL only, the configured default. Extend as lines are configured. */
export const MTR_DEST: Record<string, { tc: string; en: string }> = {
  CHW: { tc: "柴灣", en: "Chai Wan" },
  KET: { tc: "堅尼地城", en: "Kennedy Town" },
};

/** `data` is keyed "<line>-<sta>"; UP and DOWN are separate lists of at most 4
    trains each. `valid: "N"` means the train is NOT in passenger service — it is
    shown and marked rather than dropped, because a silently shorter list reads
    as "these are all the trains there are". */
export function parseMtrSchedule(
  j: {
    sys_time?: string;
    data?: Record<string, { UP?: unknown[]; DOWN?: unknown[] }>;
  },
  names?: Record<string, { tc: string; en: string }>,
): { items: ListItem[]; observedAt: Date | null } {
  const tc = lang() === "tc";
  const key = j.data ? Object.keys(j.data)[0] : undefined;
  const block = key ? j.data?.[key] : undefined;
  const rows: { r: Record<string, unknown>; up: boolean }[] = [];
  for (const dir of ["UP", "DOWN"] as const) {
    for (const r of (block?.[dir] ?? []) as Record<string, unknown>[]) rows.push({ r, up: dir === "UP" });
  }
  const items: ListItem[] = rows
    .map(({ r }) => {
      const ttnt = Number(r["ttnt"]);
      const code = String(r["dest"] ?? "");
      const nm = (names ?? MTR_DEST)[code] ?? { tc: code, en: code };
      const inService = String(r["valid"] ?? "Y") !== "N";
      return {
        ttnt: Number.isFinite(ttnt) ? ttnt : Number.MAX_SAFE_INTEGER,
        item: {
          // Simple readout : destination + minutes, nothing else.
          // Platform and 上行/下行 are dropped — for someone tracking their own station
          // the destination already implies the direction, and a platform number is
          // noise until you are standing on the concourse.
          title: `${tc ? "往" : "to "}${tc ? nm.tc : nm.en}${inService ? "" : tc ? "（不載客）" : " (not in service)"}`,
          time: Number.isFinite(ttnt) ? (ttnt <= 0 ? (tc ? "即將" : "due") : `${ttnt} ${tc ? "分鐘" : "min"}`) : "—",
        } satisfies ListItem,
      };
    })
    .sort((a, b) => a.ttnt - b.ttnt)
    .map((x) => x.item);
  return { items, observedAt: parseStamp(j.sys_time) };
}

/** Minutes from a rendered "7 分鐘" / "11 min" / "due" label, for ORDERING only.
 *
 *  The per-line schedule arrives already sorted, but a station served by four lines merges four
 *  lists, and sorting the merged set on the DISPLAY string is lexical: "11 分鐘" sorts before
 *  "7 分鐘", so the list reads as unsorted at exactly the stations people care about. "due"/"即將"
 *  carries no number and sorts first, which is what it means.
 *
 *  Lives here rather than in the adapter so it can be asserted without a network call. */
export function minsFromLabel(label: string | undefined): number {
  const m = /(\d+)/.exec(label ?? "");
  return m ? Number(m[1]) : 0;
}

// --- MTR train position ESTIMATE -------------------------------------------------
// MTR publishes no GTFS-RT vehicle positions, only next-train ETAs. A train
// reported "N minutes from terminus T" is placed by linear interpolation along
// T's line, N/travel_min stations back from T, assuming constant speed. This is
// an ESTIMATE, not a fix — the layer label and popup say so.
export interface MtrStationsData {
  stations: Record<string, { code: string; name_tc: string; name_en: string; lat: number | null; lon: number | null }>;
  lines: Record<string, { name_tc: string; name_en: string; DT: string[]; UT: string[]; branches?: { diverge: string; stops: string[] }[] }>;
  travel_min: number;
}

export interface MtrTrain {
  id: string;
  line: string;
  dest: string;
  dest_tc: string;
  dest_en: string;
  fromSta?: string;
  toSta?: string;
  lat: number;
  lon: number;
  heading: number; // degrees, along the current segment (a→b), not at the terminus
  ttnt: number;
}

/** One upcoming train at a terminus, as the schedule feed reports it. */
export interface MtrSchedule {
  line: string;
  dir: "UP" | "DOWN";
  dest: string;
  ttnt: number;
}

function bearingDeg(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const lat1 = (aLat * Math.PI) / 180;
  const lat2 = (bLat * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

export function estimateMtrTrains(
  schedules: MtrSchedule[],
  mtr: MtrStationsData,
  trackIndex?: MtrTrackIndex,
): MtrTrain[] {
  const out: MtrTrain[] = [];
  const travel = mtr.travel_min || 2.5;
  for (const s of schedules) {
    const line = mtr.lines[s.line];
    if (!line) continue;
    const destSta = mtr.stations[s.dest];
    if (!destSta?.lat || !destSta?.lon) continue;
    if (!Number.isFinite(s.ttnt) || s.ttnt < 0) continue;
    // UP = towards the line's first stop, DOWN = towards the last. fwd is the
    // ordered stop list the train is travelling ALONG (dest at its tail).
    const fwd = s.dir === "DOWN" ? line.DT : line.UT;
    const di = fwd.indexOf(s.dest);
    if (di < 0) continue; // branch terminus or unknown — skip (ponytail: spurs unmodelled)
    const k = s.ttnt / travel;
    if (k > fwd.length - 1) continue; // beyond the line — ETA longer than the whole run
    const back = di - k;
    const i0 = Math.max(0, Math.floor(back));
    const i1 = Math.min(fwd.length - 1, i0 + 1);
    const c0 = fwd[i0];
    const c1 = fwd[i1];
    if (!c0 || !c1) continue;
    const a = mtr.stations[c0];
    const b = mtr.stations[c1];
    if (!a?.lat || !a?.lon || !b?.lat || !b?.lon) continue;
    const t = Math.max(0, Math.min(1, back - i0));
    let lat: number;
    let lon: number;
    let heading: number;
    if (trackIndex && c0 !== c1) {
      const sampled = trackIndex.sampleBetween(s.line, a.lat, a.lon, b.lat, b.lon, t);
      lat = sampled.lat;
      lon = sampled.lon;
      heading = sampled.bearingDeg;
    } else {
      lat = a.lat + (b.lat - a.lat) * t;
      lon = a.lon + (b.lon - a.lon) * t;
      // ponytail: nose along the CURRENT segment (a→b), not at the far terminus —
      // a curved line pointing at its destination reads as drifting sideways off the track.
      heading = (bearingDeg(a.lat, a.lon, b.lat, b.lon) + 360) % 360;
    }
    out.push({
      id: `${s.line}-${s.dest}-${Math.round(s.ttnt * 10)}`,
      line: s.line,
      dest: s.dest,
      dest_tc: destSta.name_tc,
      dest_en: destSta.name_en,
      fromSta: c0,
      toSta: c1,
      lat, lon, heading, ttnt: s.ttnt,
    });
  }
  return out;
}

export function mtrToGeoJson(trains: MtrTrain[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: trains.map((t) => {
      const mins = Math.max(1, Math.round(t.ttnt));
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [t.lon, t.lat] },
        properties: {
          Name: `${lang() === "tc" ? "往" : "to "}${lang() === "tc" ? t.dest_tc : t.dest_en} · ${mins} ${lang() === "tc" ? "分鐘" : "min"}`,
          bearing: t.heading,
          dest: t.dest,
          line: t.line,
          ttnt: mins,
          estimated: true,
        },
      };
    }),
  };
}

export function mtrStatus(trains: MtrTrain[]): StatusCell[] {
  return [{
    label: lang() === "tc" ? "推算列車" : "Estimated trains",
    value: String(trains.length),
    status: trains.length > 0 ? 0 : 2,
  }];
}

/** KMB arrivals at ONE stop, every route at once (`/stop-eta/{stop_id}`).
    🔴 `rmk` is displayed, never dropped. The live capture contains "原定班次" /
    "Scheduled Bus", which means the time is PREDICTED FROM THE TIMETABLE, not a
    GPS-tracked bus. A panel that hides that claims precision it has not got. */
export function parseKmbStopEta(j: {
  generated_timestamp?: string;
  data?: {
    route?: string;
    dest_tc?: string;
    dest_en?: string;
    eta?: string | null;
    rmk_tc?: string;
    rmk_en?: string;
  }[];
}): { columns: string[]; rows: string[][]; observedAt: Date | null } {
  const tc = lang() === "tc";
  const gen = parseStamp(j.generated_timestamp);
  const rows = (j.data ?? []).map((d) => {
    const eta = parseStamp(d.eta);
    let mins = "—";
    if (eta && gen) {
      const m = Math.round((eta.getTime() - gen.getTime()) / 60_000);
      mins = m <= 0 ? (tc ? "即將" : "due") : String(m);
    }
    return [
      String(d.route ?? ""),
      (tc ? d.dest_tc : d.dest_en || d.dest_tc) ?? "",
      mins,
      (tc ? d.rmk_tc : d.rmk_en) || "",
    ];
  });
  return {
    columns: [tc ? "路線" : "Route", tc ? "目的地" : "Destination", tc ? "到站" : "Arrival", tc ? "備註" : "Remark"],
    rows,
    observedAt: gen,
  };
}

// --- Yahoo Finance chart (proxy; keyless) -----------------------------------------
export interface QuoteRow {
  symbol: string;
  price: number;
  prevClose: number;
  changePct: number;
  time: Date | null;
  spark: number[]; // last close values, for the sparkline
}

/** v8 chart JSON → one quote row. The meta block carries the numbers; the
    close[] histogram is the sparkline. */
export function parseYahooQuote(json: unknown): QuoteRow | null {
  const result = (json as { chart?: { result?: unknown[] } })?.chart?.result?.[0] as
    | { meta?: Record<string, unknown>; timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }
    | undefined;
  if (!result?.meta) return null;
  const price = Number(result.meta["regularMarketPrice"]);
  const prev = Number(result.meta["chartPreviousClose"] ?? result.meta["previousClose"]);
  const closes = (result.indicators?.quote?.[0]?.close ?? []).filter((c): c is number => typeof c === "number");
  const spark = closes.slice(-60).map((c) => Number(c.toFixed(1)));
  const t = result.meta["regularMarketTime"];
  return {
    symbol: String(result.meta["symbol"] ?? "?"),
    price,
    prevClose: prev || price,
    changePct: prev ? ((price - prev) / prev) * 100 : 0,
    time: typeof t === "number" ? new Date(t * 1000) : null,
    spark,
  };
}

export function parseCoingecko(json: Record<string, { hkd?: number }>, ids: string[]): { rows: [string, string, string][]; observedAt: Date | null } {
  const rows: [string, string, string][] = [];
  for (const id of ids) {
    const v = json[id]?.hkd;
    // CoinGecko may omit a coin; keep the row honest with —.
    rows.push([id, v === undefined ? "—" : Number(v).toLocaleString("en-US"), "HKD"]);
  }
  return { rows, observedAt: null };
}

// --- AQHI (EPD city-dashboard JSON) -----------------------------------------------
export interface AqhiStation { station: string; aqhi: number; healthRisk: string }

/** dashboard.data.gov.hk/aqhi-individual returns an array:
    [{station:"Central/Western", aqhi:4, health_risk:"Moderate", publish_date}].
    frontend shows the English zone name (the official AQHI labels are English
    zone names); the risk band drives the gauge colour. */
export function parseAqhiDashboard(json: unknown): { cells: Gauge[]; observedAt: Date | null } {
  const list = (json as { station?: string; aqhi?: number; health_risk?: string; publish_date?: string }[] | undefined) ?? [];
  const cells = list
    .filter((s) => s.station && typeof s.aqhi === "number")
    .map((s) => {
      const v = s.aqhi!;
      const level: Gauge["level"] = v <= 3 ? "ok" : v <= 6 ? "warn" : "alert";
      return { label: s.station!, value: String(v), level };
    });
  const times = list.map((s) => iso(s.publish_date ?? "")).filter((d): d is Date => d !== null);
  return { cells, observedAt: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null };
}

/** Normalise a CSDI station name ("Tsuen Wan Air Quality Monitoring Station")
 *  to the live dashboard's key ("Tsuen Wan") so the AQHI layer can merge the
 *  two publishers by name. A station that does not strip cleanly keeps its raw
 *  name, so a name nobody can match simply finds no geometry and is not drawn. */
export function aqhiStationKey(name: unknown): string {
  return String(name ?? "").replace(" Air Quality Monitoring Station", "").trim();
}

/** Parse TD's occupancystatus.csv (on-street sensor parking) into city-wide
 *  counts. Column 3 is OccupancyStatus: O = occupied, V = vacant; the date
 *  (MM/DD/YYYY hh:mm:ss AM/PM) is column 4. The columns were misread once (N/NU in
 *  column 2 are ParkingMeterStatus, NOT occupancy) — the test pins the indices. */
export function parseSensorOccupancy(csv: string): { total: number; occupied: number; vacant: number; updated: string } {
  let occupied = 0;
  let vacant = 0;
  // THE LATEST ROW IS THE LATEST INSTANT, NOT THE LARGEST STRING. This compared the raw date
  // text, and the column is written MM/DD/YYYY: measured on the live feed 2026-10-19, ten rows
  // still said 12/29/2025 and two said 07/03/2023, and "12/29/2025" sorts AFTER "10/19/2026"
  // because "12" > "10". Those ten stale rows therefore outvoted the 20,693 rows written that
  // same afternoon, and the panel reported 2025 as the feed's update date. Parse, then compare.
  // `updated` still returns the publisher's own text, because that is what the cell shows.
  let latestMs = Number.NEGATIVE_INFINITY;
  let updated = "";
  for (const line of csv.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const cols = line.split(",");
    const status = cols[2]?.trim() ?? "";
    if (status === "O") occupied++;
    else if (status === "V") vacant++;
    const d = (cols[3] ?? "").trim();
    if (!d) continue;
    const t = Date.parse(d);
    // An unparseable date is skipped rather than winning by accident: a malformed cell must
    // not be able to name the feed's update time.
    if (Number.isFinite(t) && t > latestMs) {
      latestMs = t;
      updated = d;
    }
  }
  return { total: occupied + vacant, occupied, vacant, updated };
}

/** EPD beach water-quality RSS → per-beach grade + position. The RSS carries
 *  its own WGS84 cells (DMS, html-escaped); scripts/build_beaches.py snapshots
 *  the same positions so the map has geometry, but the GRADE here is always
 *  the live RSS one. A beach the RSS stops publishing simply drops out. */
export interface BeachGrade {
  name: string;
  gradeTc: string;
  gradeKey: "good" | "fair" | "poor" | "verypoor" | "unknown";
  lat: number | null;
  lon: number | null;
}
export function parseBeachRss(xml: string): BeachGrade[] {
  const out: BeachGrade[] = [];
  for (const it of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = it[1]!;
    const t = body.match(/<title>([\s\S]*?)<\/title>/);
    if (!t) continue;
    const m = t[1]!.trim().match(/^(.*?泳灘)的水質被評為(.*)$/);
    if (!m) continue;
    const gradeTc = m[2]!;
    const gradeKey = gradeTc.includes("良好") ? "good" : gradeTc.includes("一般") ? "fair" : gradeTc.includes("欠佳") ? "poor" : gradeTc.includes("極差") ? "verypoor" : "unknown";
    const d = body.match(/<description>([\s\S]*?)<\/description>/);
    let lat: number | null = null;
    let lon: number | null = null;
    if (d) {
      const desc = d[1]!.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      const latM = desc.match(/緯度 \(北\):.*?(\d+)°\s*(\d+)'\s*([\d.]+)"/);
      const lonM = desc.match(/經度 \(東\):.*?(\d+)°\s*(\d+)'\s*([\d.]+)"/);
      if (latM && lonM) {
        const dm = (d0: number, m0: number, s0: number) => d0 + m0 / 60 + s0 / 3600;
        lat = dm(+latM[1]!, +latM[2]!, +latM[3]!);
        lon = dm(+lonM[1]!, +lonM[2]!, +lonM[3]!);
      }
    }
    out.push({ name: m[1]!, gradeTc, gradeKey, lat, lon });
  }
  return out;
}

/** MTR feeder-bus ETA: one getSchedule response (a whole route) → a stop-level
 *  next-bus summary keyed by busStopId — which IS the stops file's STATION_ID,
 *  so the adapter joins by id with zero name-matching. The 108000-second
 *  sentinel is the publisher's "no service on this leg" placeholder (30 h);
 *  arrivalTimeText is the publisher's own language-aware string (「8 分鐘」/
 *  "8 minutes" / 即將開出) and is kept verbatim, never recomputed. */
export interface MtrBusEta {
  etaText: string;
  minutes: number | null;
  lineRef: string;
  delayed: boolean;
  suspended: boolean;
}
export function parseMtrBusEta(json: unknown): Map<string, MtrBusEta> {
  const out = new Map<string, MtrBusEta>();
  const stops = (json as { busStop?: unknown[] }).busStop ?? [];
  for (const rawStop of stops) {
    const s = rawStop as { busStopId?: string; isSuspended?: string; bus?: unknown[] };
    const id = s.busStopId;
    if (!id) continue;
    let best: { key: number; eta: MtrBusEta } | null = null;
    for (const rawBus of s.bus ?? []) {
      const b = rawBus as { arrivalTimeInSecond?: string; arrivalTimeText?: string; isDelayed?: string; lineRef?: string };
      const sec = Number(b.arrivalTimeInSecond);
      if (Number.isFinite(sec) && sec > 108000) continue; // 30 h sentinel = no service
      const etaText = String(b.arrivalTimeText ?? "");
      if (!Number.isFinite(sec) && !etaText) continue;
      const key = Number.isFinite(sec) ? sec : 1e9;
      const eta: MtrBusEta = {
        etaText,
        minutes: Number.isFinite(sec) ? Math.round(sec / 60) : null,
        lineRef: String(b.lineRef ?? ""),
        delayed: b.isDelayed === "1",
        suspended: s.isSuspended === "1",
      };
      if (!best || key < best.key) best = { key, eta };
    }
    if (best) out.set(id, best.eta);
  }
  return out;
}

// The TD AI Video Analytics per-camera parse used to live here. It moved to
// `scripts/build_ai_cctv.py` because the endpoint sends NO CORS header at all (measured
// 2026-10-13 — the "CORS *" this comment used to claim was never true), so no browser could
// ever have run it: the guards it encoded (Is_valid "N" → no data; a 0/0 segment is not a
// stopped road) are asserted in that script's own run, and check-layers asserts the numbers
// reaching the layer. Two implementations of one rule is how they drift.

/** Journey Time Indicators (2nd Gen): the TD XML maps location_id +
 *  destination_id → minutes + COLOUR_ID. Verified 2026-10-06 at 22:23: 82/83
 *  readings were 3 with 4–10 min (night, free-flow) and the single 28-min leg
 *  was 2 → 3 = green, 2 = amber, 1 = red. JOURNEY_DATA is the publisher's own
 *  number — displayed verbatim, never recomputed. Key: `${loc}|${dest}` joins
 *  the CSDI indicator-locations file by id with zero name matching. */
export interface JourneyTimeReading {
  minutes: number;
  colour: 1 | 2 | 3;
}
export function parseJourneyTime(xml: string): Map<string, JourneyTimeReading> {
  const out = new Map<string, JourneyTimeReading>();
  const re = /<jtis_journey_time>([\s\S]*?)<\/jtis_journey_time>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const block = m[1] ?? "";
    const field = (name: string) => {
      const f = block.match(new RegExp(`<${name}>([^<]*)</${name}>`));
      return f ? f[1]!.trim() : "";
    };
    const loc = field("LOCATION_ID");
    const dest = field("DESTINATION_ID");
    if (!loc || !dest) continue;
    const minutes = Number(field("JOURNEY_DATA"));
    if (!Number.isFinite(minutes)) continue;
    const colour = Number(field("COLOUR_ID"));
    out.set(`${loc}|${dest}`, { minutes, colour: colour === 1 || colour === 2 ? colour : 3 });
  }
  return out;
}

/** Normalise an HKO regional-station name for the 1-minute temperature merge:
 *  strip the standard suffixes, and alias the three CSV abbreviations CSDI
 *  spells out (measured 2026-10-06: 36/39 match cleanly, these three did not).
 *  The alias key is the CSDI-side name; the map looks up the CSV-side key. */
export function hkoStationKey(name: unknown): string {
  const ALIAS: Record<string, string> = {
    "HK Observatory": "Hong Kong Observatory",
    "HK Park": "Hong Kong Park",
    "Chek Lap Kok": "Hong Kong International Airport",
  };
  const raw = String(name ?? "").trim();
  return (ALIAS[raw] ?? raw)
    .replace(/ (Automatic Weather Station|Weather Station|AWS)$/i, "")
    .toLowerCase();
}

/** Parse HKO's latest_1min_temperature.csv into station-key → "24.6 12:30".
 *  The timestamp column is "202610061330" (no separator, HKT); the value is
 *  kept with the reading so the popup can say when it was taken. */
export function parse1MinTemp(csv: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = csv.split(/\r?\n/);
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const [ts, name, temp] = line.split(",");
    if (!name || !temp) continue;
    const key = hkoStationKey(name);
    if (!key) continue;
    const t = String(ts ?? "").trim();
    const hh = t.length >= 12 ? `${t.slice(8, 10)}:${t.slice(10, 12)}` : "";
    out.set(key, `${String(temp).trim()} ${hh}`);
  }
  return out;
}

// --- Carpark vacancy (Transport Department) ---------------------------------------
export interface CarparkRow {
  id: string;
  name: string;
  /** Free PRIVATE-CAR spaces (vehicle_type "P"), or **null when TD reports no figure**.
   *
   *  TD writes `vacancy: -1` for a category it has no number for — measured on the live feed,
   *  -1 is the ONLY negative value it ever publishes, so it is a sentinel and not a count.
   *  92 of 556 parks have nothing but -1 for the private car, and summing them printed
   *  「-1」 spaces for all 92: a number that is not wrong-looking enough to be reported but is
   *  certainly not a car park with minus one space. Those rows are now "no figure". */
  vacancy: number | null;
  /** Last time THIS car park reported, from the feed's own `lastupdate`.
   *
   *  Per-park, not per-feed, and that matters: TD updates each car park
   *  independently, so one row can be minutes old while the one beside it is a
   *  week old. Without carrying this the panel has no way to say which. */
  updatedAt: Date | null;
  /** WGS84 position from TD's `basic_info_all`, or null when the record carried no usable pair.
   *
   *  Added 2026-10-06 for the carpark POINT layer. The vacancy feed has no position at all, so
   *  without this the twenty table rows are the only carpark output the app can produce. Null is a
   *  first-class value, not a failure: a park with no coordinate belongs in the table and NOT on the
   *  map, and defaulting to 0/0 would place it in the Atlantic, which reads as real.
   *
   *  The join is by `park_id` and BOTH sides are TD's own ids ("tdc166p1"). The other publisher of
   *  Hong Kong carpark vacancy — data.gov.hk's one-stop feed — numbers the same car parks "12" and
   *  carries its own coordinates; its ids are NOT interchangeable with these, and a layer built on
   *  that feed would need a join nobody can verify. */
  lat: number | null;
  lon: number | null;
}

/** vacancy_all.json + basic_info_all.json both wrap {car_park:[…]}; merge by
 *  park_id, cap at maxRows, sort by free spaces (most first).
 *
 *  TWO MEASURED DEFECTS FIXED HERE 2026-09-25 — both had been live, and neither
 *  was visible, because a table of plausible numbers looks correct:
 *
 *  1. `capacity` DOES NOT EXIST. This read `base.capacity` from
 *     `basic_info_all.json`, whose full key list is park_id / name_* /
 *     displayAddress_* / latitude / longitude / district_* / contactNo /
 *     opening_status / height / remark_* / website_* / carpark_photo. There is no
 *     capacity, so every row's was 0 — which meant the 總數 column rendered "—"
 *     for all 12 rows (MEASURED in the DOM: 12 of 12) AND the sort key
 *     `vacancy / capacity` was `Infinity` for every row, so `br - ar` was NaN and
 *     **the ordering never sorted anything**. The panel showed the feed's first
 *     12 rows in feed order, presented by the panel's own doc comment as
 *     "sort by occupancy ratio (highest first)". `capacity` is gone from the
 *     type; the ratio sort is impossible with this feed and is replaced by a
 *     real vacancy-descending sort with a deterministic name tie-break.
 *  2. IT SUMMED ACROSS VEHICLE TYPES. `vehicle_type` carries ten types — measured
 *     values P, P_D, M, T, L, B, C, O, H, N — and 150 of the 554 car parks have
 *     more than one. Adding them all counts goods-vehicle, coach and motorcycle
 *     spaces into a number the panel labels 「空位」, so a lorry park outranked a
 *     car park. `P` is the private car; only `P` is counted.
 *
 *  The old test could not catch either: it asserted `rows.length > 0` and that
 *  names were present, and printed `vacancy/capacity` — which prints "2/0" and
 *  reads as fine. The fixture was a faithful capture of the live feed all along
 *  and DOES lack `capacity`; the assertion was the defect. */
export function parseCarpark(vacancyJson: unknown, infoJson: unknown, maxRows: number): CarparkRow[] {
  const vac = (vacancyJson as { car_park?: CarparkVacancyRec[] })?.car_park ?? [];
  const info = (infoJson as { car_park?: { park_id?: string; name_tc?: string; name_en?: string; latitude?: number; longitude?: number }[] })?.car_park ?? [];
  const byId = new Map(info.filter((p) => p.park_id).map((p) => [p.park_id!, p]));
  const rows: CarparkRow[] = [];
  for (const p of vac) {
    if (!p.park_id) continue;
    const base = byId.get(p.park_id);
    if (!base?.name_tc && !base?.name_en) continue;
    let vacancy: number | null = null;
    let latest = 0;
    for (const vt of p.vehicle_type ?? []) {
      if (vt.type !== "P") continue;
      for (const sc of vt.service_category ?? []) {
        const n = Number(sc.vacancy);
        // Negative is TD's "no figure" (see the interface): it must not enter the sum, and a
        // park whose every category is negative has no figure at all rather than zero.
        if (Number.isFinite(n) && n >= 0) vacancy = (vacancy ?? 0) + n;
        const t = Date.parse((sc.lastupdate ?? "").replace(" ", "T") + "+08:00");
        if (Number.isFinite(t) && t > latest) latest = t;
      }
    }
    rows.push({
      id: p.park_id,
      name: (base.name_tc ?? base.name_en)!,
      vacancy,
      updatedAt: latest ? new Date(latest) : null,
      // Present as a PAIR or not at all — a lone latitude is not a position.
      lat: typeof base.latitude === "number" && typeof base.longitude === "number" ? base.latitude : null,
      lon: typeof base.latitude === "number" && typeof base.longitude === "number" ? base.longitude : null,
    });
  }
  // Most free spaces first. `name` as tie-break so the order is stable between
  // requests — without it, rows with equal vacancy shuffle on every poll and the
  // panel looks like it is animating.
  // Parks with a figure first, most free first; parks with no figure last, in name order, so a
  // reader scrolling the table reads real numbers before the unknowns.
  rows.sort(
    (a, b) =>
      (b.vacancy ?? -1) - (a.vacancy ?? -1) || a.name.localeCompare(b.name, "zh-Hant"),
  );
  return rows.slice(0, maxRows);
}

/** The carpark POINT layer's view of the same rows the table panel shows.
 *
 *  A park with no usable coordinate pair is a table row and NOT a map dot:
 *  defaulting to 0/0 would put it in the Atlantic, and a lone latitude is not a
 *  position. `updated` is pre-formatted as HKT "MM-DD HH:mm" so the popup stays
 *  dumb (it just prints properties), mirroring the table adapter's formatting.
 */
export function carparkToGeoJson(rows: CarparkRow[]): GeoJSON.FeatureCollection {
  const fmt = (d: Date | null) => {
    if (!d) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    const h = new Date(d.getTime() + 8 * 3600_000);
    return `${p(h.getUTCMonth() + 1)}-${p(h.getUTCDate())} ${p(h.getUTCHours())}:${p(h.getUTCMinutes())}`;
  };
  return {
    type: "FeatureCollection",
    features: rows
      .filter((r) => r.lat !== null && r.lon !== null)
      .map((r) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r.lon as number, r.lat as number] },
        properties: { id: r.id, name: r.name, vacancy: r.vacancy, updated: fmt(r.updatedAt) },
      })),
  } as GeoJSON.FeatureCollection;
}

/** The live on-street sensor occupancy feed, as id -> "O" | "V".
 *
 *  The feed is four columns (ParkingSpaceId, ParkingMeterStatus, OccupancyStatus,
 *  OccupancyDateChanged) and carries NO coordinates, so this is one half of the join the
 *  sensor-parking layer needs — the other half is the metered-spaces geometry, keyed by
 *  the same ParkingSpaceId (measured: 20,702 of 20,705 live ids match).
 *
 *  Indexed by HEADER, not by column position: the publisher does not promise a column
 *  order, and a reordered file would otherwise colour every space by the wrong field
 *  without throwing. An unexpected header throws instead — the layer then shows its
 *  normal error state rather than 20,000 confidently wrong discs.
 */
export function parseParkingOccupancy(csv: string): Map<string, string> {
  const lines = csv.split(/\r?\n/);
  const head = (lines.shift() ?? "").split(",").map((h) => h.trim().replace(/^\uFEFF/, ""));
  const iId = head.indexOf("ParkingSpaceId");
  const iOcc = head.indexOf("OccupancyStatus");
  if (iId < 0 || iOcc < 0) throw new Error(`occupancy CSV: unexpected header ${head.join(",")}`);
  const out = new Map<string, string>();
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split(",");
    const id = cells[iId]?.trim();
    if (id) out.set(id, (cells[iOcc] ?? "").trim().toUpperCase());
  }
  return out;
}

interface CarparkVacancyRec {
  park_id?: string;
  vehicle_type?: { type?: string; service_category?: { vacancy?: number; lastupdate?: string }[] }[];
}

// --- ADS-B aircraft (adsb.fi and adsb.lol) -------------------------------------
// Both are keyless and ODbL-licensed (attribution required). They return the
// SAME record shape but wrap it under DIFFERENT top-level keys — measured
// against both live endpoints on 2026-09-23:
//     adsb.fi  → { now, aircraft: [...], resultCount, ptime }
//     adsb.lol → { now, ac: [...], msg, total, ctime, ptime }
// So one record parser, two envelope readers. Hardcoding either key silently
// yields an empty map for the other source, which reads as "no aircraft over
// Hong Kong" — the most misleading possible failure for this layer.

export interface Aircraft {
  hex: string;
  /** callsign / flight number, trimmed; empty when the feed omits it */
  flight: string;
  lat: number;
  lon: number;
  /** barometric altitude in feet; null when the feed reports "ground" */
  altFt: number | null;
  onGround: boolean;
  /** ground speed in knots */
  gsKt: number | null;
  /** true track over ground in degrees, clockwise from north */
  trackDeg: number | null;
  /** vertical rate, feet per minute (positive = climbing) */
  verticalFpm: number | null;
  category?: string;
}

/** One record. Both feeds use identical field names, so this is shared. */
function toAircraft(r: Record<string, unknown>): Aircraft | null {
  const lat = Number(r["lat"]);
  const lon = Number(r["lon"]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const hex = String(r["hex"] ?? "").trim();
  if (!hex) return null;

  // alt_baro is the string "ground" for an aircraft on the apron — that is NOT
  // altitude 0, and plotting it at 0 would put it mid-air on the map.
  const rawAlt = r["alt_baro"];
  const onGround = rawAlt === "ground";
  const alt = onGround ? null : Number(rawAlt);

  const num = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  return {
    hex,
    // Callsigns are space-padded to 8 chars by the feed.
    flight: String(r["flight"] ?? "").trim(),
    lat,
    lon,
    altFt: alt !== null && Number.isFinite(alt) ? alt : null,
    onGround,
    gsKt: num(r["gs"]),
    trackDeg: num(r["track"]),
    verticalFpm: num(r["baro_rate"]),
    category: r["category"] !== undefined ? String(r["category"]) : undefined,
  };
}

/** Read either envelope. Exported so the test can prove BOTH keys work. */
export function parseAdsb(payload: unknown): { aircraft: Aircraft[]; observedAt: Date | null } {
  const doc = (payload ?? {}) as Record<string, unknown>;
  // adsb.fi says `aircraft`; adsb.lol says `ac`. Accept both, plus a bare array
  // (some mirrors return the list at the top level).
  const list = Array.isArray(doc) ? doc : (doc["aircraft"] ?? doc["ac"] ?? []);
  const rows = (Array.isArray(list) ? list : []) as Record<string, unknown>[];
  const aircraft = rows.map(toAircraft).filter((a): a is Aircraft => a !== null);
  // `now` is an epoch timestamp, but the two feeds use DIFFERENT UNITS —
  // measured 2026-09-23: adsb.fi sent 1790099582 (SECONDS) while adsb.lol sent
  // 1790099583501 (MILLISECONDS) at the same moment. Treating both as ms dates
  // the fi feed to 1970, so the panel would report an age of 56 years and the
  // engine would mark a live feed permanently stale. Anything below ~1e11 is
  // seconds (1e11 ms is 1973; 1e11 s is year 5138).
  const now = Number(doc["now"]);
  let observedAt: Date | null = null;
  if (Number.isFinite(now) && now > 0) {
    observedAt = new Date(now < 1e11 ? now * 1000 : now);
  }
  return { aircraft, observedAt };
}

/** Count summary for the panel: total, and how many are actually airborne. */
export function adsbStatus(aircraft: Aircraft[]): StatusCell[] {
  const airborne = aircraft.filter((a) => !a.onGround).length;
  const ground = aircraft.length - airborne;
  const out: StatusCell[] = [
    {
      label: lang() === "tc" ? "區內航機" : "Aircraft in range",
      value: String(aircraft.length),
      // 0 when there is traffic, 2 when the sky is genuinely empty — an empty
      // sky is worth flagging because it usually means a feed problem, not
      // calm airspace, and the operator should look.
      status: aircraft.length > 0 ? 0 : 2,
    },
  ];
  if (airborne > 0) out.push({ label: lang() === "tc" ? "空中" : "Airborne", value: String(airborne), status: 0 });
  if (ground > 0) out.push({ label: lang() === "tc" ? "地面" : "On ground", value: String(ground), status: 1 });
  const withCallsign = aircraft.filter((a) => a.flight).length;
  out.push({
    label: lang() === "tc" ? "有航班編號" : "With callsign",
    value: `${withCallsign}/${aircraft.length}`,
    status: 0,
  });
  return out;
}

/** Aircraft → point features for the map.
 *
 * `bearing` is the field the map layer reads to rotate the plane glyph, so an
 * aircraft points where it is actually flying. Records with no track are given
 * bearing 0 rather than dropped: a stationary or newly-seen aircraft is still
 * an aircraft, and hiding it would understate what is in the air.
 *
 * Altitude rides along in the properties so the popup can show it without a
 * second lookup, and so a future size-by-altitude style is config-only.
 */
export function aircraftToGeoJson(aircraft: Aircraft[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: aircraft.map((a) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [a.lon, a.lat] },
      properties: {
        hex: a.hex,
        flight: a.flight || a.hex.toUpperCase(),
        // THE POPUP TITLE NEEDS A FIELD CALLED EXACTLY `Name`. MEASURED 2026-10-01
        // : the shared popup builder takes its heading
        // from `Name` and falls back to 未命名, so every aircraft popup opened titled
        // 未命名 while the callsign sat in the row below it, labelled 航班 — the
        // callsign was on screen the whole time, just not in the heading. The builder
        // also SKIPS `Name` when it lists the body rows, so this adds the heading
        // without printing the callsign twice.
        Name: a.flight || a.hex.toUpperCase(),
        altFt: a.altFt,
        onGround: a.onGround,
        gsKt: a.gsKt,
        bearing: a.trackDeg ?? 0,
        verticalFpm: a.verticalFpm,
      },
    })),
  };
}

// --- Vessel (AIS via VesselAPI REST, 6h cadence) -------------------------------
export interface Vessel {
  mmsi: string;
  name: string;
  lat: number;
  lon: number;
  sog: number | null;      // speed over ground, knots
  cog: number | null;      // course over ground, degrees
  heading: number | null;  // true heading, degrees
  navStatus: number | null;
}

/** Decode the AIS navigational status for the popup, falling back to the raw
 *  code when unknown. A ship "moored" is a very different dot from one "under
 *  way", so the popup says which. */
function navStatusText(code: number): string {
  const t: Record<number, [string, string]> = {
    0: ["航行中", "Under way using engine"],
    1: ["錨泊", "At anchor"],
    2: ["失控", "Not under command"],
    3: ["操縱受限", "Restricted manoeuvrability"],
    4: ["吃水受限", "Constrained by draught"],
    5: ["繫泊", "Moored"],
    6: ["擱淺", "Aground"],
    7: ["捕魚中", "Engaged in fishing"],
    8: ["帆船航行", "Under way sailing"],
    15: ["未定義", "Undefined"],
  };
  const p = t[code];
  return p ? (lang() === "tc" ? p[0] : p[1]) : String(code);
}

/** VesselAPI returns `{vessels:[{mmsi,vessel_name,latitude,longitude,cog,sog,
 *  heading,nav_status,timestamp,…}], nextToken}`. The collector flattens any
 *  pagination and writes that shape verbatim to data/vessels.json, so this
 *  parser reads the same shape it will on the next page of the source. */
export function parseVessels(payload: unknown): { vessels: Vessel[]; observedAt: Date | null } {
  const doc = (payload ?? {}) as Record<string, unknown>;
  const list = Array.isArray(doc) ? doc : (doc["vessels"] ?? []);
  const rows = (Array.isArray(list) ? list : []) as Record<string, unknown>[];
  const vessels: Vessel[] = [];
  let observedAt: Date | null = null;
  for (const r of rows) {
    const lat = Number(r["latitude"]);
    const lon = Number(r["longitude"]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const mmsi = String(r["mmsi"] ?? "").trim();
    if (!mmsi) continue;
    const num = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) ? n : null; };
    vessels.push({
      mmsi,
      name: String(r["vessel_name"] ?? "").trim(),
      lat,
      lon,
      sog: num(r["sog"]),
      cog: num(r["cog"]),
      heading: num(r["heading"]),
      navStatus: num(r["nav_status"]),
    });
    // observedAt = newest vessel fix in the payload, NOT the fetch time — a
    // collector that runs but receives stale fixes still degrades honestly.
    const ts = r["timestamp"];
    if (typeof ts === "string") {
      const d = iso(ts);
      if (d && (!observedAt || d > observedAt)) observedAt = d;
    }
  }
  return { vessels, observedAt };
}

/** Count summary for the panel — total, and how many carry a resolved name. */
export function vesselsStatus(vessels: Vessel[]): StatusCell[] {
  const out: StatusCell[] = [{
    label: lang() === "tc" ? "區內船隻" : "Vessels in range",
    value: String(vessels.length),
    status: vessels.length > 0 ? 0 : 2,
  }];
  const named = vessels.filter((v) => v.name).length;
  out.push({
    label: lang() === "tc" ? "有船名" : "Named",
    value: `${named}/${vessels.length}`,
    status: 0,
  });
  return out;
}

/** Vessel → point features. `bearing` is the field the layer reads to rotate
 *  the hull glyph; COG is the AIS course-over-ground and is the right source
 *  for "where it is going", falling back to true heading then 0 (a moored ship
 *  has no course but is still a ship). `Name` is the popup heading (same
 *  convention aircraftToGeoJson documents). */
export function vesselsToGeoJson(vessels: Vessel[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: vessels.map((v) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      properties: {
        mmsi: v.mmsi,
        Name: v.name || v.mmsi,
        sog: v.sog,
        navStatus: v.navStatus != null ? navStatusText(v.navStatus) : null,
        bearing: v.cog ?? v.heading ?? 0,
      },
    })),
  };
}

// --- HKO 10-minute wind (regional AWS) -----------------------------------------
// 30 automatic weather stations, refreshed every 10 minutes. The payload is a
// small CSV whose fields are NOT all numbers — measured 2026-09-23:
//     Green Island,       N/A,  27, 35     direction missing, speed present
//     Wetland Park,       Calm, Calm, 0,   wind is calm; direction meaningless
//     (last column sometimes empty)        gust absent
// So every field is parsed defensively and a station with no usable wind is
// DROPPED rather than filled in. The map requirement (ROADMAP B5) is that wind
// is never invented where there is no station, and that the field fades out
// with distance from real observations — both depend on knowing which stations
// genuinely reported.

export interface WindStation {
  name: string;
  /** compass point as published ("East", "N/A", "Calm") */
  dirText: string;
  /** degrees clockwise from north, or null when the station did not report */
  dirDeg: number | null;
  /** km/h, or null when not a number ("Calm", "N/A", blank) */
  speedKmh: number | null;
  /** km/h gust, or null */
  gustKmh: number | null;
  observedAt: Date | null;
  /** [lon, lat], filled in by joinWindToStations */
  lon?: number;
  lat?: number;
}

/** Canonical compass key: lower-cased, letters only. `North-northeast`,
 *  `North Northeast` and `NNE` must all collapse to the same entry — otherwise
 *  every spelling variant is another chance to be silently wrong. */
function compassKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z]/g, "");
}

/** Compass point → degrees. 16-point rose, which is what HKO publishes.
 *
 *  MEASURED 2026-09-25 — this table was WRONG and had been losing most of the
 *  wind directions on the board. It carried full words for the four cardinal
 *  points (North, East, South, West) and ABBREVIATIONS for the other twelve
 *  (`NNE`, `NE`, `ENE`, …), but `latest_10min_wind.csv` publishes FULL WORDS.
 *  Counting the live file's own values at that moment:
 *
 *      "Southeast" x14 · "East" x12 · "Northeast" x2 · "South" x1 · "N/A" x1
 *
 *  Only `East` and `South` ever matched, so 16 of 30 stations silently lost their
 *  bearing — and neither consequence was cosmetic:
 *    · `joinWindToStations` DROPS a reading with no bearing, so the barb map drew
 *      10 of 30 stations: a wind field built from a third of the instruments;
 *    · `windStatus` excludes those stations from the mean, so the panel reported
 *      **16.7 km/h where the 29 reporting stations averaged 14.6 km/h**.
 *  A wind barb without a direction is not a wind barb, so this was the feature
 *  failing, not a detail of it.
 *
 *  Both spellings are now present (the feed is not the only HKO product), and the
 *  key is canonicalised. `parsers.test.ts` asserts EVERY direction string the live
 *  file publishes resolves — a hand-checked pair or two is what let this through. */
const COMPASS: Record<string, number> = (() => {
  const entries: [string, number][] = [
    // Full words — what the CSV actually publishes.
    ["North", 0],
    ["North-northeast", 22.5],
    ["Northeast", 45],
    ["East-northeast", 67.5],
    ["East", 90],
    ["East-southeast", 112.5],
    ["Southeast", 135],
    ["South-southeast", 157.5],
    ["South", 180],
    ["South-southwest", 202.5],
    ["Southwest", 225],
    ["West-southwest", 247.5],
    ["West", 270],
    ["West-northwest", 292.5],
    ["Northwest", 315],
    ["North-northwest", 337.5],
    // Abbreviations, which other HKO products use.
    ["N", 0], ["NNE", 22.5], ["NE", 45], ["ENE", 67.5],
    ["E", 90], ["ESE", 112.5], ["SE", 135], ["SSE", 157.5],
    ["S", 180], ["SSW", 202.5], ["SW", 225], ["WSW", 247.5],
    ["W", 270], ["WNW", 292.5], ["NW", 315], ["NNW", 337.5],
  ];
  const out: Record<string, number> = {};
  for (const [k, v] of entries) out[compassKey(k)] = v;
  return out;
})();

/** Wind-CSV station name → CSDI station name, for pairs that differ.
 *
 * Measured 2026-09-23: joining the two datasets on name alone matches 26 of 30.
 * The four that do not are NOT all missing — two are the same site published
 * under a different name, and mapping those by hand (rather than fuzzy-matching)
 * keeps the join auditable:
 *   Chek Lap Kok  → Hong Kong International Airport  (the airport is on CLK)
 *   Star Ferry    → Star Ferry(Kowloon)              (punctuation variant)
 * The other two — North Point and Hong Kong Sea School — are genuinely absent
 * from the CSDI dataset. They are DROPPED. Guessing a nearby coordinate would
 * paint an invented wind reading, which is the one thing this layer must not do
 * (ROADMAP B5). */
const STATION_ALIAS: Record<string, string> = {
  "Chek Lap Kok": "Hong Kong International Airport",
  "Star Ferry": "Star Ferry(Kowloon)",
};

/** Attach coordinates to wind readings using the CSDI station network.
 *
 * Returns only the stations that have BOTH a position and a usable wind
 * reading. Anything else is left out and counted — the caller reports the
 * shortfall rather than the map implying full coverage. */
export function joinWindToStations(
  wind: WindStation[],
  network: GeoJSON.FeatureCollection,
): { located: WindStation[]; droppedNoCoord: string[]; droppedNoWind: string[] } {
  const byName = new Map<string, [number, number]>();
  for (const f of network.features) {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const name = String(p["Name_en"] ?? p["Name_tc"] ?? "").trim();
    const g = f.geometry as GeoJSON.Point | null;
    if (!name || !g || g.type !== "Point") continue;
    const [lon, lat] = g.coordinates as [number, number];
    if (Number.isFinite(lon) && Number.isFinite(lat)) byName.set(name, [lon, lat]);
  }

  const located: WindStation[] = [];
  const droppedNoCoord: string[] = [];
  const droppedNoWind: string[] = [];

  for (const s of wind) {
    const key = STATION_ALIAS[s.name] ?? s.name;
    const pos = byName.get(key);
    if (!pos) {
      droppedNoCoord.push(s.name);
      continue;
    }
    // A station must have a speed AND a direction to contribute to a vector
    // field. "Calm" and "N/A" are not zeros — see parseWindCsv.
    if (s.speedKmh === null || s.dirDeg === null || s.speedKmh === 0) {
      droppedNoWind.push(s.name);
      continue;
    }
    located.push({ ...s, lon: pos[0], lat: pos[1] });
  }
  return { located, droppedNoCoord, droppedNoWind };
}

export function parseWindCsv(text: string): { stations: WindStation[]; observedAt: Date | null } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { stations: [], observedAt: null };

  // "202609230210" → Date. HKT (UTC+8), no DST.
  const stamp = (s: string): Date | null => {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s.trim());
    if (!m) return null;
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const num = (s: string | undefined): number | null => {
    // "Calm", "N/A", "" and "-" are all NOT zero. Zero is a real wind speed.
    const t = (s ?? "").trim();
    if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  const stations: WindStation[] = [];
  let observedAt: Date | null = null;

  for (const line of lines.slice(1)) {
    const cols = line.split(",");
    const name = (cols[1] ?? "").trim();
    if (!name) continue;
    const dirText = (cols[2] ?? "").trim();
    const at = stamp((cols[0] ?? "").split(" ")[0] ?? "");
    if (at && !observedAt) observedAt = at;
    stations.push({
      name,
      dirText,
      // A compass point that is not on the rose (N/A, Calm, blank) yields null,
      // never a default direction — a made-up bearing is worse than none.
      dirDeg: COMPASS[compassKey(dirText)] ?? null,
      speedKmh: num(cols[3]),
      gustKmh: num(cols[4]),
      observedAt: at,
    });
  }
  return { stations, observedAt };
}

/** Summary for the panel. Reports what the stations actually said, including
 *  how many could not give a direction — an honest gap, not a hidden one. */
export function windStatus(stations: WindStation[]): StatusCell[] {
  const withWind = stations.filter((s) => s.speedKmh !== null && s.dirDeg !== null);
  const calm = stations.filter((s) => s.speedKmh === 0);
  const noDir = stations.filter((s) => s.dirDeg === null);
  const speeds = withWind.map((s) => s.speedKmh!).filter((v) => v > 0);
  const max = speeds.length ? Math.max(...speeds) : 0;
  const mean = speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;

  const tc = lang() === "tc";
  const out: StatusCell[] = [
    { label: tc ? "有風數據測站" : "Stations reporting", value: `${withWind.length}/${stations.length}`, status: 0 },
    { label: tc ? "平均風速" : "Mean speed", value: `${mean.toFixed(1)} km/h`, status: 0 },
    { label: tc ? "最大風速" : "Max speed", value: `${max.toFixed(0)} km/h`, status: max >= 40 ? 2 : max >= 25 ? 1 : 0 },
  ];
  if (calm.length) out.push({ label: tc ? "靜風" : "Calm", value: String(calm.length), status: 0 });
  if (noDir.length) out.push({ label: tc ? "無風向讀數" : "No direction", value: String(noDir.length), status: 1 });
  return out;
}

/** Wind-barb speed buckets, at the real-world 5/10 kt steps so the icon reads
 *  like a standard station plot. Lives here (not in the map layer) because the
 *  per-feature `barbId` is written by windToGeoJson below, and parsers.ts must
 *  stay importable from Node tests — the map layer touches `document`. */
export const BARB_BUCKETS: { maxKt: number; id: string; full: number; half: number }[] = [
  { maxKt: 2, id: "calm", full: 0, half: 0 },
  { maxKt: 7, id: "b05", full: 0, half: 1 },
  { maxKt: 12, id: "b10", full: 1, half: 0 },
  { maxKt: 17, id: "b15", full: 1, half: 1 },
  { maxKt: 22, id: "b20", full: 2, half: 0 },
  { maxKt: 27, id: "b25", full: 2, half: 1 },
  { maxKt: 32, id: "b30", full: 3, half: 0 },
  { maxKt: 37, id: "b35", full: 3, half: 1 },
  { maxKt: 1000, id: "b40", full: 4, half: 0 },
];

/** Map a km/h reading to its bucket id. km/h → knots is ×0.539957. */
export function barbIdFor(speedKmh: number): string {
  const kt = speedKmh * 0.539957;
  for (const b of BARB_BUCKETS) if (kt < b.maxKt) return b.id;
  return "b40";
}

/** Wind stations → point features for the barb layer.
 *
 * This is where the ROADMAP B5 honesty rule is enforced in data rather than in
 * prose: a barb exists only where a station MEASURED the wind, and each barb
 * carries a `fade` value that falls to zero with distance from the station.
 *
 * The grid is regular and coarse (~0.1°, roughly 11km) and covers only the
 * neighbourhood of reporting stations. `fade` is 1.0 at a station and decays to
 * 0 by ~15km — beyond that nothing is drawn, so the field can never imply
 * measured wind over an area with no measurements. IDW weighting is used for
 * the interpolated vectors, and the fade is driven by the distance to the
 * NEAREST station, not by the interpolation weights: weights normalise, so they
 * would happily produce a confident-looking vector in an empty sea.
 */
export function windToGeoJson(
  located: WindStation[],
  opts: { stepDeg?: number; fadeKm?: number } = {},
): GeoJSON.FeatureCollection {
  const step = opts.stepDeg ?? 0.1;
  const fadeKm = opts.fadeKm ?? 15;
  const features: GeoJSON.Feature[] = [];
  if (located.length === 0) return { type: "FeatureCollection", features };

  const lons = located.map((s) => s.lon!);
  const lats = located.map((s) => s.lat!);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);

  // Metres per degree at HK's latitude — good enough for a 15km fade and far
  // cheaper than a geodesic call per grid cell.
  const KM_PER_DEG_LAT = 110.574;
  const KM_PER_DEG_LON = 111.32 * Math.cos((22.3 * Math.PI) / 180);

  const toKm = (lon: number, lat: number, s: WindStation): number => {
    const dx = (lon - s.lon!) * KM_PER_DEG_LON;
    const dy = (lat - s.lat!) * KM_PER_DEG_LAT;
    return Math.sqrt(dx * dx + dy * dy);
  };

  for (let lat = minLat; lat <= maxLat + 1e-9; lat += step) {
    for (let lon = minLon; lon <= maxLon + 1e-9; lon += step) {
      let nearest = Infinity;
      let wsum = 0;
      let ux = 0, uy = 0;
      for (const s of located) {
        const d = toKm(lon, lat, s);
        if (d < nearest) nearest = d;
        // Inverse-distance weighting, squared, with a small floor so a station
        // sitting exactly on a grid cell cannot produce an infinite weight.
        const w = 1 / Math.max(d, 0.5) ** 2;
        // Meteorological direction is where the wind comes FROM; the vector
        // points where it is going, hence the +180.
        const rad = ((s.dirDeg! + 180) * Math.PI) / 180;
        ux += Math.sin(rad) * s.speedKmh! * w;
        uy += Math.cos(rad) * s.speedKmh! * w;
        wsum += w;
      }
      if (wsum === 0 || !Number.isFinite(nearest)) continue;
      // Fade: 1 at the station, 0 at fadeKm, linear in between.
      const fade = Math.max(0, Math.min(1, 1 - nearest / fadeKm));
      if (fade <= 0.02) continue; // beyond the radius: nothing is drawn at all

      const speed = Math.hypot(ux, uy) / wsum;
      // Below ~2 km/h the barb has no feathers and would render as a bare dot —
      // visual noise that says nothing. Calm water is better conveyed by ABSENCE
      // than by a field of dots, which is also what a real station plot does.
      if (speed < 2) continue;
      const dir = (Math.atan2(ux, uy) * 180) / Math.PI; // 0..360, direction TOWARD
      const dirFrom = (dir + 180 + 360) % 360; // back to meteorological convention
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          speedKmh: Math.round(speed * 10) / 10,
          dirDeg: Math.round(dirFrom),
          barbId: barbIdFor(speed),
          fade: Math.round(fade * 100) / 100,
          nearestKm: Math.round(nearest * 10) / 10,
        },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

// --- HKO radar timestamped URL ------------------------------------------------------
/** Radar filenames carry the frame time (TECH_SPEC §3.6): build the current
    6-minute slot and step back so the panel can fall back instead of 404ing. */
export function radarCandidates(now = new Date()): { url: string; frameAt: Date }[] {
  const out: { url: string; frameAt: Date }[] = [];
  // Filenames are Hong Kong time (no DST): shift to the HKT wall clock, then
  // read UTC getters on the shifted date. Frame slots are 6 minutes.
  const hkt = new Date(now.getTime() + 8 * 3_600_000);
  hkt.setUTCSeconds(0, 0);
  hkt.setUTCMinutes(hkt.getUTCMinutes() - (hkt.getUTCMinutes() % 6));
  const pad = (n: number) => String(n).padStart(2, "0");
  for (let i = 0; i < 4; i++) {
    const t = new Date(hkt.getTime() - i * 6 * 60_000);
    const ts = `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}`;
    out.push({
      url: `https://www.hko.gov.hk/wxinfo/radars/rad_256_png/2d256nradar_${ts}.jpg`,
      frameAt: new Date(t.getTime() - 8 * 3_600_000), // back to real time
    });
  }
  return out;
}

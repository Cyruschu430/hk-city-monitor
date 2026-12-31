// sources.ts — the source registry as DATA (registries are
// JSON, not classes). Knows two things: how to reach a source (browser-direct
// vs the Worker proxy, per the registry's own `fetch` field), and how to
// template its URL (a probed URL may carry a sample date — TECH_SPEC notes
// the HKIA feed takes today, radar filenames take the current minute).

import { proxied, LIVE_BASE } from "../config.ts";
import { hkToday } from "./format.ts";
import { lang } from "./i18n.ts";
import { windLattice } from "./windgrid.ts";
import { getPulseResponse } from "./pulse.ts";

export interface SourceDef {
  id: string;
  group?: string;
  name: string;
  /** The publisher's English name.
   *
   * MEASURED 2026-09-25: the registry had NO English names, so in EN mode every
   * panel footer and every layer note showed a Chinese source name — the single
   * largest reason the English UI was incomplete (22 chrome strings surviving a
   * language switch, measured by web/scripts/probe-en-audit.mjs). Added for all
   * 175 entries in sources.json. Optional in the TYPE because the registry is
   * fetched at runtime and a missing value must degrade to the Chinese name
   * rather than render `undefined`, but validate_config.py checks that every
   * entry has one, so an omission fails the build rather than reaching a user.
   */
  name_en?: string;
  /** The same feed in English, where the publisher runs one.
   *
   * MEASURED 2026-09-25: RTHK and news.gov.hk each publish their news in BOTH
   * official languages from the same section, so this is one source with two
   * renderings — the same principle as name/name_en, not two sources that could
   * drift apart. Verified individually: all twelve return 20 items.
   *
   * This matters because the ticker is a TICKER: with only the Chinese feed, the
   * English UI showed 71 Chinese headlines in a strip the user reads continuously.
   * Translating a headline would be inventing editorial copy; pointing at the
   * publisher's own English edition is not. */
  url_en?: string;
  type: string;
  url: string;
  auth?: string;
  cadence?: string;
  fetch: "browser" | "proxy" | "n/a";
  license?: string;
  cors_note?: string;
  notes?: string;
  candidates?: string[];
  todo?: boolean;
}

export interface Registry {
  panels: PanelDefRaw[];
  verticals: VerticalDefRaw[];
  layers: LayerDefRaw[];
  sources: SourceDef[];
  byId: Map<string, SourceDef>;
}

export interface PanelDefRaw {
  id: string;
  source: string;
  render: string;
  title: { tc: string; en: string };
  params?: Record<string, unknown>;
  cadence_note: { tc: string; en: string };
}

export interface VerticalDefRaw {
  id: string;
  name: { tc: string; en: string };
  question: { tc: string; en: string };
  priority?: number;
  trigger: unknown;
  panels: string[];
  layers: string[];
  window: string;
  location_scope: string;
  order: string[];
}

export interface LayerDefRaw {
  id: string;
  source: string;
  render: string;
  geom: string;
  title: { tc: string; en: string };
  popup: string | null;
  filters?: Record<string, string>;
  /** Glyph id from map/symbols.ts. A point layer picks its symbology here, so
      "the camera layer uses camera symbols" is a config fact, not a code fact. */
  symbol?: string;
  /** Live-data refresh cadence in ms (carpark vacancy: 60_000). Absent =
      static layer drawn once. Config-not-code: the loop is generic, the
      cadence is this field. */
  refresh_ms?: number;
  /** Line-dasharray for a `line` geom layer (hiking trails: [6, 4] dashed).
      Absent = solid. Config-not-code; the builder is shared with the MTR
      network, which stays solid. */
  dash?: number[];
  /** A colour key for a layer whose colours carry meaning (hiking trails: difficulty). Rendered
      as swatches in the layer's own row — a key that needs a click to read is a key nobody reads.
      The colours must match what the baked features carry, and check-layers asserts that. */
  legend?: { tc: string; en: string; color: string }[];
  /** Adapter key when a layer does NOT read its panel's adapter. `bus_live`
      shares the `bus_eta` source but needs live vehicle positions while the
      panel needs a searchable route table, so it names its own. Absent = use
      the adapter of the panel that carries this source. */
  adapter?: string;
  /** Per-feature text label on a point layer (journey-time minutes). The
      adapter writes the value into this property and the colour into
      `label_color` — no expressions in config, the colour logic lives with
      the data. */
  text_prop?: string;
  text_size?: number;
}

/** The publisher's name in the ACTIVE language, falling back to the Chinese one.
 *
 * One helper rather than `lang() === "tc" ? src.name : src.name_en` at each call
 * site: there are five of them (panel footers, layer notes, layer rows, the
 * drawer and the palette) and a sixth added later would silently show Chinese in
 * EN mode — which is exactly how the gap arose in the first place. The fallback
 * is deliberate: the registry is fetched at runtime, so a missing `name_en` must
 * render the Chinese name rather than the string "undefined".
 */
export function sourceLabel(src: SourceDef | undefined, fallback = ""): string {
  if (!src) return fallback;
  return (lang() === "tc" ? src.name : src.name_en) || src.name || fallback;
}

/** Some probed URLs embed a sample date ("date=2026-09-18"); the app always
    asks for today in Hong Kong time. */
export function resolveUrl(src: SourceDef): string {
  // The publisher's own edition for the active language, when there is one.
  let url = (lang() === "en" && src.url_en) || src.url;
  if (src.id === "hkia_flights") {
    url = url.replace(/date=\d{4}-\d{2}-\d{2}/, `date=${hkToday()}`);
    // arrivals feed answers the resident question (接機); cargo adds noise.
    if (!/arrival=/.test(url)) url += "&arrival=true&cargo=false";
  }
  // A generated lattice, not a fixed endpoint. The wind-flow layer needs a grid
  // of ~350 coordinates, which is not a URL a human maintains — so the registry
  // holds the TEMPLATE (for traceability, attribution and licence) and the
  // coordinates come from lib/windgrid.ts, the single place that defines the
  // sampling geometry. Same shape as the radar URL's {YYYYMMDDHHMM}.
  if (url.includes("{LATS}") || url.includes("{LONS}")) {
    const { lats, lons } = windLattice();
    url = url.replace("{LATS}", lats).replace("{LONS}", lons);
  }
  return url;
}

/** Files a scheduled publisher force-pushes to the `live-data` branch.
 *
 * WHY THIS EXISTS. The deployed bundle carries a snapshot of every data file from
 * build time. That is right for reference data and wrong for anything with a
 * cadence: aircraft and berth vacancy change every couple of minutes, and rebuilding
 * the site on that cadence is 720 deploys a day against a free tier that allows 500
 * builds a month. So a collector writes the file, `scripts/publish_live.py`
 * force-pushes ONE orphan commit, and the browser reads it from
 * raw.githubusercontent.com — which sends `access-control-allow-origin: *` and needs
 * no key. Nothing secret is exposed that a public repo did not already expose.
 *
 * The set is EXPLICIT, not "anything under data/": a live URL for a file nobody
 * republishes is a 404 that turns a working panel red. The base is configurable
 * (VITE_LIVE_BASE) because the shipped default names THIS project's branch.
 */
const LIVE_FILES = new Set([
  "aircraft.json",
  "berth_vacancy.json",
  "water_suspension.json",
  // AIS vessels, published by .github/workflows/vessel-publish.yml every 6h from
  // VesselAPI (a 12h cadence would already be fine; 6h stays well inside the free tier).
  "vessels.json",
  // Twice-daily LLM brief, published by .github/workflows/ai-brief.yml. A live file like any
  // other: the bundle copy is a fallback that shows its age, never the thing a reader sees first.
  "ai_summary.json",
  // TD's AI Video Analytics readings. The publisher's per-camera feed sends no CORS header, so
  // it is read server-side by scripts/build_ai_cctv.py during the live cycle and lands here like
  // every other live file: the layer and its panel read the published copy, and the bundle
  // snapshot is the fallback that shows how old it is.
  "ai_cctv.geojson",
  // Slow-cadence reference snapshots, published daily by .github/workflows/refresh-data.yml
  // (scripts/snapshot_cycle.sh publishes only the files whose bytes changed). These change
  // daily-to-monthly; before they were live they only refreshed when somebody rebuilt the site,
  // so a panel could be correct on the day it shipped and quietly wrong a fortnight later.
  "bus_routes.json",
  "bus_stops.json",
  "bus_live_stops.json",
  "lcsd_facilities.geojson",
  "parking_meters.geojson",
  "carpark_info.json",
  "hiking_trails.geojson",
  "ev_chargers.geojson",
  "aed.json",
  "smartplay_activities.json",
]);

/** The live copy of a bundled `data/<file>` path, or null when there is none. */
export function liveDataUrl(path: string): string | null {
  const file = /^data\/([\w.-]+)$/.exec(path)?.[1];
  return file && LIVE_FILES.has(file) ? `${LIVE_BASE}/${file}` : null;
}

/** Fetch a generated data file, preferring the live copy and falling back to the
    snapshot in the bundle. Both carry the PUBLISHER's own timestamp (aircraft's
    `now`, water's `generated`, each berth's `LastUpdate`), so the panel's freshness
    reading stays honest on both paths — the fallback shows its age instead of
    passing a committed snapshot off as current. */
export async function fetchDataFile(path: string, init: RequestInit = {}): Promise<Response> {
  const live = liveDataUrl(path);
  if (live) {
    try {
      const res = await fetch(live, { ...init, signal: AbortSignal.timeout(10_000) });
      if (res.ok) return res;
    } catch {
      /* fall through: a committed snapshot beats an empty panel */
    }
  }
  return fetch(path, init);
}

/** The URL the app actually requests — direct when the registry says the
    browser may, through the whitelist proxy otherwise. */
export function fetchUrl(src: SourceDef): string {
  const url = resolveUrl(src);
  if (src.fetch === "browser") return liveDataUrl(url) ?? url;
  if (src.fetch === "proxy") return proxied(url);
  throw new Error(`source ${src.id} is marked n/a — it is not fetchable at runtime`);
}

/** Memoize proxied payloads 30s by URL. The layer engine and the panel engine
    both fetch the SAME sources (the nowcast CSV is 2.7MB) — without this a
    mode activation issues two concurrent big downloads, which both wastes
    bytes and (measured) trips a content-length mismatch in local workerd. */
const memo = new Map<string, { at: number; response: Response }>();
const MEMO_MS = 30_000;
// single-flight: one upstream fetch per URL at a time. The layer engine and the
// panel engine fire the SAME source together on mode activation — without this,
// both miss the memo simultaneously and the upstream gets two hits where one
// would do (the `pending Map<url,Promise>` pattern, browser edition).
const pending = new Map<string, Promise<Response>>();

export function clearDataCache(): void {
  memo.clear();
}

/** Fetch a source URL once, falling back to the bundled snapshot when the live
 *  copy is unreachable. Shared by fetchSource's single-flight runner. */
async function doFetchSource(src: SourceDef, url: string): Promise<Response> {
  // A generated file whose live copy is unreachable (offline, a network that blocks
  // raw.githubusercontent, the branch deleted) must not blank a panel that has a
  // committed snapshot behind it. The snapshot's OWN timestamp is what reports how
  // old it is, so the fallback cannot pass a stale reading off as a fresh one — the
  // panel degrades to amber on its own.
  const bundled = liveDataUrl(resolveUrl(src)) ? resolveUrl(src) : null;
  let res: Response | null = null;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (bundled && !res.ok) res = null; // a 404 on the branch is not an answer either
  } catch (err) {
    if (!bundled) throw err;
  }
  if (!res) res = await fetch(bundled as string, { signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

export async function fetchSource(src: SourceDef): Promise<Response> {
  // Prefer consolidated pulse.json when fresh (<180s): drops cold Worker /proxy calls to 0!
  const pulseHit = getPulseResponse(src.id);
  if (pulseHit) return pulseHit;
  const url = fetchUrl(src);
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.response.clone();
  const inFlight = pending.get(url);
  if (inFlight) return inFlight.then((r) => r.clone());
  const run = doFetchSource(src, url)
    .then((res) => {
      // 30s memo for EVERY source, not just proxied ones: the carpark layer and
      // the carpark panel refresh the same URL on the same tick and currently
      // both miss. 30s is short next to the 60s+ refresh cadences, so the memo
      // never outlives a refresh — the honesty rules are untouched.
      memo.set(url, { at: Date.now(), response: res.clone() });
      return res;
    })
    .finally(() => {
      pending.delete(url);
    });
  pending.set(url, run);
  return run.then((r) => r.clone());
}

export async function loadRegistry(): Promise<Registry> {
  const [panelsJ, verticalsJ, layersJ, sourcesJ] = await Promise.all([
    fetch("data/panels.json").then((r) => r.json()),
    fetch("data/verticals.json").then((r) => r.json()),
    fetch("data/layers.json").then((r) => r.json()),
    fetch("data/sources.json").then((r) => r.json()),
  ]);
  const sources: SourceDef[] = sourcesJ.sources;
  return {
    panels: panelsJ.panels,
    verticals: verticalsJ.verticals,
    layers: layersJ.layers,
    sources,
    byId: new Map(sources.map((s) => [s.id, s])),
  };
}

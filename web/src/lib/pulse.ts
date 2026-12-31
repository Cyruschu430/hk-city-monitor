// pulse.ts — Client-side consolidated `pulse.json` loader & 24h history client.
// Hydrates live atmosphere, road speed stats, triggers, and overview snapshots in
// ONE static CDN call (0 cold-load Worker /proxy quota!) while gracefully degrading
// to direct/proxy fetches for forks without R2 / pulse.json deployed.

import { WORKER_BASE, hasWorker } from "../config.ts";
import type { TwinAtmosphere } from "../core/twinStore.ts";
import type { RoadEventChain } from "./roadEvents.ts";
import type { FloodRiskCollection } from "./floodRisk.ts";
import type { SlopeRiskCollection } from "./slopeRisk.ts";
import type { MicroclimateCollection } from "./microclimate.ts";

export interface PulseFeed {
  group: string;
  publisher: { tc: string; en: string };
  url: string;
  observedAt: string | null;
  format: "json" | "text";
  data: unknown;
}

export interface PulseSnapshot {
  v: number;
  generatedAt: string;
  okCount: number;
  totalCount: number;
  feeds: Record<string, PulseFeed>;
  errors: Record<string, string>;
  derived?: {
    road_events?: RoadEventChain;
    flood_risk?: FloodRiskCollection;
    slope_risk?: SlopeRiskCollection;
    microclimate?: MicroclimateCollection;
  };
  attribution: string;
}

let cached: PulseSnapshot | null = null;

export async function fetchPulseSnapshot(): Promise<PulseSnapshot | null> {
  if (!hasWorker()) return null;
  try {
    const res = await fetch(`${WORKER_BASE}/pulse.json`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as PulseSnapshot;
    if (data && data.v >= 2 && data.feeds) {
      cached = data;
      return data;
    }
  } catch {
    /* fork or offline — panels fall back to individual fetches */
  }
  return null;
}

export async function fetchHistoryIndex(): Promise<string[]> {
  if (!hasWorker()) return [];
  try {
    const res = await fetch(`${WORKER_BASE}/history/index.json`, { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { keys?: string[] };
    return Array.isArray(data.keys) ? data.keys : [];
  } catch {
    return [];
  }
}

export async function fetchHistorySnapshot(key: string): Promise<PulseSnapshot | null> {
  if (!hasWorker()) return null;
  try {
    const res = await fetch(`${WORKER_BASE}/${key.replace(/^\/+/, "")}`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    return (await res.json()) as PulseSnapshot;
  } catch {
    return null;
  }
}

export function getCachedPulse(): PulseSnapshot | null {
  return cached;
}

/** Return a synthetic Response from cached pulse.json when fresh (<180s), cutting cold Worker /proxy calls to 0. */
export function getPulseResponse(sourceId: string, maxAgeMs = 180_000): Response | null {
  if (!cached) return null;
  const age = Date.now() - Date.parse(cached.generatedAt);
  if (!Number.isFinite(age) || age > maxAgeMs) return null;
  const feed = cached.feeds[sourceId];
  if (!feed || feed.data === undefined) return null;
  const body = feed.format === "json" ? JSON.stringify(feed.data) : String(feed.data);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": feed.format === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      "X-HKCM-Pulse": "HIT",
    },
  });
}

export function parseAtmosphereFromPulse(pulse: PulseSnapshot | null): TwinAtmosphere {
  const lightningByRegion: Record<string, number> = {};
  const out: TwinAtmosphere = {
    visibilityKm: null,
    lightningPastHour: 0,
    lightningByRegion,
    maxDistrictRainMm: 0,
    tempC: null,
    warnings: [],
    roadSpeed: null,
  };
  if (!pulse) return out;

  const rhr = pulse.feeds["hko_rhrread"]?.data as
    | { temperature?: { data?: { place?: string; value?: number }[] }; rainfall?: { data?: { max?: number }[] } }
    | undefined;
  if (rhr) {
    const temps = rhr.temperature?.data ?? [];
    const hk = temps.find((t) => /香港天文台|Hong Kong Observatory/i.test(t.place ?? "")) ?? temps[0];
    if (hk && Number.isFinite(Number(hk.value))) out.tempC = Number(hk.value);
    out.maxDistrictRainMm = (rhr.rainfall?.data ?? []).reduce((mx, r) => Math.max(mx, Number(r.max) || 0), 0);
  }

  const warns = pulse.feeds["hko_warnsum"]?.data as Record<string, unknown> | undefined;
  if (warns && typeof warns === "object") out.warnings = Object.keys(warns);

  const visCsv = pulse.feeds["hko_visibility"]?.data;
  if (typeof visCsv === "string") {
    const vals: number[] = [];
    for (const line of visCsv.split(/\r?\n/).slice(1)) {
      const cols = line.split(",");
      const num = parseFloat((cols[2] ?? "").replace(/[^\d.]/g, ""));
      if (Number.isFinite(num) && num > 0) vals.push(num);
    }
    if (vals.length) out.visibilityKm = Math.min(...vals);
  }

  // Real HKO LHL schema (probed 2026-12-27): 日期時間,類別,區域,閃電次數 (4 columns)
  const lhlCsv = pulse.feeds["hko_lightning"]?.data;
  if (typeof lhlCsv === "string") {
    for (const line of lhlCsv.split(/\r?\n/).slice(1)) {
      const cols = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      if (cols.length < 4 || cols[1] !== "雲對地") continue;
      const region = cols[2] ?? "";
      const num = parseInt(cols[3] ?? "", 10);
      if (!Number.isFinite(num)) continue;
      if (region === "香港境內") out.lightningPastHour = num;
      else if (region) lightningByRegion[region] = num;
    }
    if (out.lightningPastHour === 0) {
      out.lightningPastHour = Object.values(lightningByRegion).reduce((a, b) => a + b, 0);
    }
  }

  const spdXml = pulse.feeds["td_detector_avg_speed"]?.data;
  if (typeof spdXml === "string") {
    let valid = 0, slow = 0, busy = 0, smooth = 0, sum = 0;
    for (const m of spdXml.matchAll(/<speed>([\d.]+)<\/speed>\s*<valid>Y<\/valid>/g)) {
      const v = parseFloat(m[1] ?? "");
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

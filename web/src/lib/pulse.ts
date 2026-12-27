// pulse.ts — Client-side consolidated `pulse.json` loader & 24h history client.
// Hydrates live atmosphere, triggers, and overview snapshots in ONE static CDN call
// (0 cold-load Worker /proxy quota!) while gracefully degrading to direct/proxy fetches
// for forks without R2 / pulse.json deployed.

import { WORKER_BASE, hasWorker } from "../config.ts";
import type { TwinAtmosphere } from "../core/twinStore.ts";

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

export function parseAtmosphereFromPulse(pulse: PulseSnapshot | null): TwinAtmosphere {
  const out: TwinAtmosphere = {
    visibilityKm: null,
    lightningPastHour: 0,
    maxDistrictRainMm: 0,
    tempC: null,
    warnings: [],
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

  const lhlCsv = pulse.feeds["hko_lightning"]?.data;
  if (typeof lhlCsv === "string") {
    let total = 0;
    for (const line of lhlCsv.split(/\r?\n/).slice(1)) {
      const cols = line.split(",");
      const num = parseInt((cols[2] ?? "").trim(), 10);
      if (Number.isFinite(num) && num > 0) total += num;
    }
    out.lightningPastHour = total;
  }
  return out;
}

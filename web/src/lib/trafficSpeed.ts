// trafficSpeed.ts — Pure Node-safe parser & GeoJSON joiner for HKSAR Transport Department's
// live 2-minute Road Network Segment Speeds (`irnAvgSpeed-all.xml`, 4,512 segments).

export const IRN_AVG_SPEED_URL = "https://resource.data.one.gov.hk/td/traffic-detectors/irnAvgSpeed-all.xml";

export interface TrafficSpeedBand {
  color: string;
  band: "slow" | "busy" | "smooth";
  labelTc: string;
  labelEn: string;
}

export function speedToBand(kmh: number): TrafficSpeedBand {
  if (kmh < 20) return { color: "#ff3b5c", band: "slow", labelTc: "緩慢", labelEn: "Slow" };
  if (kmh < 45) return { color: "#f59e0b", band: "busy", labelTc: "繁忙", labelEn: "Busy" };
  return { color: "#10b981", band: "smooth", labelTc: "暢順", labelEn: "Smooth" };
}

export interface ParsedIrnSpeeds {
  speeds: Map<string, number>;
  observedAt: string | null;
}

export function parseIrnSpeedXml(xml: string): ParsedIrnSpeeds {
  const speeds = new Map<string, number>();
  const dMatch = /<date>([^<]+)<\/date>/.exec(xml);
  const tMatch = /<time>([^<]+)<\/time>/.exec(xml);
  const observedAt = dMatch && tMatch ? `${dMatch[1]!.trim()} ${tMatch[1]!.trim()}` : null;

  const segRe = /<segment_id>(\d+)<\/segment_id>\s*<speed>([\d.]+)<\/speed>\s*<valid>Y<\/valid>/g;
  let m: RegExpExecArray | null;
  while ((m = segRe.exec(xml))) {
    const v = parseFloat(m[2]!);
    if (Number.isFinite(v) && v >= 0 && v <= 160) {
      speeds.set(m[1]!, Math.round(v * 10) / 10);
    }
  }
  return { speeds, observedAt };
}

export interface TrafficRoadProps {
  id: string;
  tc?: string;
  en?: string;
  rt?: string;
}

export interface LiveTrafficSummary {
  drawn: number;
  slow: number;
  busy: number;
  smooth: number;
  observedAt: string | null;
}

export function buildLiveTrafficGeoJson(
  base: GeoJSON.FeatureCollection,
  parsed: ParsedIrnSpeeds,
): { fc: GeoJSON.FeatureCollection; summary: LiveTrafficSummary } {
  const features: GeoJSON.Feature[] = [];
  let slow = 0;
  let busy = 0;
  let smooth = 0;

  for (const f of base.features) {
    const p = (f.properties ?? {}) as Partial<TrafficRoadProps>;
    const id = p.id ? String(p.id) : "";
    const spd = id ? parsed.speeds.get(id) : undefined;
    if (spd === undefined) continue;
    const b = speedToBand(spd);
    if (b.band === "slow") slow++;
    else if (b.band === "busy") busy++;
    else smooth++;

    features.push({
      type: "Feature",
      geometry: f.geometry,
      properties: {
        id,
        tc: p.tc ?? "",
        en: p.en ?? "",
        rt: p.rt ?? "",
        speed: spd,
        color: b.color,
        band: b.band,
        status_tc: b.labelTc,
        status_en: b.labelEn,
        obs: parsed.observedAt ?? "",
      },
    });
  }

  return {
    fc: { type: "FeatureCollection", features },
    summary: { drawn: features.length, slow, busy, smooth, observedAt: parsed.observedAt },
  };
}

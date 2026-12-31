// correlation.ts — Deterministic Evidence-First Spatial Correlation Engine.
//
// Why `analysis_brief` was withdrawn in v0.2: "it stated a conclusion without stating
// what it looked at." Every alert produced here ALWAYS carries its exact raw evidence
// citations, publisher timestamps, and a 1-click geographic fly-to target. Zero LLM calls.

import type { PulseSnapshot } from "./pulse.ts";
import { parseAtmosphereFromPulse } from "./pulse.ts";

export interface CorrelationEvidence {
  source: string;
  label: { tc: string; en: string };
  value: string;
  observedAt: string | null;
  url?: string;
}

export interface CorrelationCard {
  id: string;
  severity: "warn" | "alert";
  title: { tc: string; en: string };
  summary: { tc: string; en: string };
  lat: number;
  lon: number;
  evidence: CorrelationEvidence[];
}

export function detectCorrelations(pulse: PulseSnapshot | null): CorrelationCard[] {
  if (!pulse) return [];
  const cards: CorrelationCard[] = [];
  const atmo = parseAtmosphereFromPulse(pulse);

  // 1) Storm + Traffic Co-occurrence (heavy rain or actual storm/wind/rain/flood hazard + special traffic news).
  // Dry-weather warnings (WFIRE / WFROST / WCOLD / WHOT) with 0 mm rain are excluded so we never
  // fire false-positive road-weather alerts on clear winter or dry days.
  const STORM_WARN_RE = /^(WTCSGNL|TC\d|WRAIN|WL$|WFNTSA|WMSGNL|WTS)/i;
  const stormWarns = atmo.warnings.filter((w) => STORM_WARN_RE.test(w));
  const tdnFeed = pulse.feeds["td_specialtrafficnews"];
  const tdnXml = typeof tdnFeed?.data === "string" ? tdnFeed.data : "";
  const tdnCount = (tdnXml.match(/<message>/g) ?? []).length;

  if ((atmo.maxDistrictRainMm >= 10 || stormWarns.length > 0) && tdnCount >= 1) {
    cards.push({
      id: "weather-traffic",
      severity: atmo.maxDistrictRainMm >= 30 ? "alert" : "warn",
      title: { tc: "惡劣天氣與特別交通消息同時出現", en: "Adverse weather & traffic alerts co-occurring" },
      summary: {
        tc: `錄得 ${stormWarns.length} 項風暴／暴雨警告、最高降雨 ${atmo.maxDistrictRainMm} 毫米，同期有 ${tdnCount} 則特別交通消息。`,
        en: `${stormWarns.length} storm/rain warning(s) / max ${atmo.maxDistrictRainMm} mm rain co-occurring with ${tdnCount} special traffic notice(s).`,
      },
      lat: 22.302,
      lon: 114.174,
      evidence: [
        {
          source: "hko_rhrread",
          label: { tc: "天文台本港現況", en: "HKO Current Weather" },
          value: `最高降雨 ${atmo.maxDistrictRainMm} mm · 風雨警告 ${stormWarns.join(", ") || "無"}`,
          observedAt: pulse.feeds["hko_rhrread"]?.observedAt ?? pulse.generatedAt,
          url: pulse.feeds["hko_rhrread"]?.url,
        },
        {
          source: "td_specialtrafficnews",
          label: { tc: "運輸署特別交通消息", en: "TD Special Traffic News" },
          value: `${tdnCount} 則訊息`,
          observedAt: tdnFeed?.observedAt ?? pulse.generatedAt,
          url: tdnFeed?.url,
        },
      ],
    });
  }

  // 2) Lightning / Low-Visibility Aviation Caution
  if ((atmo.visibilityKm !== null && atmo.visibilityKm <= 5) || atmo.lightningPastHour >= 5) {
    cards.push({
      id: "aviation-visibility",
      severity: atmo.lightningPastHour >= 20 || (atmo.visibilityKm !== null && atmo.visibilityKm <= 2) ? "alert" : "warn",
      title: { tc: "低能見度或閃電活躍", en: "Low visibility or active lightning" },
      summary: {
        tc: `最低能見度 ${atmo.visibilityKm ?? "—"} 公里，過去一小時錄得 ${atmo.lightningPastHour} 次雲對地閃電。`,
        en: `Min visibility ${atmo.visibilityKm ?? "—"} km with ${atmo.lightningPastHour} cloud-to-ground lightning strokes in past hour.`,
      },
      lat: 22.308,
      lon: 113.9185,
      evidence: [
        {
          source: "hko_visibility",
          label: { tc: "天文台 10 分鐘能見度", en: "HKO 10-min Visibility" },
          value: `${atmo.visibilityKm ?? "—"} km`,
          observedAt: pulse.feeds["hko_visibility"]?.observedAt ?? pulse.generatedAt,
          url: pulse.feeds["hko_visibility"]?.url,
        },
        {
          source: "hko_lightning",
          label: { tc: "天文台閃電次數", en: "HKO Lightning Count" },
          value: `${atmo.lightningPastHour} / 小時`,
          observedAt: pulse.feeds["hko_lightning"]?.observedAt ?? pulse.generatedAt,
          url: pulse.feeds["hko_lightning"]?.url,
        },
      ],
    });
  }

  // 3) Elevated Border Queue Detection (>= 30 min)
  const cpFeed = pulse.feeds["immd_cp_queue"];
  const cp = (cpFeed?.data ?? {}) as Record<string, { arrQueue?: number; depQueue?: number }>;
  const busyCps = Object.entries(cp).filter(([, v]) => {
    const a = v.arrQueue ?? 0;
    const d = v.depQueue ?? 0;
    return (a >= 30 && a < 95) || (d >= 30 && d < 95);
  });
  if (busyCps.length > 0) {
    cards.push({
      id: "border-congestion",
      severity: busyCps.some(([, v]) => (v.arrQueue ?? 0) >= 60 || (v.depQueue ?? 0) >= 60) ? "alert" : "warn",
      title: { tc: "口岸輪候時間偏長", en: "Elevated border crossing queues" },
      summary: {
        tc: `${busyCps.length} 個管制站輪候達 30 分鐘或以上。`,
        en: `${busyCps.length} control point(s) reporting 30+ min queues.`,
      },
      lat: 22.528,
      lon: 114.113,
      evidence: busyCps.map(([code, v]) => ({
        source: "immd_cp_queue",
        label: { tc: `入境處 ${code}`, en: `ImmD ${code}` },
        value: `入境 ${v.arrQueue ?? "—"}m · 出境 ${v.depQueue ?? "—"}m`,
        observedAt: cpFeed?.observedAt ?? pulse.generatedAt,
        url: cpFeed?.url,
      })),
    });
  }

  // 4) High AQHI Alert (>= 7 High / Very High / Serious)
  const aqhiFeed = pulse.feeds["aqhi_city_dashboard"];
  const aqhiRows = Array.isArray(aqhiFeed?.data) ? (aqhiFeed.data as { station?: string; aqhi?: number; health_risk?: string }[]) : [];
  const highAqhi = aqhiRows.filter((r) => Number(r.aqhi) >= 7);
  if (highAqhi.length > 0) {
    const peak = highAqhi.reduce((b, r) => (Number(r.aqhi) > Number(b.aqhi) ? r : b), highAqhi[0]!);
    cards.push({
      id: "air-quality-high",
      severity: Number(peak.aqhi) >= 10 ? "alert" : "warn",
      title: { tc: "空氣質素健康風險偏高", en: "Elevated AQHI health risk" },
      summary: {
        tc: `${highAqhi.length} 個監測站達 AQHI 7 或以上，最高為 ${peak.station ?? "—"}（${peak.aqhi}）。`,
        en: `${highAqhi.length} station(s) at AQHI ≥ 7; highest ${peak.station ?? "—"} (${peak.aqhi}).`,
      },
      lat: 22.281,
      lon: 114.158,
      evidence: [
        {
          source: "aqhi_city_dashboard",
          label: { tc: "環保署 AQHI", en: "EPD AQHI" },
          value: `${peak.station ?? "—"}: ${peak.aqhi} (${peak.health_risk ?? ""})`,
          observedAt: aqhiFeed?.observedAt ?? pulse.generatedAt,
          url: aqhiFeed?.url,
        },
      ],
    });
  }

  // 5) Road Event Chain (derived: HyD roadworks within 300 m of TD speed drop below 7-day hourly median)
  const roadChain = pulse.derived?.road_events;
  if (roadChain && Array.isArray(roadChain.events) && roadChain.events.length > 0) {
    const top = roadChain.events[0]!;
    const roadTc = top.road_name_tc || top.road_name;
    const roadEn = top.road_name_en || top.road_name;
    cards.push({
      id: "road-event-chain",
      severity: top.speed_drop_pct >= 40 ? "alert" : "warn",
      title: {
        tc: `推算：道路工程車速下降事件鏈（${roadChain.events.length} 項）`,
        en: `Estimated: Roadworks speed-drop chain (${roadChain.events.length})`,
      },
      summary: {
        tc: `推算：${roadTc} 300 米內 ${top.segment_ids.length} 個路段現速 ${top.speed_now} km/h（7 日同時段中位數 ${top.speed_before} km/h，-${top.speed_drop_pct}%）${top.news_ids.length ? `，並附 ${top.news_ids.length} 則特別交通消息` : ""}。`,
        en: `Estimated: ${roadEn} — ${top.segment_ids.length} segment(s) within 300 m at ${top.speed_now} km/h vs ${top.speed_before} km/h 7-day hourly median (-${top.speed_drop_pct}%)${top.news_ids.length ? `, linked to ${top.news_ids.length} Special Traffic News item(s)` : ""}.`,
      },
      lat: top.lat,
      lon: top.lon,
      evidence: [
        {
          source: "td_roadworks",
          label: { tc: "路政署／運輸署道路工程", en: "TD / HyD Roadworks" },
          value: `${roadTc} · ${top.lane_tc || top.lane_en || "—"} (${top.works_status_tc || top.works_status_en || "—"})`,
          observedAt: top.sources.find((s) => s.id === "td_roadworks")?.observedAt ?? roadChain.computed_at,
          url: pulse.feeds["td_roadworks"]?.url,
        },
        {
          source: "td_detector_avg_speed",
          label: { tc: "運輸署路段車速（對比 7 日中位數）", en: "TD Segment Speed vs 7-day Median" },
          value: `${top.speed_now} km/h vs ${top.speed_before} km/h (-${top.speed_drop_pct}%)`,
          observedAt: top.sources.find((s) => s.id === "td_detector_avg_speed")?.observedAt ?? roadChain.computed_at,
          url: pulse.feeds["td_detector_avg_speed"]?.url,
        },
      ],
    });
  }

  // 6) Flood Risk (D1 derived: HKO +0..+2h rainfall nowcast x DSD blackspots & coastal low-lying areas)
  const floodRisk = pulse.derived?.flood_risk;
  if (floodRisk && Array.isArray(floodRisk.sites) && (floodRisk.summary.high > 0 || floodRisk.summary.medium > 0)) {
    const elevated = floodRisk.sites.filter((s) => s.level === "high" || s.level === "medium");
    const top = elevated[0];
    if (top) {
      const nowcastObs = floodRisk.inputs.find((i) => i.id === "hko_rain_nowcast")?.observedAt ?? floodRisk.computed_at;
      const dsdObs = floodRisk.inputs.find((i) => i.id === top.source_id)?.observedAt ?? floodRisk.computed_at;
      cards.push({
        id: "derived-flood-risk",
        severity: floodRisk.summary.high > 0 ? "alert" : "warn",
        title: {
          tc: `推算：水浸黑點／低窪區降雨風險（高 ${floodRisk.summary.high} · 中 ${floodRisk.summary.medium}）`,
          en: `Estimated: Flood risk at DSD sites (${floodRisk.summary.high} high · ${floodRisk.summary.medium} medium)`,
        },
        summary: {
          tc: `推算：未來 2 小時最高累積雨量 ${top.rain_2h_mm.toFixed(1)} 毫米（${top.name_tc}）；按門檻 <20 低／20–<60 中／≥60 毫米高評估，非渠務署官方預報。`,
          en: `Estimated: peak +0–2 h rainfall ${top.rain_2h_mm.toFixed(1)} mm at ${top.name_en}; thresholds <20 low / 20–<60 medium / >=60 mm high; not an official DSD forecast.`,
        },
        lat: top.lat,
        lon: top.lon,
        evidence: [
          {
            source: "hko_rain_nowcast",
            label: { tc: "天文台格網降雨臨近預報（0–2 小時）", en: "HKO Gridded Rainfall Nowcast (+0–2 h)" },
            value: `${top.rain_2h_mm.toFixed(1)} mm / 2h`,
            observedAt: nowcastObs,
            url: "https://data.weather.gov.hk/weatherAPI/hko_data/F3/Gridded_rainfall_nowcast.csv",
          },
          {
            source: top.source_id,
            label: { tc: "渠務署水浸黑點／低窪住宅區", en: "DSD Blackspots / Low-lying Areas" },
            value: `${top.name_tc} (${top.level})`,
            observedAt: dsdObs,
          },
        ],
      });
    }
  }

  // 7) Rain-on-Slope (D2 derived: CEDD 500 m historical landslide grid x HKO district rainfall)
  const slopeRisk = pulse.derived?.slope_risk;
  if (slopeRisk && Array.isArray(slopeRisk.cells) && (slopeRisk.summary.high > 0 || slopeRisk.summary.medium > 0)) {
    const elevated = slopeRisk.cells.filter((c) => c.level === "high" || c.level === "medium");
    const top = elevated[0];
    if (top) {
      const rainObs = slopeRisk.inputs.find((i) => i.id === "hko_rhrread")?.observedAt ?? slopeRisk.computed_at;
      const ceddObs = slopeRisk.inputs.find((i) => i.id === "cedd_landslide_incidents")?.observedAt ?? slopeRisk.computed_at;
      cards.push({
        id: "derived-slope-risk",
        severity: slopeRisk.summary.high > 0 ? "alert" : "warn",
        title: {
          tc: `推算：歷史紀錄 + 今日雨量（高 ${slopeRisk.summary.high} · 中 ${slopeRisk.summary.medium} 格）`,
          en: `Estimated: Historical records + today's rainfall (${slopeRisk.summary.high} high · ${slopeRisk.summary.medium} med cells)`,
        },
        summary: {
          tc: `推算：${top.district_tc}${top.sample_location ? `（${top.sample_location}）` : ""} 500 米格內有 ${top.incidents_total} 宗歷史山泥傾瀉紀錄${top.last_year ? `（最近 ${top.last_year} 年）` : ""}，配對雨量 ${top.rain_24h_mm.toFixed(1)} 毫米；非官方山泥傾瀉預報。`,
          en: `Estimated: ${top.district_en} 500 m cell has ${top.incidents_total} historical CEDD landslide record(s)${top.last_year ? ` (latest ${top.last_year})` : ""} paired with ${top.rain_24h_mm.toFixed(1)} mm rainfall; not an official landslide forecast.`,
        },
        lat: top.lat,
        lon: top.lon,
        evidence: [
          {
            source: "hko_rhrread",
            label: { tc: "天文台各區雨量", en: "HKO District Rainfall" },
            value: `${top.rain_24h_mm.toFixed(1)} mm`,
            observedAt: rainObs,
          },
          {
            source: "cedd_landslide_incidents",
            label: { tc: "土力工程處山泥傾瀉歷史紀錄", en: "CEDD Landslide Incidents" },
            value: `${top.incidents_total} (${top.cell_id})`,
            observedAt: ceddObs,
          },
        ],
      });
    }
  }

  return cards;
}

// livingAtlas.ts — Esri ArcGIS Living Atlas Global Live Feeds (100% keyless, CORS-open).
//
// Ingests 4 official real-time global/APAC situational awareness feeds from
// `services9.arcgis.com/RHVPKKiFTONKtxq3`:
//   1. Active Hurricanes / Tropical Cyclones (`Active_Hurricanes_v1` — eyes, tracks, forecast cones)
//   2. USGS Global Seismic / Earthquakes (`USGS_Seismic_Data_v1`, M >= 3.5)
//   3. NASA VIIRS Satellite Thermal Hotspots & Wildfires (`Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity`, APAC)
//   4. NOAA Global Live METAR Weather & Wind Stations (`NOAA_METAR_current_wind_speed_direction_v1`, Greater China / APAC)
//
// Renders seamlessly in BOTH MapLibre 2.5D and CesiumJS 3D Globe with honest upstream timestamps.

import maplibregl from "maplibre-gl";
import { lang } from "./i18n.ts";

const LA_BASE = "https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services";

export const LIVING_ATLAS_URLS = {
  hurricaneEyes: `${LA_BASE}/Active_Hurricanes_v1/FeatureServer/0/query?where=1%3D1&outFields=STORMNAME,STORMTYPE,MAXWIND,MINPRES,ADVDATE,BASIN&f=geojson&resultRecordCount=30`,
  hurricaneTracks: `${LA_BASE}/Active_Hurricanes_v1/FeatureServer/2/query?where=1%3D1&outFields=STORMNAME,STORMTYPE&f=geojson&resultRecordCount=40`,
  hurricaneCones: `${LA_BASE}/Active_Hurricanes_v1/FeatureServer/4/query?where=1%3D1&outFields=STORMNAME,STORMTYPE&f=geojson&resultRecordCount=30`,
  quakes: `${LA_BASE}/USGS_Seismic_Data_v1/FeatureServer/0/query?where=mag%3E%3D3.5&outFields=place,mag,eventTime,depth,url&orderByFields=eventTime+DESC&f=geojson&resultRecordCount=60`,
  viirsFires: `${LA_BASE}/Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity/FeatureServer/0/query?where=1%3D1&geometry=95,5,145,42&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=bright_ti4,frp,confidence,acq_date,acq_time&orderByFields=frp+DESC&f=geojson&resultRecordCount=110`,
  metarStations: `${LA_BASE}/NOAA_METAR_current_wind_speed_direction_v1/FeatureServer/0/query?where=1%3D1&geometry=102,14,132,35&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=STATION_NAME,TEMP,WIND_SPEED,WIND_DIRECT,SKY_CONDTN,OBS_DATETIME&f=geojson&resultRecordCount=85`,
};

export interface LivingAtlasQuake {
  id: string;
  place: string;
  mag: number;
  depthKm: number;
  lat: number;
  lon: number;
  eventTimeMs: number | null;
  url?: string;
}

export interface LivingAtlasFire {
  id: string;
  lat: number;
  lon: number;
  frpMw: number;
  brightK: number;
  confidence: string;
  acqDate: string;
}

export interface LivingAtlasMetar {
  id: string;
  station: string;
  lat: number;
  lon: number;
  tempC: number | null;
  windKt: number | null;
  windDir: number | null;
  sky: string;
  obsMs: number | null;
}

export interface LivingAtlasCyclone {
  id: string;
  name: string;
  type: string;
  maxWindKt: number | null;
  minPresMb: number | null;
  advDate: string;
  lat: number;
  lon: number;
}

export interface LivingAtlasSnapshot {
  fetchedAtMs: number;
  cyclones: LivingAtlasCyclone[];
  cycloneTracksFc: GeoJSON.FeatureCollection;
  cycloneConesFc: GeoJSON.FeatureCollection;
  quakes: LivingAtlasQuake[];
  fires: LivingAtlasFire[];
  metars: LivingAtlasMetar[];
}

export interface LivingAtlasCounts {
  cyclones: number;
  quakes: number;
  maxMag: number | null;
  fires: number;
  metars: number;
}

const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export function summarizeLivingAtlas(snap: LivingAtlasSnapshot | null): LivingAtlasCounts {
  if (!snap) return { cyclones: 0, quakes: 0, maxMag: null, fires: 0, metars: 0 };
  const maxMag = snap.quakes.length > 0 ? Math.max(...snap.quakes.map((q) => q.mag)) : null;
  return {
    cyclones: snap.cyclones.length,
    quakes: snap.quakes.length,
    maxMag: maxMag !== null ? Math.round(maxMag * 10) / 10 : null,
    fires: snap.fires.length,
    metars: snap.metars.length,
  };
}

export function fToC(tempF: unknown): number | null {
  const n = Number(tempF);
  if (!Number.isFinite(n) || n < -120 || n > 150) return null;
  return Math.round((((n - 32) * 5) / 9) * 10) / 10;
}

async function fetchFc(url: string): Promise<GeoJSON.FeatureCollection> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return EMPTY_FC;
    const j = (await res.json()) as GeoJSON.FeatureCollection;
    return Array.isArray(j.features) ? j : EMPTY_FC;
  } catch {
    return EMPTY_FC;
  }
}

export async function fetchLivingAtlasSnapshot(): Promise<LivingAtlasSnapshot> {
  const [eyesFc, tracksFc, conesFc, quakesFc, firesFc, metarFc] = await Promise.all([
    fetchFc(LIVING_ATLAS_URLS.hurricaneEyes),
    fetchFc(LIVING_ATLAS_URLS.hurricaneTracks),
    fetchFc(LIVING_ATLAS_URLS.hurricaneCones),
    fetchFc(LIVING_ATLAS_URLS.quakes),
    fetchFc(LIVING_ATLAS_URLS.viirsFires),
    fetchFc(LIVING_ATLAS_URLS.metarStations),
  ]);

  const cyclones: LivingAtlasCyclone[] = [];
  for (let i = 0; i < eyesFc.features.length; i++) {
    const f = eyesFc.features[i]!;
    if (f.geometry?.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const p = (f.properties ?? {}) as Record<string, unknown>;
    cyclones.push({
      id: `cyc-${i}-${String(p["STORMNAME"] ?? i)}`,
      name: String(p["STORMNAME"] ?? "Tropical Cyclone"),
      type: String(p["STORMTYPE"] ?? ""),
      maxWindKt: Number.isFinite(Number(p["MAXWIND"])) ? Number(p["MAXWIND"]) : null,
      minPresMb: Number.isFinite(Number(p["MINPRES"])) ? Number(p["MINPRES"]) : null,
      advDate: String(p["ADVDATE"] ?? ""),
      lat,
      lon,
    });
  }

  const quakes: LivingAtlasQuake[] = [];
  for (let i = 0; i < quakesFc.features.length; i++) {
    const f = quakesFc.features[i]!;
    if (f.geometry?.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const mag = Number(p["mag"]);
    if (!Number.isFinite(mag)) continue;
    quakes.push({
      id: `eq-${i}-${String(p["eventTime"] ?? i)}`,
      place: String(p["place"] ?? "Seismic Event"),
      mag: Math.round(mag * 10) / 10,
      depthKm: Number.isFinite(Number(p["depth"])) ? Math.round(Number(p["depth"]) * 10) / 10 : 10,
      lat,
      lon,
      eventTimeMs: Number.isFinite(Number(p["eventTime"])) ? Number(p["eventTime"]) : null,
      url: typeof p["url"] === "string" ? p["url"] : undefined,
    });
  }

  const fires: LivingAtlasFire[] = [];
  for (let i = 0; i < firesFc.features.length; i++) {
    const f = firesFc.features[i]!;
    if (f.geometry?.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const p = (f.properties ?? {}) as Record<string, unknown>;
    fires.push({
      id: `viirs-${i}`,
      lat,
      lon,
      frpMw: Number.isFinite(Number(p["frp"])) ? Math.round(Number(p["frp"]) * 10) / 10 : 0,
      brightK: Number.isFinite(Number(p["bright_ti4"])) ? Math.round(Number(p["bright_ti4"])) : 0,
      confidence: String(p["confidence"] ?? "nominal"),
      acqDate: String(p["acq_date"] ?? ""),
    });
  }

  const metars: LivingAtlasMetar[] = [];
  for (let i = 0; i < metarFc.features.length; i++) {
    const f = metarFc.features[i]!;
    if (f.geometry?.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const p = (f.properties ?? {}) as Record<string, unknown>;
    metars.push({
      id: `metar-${i}`,
      station: String(p["STATION_NAME"] ?? "METAR"),
      lat,
      lon,
      tempC: fToC(p["TEMP"]),
      windKt: Number.isFinite(Number(p["WIND_SPEED"])) ? Number(p["WIND_SPEED"]) : null,
      windDir: Number.isFinite(Number(p["WIND_DIRECT"])) ? Number(p["WIND_DIRECT"]) : null,
      sky: String(p["SKY_CONDTN"] ?? ""),
      obsMs: Number.isFinite(Number(p["OBS_DATETIME"])) ? Number(p["OBS_DATETIME"]) : null,
    });
  }

  return {
    fetchedAtMs: Date.now(),
    cyclones,
    cycloneTracksFc: tracksFc,
    cycloneConesFc: conesFc,
    quakes,
    fires,
    metars,
  };
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

export interface LivingAtlasController {
  setVisible(on: boolean): Promise<void>;
  isVisible(): boolean;
  getSnapshot(): LivingAtlasSnapshot | null;
  onChange(fn: (snap: LivingAtlasSnapshot | null, visible: boolean) => void): void;
  dispose(): void;
}

const SRC_QUAKES = "v2-la-quakes";
const SRC_FIRES = "v2-la-fires";
const SRC_METARS = "v2-la-metars";
const SRC_CYCLONE_CONES = "v2-la-cyclone-cones";
const SRC_CYCLONE_TRACKS = "v2-la-cyclone-tracks";
const SRC_CYCLONE_EYES = "v2-la-cyclone-eyes";

export function createLivingAtlasController(map: maplibregl.Map): LivingAtlasController {
  let visible = false;
  let snapshot: LivingAtlasSnapshot | null = null;
  let loading = false;
  let popup: maplibregl.Popup | null = null;
  const listeners = new Set<(snap: LivingAtlasSnapshot | null, visible: boolean) => void>();

  const emit = () => {
    for (const fn of listeners) fn(snapshot, visible);
  };

  const toPointFc = (pts: { lat: number; lon: number; props: Record<string, unknown> }[]): GeoJSON.FeatureCollection => ({
    type: "FeatureCollection",
    features: pts.map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: p.props,
    })),
  });

  const syncMap = () => {
    if (!map.isStyleLoaded()) return;
    const vis = visible ? "visible" : "none";
    const ensureSrc = (id: string, data: GeoJSON.FeatureCollection) => {
      const existing = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      if (existing) existing.setData(data);
      else map.addSource(id, { type: "geojson", data });
    };

    const quakesFc = snapshot
      ? toPointFc(
          snapshot.quakes.map((q) => ({
            lat: q.lat,
            lon: q.lon,
            props: {
              title: `M${q.mag.toFixed(1)} · ${q.place}`,
              mag: q.mag,
              depth: q.depthKm,
              time: q.eventTimeMs ? new Date(q.eventTimeMs).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "",
              color: q.mag >= 6 ? "#ff2a85" : q.mag >= 5 ? "#ff5c4d" : "#f59e0b",
            },
          })),
        )
      : EMPTY_FC;

    const firesFc = snapshot
      ? toPointFc(
          snapshot.fires.map((f) => ({
            lat: f.lat,
            lon: f.lon,
            props: {
              title: `VIIRS Thermal Hotspot (${f.frpMw} MW)`,
              frp: f.frpMw,
              brightK: f.brightK,
              date: f.acqDate,
            },
          })),
        )
      : EMPTY_FC;

    const metarFc = snapshot
      ? toPointFc(
          snapshot.metars.map((m) => ({
            lat: m.lat,
            lon: m.lon,
            props: {
              title: m.station,
              tempC: m.tempC ?? "—",
              wind: m.windKt !== null ? `${m.windKt} kt / ${m.windDir ?? "—"}°` : "—",
              sky: m.sky,
            },
          })),
        )
      : EMPTY_FC;

    const eyesFc = snapshot
      ? toPointFc(
          snapshot.cyclones.map((c) => ({
            lat: c.lat,
            lon: c.lon,
            props: {
              title: `${c.type} ${c.name}`.trim(),
              wind: c.maxWindKt !== null ? `${c.maxWindKt} kt` : "—",
              pres: c.minPresMb !== null ? `${c.minPresMb} hPa` : "—",
              advDate: c.advDate,
            },
          })),
        )
      : EMPTY_FC;

    ensureSrc(SRC_CYCLONE_CONES, snapshot?.cycloneConesFc ?? EMPTY_FC);
    ensureSrc(SRC_CYCLONE_TRACKS, snapshot?.cycloneTracksFc ?? EMPTY_FC);
    ensureSrc(SRC_CYCLONE_EYES, eyesFc);
    ensureSrc(SRC_QUAKES, quakesFc);
    ensureSrc(SRC_FIRES, firesFc);
    ensureSrc(SRC_METARS, metarFc);

    if (!map.getLayer(`${SRC_CYCLONE_CONES}-fill`)) {
      map.addLayer({
        id: `${SRC_CYCLONE_CONES}-fill`,
        type: "fill",
        source: SRC_CYCLONE_CONES,
        layout: { visibility: vis },
        paint: { "fill-color": "#e879f9", "fill-opacity": 0.16, "fill-outline-color": "#f0abfc" },
      });
      map.addLayer({
        id: `${SRC_CYCLONE_TRACKS}-line`,
        type: "line",
        source: SRC_CYCLONE_TRACKS,
        layout: { visibility: vis },
        paint: { "line-color": "#f472b6", "line-width": 2.4, "line-dasharray": [4, 2] },
      });
      map.addLayer({
        id: `${SRC_FIRES}-glow`,
        type: "circle",
        source: SRC_FIRES,
        layout: { visibility: vis },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4.5, 9, 8.5],
          "circle-color": "#ff6b2b",
          "circle-opacity": 0.35,
          "circle-blur": 0.6,
        },
      });
      map.addLayer({
        id: `${SRC_FIRES}-core`,
        type: "circle",
        source: SRC_FIRES,
        layout: { visibility: vis },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.2, 9, 4.2],
          "circle-color": "#ffb703",
          "circle-stroke-color": "#ff3b5c",
          "circle-stroke-width": 1,
        },
      });
      map.addLayer({
        id: `${SRC_METARS}-dot`,
        type: "circle",
        source: SRC_METARS,
        layout: { visibility: vis },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.8, 9, 5],
          "circle-color": "#00e5ff",
          "circle-opacity": 0.72,
          "circle-stroke-color": "#011222",
          "circle-stroke-width": 1,
        },
      });
      map.addLayer({
        id: `${SRC_QUAKES}-ring`,
        type: "circle",
        source: SRC_QUAKES,
        layout: { visibility: vis },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "mag"], 3.5, 7, 5, 13, 7, 24],
          "circle-color": ["get", "color"],
          "circle-opacity": 0.24,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-width": 1.8,
        },
      });
      map.addLayer({
        id: `${SRC_QUAKES}-core`,
        type: "circle",
        source: SRC_QUAKES,
        layout: { visibility: vis },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "mag"], 3.5, 3, 5, 4.8, 7, 7],
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.1,
        },
      });
      map.addLayer({
        id: `${SRC_CYCLONE_EYES}-dot`,
        type: "circle",
        source: SRC_CYCLONE_EYES,
        layout: { visibility: vis },
        paint: {
          "circle-radius": 9,
          "circle-color": "#e879f9",
          "circle-opacity": 0.85,
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      const bindClick = (layerId: string, kindLabel: { tc: string; en: string }) => {
        map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
        map.on("click", layerId, (e) => {
          const f = e.features?.[0];
          if (!f) return;
          const p = (f.properties ?? {}) as Record<string, unknown>;
          const tc = lang() === "tc";
          const rows = Object.entries(p)
            .filter(([k, v]) => k !== "title" && k !== "color" && v !== "" && v !== null && v !== undefined)
            .slice(0, 4)
            .map(([k, v]) => `<div class="attr-row"><span class="attr-k">${escHtml(k)}</span><span class="attr-v">${escHtml(String(v))}</span></div>`)
            .join("");
          popup?.remove();
          popup = new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "280px" })
            .setLngLat(e.lngLat)
            .setHTML(
              `<div class="attr-popup">` +
                `<b class="attr-title" style="color:#00e5ff">${escHtml(String(p["title"] ?? kindLabel.en))}</b>` +
                rows +
                `<div class="attr-coords">Esri ArcGIS Living Atlas · ${escHtml(tc ? kindLabel.tc : kindLabel.en)}</div>` +
                `</div>`,
            )
            .addTo(map);
        });
      };
      bindClick(`${SRC_QUAKES}-ring`, { tc: "USGS 全球地震", en: "USGS Global Seismic" });
      bindClick(`${SRC_FIRES}-core`, { tc: "NASA VIIRS 衛星熱點", en: "NASA VIIRS Thermal Hotspot" });
      bindClick(`${SRC_METARS}-dot`, { tc: "NOAA 實時航空氣象站", en: "NOAA Live METAR" });
      bindClick(`${SRC_CYCLONE_EYES}-dot`, { tc: "NOAA/JTWC 活躍熱帶氣旋", en: "Active Tropical Cyclone" });
    } else {
      for (const lid of [
        `${SRC_CYCLONE_CONES}-fill`,
        `${SRC_CYCLONE_TRACKS}-line`,
        `${SRC_CYCLONE_EYES}-dot`,
        `${SRC_FIRES}-glow`,
        `${SRC_FIRES}-core`,
        `${SRC_METARS}-dot`,
        `${SRC_QUAKES}-ring`,
        `${SRC_QUAKES}-core`,
      ]) {
        if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", vis);
      }
    }
  };

  const refresh = async () => {
    if (loading) return;
    loading = true;
    try {
      snapshot = await fetchLivingAtlasSnapshot();
      syncMap();
      emit();
    } finally {
      loading = false;
    }
  };

  const setVisible = async (on: boolean) => {
    visible = on;
    if (on && !snapshot) {
      await refresh();
    } else {
      syncMap();
      emit();
    }
  };

  // Auto-refresh global Living Atlas feeds every 5 minutes when enabled
  const timer = window.setInterval(() => {
    if (visible) void refresh();
  }, 300_000);

  return {
    setVisible,
    isVisible: () => visible,
    getSnapshot: () => snapshot,
    onChange(fn) {
      listeners.add(fn);
    },
    dispose() {
      window.clearInterval(timer);
      popup?.remove();
    },
  };
}

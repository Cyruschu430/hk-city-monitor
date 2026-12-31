// v2mount.ts — Orchestrates HK City Monitor 2.3 Digital Twin:
//   - Unified TwinStore (shared camera pose, engine, layout, 4 optical lenses, scope, 4D timeline, PiPs)
//   - Lazy CesiumJS 3D Twin (LandsD 3dsd 219k buildings + 1.8k bridges, 4,512 GPU live traffic roads,
//     real PBR .glb 3D aircraft/ferries/MTR trains/HK double-deckers, 3D CCTV projectors, auto-orbit)
//   - Universal 4-Mode Multi-Modal Chase Camera (Follow Aircraft ✈ / Ferry ⛴ / MTR 🚇 / Bus 🚌)
//   - Civic AI City Brain Spatial Reasoning Engine (live incident geocoding + 1.2km cross-layer fusion + decisions)
//   - God's Eye View Tactical Cockpit HUD (60fps compass tape, pose/vitals strip, corner reticle)
//   - 500m Neighbourhood Dossier + Geo-Fence Scan Rings + Pinnable 4-Cam PiP Wall

import maplibregl from "maplibre-gl";
import { h, clear } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { fetchDataFile } from "../lib/sources.ts";
import { fetchMtrData } from "../lib/adapters.ts";
import { estimateMtrTrains, type MtrSchedule, type MtrStationsData } from "../lib/parsers.ts";
import * as Bus from "../lib/bus.ts";
import { HK_DISTRICTS } from "../data/hk_districts.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import { classifyMtrSection } from "../data/mtr_elevation.ts";
import {
  estimateHarbourFerries,
  fairwaysToGeoJson,
  ferriesToGeoJson,
  ferryWakesToGeoJson,
} from "../data/harbour_fairways.ts";
import { registerGlyphs } from "../map/symbols.ts";
import type { LiveTrafficController } from "../map/trafficRoads.ts";
import { createWeatherCloudsController } from "../map/weatherClouds.ts";
import { createLivingAtlasController, summarizeLivingAtlas } from "../lib/livingAtlas.ts";
import {
  advanceAlongRoad,
  createRoadSnapper,
  type RoadSnapResult,
  type RoadSnapper,
} from "../lib/roadSnap.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import {
  createTwinStore,
  encodeTwinUrl,
  zoomToAltitudeM,
  type AssetKind,
  type CameraPose,
  type ChaseCamMode,
  type LayoutMode,
  type TrackedAsset,
  type TwinStore,
} from "../core/twinStore.ts";
import type { GpsTrack } from "../core/kinetics.ts";
import {
  fetchHistoryIndex,
  fetchHistorySnapshot,
  fetchPulseSnapshot,
  parseAtmosphereFromPulse,
  type PulseSnapshot,
} from "../lib/pulse.ts";
import { detectCorrelations } from "../lib/correlation.ts";
import {
  analyzeCityBrainWithTelemetry,
  targetPanelIdsForInsight,
  type BrainInsight,
  type BrainMtrRef,
  type BrainTelemetry,
  type BrainWaterRef,
} from "../lib/spatialBrain.ts";
import type { MtrTrackIndex } from "../lib/mtrTrack.ts";
import { createPresetsBar } from "./presets.ts";
import { createTimeline } from "./timeline.ts";
import { createPipWall } from "./pipwall.ts";
import { createDossier, type DossierHandle } from "./dossier.ts";
import { createGevHud } from "./gevhud.ts";
import { createCityBrainDrawer } from "./citybrain.ts";
import { createWalkthrough } from "./walkthrough.ts";
import type { Camera } from "../map/cameras.ts";
import type { CesiumTwinHandle, Transit3dVehicle } from "../twin/cesiumTwin.ts";

export interface V2MountDeps {
  map: maplibregl.Map;
  mapWrap: HTMLElement;
  panelCol: HTMLElement;
  cameras: { td: Camera[]; hko: Camera[] };
  trafficCtrl: LiveTrafficController;
  onDossierOpen?: () => void;
  onOpenCamera(cam: Camera): void;
  onFocusPanel?: (candidateIds: string[]) => string | null;
}

export interface V2Handle {
  store: TwinStore;
  dossier: DossierHandle;
  flyTo(lat: number, lon: number, zoom?: number): void;
  highlightCamera(cam: Camera | null): void;
  clearCameraHighlight(kind?: "td" | "hko"): void;
}

function attachHarbourOverlays(
  map: maplibregl.Map,
  getSimTimeMs: () => number,
): { refreshFerries(): void; dispose(): void } {
  const fwSrc = "v2-ferry-fairways";
  const wakeSrc = "v2-ferries-wakes";
  const fSrc = "v2-ferries-live";
  let timer: number | null = null;
  let activePopup: maplibregl.Popup | null = null;

  const refreshFerries = () => {
    const ferries = estimateHarbourFerries(getSimTimeMs());
    const s = map.getSource(fSrc) as maplibregl.GeoJSONSource | undefined;
    const w = map.getSource(wakeSrc) as maplibregl.GeoJSONSource | undefined;
    if (s) s.setData(ferriesToGeoJson(ferries));
    if (w) w.setData(ferryWakesToGeoJson(ferries));
  };

  const init = () => {
    if (map.getSource(fwSrc)) return;
    registerGlyphs(map);

    map.addSource(fwSrc, { type: "geojson", data: fairwaysToGeoJson() });
    map.addLayer({
      id: `${fwSrc}-line`,
      type: "line",
      source: fwSrc,
      paint: {
        "line-color": ["get", "color"],
        "line-width": 1.2,
        "line-opacity": 0.36,
        "line-dasharray": [4, 3],
      },
    });

    const initialFerries = estimateHarbourFerries(getSimTimeMs());
    map.addSource(wakeSrc, { type: "geojson", data: ferryWakesToGeoJson(initialFerries) });
    map.addLayer({
      id: `${wakeSrc}-line`,
      type: "line",
      source: wakeSrc,
      layout: { "line-cap": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.4, 14, 2.8],
        "line-opacity": 0.45,
      },
    });

    map.addSource(fSrc, { type: "geojson", data: ferriesToGeoJson(initialFerries) });
    map.addLayer({
      id: `${fSrc}-vessel`,
      type: "symbol",
      source: fSrc,
      layout: {
        "icon-image": "vessel",
        "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.34, 12.7, 0.56, 15.5, 0.78],
        "icon-rotate": ["get", "bearing"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
      },
    });

    map.on("mouseenter", `${fSrc}-vessel`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${fSrc}-vessel`, () => (map.getCanvas().style.cursor = ""));
    map.on("click", `${fSrc}-vessel`, (e) => {
      const feat = e.features?.[0];
      if (!feat) return;
      const p = (feat.properties ?? {}) as Record<string, string>;
      const title = lang() === "tc" ? p["Name"] : p["Name_en"] ?? p["Name"];
      if (!title) return;
      activePopup?.remove();
      activePopup = new maplibregl.Popup({ closeButton: false, className: "cam-popup", maxWidth: "260px" })
        .setLngLat(e.lngLat)
        .setText(title)
        .addTo(map);
    });

    timer = window.setInterval(refreshFerries, 3000);
  };

  if (map.isStyleLoaded()) init();
  else map.once("load", init);

  return {
    refreshFerries,
    dispose: () => {
      if (timer !== null) window.clearInterval(timer);
      activePopup?.remove();
    },
  };
}

function circleRingPolygon(lat: number, lon: number, radiusM: number, steps = 32): [number, number][] {
  const toRad = Math.PI / 180;
  const kx = 111_320 * Math.cos(lat * toRad);
  const ky = 110_950;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (2 * Math.PI * i) / steps;
    pts.push([lon + (Math.cos(a) * radiusM) / kx, lat + (Math.sin(a) * radiusM) / ky]);
  }
  return pts;
}

async function fetchAircraftTracks(): Promise<GpsTrack[]> {
  try {
    const res = await fetchDataFile("data/aircraft.json", { cache: "no-store" });
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      now?: number;
      ac?: {
        hex?: string;
        flight?: string;
        lat?: number;
        lon?: number;
        alt_baro?: number | string;
        gs?: number;
        track?: number;
        baro_rate?: number;
      }[];
    };
    const obsMs = typeof payload.now === "number" ? (payload.now > 1e12 ? payload.now : payload.now * 1000) : Date.now();
    const out: GpsTrack[] = [];
    for (const a of payload.ac ?? []) {
      if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      const onGround = a.alt_baro === "ground";
      const altFt = onGround ? 0 : typeof a.alt_baro === "number" ? a.alt_baro : null;
      out.push({
        id: (a.flight ?? a.hex ?? "AC").trim(),
        lat: a.lat!,
        lon: a.lon!,
        altFt,
        speedKt: Number.isFinite(a.gs) ? a.gs! : 0,
        bearingDeg: Number.isFinite(a.track) ? a.track! : 0,
        verticalFpm: Number.isFinite(a.baro_rate) ? a.baro_rate : undefined,
        observedMs: obsMs,
        onGround,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Hydrate real-time official HKSAR feeds directly from CORS-open endpoints whenever Worker /pulse.json is absent or missing feeds. */
async function hydrateDirectLivePulse(base: PulseSnapshot | null): Promise<PulseSnapshot> {
  const feeds: PulseSnapshot["feeds"] = { ...(base?.feeds ?? {}) };
  const errors: Record<string, string> = { ...(base?.errors ?? {}) };
  const nowIso = new Date().toISOString();

  const tryText = async (id: string, group: string, pubTc: string, pubEn: string, url: string) => {
    if (feeds[id]?.data !== undefined) return;
    try {
      const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!r.ok) {
        errors[id] = `HTTP ${r.status}`;
        return;
      }
      feeds[id] = { group, publisher: { tc: pubTc, en: pubEn }, url, observedAt: nowIso, format: "text", data: await r.text() };
      delete errors[id];
    } catch (e) {
      errors[id] = e instanceof Error ? e.message : "fetch failed";
    }
  };

  const tryJson = async (id: string, group: string, pubTc: string, pubEn: string, url: string) => {
    if (feeds[id]?.data !== undefined) return;
    try {
      const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!r.ok) {
        errors[id] = `HTTP ${r.status}`;
        return;
      }
      const data = await r.json();
      const obs =
        typeof (data as { updateTime?: unknown })?.updateTime === "string"
          ? ((data as { updateTime: string }).updateTime)
          : nowIso;
      feeds[id] = { group, publisher: { tc: pubTc, en: pubEn }, url, observedAt: obs, format: "json", data };
      delete errors[id];
    } catch (e) {
      errors[id] = e instanceof Error ? e.message : "fetch failed";
    }
  };

  await Promise.allSettled([
    tryText("td_specialtrafficnews", "transport", "運輸署", "Transport Department", "https://resource.data.one.gov.hk/td/tc/specialtrafficnews.xml"),
    tryJson("ha_ae_waiting", "civic", "醫院管理局", "Hospital Authority", "https://www.ha.org.hk/opendata/aed/aedwtdata2-tc.json"),
    tryJson("hko_rhrread", "weather", "香港天文台", "Hong Kong Observatory", "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc"),
    tryJson("hko_warnsum", "weather", "香港天文台", "Hong Kong Observatory", "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=warnsum&lang=tc"),
  ]);

  return {
    v: base?.v ?? 2,
    generatedAt: nowIso,
    okCount: Object.keys(feeds).length,
    totalCount: Object.keys(feeds).length + Object.keys(errors).length,
    feeds,
    errors,
    attribution: base?.attribution ?? "Official open data from HKSAR Government departments & public bodies",
  };
}

export function mountV2(deps: V2MountDeps): V2Handle {
  const { map, mapWrap, panelCol, cameras } = deps;
  const store = createTwinStore();

  const cesiumWrap = h("div", { id: "cesiumWrap", hidden: "" });
  const presetsEl = h("div", { id: "v2Presets" });
  const timelineEl = h("div", { id: "v2Timeline" });
  const pipEl = h("div", { id: "v2PipWall", hidden: "" });
  const dossierEl = h("div", { id: "v2Dossier", hidden: "" });
  const brainEl = h("div", { id: "v2CityBrain", hidden: "" });
  const noticeEl = h("div", { class: "v2-notice", hidden: "" });
  mapWrap.append(cesiumWrap, presetsEl, timelineEl, pipEl, dossierEl, noticeEl);

  const showNotice = (msg: string) => {
    noticeEl.textContent = msg;
    noticeEl.hidden = false;
    window.setTimeout(() => (noticeEl.hidden = true), 7000);
  };

  // City Brain sits in the side panel column (never as a floating layer over the 3D map).
  const corrEl = h("div", { id: "v2Correlations" });
  const panelsEl = panelCol.querySelector("#panels");
  if (panelsEl) {
    panelCol.insertBefore(brainEl, panelsEl);
    panelCol.insertBefore(corrEl, panelsEl);
  } else {
    panelCol.prepend(corrEl);
    panelCol.prepend(brainEl);
  }

  const harbourCtrl = attachHarbourOverlays(map, () => Date.now() + store.get().time.offsetMin * 60_000);
  const weatherCloudsCtrl = createWeatherCloudsController(map);
  const livingAtlasCtrl = createLivingAtlasController(map);
  let roadSnapper: RoadSnapper = createRoadSnapper(null);
  let roadSnapperPromise: Promise<RoadSnapper> | null = null;
  let mtrLinesFc: GeoJSON.FeatureCollection | null = null;
  let snappedBusStates: { base: Transit3dVehicle; snap: RoadSnapResult }[] = [];

  const ensureRoadSnapper = async (): Promise<RoadSnapper> => {
    if (roadSnapper.roadCount > 0) return roadSnapper;
    const latestFc = deps.trafficCtrl.getLatest()?.fc;
    if (latestFc && latestFc.features.length > 0) {
      roadSnapper = createRoadSnapper(latestFc);
      return roadSnapper;
    }
    if (!roadSnapperPromise) {
      roadSnapperPromise = fetch("data/traffic_roads.geojson")
        .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : null))
        .then((fc) => {
          if (fc && roadSnapper.roadCount === 0) roadSnapper = createRoadSnapper(fc);
          return roadSnapper;
        })
        .catch(() => roadSnapper);
    }
    return roadSnapperPromise;
  };

  let latestPulse: PulseSnapshot | null = null;
  let latestBrainInsights: BrainInsight[] = [];
  let latestBrainTelemetry: BrainTelemetry | null = null;
  let mtrStationRefs: BrainMtrRef[] = [];
  let waterRefs: BrainWaterRef[] = [];
  let mtrLiveCache: { mtr: MtrStationsData; schedules: MtrSchedule[]; trackIndex: MtrTrackIndex; fetchedAt: number } | null = null;
  let latest3dTrains: Transit3dVehicle[] = [];
  let latest3dBuses: Transit3dVehicle[] = [];
  let trainsLoading = false;
  let busesLoading = false;
  let show3dCams = false;
  let activeBrainFocusId: string | null = null;
  let activeHighlightedCam: Camera | null = null;
  const lockCycleIdx: Record<AssetKind, number> = { aircraft: 0, ferry: 0, train: 0, bus: 0 };

  let cesiumHandle: CesiumTwinHandle | null = null;
  let presets: { sync(): void } | null = null;
  let cesiumLoading = false;
  let kioskTimer: number | null = null;
  let kioskIdx = 0;
  let aircraftTracks: GpsTrack[] = [];
  let vehicleTick: number | null = null;

  // 2D camera FOV cone, My Commute corridor, 500m Dossier Geo-Fence Ring & 2D City Brain Beacons
  const fovSrc = "v2-camera-fov";
  const commuteSrc = "v2-commute-corridor";
  const ringSrc = "v2-dossier-ring";
  const brainSrc = "v2-brain-beacons";

  const ensureOverlaySources = () => {
    if (!map.getStyle()) return false;
    if (!map.getSource(fovSrc)) {
      map.addSource(fovSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: `${fovSrc}-fill`, type: "fill", source: fovSrc, paint: { "fill-color": ["get", "color"], "fill-opacity": 0.18 } });
      map.addLayer({ id: `${fovSrc}-line`, type: "line", source: fovSrc, paint: { "line-color": ["get", "color"], "line-width": 1.6, "line-opacity": 0.8 } });
    }
    if (!map.getSource(commuteSrc)) {
      map.addSource(commuteSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: `${commuteSrc}-line`, type: "line", source: commuteSrc, paint: { "line-color": "#fbbf24", "line-width": 3, "line-dasharray": [4, 2], "line-opacity": 0.9 } });
    }
    if (!map.getSource(ringSrc)) {
      map.addSource(ringSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: `${ringSrc}-fill`, type: "fill", source: ringSrc, filter: ["==", ["get", "kind"], "outer"], paint: { "fill-color": ["coalesce", ["get", "color"], "#22d3ee"], "fill-opacity": 0.09 } });
      map.addLayer({
        id: `${ringSrc}-line`,
        type: "line",
        source: ringSrc,
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#22d3ee"],
          "line-width": ["case", ["==", ["get", "kind"], "outer"], 2, 1],
          "line-dasharray": [4, 3],
          "line-opacity": ["case", ["==", ["get", "kind"], "outer"], 0.9, 0.42],
        },
      });
    }
    if (!map.getSource(brainSrc)) {
      map.addSource(brainSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: `${brainSrc}-glow`,
        type: "circle",
        source: brainSrc,
        paint: {
          "circle-radius": 24,
          "circle-color": ["get", "color"],
          "circle-opacity": 0.34,
          "circle-blur": 0.85,
        },
      });
      map.addLayer({
        id: `${brainSrc}-halo`,
        type: "circle",
        source: brainSrc,
        paint: {
          "circle-radius": 15,
          "circle-color": ["get", "color"],
          "circle-opacity": 0.24,
          "circle-stroke-color": ["get", "color"],
          "circle-stroke-width": 2,
          "circle-stroke-opacity": 0.9,
        },
      });
      map.addLayer({
        id: `${brainSrc}-core`,
        type: "circle",
        source: brainSrc,
        paint: {
          "circle-radius": 6,
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1.8,
        },
      });
      for (const layerId of [`${brainSrc}-glow`, `${brainSrc}-halo`, `${brainSrc}-core`]) {
        map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
        map.on("click", layerId, (e) => {
          const id = String(e.features?.[0]?.properties?.["id"] ?? "");
          if (id) openCityBrainPanel(id);
        });
      }
    }
    return true;
  };

  let brainPulseRaf = 0;
  let brainPulseLastMs = 0;
  const start2dBrainPulse = () => {
    if (brainPulseRaf) return;
    const step = (now: number) => {
      if (latestBrainInsights.length === 0) {
        brainPulseRaf = 0;
        return;
      }
      brainPulseRaf = requestAnimationFrame(step);
      if (store.get().engine === "cesium" || now - brainPulseLastMs < 50) return;
      brainPulseLastMs = now;
      const wave = 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 2.8);
      const ripple = ((now / 1000) * 0.72) % 1;
      if (map.getLayer(`${brainSrc}-glow`)) {
        map.setPaintProperty(`${brainSrc}-glow`, "circle-radius", 18 + wave * 14);
        map.setPaintProperty(`${brainSrc}-glow`, "circle-opacity", 0.22 + wave * 0.36);
      }
      if (map.getLayer(`${brainSrc}-halo`)) {
        map.setPaintProperty(`${brainSrc}-halo`, "circle-radius", 10 + ripple * 16);
        map.setPaintProperty(`${brainSrc}-halo`, "circle-opacity", (1 - ripple) * 0.3);
        map.setPaintProperty(`${brainSrc}-halo`, "circle-stroke-opacity", (1 - ripple) * 0.95);
      }
      if (map.getLayer(`${brainSrc}-core`)) {
        map.setPaintProperty(`${brainSrc}-core`, "circle-radius", 5 + wave * 2.5);
      }
    };
    brainPulseRaf = requestAnimationFrame(step);
  };

  const paintRing = (target: { lat: number; lon: number; radiusM?: number; color?: string } | null) => {
    if (!ensureOverlaySources()) return;
    const src = map.getSource(ringSrc) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (!target) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const r = target.radiusM ?? 500;
    const color = target.color ?? "#22d3ee";
    src.setData({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Polygon", coordinates: [circleRingPolygon(target.lat, target.lon, r, 48)] }, properties: { kind: "outer", color } },
        { type: "Feature", geometry: { type: "Polygon", coordinates: [circleRingPolygon(target.lat, target.lon, Math.round(r / 2), 36)] }, properties: { kind: "inner", color } },
      ],
    });
  };

  const paint2dBrainBeacons = () => {
    if (!ensureOverlaySources()) return;
    const src = map.getSource(brainSrc) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    src.setData({
      type: "FeatureCollection",
      features: latestBrainInsights.map((ins) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [ins.lon, ins.lat] },
        properties: {
          id: ins.id,
          color: ins.severity === "critical" ? "#ff3b5c" : ins.severity === "high" ? "#f59e0b" : "#38bdf8",
        },
      })),
    });
    if (latestBrainInsights.length > 0) start2dBrainPulse();
  };

  const recomputeCityBrain = () => {
    const res = analyzeCityBrainWithTelemetry({
      pulse: latestPulse,
      trafficRoads: deps.trafficCtrl.getLatest()?.fc ?? null,
      mtrStations: mtrStationRefs,
      cameras: [...cameras.td, ...cameras.hko],
      waterSuspensions: waterRefs,
    });
    latestBrainInsights = res.insights;
    latestBrainTelemetry = res.telemetry;
    brainDrawer.setInsights(latestBrainInsights, latestBrainTelemetry);
    paint2dBrainBeacons();
    cesiumHandle?.setBrainInsights(latestBrainInsights, activeBrainFocusId);
    presets?.sync();
  };

  let liveBrainRefreshing = false;
  const refreshLiveCityBrain = async (manual = false) => {
    if (liveBrainRefreshing) return;
    liveBrainRefreshing = true;
    try {
      const pulse = await fetchPulseSnapshot();
      const hydrated = await hydrateDirectLivePulse(pulse);
      if (hydrated.okCount > 0) applyPulseSnapshot(hydrated);
      if (!hydrated.feeds["td_detector_avg_speed"]?.data) {
        await deps.trafficCtrl.refreshDirect();
      }
      const waterRes = await fetchDataFile("data/water_suspension.json", { cache: "no-store" }).catch(() => null);
      if (waterRes?.ok) {
        const wj = (await waterRes.json().catch(() => ({}))) as { records?: BrainWaterRef[] };
        if (Array.isArray(wj.records)) waterRefs = wj.records;
      }
      recomputeCityBrain();
      if (manual) {
        showNotice(
          lang() === "tc"
            ? `城市智腦已同步最新官方實時數據（${latestBrainTelemetry?.liveFeedIds.length ?? 0} 個數據源 · ${latestBrainInsights.length} 項分析）`
            : `City Brain synced live official feeds (${latestBrainTelemetry?.liveFeedIds.length ?? 0} feeds · ${latestBrainInsights.length} insights)`,
        );
      }
    } finally {
      liveBrainRefreshing = false;
    }
  };

  // Lazy loaders for live MTR trains & live HK double-decker buses (for 3D GLB + Universal Chase Follow!)
  const refresh3dTrains = async () => {
    if (trainsLoading) return;
    trainsLoading = true;
    try {
      const mtrSrc = { id: "mtr_next_train", name: "MTR", type: "json", url: "https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php", fetch: "browser" as const };
      const { mtr, schedules, trackIndex } = await fetchMtrData(mtrSrc);
      mtrLiveCache = { mtr, schedules, trackIndex, fetchedAt: Date.now() };
      tick3dTrains();
    } catch (err) {
      console.warn("[hkcm] refresh3dTrains failed:", err);
    } finally {
      trainsLoading = false;
    }
  };

  const tick3dTrains = () => {
    if (!mtrLiveCache) return;
    const elapsedMin = (Date.now() - mtrLiveCache.fetchedAt) / 60_000;
    const adjusted = mtrLiveCache.schedules.map((s) => ({ ...s, ttnt: Math.max(0, s.ttnt - elapsedMin) }));
    const est = estimateMtrTrains(adjusted, mtrLiveCache.mtr, mtrLiveCache.trackIndex);
    const tc = lang() === "tc";
    latest3dTrains = est.map((t) => {
      const elev = classifyMtrSection(t.line, t.fromSta, t.toSta);
      return {
        id: t.id,
        title: `${t.line} 往${t.dest_tc || t.dest}`,
        subtitle: `${t.line} · ${tc ? elev.labelTc : elev.labelEn} · 往 ${t.dest_tc || t.dest} (${t.ttnt.toFixed(1)}m) [推算]`,
        lat: t.lat,
        lon: t.lon,
        altM: elev.altM,
        bearingDeg: t.heading,
        speedKmh: 55,
        underground: elev.underground,
        gradeLabel: tc ? elev.labelTc : elev.labelEn,
        lineCode: t.line,
      };
    });
    gevHud.setVitals({ trains: latest3dTrains.length });
    cesiumHandle?.updateTrains(latest3dTrains);
  };

  const tick3dBuses = (dtSec = 1.5) => {
    if (snappedBusStates.length === 0) return;
    latest3dBuses = snappedBusStates.map((entry) => {
      entry.snap = advanceAlongRoad(entry.snap, dtSec, entry.base.speedKmh ?? 28, roadSnapper);
      return {
        ...entry.base,
        lat: entry.snap.lat,
        lon: entry.snap.lon,
        bearingDeg: entry.snap.bearingDeg,
        speedKmh: entry.snap.speedKmh ?? entry.base.speedKmh ?? 28,
        roadName: entry.snap.roadName,
        snapped: entry.snap.snapped,
      };
    });
    cesiumHandle?.updateBuses(latest3dBuses);
  };

  const refresh3dBuses = async () => {
    if (busesLoading) return;
    busesLoading = true;
    try {
      const [data, sample, snapper] = await Promise.all([Bus.loadBusData(), Bus.loadLiveStops(), ensureRoadSnapper()]);
      const [kmb, ctb] = await Promise.all([
        Promise.allSettled(sample.KMB.slice(0, 24).map((stop) => Bus.fetchStopETA(stop))),
        Promise.allSettled(sample.CTB.slice(0, 16).map((p) => Bus.fetchCtbETA(p.stop, p.route))),
      ]);
      const allEtas: Bus.BusETA[] = [];
      for (const r of [...kmb, ...ctb]) {
        if (r.status === "fulfilled") allEtas.push(...r.value);
      }
      const pos = Bus.estimatePositions(allEtas, data);
      snappedBusStates = pos.map((p, i) => {
        const snap = snapper.snap(p.lat, p.lng, p.bearing, 180);
        const speedKmh = snap.speedKmh ?? 28;
        const base: Transit3dVehicle = {
          id: `${p.co}-${p.route}-${i}`,
          title: `${p.co} ${p.route}`,
          subtitle: `${snap.roadName ? `${snap.roadName} · ` : ""}下站：${p.nextStop} (${Math.round(p.etaMin)}m) [推算]`,
          lat: snap.lat,
          lon: snap.lon,
          altM: 1.5,
          bearingDeg: snap.bearingDeg,
          speedKmh,
          roadName: snap.roadName,
          snapped: snap.snapped,
          operator: p.co,
          route: p.route,
        };
        return { base, snap };
      });
      latest3dBuses = snappedBusStates.map((e) => e.base);
      gevHud.setVitals({ buses: latest3dBuses.length });
      cesiumHandle?.updateBuses(latest3dBuses);
    } catch {
      /* optional */
    } finally {
      busesLoading = false;
    }
  };

  // Universal Multi-Modal Asset Lock & 3D GLB Chase Follow!
  const engageAssetLock = async (asset: TrackedAsset, mode: ChaseCamMode = "orbit") => {
    gevHud.lockTarget(asset, mode);
    if (store.get().engine !== "cesium") {
      store.patch({ engine: "cesium" });
      await syncEngine("cesium");
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    }
    cesiumHandle?.lockAsset(asset.kind, asset.id, mode);
  };

  const gevHud = createGevHud({
    mapWrap,
    onLockNext: async (kind) => {
      if (kind === "aircraft" && aircraftTracks.length === 0) {
        showNotice(lang() === "tc" ? "正在載入香港空域 ADS-B 航機以啟動 3D 追蹤…" : "Loading HK airspace ADS-B aircraft for 3D tracking…");
        aircraftTracks = await fetchAircraftTracks();
        gevHud.setVitals({ aircraft: aircraftTracks.length });
        cesiumHandle?.updateAircraft(aircraftTracks);
      } else if (kind === "train" && latest3dTrains.length === 0) {
        showNotice(lang() === "tc" ? "正在載入港鐵實時班次以啟動 3D 追蹤…" : "Loading live MTR schedules for 3D tracking…");
        await refresh3dTrains();
      } else if (kind === "bus" && latest3dBuses.length === 0) {
        showNotice(lang() === "tc" ? "正在載入九巴／城巴實時班次以啟動 3D 追蹤…" : "Loading live KMB/CTB ETAs for 3D tracking…");
        await refresh3dBuses();
      }

      if (store.get().engine !== "cesium") {
        store.patch({ engine: "cesium" });
        await syncEngine("cesium");
        history.replaceState(null, "", encodeTwinUrl(store.get()));
      }

      if (kind === "aircraft" && aircraftTracks.length > 0) {
        cesiumHandle?.updateAircraft(aircraftTracks);
      }

      const list = cesiumHandle?.getAssetsByKind(kind) ?? [];
      const inHk = (a: TrackedAsset) => a.lat >= 22.05 && a.lat <= 22.62 && a.lon >= 113.75 && a.lon <= 114.5;
      const hkList = list.filter(inHk);
      const pool = hkList.length > 0 ? hkList : list;
      if (pool.length === 0) {
        showNotice(lang() === "tc" ? "暫無此類實時交通目標可供 3D 追蹤" : "No live targets of this type currently available");
        return;
      }
      const next = pool[lockCycleIdx[kind] % pool.length]!;
      lockCycleIdx[kind] = (lockCycleIdx[kind] + 1) % pool.length;
      await engageAssetLock(next, "orbit");
    },
    onChaseMode: (asset, mode) => {
      cesiumHandle?.lockAsset(asset.kind, asset.id, mode);
    },
    onUnlock: () => {
      gevHud.lockTarget(null);
      cesiumHandle?.lockAsset(null, null);
    },
  });
  gevHud.setPose(store.get().camera);
  gevHud.setVitals({
    cameras: cameras.td.length + cameras.hko.length,
    ferries: estimateHarbourFerries().length,
  });

  const focusInsightSpatial = (ins: BrainInsight) => {
    activeBrainFocusId = ins.id;
    deps.onDossierOpen?.();
    dossier.close();
    applyPose({ lat: ins.lat, lon: ins.lon, zoom: 14.5, pitch: 54, bearing: -14, altitudeM: 1650 });
    paintRing({ lat: ins.lat, lon: ins.lon, radiusM: ins.radiusM, color: ins.severity === "critical" ? "#ff3b5c" : "#f59e0b" });
    cesiumHandle?.setBrainInsights(latestBrainInsights, activeBrainFocusId);
    if (ins.nearestCameras[0]) {
      const cam = [...cameras.td, ...cameras.hko].find((c) => c.id === ins.nearestCameras[0]!.id);
      if (cam) highlightCamera(cam);
    }
  };

  const syncInsightPanel = (ins: BrainInsight | undefined): string | null => {
    if (!ins) return null;
    if (store.get().layout !== "split") {
      store.patch({ layout: "split" });
      syncBodyLayout();
      syncKiosk("split");
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    }
    return deps.onFocusPanel?.(targetPanelIdsForInsight(ins.kind)) ?? null;
  };

  const brainDrawer = createCityBrainDrawer({
    root: brainEl,
    onFocusInsight: (ins) => {
      focusInsightSpatial(ins);
      syncInsightPanel(ins);
    },
    onSyncPanel: (ins) => {
      activeBrainFocusId = ins.id;
      cesiumHandle?.setBrainInsights(latestBrainInsights, activeBrainFocusId);
      syncInsightPanel(ins);
    },
    onInspectCamera: (ref) => {
      const cam = [...cameras.td, ...cameras.hko].find((c) => c.id === ref.id);
      if (cam) {
        deps.onOpenCamera(cam);
        highlightCamera(cam);
      }
    },
    onRefresh: () => {
      void refreshLiveCityBrain(true);
    },
    onClose: () => {
      activeBrainFocusId = null;
      paintRing(null);
      highlightCamera(null);
      cesiumHandle?.setBrainInsights(latestBrainInsights, null);
      presets?.sync();
    },
  });

  // Always show City Brain in the side panel column (never as a floating layer on top of the 3D map).
  // If currently in full-screen cinema/kiosk layout where panelCol is hidden, switch to split layout.
  // When opened from a clicked incident point, sync-highlight & scroll to the matching specific info panel.
  const openCityBrainPanel = (focusId?: string) => {
    dossier.close();
    if (store.get().layout !== "split") {
      store.patch({ layout: "split" });
      syncBodyLayout();
      syncKiosk("split");
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    }
    brainDrawer.open(focusId);
    presets?.sync();
    if (focusId) {
      const ins = latestBrainInsights.find((x) => x.id === focusId);
      if (ins) {
        activeBrainFocusId = ins.id;
        paintRing({ lat: ins.lat, lon: ins.lon, radiusM: ins.radiusM, color: ins.severity === "critical" ? "#ff3b5c" : "#f59e0b" });
        cesiumHandle?.setBrainInsights(latestBrainInsights, activeBrainFocusId);
        const synced = syncInsightPanel(ins);
        if (!synced) brainEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return;
      }
    }
    brainEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const toggleCityBrainPanel = () => {
    if (brainDrawer.isOpen()) {
      brainDrawer.close();
      presets?.sync();
    } else {
      openCityBrainPanel();
    }
  };

  deps.trafficCtrl.onUpdate((fc, summary) => {
    roadSnapper = createRoadSnapper(fc);
    if (snappedBusStates.length > 0) {
      // Re-snap active buses onto freshly updated TD road network & live road speeds!
      for (const entry of snappedBusStates) {
        const resnap = roadSnapper.snap(entry.snap.lat, entry.snap.lon, entry.snap.bearingDeg, 145);
        if (resnap.snapped) {
          entry.snap = resnap;
          entry.base.roadName = resnap.roadName;
          entry.base.snapped = true;
        }
      }
      tick3dBuses(0);
    }
    gevHud.setVitals({ roadSegments: summary.drawn, roadSlow: summary.slow });
    if (deps.trafficCtrl.isVisible()) {
      cesiumHandle?.setLiveTrafficRoads(fc);
    }
    recomputeCityBrain();
  });

  weatherCloudsCtrl.onChange((st) => {
    cesiumHandle?.setWeatherClouds(st);
    presets?.sync();
  });

  livingAtlasCtrl.onChange((snap, vis) => {
    cesiumHandle?.setLivingAtlas(snap, vis);
    presets?.sync();
  });

  const applyPulseSnapshot = (snap: PulseSnapshot) => {
    latestPulse = snap;
    const atmo = parseAtmosphereFromPulse(snap);
    store.patch({ atmosphere: atmo });
    cesiumHandle?.setAtmosphere(atmo);
    const spdXml = typeof snap.feeds["td_detector_avg_speed"]?.data === "string" ? (snap.feeds["td_detector_avg_speed"]!.data as string) : null;
    if (spdXml) void deps.trafficCtrl.applySpeedXml(spdXml);
    renderCorrelations(snap);
    recomputeCityBrain();
    presets?.sync();
  };

  const paintCommute = () => {
    if (!ensureOverlaySources()) return;
    const sc = store.get().scope;
    const src = map.getSource(commuteSrc) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (sc.kind === "route" && sc.route.length >= 2) {
      src.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "LineString", coordinates: sc.route.map(([lat, lon]) => [lon, lat]) },
            properties: { label: sc.routeLabel ?? "Commute" },
          },
        ],
      });
    } else {
      src.setData({ type: "FeatureCollection", features: [] });
    }
  };

  // Statusbar 18-district selector
  const sbMeta = document.querySelector("#statusbar .meta");
  if (sbMeta) {
    const distSel = h("select", { class: "dist-sel", "aria-label": "18 Districts" }) as HTMLSelectElement;
    const fillDistricts = () => {
      const tc = lang() === "tc";
      clear(distSel);
      distSel.append(new Option(tc ? "全港 18 區" : "All 18 Districts", ""));
      for (const d of HK_DISTRICTS) distSel.append(new Option(tc ? d.tc : d.en, d.tc));
      distSel.value = store.get().scope.district ?? "";
    };
    fillDistricts();
    onLangChange(fillDistricts);
    distSel.addEventListener("change", () => {
      const val = distSel.value;
      if (!val) {
        store.setScope({ kind: "hk", district: null, route: store.get().scope.route, routeLabel: store.get().scope.routeLabel });
        return;
      }
      const d = HK_DISTRICTS.find((x) => x.tc === val);
      store.setScope({ kind: "district", district: val, route: store.get().scope.route, routeLabel: store.get().scope.routeLabel });
      if (d) flyTo(d.lat, d.lon, 13.2);
    });
    sbMeta.prepend(distSel);
  }

  const syncBodyLayout = () => {
    document.body.dataset["layout"] = store.get().layout;
    document.body.dataset["engine"] = store.get().engine;
    window.setTimeout(() => map.resize(), 120);
  };

  const renderCorrelations = (pulse: PulseSnapshot | null) => {
    const cards = detectCorrelations(pulse);
    clear(corrEl);
    const tc = lang() === "tc";
    for (const c of cards) {
      corrEl.append(
        h(
          "div",
          { class: `corr-card${c.severity === "alert" ? " is-alert" : ""}` },
          h(
            "div",
            { class: "corr-head" },
            h("b", {}, tc ? c.title.tc : c.title.en),
            h("button", { class: "v2-pill", type: "button", onclick: () => flyTo(c.lat, c.lon, 13.2) }, tc ? "飛往位置" : "Fly to"),
          ),
          h("p", { class: "corr-summary" }, tc ? c.summary.tc : c.summary.en),
          h("div", { class: "corr-ev" }, ...c.evidence.map((e) => h("span", { title: e.url ?? "" }, `${tc ? e.label.tc : e.label.en}: ${e.value}`))),
        ),
      );
    }
  };

  const ensureCesium = async (): Promise<CesiumTwinHandle | null> => {
    if (cesiumHandle) return cesiumHandle;
    if (cesiumLoading) return null;
    cesiumLoading = true;
    try {
      const { mountCesiumTwin } = await import("../twin/cesiumTwin.ts");
      cesiumHandle = await mountCesiumTwin(
        cesiumWrap,
        store.get().camera,
        store.get().meshMode,
        (pose) => {
          store.setCamera(pose);
          gevHud.setPose(pose);
        },
        showNotice,
        (asset) => void engageAssetLock(asset, "orbit"),
        (insightId) => openCityBrainPanel(insightId),
        (cam) => deps.onOpenCamera(cam),
        () => presets?.sync(),
      );
      cesiumHandle.setAtmosphere(store.get().atmosphere);
      cesiumHandle.setClockOffsetMinutes(store.get().time.offsetMin);
      cesiumHandle.setBrainInsights(latestBrainInsights, activeBrainFocusId);
      cesiumHandle.setWeatherClouds(weatherCloudsCtrl.getState());
      cesiumHandle.setLivingAtlas(livingAtlasCtrl.getSnapshot(), livingAtlasCtrl.isVisible());
      const latestRoads = deps.trafficCtrl.getLatest();
      if (latestRoads && deps.trafficCtrl.isVisible()) {
        cesiumHandle.setLiveTrafficRoads(latestRoads.fc);
      }
      if (mtrLinesFc) {
        cesiumHandle.setMtrTracks(mtrLinesFc);
      } else {
        void fetch("data/mtr_lines.json")
          .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : null))
          .then((fc) => {
            if (fc) {
              mtrLinesFc = fc;
              cesiumHandle?.setMtrTracks(fc);
            }
          })
          .catch(() => {});
      }
      void ensureRoadSnapper();
      // Hydrate live 3D MTR trains, road-snapped buses, and ADS-B aircraft in parallel!
      if (latest3dTrains.length > 0) cesiumHandle.updateTrains(latest3dTrains);
      else void refresh3dTrains();
      if (latest3dBuses.length > 0) cesiumHandle.updateBuses(latest3dBuses);
      else void refresh3dBuses();
      if (aircraftTracks.length === 0) {
        void fetchAircraftTracks().then((tracks) => {
          aircraftTracks = tracks;
          gevHud.setVitals({ aircraft: aircraftTracks.length });
          cesiumHandle?.updateAircraft(aircraftTracks);
        });
      } else {
        gevHud.setVitals({ aircraft: aircraftTracks.length });
        cesiumHandle.updateAircraft(aircraftTracks);
      }

      if (vehicleTick === null) {
        vehicleTick = window.setInterval(() => {
          if (store.get().engine === "cesium" && cesiumHandle) {
            if (aircraftTracks.length > 0) cesiumHandle.updateAircraft(aircraftTracks);
            tick3dTrains();
            tick3dBuses(1.5);
            const cur = gevHud.getLocked();
            if (cur) {
              const refreshed = cesiumHandle.getAssetsByKind(cur.kind).find((x) => x.id === cur.id);
              if (refreshed) gevHud.updateLockedTelemetry(refreshed);
            }
          }
        }, 1500);
      }
      return cesiumHandle;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(
        lang() === "tc"
          ? `3D 實景模式無法載入（已自動切換回 2.5D 地圖）：${msg}`
          : `3D Twin failed to load (reverted to 2.5D map): ${msg}`,
      );
      store.patch({ engine: "maplibre" });
      cesiumWrap.hidden = true;
      history.replaceState(null, "", encodeTwinUrl(store.get()));
      return null;
    } finally {
      cesiumLoading = false;
    }
  };

  const syncEngine = async (engine: "maplibre" | "cesium") => {
    if (engine === "cesium") {
      cesiumWrap.hidden = false;
      const hdl = await ensureCesium();
      if (hdl) hdl.flyToPose(store.get().camera, 0.8);
    } else {
      cesiumWrap.hidden = true;
      const p = store.get().camera;
      map.easeTo({ center: [p.lon, p.lat], zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, duration: 500 });
    }
    syncBodyLayout();
    presets?.sync();
  };

  const syncKiosk = (layout: string) => {
    if (kioskTimer !== null) {
      window.clearInterval(kioskTimer);
      kioskTimer = null;
    }
    if (layout !== "kiosk") return;
    kioskTimer = window.setInterval(() => {
      kioskIdx = (kioskIdx + 1) % VIEWPOINTS.length;
      applyPose(VIEWPOINTS[kioskIdx]!.pose);
    }, 12_000);
  };

  const applyPose = (pose: CameraPose) => {
    gevHud.lockTarget(null);
    store.setCamera(pose);
    if (store.get().engine === "cesium" && cesiumHandle) cesiumHandle.flyToPose(pose, 1.3);
    else map.flyTo({ center: [pose.lon, pose.lat], zoom: pose.zoom, pitch: pose.pitch, bearing: pose.bearing, duration: 1000 });
    history.replaceState(null, "", encodeTwinUrl(store.get()));
  };

  const flyTo = (lat: number, lon: number, zoom = 14.2) => {
    applyPose({ ...store.get().camera, lat, lon, zoom });
  };

  const highlightCamera = (cam: Camera | null) => {
    activeHighlightedCam = cam;
    cesiumHandle?.highlightCamera(cam);
    if (!ensureOverlaySources()) return;
    const src = map.getSource(fovSrc) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (!cam) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const ori = cameraOrientation(cam);
    const ring =
      ori.mode === "directional"
        ? cameraFovPolygon(cam.lat, cam.lon, ori.bearingDeg, ori.fovDeg, ori.rangeM)
        : circleRingPolygon(cam.lat, cam.lon, ori.rangeM);
    src.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
          properties: { color: ori.mode === "directional" ? "#22d3ee" : "#a855f7", name: cam.name },
        },
      ],
    });
  };

  const clearCameraHighlight = (kind?: "td" | "hko") => {
    if (!kind || activeHighlightedCam?.kind === kind) {
      highlightCamera(null);
    }
  };

  const dossier = createDossier(
    dossierEl,
    cameras,
    store,
    (target) => {
      deps.onDossierOpen?.();
      brainDrawer.close();
      paintRing({ lat: target.lat, lon: target.lon, radiusM: 500, color: "#22d3ee" });
    },
    () => paintRing(null),
  );

  const onNearMe = () => {
    const tc = lang() === "tc";
    if (!navigator.geolocation) {
      showNotice(tc ? "此瀏覽器不支援定位功能" : "Geolocation unavailable");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        flyTo(latitude, longitude, 15);
        dossier.open({ name: tc ? "目前位置" : "My Location", lat: latitude, lon: longitude });
      },
      () => showNotice(tc ? "未能取得定位權限，可右鍵點擊地圖查看任何地點的 500 米簡報" : "Location denied — right-click the map for any 500m dossier"),
      { timeout: 6000 },
    );
  };

  const walkthrough = createWalkthrough({
    onAction: (actionId) => {
      if (actionId === "try3d") {
        store.patch({ engine: "cesium" });
        void syncEngine("cesium").then(() => history.replaceState(null, "", encodeTwinUrl(store.get())));
      } else if (actionId === "tryBrain") {
        openCityBrainPanel();
      } else if (actionId === "tryNearMe") {
        onNearMe();
      } else if (actionId === "tryClouds") {
        void weatherCloudsCtrl.setVisible(!weatherCloudsCtrl.isVisible());
      } else if (actionId === "tryHud") {
        gevHud.setVisible(!gevHud.isVisible());
        presets?.sync();
      }
    },
  });

  presets = createPresetsBar({
    root: presetsEl,
    store,
    onViewpoint: (vp) => {
      applyPose(vp.pose);
      if (vp.id === "apac_globe") {
        // Switching to APAC Orbital Globe automatically illuminates Global Living Atlas + Himawari-9 clouds!
        if (!livingAtlasCtrl.isVisible()) void livingAtlasCtrl.setVisible(true);
        if (!weatherCloudsCtrl.isVisible()) void weatherCloudsCtrl.setVisible(true);
      }
    },
    onToggleEngine: async (next) => {
      store.patch({ engine: next });
      await syncEngine(next);
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    onLayout: (layout) => {
      store.patch({ layout });
      syncBodyLayout();
      syncKiosk(layout);
      presets?.sync();
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    onMesh: (mode) => {
      store.patch({ meshMode: mode });
      void cesiumHandle?.setMeshMode(mode).then(() => presets?.sync());
      presets?.sync();
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    getActiveLodTier: () => cesiumHandle?.getActiveLodTier() ?? "f1",
    onOpenGuide: () => walkthrough.open(0),
    onToggleHud: () => gevHud.setVisible(!gevHud.isVisible()),
    isHudOn: () => gevHud.isVisible(),
    onToggleBrain: () => toggleCityBrainPanel(),
    getBrainCount: () => brainDrawer.count(),
    isBrainOpen: () => brainDrawer.isOpen(),
    onToggle3dCams: () => {
      show3dCams = !show3dCams;
      cesiumHandle?.set3dCameras([...cameras.td, ...cameras.hko], show3dCams);
    },
    is3dCamsOn: () => show3dCams,
    onToggleOrbit: () => {
      if (!cesiumHandle) return;
      cesiumHandle.setOrbit(!cesiumHandle.isOrbiting());
    },
    isOrbitOn: () => Boolean(cesiumHandle?.isOrbiting()),
    onToggleClouds: () => {
      const next = !weatherCloudsCtrl.isVisible();
      void weatherCloudsCtrl.setVisible(next).then(() => {
        if (next) {
          const tc = lang() === "tc";
          showNotice(
            tc
              ? "已疊加 NASA Himawari-9 紅外線衛星雲圖 + RainViewer 實時降雨雷達（縮小視角可檢視南海及台灣颱風雲系）"
              : "Overlayed NASA Himawari-9 IR Satellite Clouds + RainViewer Live Radar (zoom out for South China Sea / typhoon view)",
          );
        }
      });
    },
    isCloudsOn: () => weatherCloudsCtrl.isVisible(),
    onToggleGlobal: () => {
      const next = !livingAtlasCtrl.isVisible();
      void livingAtlasCtrl.setVisible(next).then(() => {
        if (next) {
          const c = summarizeLivingAtlas(livingAtlasCtrl.getSnapshot());
          const tc = lang() === "tc";
          showNotice(
            tc
              ? `ArcGIS Living Atlas 全球實時情報已啟動：地震 ${c.quakes}${c.maxMag ? `（最大 M${c.maxMag}）` : ""} · 衛星火點 ${c.fires} · 航空氣象 ${c.metars} · 活躍氣旋 ${c.cyclones}`
              : `ArcGIS Living Atlas Live Feeds active: ${c.quakes} quakes${c.maxMag ? ` (max M${c.maxMag})` : ""} · ${c.fires} VIIRS hotspots · ${c.metars} METARs · ${c.cyclones} cyclones`,
          );
        }
      });
    },
    isGlobalOn: () => livingAtlasCtrl.isVisible(),
    onToggleFlow: () => {
      if (!cesiumHandle) return;
      cesiumHandle.setTrafficFlow(!cesiumHandle.isTrafficFlowOn());
    },
    isFlowOn: () => Boolean(cesiumHandle?.isTrafficFlowOn()),
    onNearMe,
    getCanvas: () => (store.get().engine === "cesium" ? cesiumWrap.querySelector("canvas") : map.getCanvas()),
  });

  const timeline = createTimeline({
    root: timelineEl,
    store,
    onChange: async (cursor) => {
      cesiumHandle?.setClockOffsetMinutes(cursor.offsetMin);
      harbourCtrl.refreshFerries();
      weatherCloudsCtrl.setTimelineOffset(cursor.offsetMin);
      if (cursor.mode === "past" && cursor.historyKey) {
        const snap = await fetchHistorySnapshot(cursor.historyKey);
        if (snap) applyPulseSnapshot(snap);
      } else if (cursor.mode === "live") {
        await refreshLiveCityBrain(false);
      } else if (cursor.mode === "forecast") {
        showNotice(
          lang() === "tc"
            ? `預報時段 +${cursor.offsetMin} 分鐘（3D 日照及渡輪推算已同步；開啟「降雨臨近預報」可檢視天文台格網）`
            : `Nowcast +${cursor.offsetMin} min (3D solar lighting & harbour vessels synced; enable Rain Nowcast for HKO grid)`,
        );
      }
    },
  });

  createPipWall({
    root: pipEl,
    store,
    onExpand: (pin) => {
      const cam = [...cameras.td, ...cameras.hko].find((c) => c.id === pin.id);
      if (cam) deps.onOpenCamera(cam);
    },
  });

  // Keyboard shortcuts: `[` / `]` cycle Tri-Layout, `3` toggles Cesium 3D Twin, `H` HUD, `B` City Brain, `O` 3D Orbit, `?` Walkthrough
  const LAYOUT_ORDER: LayoutMode[] = ["split", "cinema", "kiosk"];
  document.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "?") {
      e.preventDefault();
      if (walkthrough.isOpen()) walkthrough.close();
      else walkthrough.open(0);
    } else if (e.key === "[" || e.key === "]") {
      const idx = LAYOUT_ORDER.indexOf(store.get().layout);
      const next = LAYOUT_ORDER[(idx + (e.key === "]" ? 1 : -1) + LAYOUT_ORDER.length) % LAYOUT_ORDER.length]!;
      store.patch({ layout: next });
      syncBodyLayout();
      syncKiosk(next);
      presets?.sync();
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    } else if (e.key === "3") {
      const next = store.get().engine === "cesium" ? "maplibre" : "cesium";
      store.patch({ engine: next });
      void syncEngine(next).then(() => history.replaceState(null, "", encodeTwinUrl(store.get())));
    } else if (e.key === "h" || e.key === "H") {
      gevHud.setVisible(!gevHud.isVisible());
      presets?.sync();
    } else if (e.key === "b" || e.key === "B") {
      toggleCityBrainPanel();
    } else if ((e.key === "o" || e.key === "O") && cesiumHandle) {
      cesiumHandle.setOrbit(!cesiumHandle.isOrbiting());
      presets?.sync();
    } else if (e.key === "c" || e.key === "C") {
      void weatherCloudsCtrl.setVisible(!weatherCloudsCtrl.isVisible());
    } else if (e.key === "g" || e.key === "G") {
      void livingAtlasCtrl.setVisible(!livingAtlasCtrl.isVisible());
    }
  });

  map.on("contextmenu", (e) => {
    dossier.open({
      name: lang() === "tc" ? "選定位置" : "Selected Point",
      lat: e.lngLat.lat,
      lon: e.lngLat.lng,
    });
  });

  map.on("move", () => {
    if (store.get().engine !== "maplibre") return;
    const c = map.getCenter();
    const z = map.getZoom();
    gevHud.setPose({ lat: c.lat, lon: c.lng, zoom: z, pitch: map.getPitch(), bearing: map.getBearing(), altitudeM: zoomToAltitudeM(z) });
  });

  map.on("moveend", () => {
    if (store.get().engine !== "maplibre") return;
    const c = map.getCenter();
    store.setCamera({ lat: c.lat, lon: c.lng, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
  });

  syncBodyLayout();
  syncKiosk(store.get().layout);
  if (map.isStyleLoaded()) {
    paintCommute();
    paint2dBrainBeacons();
  } else {
    map.once("load", () => {
      paintCommute();
      paint2dBrainBeacons();
    });
  }
  if (store.get().engine === "cesium") void syncEngine("cesium");

  // Hydrate static MTR stations & water suspension snapshots, then run real-time multi-source City Brain
  void Promise.all([
    fetch("data/mtr_stations.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    fetchDataFile("data/water_suspension.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]).then(([mtrJ, waterJ]) => {
    mtrStationRefs = Object.values((mtrJ as { stations?: Record<string, BrainMtrRef> }).stations ?? {});
    waterRefs = (waterJ as { records?: BrainWaterRef[] }).records ?? [];
    recomputeCityBrain();
  });

  void refreshLiveCityBrain(false);
  window.setInterval(() => {
    if (store.get().time.mode === "live") {
      void refreshLiveCityBrain(false);
    }
  }, 120_000);

  void fetchHistoryIndex().then((keys) => timeline.setHistoryKeys(keys));
  void fetchAircraftTracks().then((tracks) => {
    aircraftTracks = tracks;
    gevHud.setVitals({ aircraft: tracks.length });
    cesiumHandle?.updateAircraft(tracks);
  });

  // Periodic background refreshes for 3D multi-modal fleets
  window.setInterval(() => {
    if (store.get().engine !== "cesium") return;
    void fetchAircraftTracks().then((tracks) => {
      if (tracks.length > 0) {
        aircraftTracks = tracks;
        gevHud.setVitals({ aircraft: tracks.length });
      }
    });
  }, 30_000);

  window.setInterval(() => {
    if (store.get().engine !== "cesium") return;
    void refresh3dTrains();
    void refresh3dBuses();
  }, 60_000);

  let prevEngine = store.get().engine;
  let prevScope = store.get().scope;
  store.subscribe((s) => {
    if (s.engine !== prevEngine) {
      prevEngine = s.engine;
      void syncEngine(s.engine);
      syncBodyLayout();
      presets?.sync();
    }
    if (s.scope !== prevScope) {
      prevScope = s.scope;
      paintCommute();
    }
  });

  (window as unknown as Record<string, unknown>)["__hkcmV2"] = {
    store: () => store.get(),
    flyTo,
    openDossier: (name: string, lat: number, lon: number) => dossier.open({ name, lat, lon }),
    openBrain: () => openCityBrainPanel(),
    focusIncident: (id: string) => openCityBrainPanel(id),
    openGuide: (slide = 0) => walkthrough.open(slide),
    isHudOn: () => gevHud.isVisible(),
    refreshBrain: () => refreshLiveCityBrain(false),
    brainInsights: () => latestBrainInsights,
    brainTelemetry: () => latestBrainTelemetry,
    highlightedCam: () => activeHighlightedCam?.id ?? null,
    aircraftCount: () => aircraftTracks.length,
  };

  return { store, dossier, flyTo, highlightCamera, clearCameraHighlight };
}

// v2mount.ts — Orchestrates HK City Monitor 2.0 Digital Twin features cleanly alongside v0.2 panels:
//   - Unified TwinStore (shared camera pose, engine, layout, scope, time cursor, pinned PiPs)
//   - Lazy CesiumJS 3D Twin (LandsD 3dtiles/f2 + 3dsd, HKT sun/sky, HKO weather, 3D aircraft, ferries, lightning, honest camera cones)
//   - Animated Victoria Harbour & Outlying Island [推算] ferry fairways on MapLibre v5
//   - 2D honest camera FOV cone / 360° ring + My Commute (A → B) 0.5 km corridor polyline on MapLibre
//   - Live ADS-B track polling feeding CesiumJS 3D aircraft + Tier-1 dead-reckoning
//   - Tri-Layout switcher (Living Split / Full-Bleed Cinema / TV Kiosk Auto-Tour) + shortcuts `[`, `]`, `3`
//   - 4D Time-Machine Scrubber (-24h R2 replay <-> LIVE <-> +2h forecast)
//   - Pinnable Multi-Cam PiP Wall (up to 4 live cameras)
//   - 500m Neighbourhood Dossier (click map with right-click, "Near Me", or ⌘K LandsD ALS search)
//   - Evidence-First Deterministic Spatial Correlation strip (citing raw inputs + 1-click fly-to)
//   - Consolidated pulse.json hydration (0 cold-load Worker /proxy quota when R2 is bound)

import maplibregl from "maplibre-gl";
import { h, clear } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { fetchDataFile } from "../lib/sources.ts";
import { HK_DISTRICTS } from "../data/hk_districts.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import {
  estimateHarbourFerries,
  fairwaysToGeoJson,
  ferriesToGeoJson,
  ferryWakesToGeoJson,
  parseHarbourTunnelStatus,
  tunnelsToGeoJson,
  type HarbourTunnelStatus,
} from "../data/harbour_fairways.ts";
import { registerGlyphs } from "../map/symbols.ts";
import type { LiveTrafficController } from "../map/trafficRoads.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import { createTwinStore, encodeTwinUrl, zoomToAltitudeM, type CameraPose, type LayoutMode, type TwinStore } from "../core/twinStore.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import { fetchHistoryIndex, fetchHistorySnapshot, fetchPulseSnapshot, parseAtmosphereFromPulse, type PulseSnapshot } from "../lib/pulse.ts";
import { detectCorrelations } from "../lib/correlation.ts";
import { createPresetsBar } from "./presets.ts";
import { createTimeline } from "./timeline.ts";
import { createPipWall } from "./pipwall.ts";
import { createDossier, type DossierHandle } from "./dossier.ts";
import { createGevHud } from "./gevhud.ts";
import type { Camera } from "../map/cameras.ts";
import type { CesiumTwinHandle } from "../twin/cesiumTwin.ts";

export interface V2MountDeps {
  map: maplibregl.Map;
  mapWrap: HTMLElement;
  panelCol: HTMLElement;
  cameras: { td: Camera[]; hko: Camera[] };
  trafficCtrl: LiveTrafficController;
  onDossierOpen?: () => void;
  onOpenCamera(cam: Camera): void;
}

export interface V2Handle {
  store: TwinStore;
  dossier: DossierHandle;
  flyTo(lat: number, lon: number, zoom?: number): void;
  highlightCamera(cam: Camera | null): void;
}

function attachHarbourOverlays(
  map: maplibregl.Map,
  getSimTimeMs: () => number,
): { refreshFerries(): void; updateTunnels(statuses: HarbourTunnelStatus[]): void; dispose(): void } {
  const fwSrc = "v2-ferry-fairways";
  const wakeSrc = "v2-ferries-wakes";
  const fSrc = "v2-ferries-live";
  const tunLineSrc = "v2-harbour-tunnels";
  const tunLblSrc = "v2-harbour-tunnel-labels";
  let timer: number | null = null;
  let pendingTunnels: HarbourTunnelStatus[] = parseHarbourTunnelStatus(null);
  let activePopup: maplibregl.Popup | null = null;

  const refreshFerries = () => {
    const ferries = estimateHarbourFerries(getSimTimeMs());
    const s = map.getSource(fSrc) as maplibregl.GeoJSONSource | undefined;
    const w = map.getSource(wakeSrc) as maplibregl.GeoJSONSource | undefined;
    if (s) s.setData(ferriesToGeoJson(ferries));
    if (w) w.setData(ferryWakesToGeoJson(ferries));
  };

  const updateTunnels = (statuses: HarbourTunnelStatus[]) => {
    pendingTunnels = statuses;
    const ls = map.getSource(tunLineSrc) as maplibregl.GeoJSONSource | undefined;
    const ps = map.getSource(tunLblSrc) as maplibregl.GeoJSONSource | undefined;
    if (!ls || !ps) return;
    const geo = tunnelsToGeoJson(statuses);
    ls.setData(geo.lines);
    ps.setData(geo.labels);
  };

  const init = () => {
    if (map.getSource(fwSrc)) return;
    registerGlyphs(map);

    // 1. Cross-Harbour Tunnel Live Flow Corridors (紅隧 / 東隧 / 西隧)
    const tunGeo = tunnelsToGeoJson(pendingTunnels);
    map.addSource(tunLineSrc, { type: "geojson", data: tunGeo.lines });
    map.addSource(tunLblSrc, { type: "geojson", data: tunGeo.labels });
    map.addLayer({
      id: `${tunLineSrc}-glow`,
      type: "line",
      source: tunLineSrc,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 12],
        "line-opacity": 0.28,
        "line-blur": 3,
      },
    });
    map.addLayer({
      id: `${tunLineSrc}-core`,
      type: "line",
      source: tunLineSrc,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.2, 14, 4.4],
        "line-opacity": 0.92,
      },
    });
    map.addLayer({
      id: `${tunLblSrc}-text`,
      type: "symbol",
      source: tunLblSrc,
      minzoom: 11.2,
      layout: {
        "text-field": ["get", lang() === "tc" ? "label_tc" : "label_en"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": "#f8fafc",
        "text-halo-color": "#040811",
        "text-halo-width": 2,
      },
    });

    // 2. Official Ferry Fairways + Wake Trails + Rotating Top-Down Vessel Icons
    map.addSource(fwSrc, { type: "geojson", data: fairwaysToGeoJson() });
    map.addLayer({
      id: `${fwSrc}-line`,
      type: "line",
      source: fwSrc,
      paint: {
        "line-color": ["get", "color"],
        "line-width": 1.3,
        "line-opacity": 0.42,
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

    const bindClickPopup = (layerId: string) => {
      map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
      map.on("click", layerId, (e) => {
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
    };
    bindClickPopup(`${fSrc}-vessel`);
    bindClickPopup(`${tunLineSrc}-core`);

    onLangChange(() => {
      if (map.getLayer(`${tunLblSrc}-text`)) {
        map.setLayoutProperty(`${tunLblSrc}-text`, "text-field", ["get", lang() === "tc" ? "label_tc" : "label_en"]);
      }
    });

    timer = window.setInterval(refreshFerries, 3000);
  };

  if (map.isStyleLoaded()) init();
  else map.once("load", init);

  return {
    refreshFerries,
    updateTunnels,
    dispose: () => {
      if (timer !== null) window.clearInterval(timer);
      activePopup?.remove();
    },
  };
}

function circleRingPolygon(lat: number, lon: number, radiusM: number, steps = 28): [number, number][] {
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
    const res = await fetchDataFile("data/aircraft.json");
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

export function mountV2(deps: V2MountDeps): V2Handle {
  const { map, mapWrap, panelCol, cameras } = deps;
  const store = createTwinStore();

  const cesiumWrap = h("div", { id: "cesiumWrap", hidden: "" });
  const presetsEl = h("div", { id: "v2Presets" });
  const timelineEl = h("div", { id: "v2Timeline" });
  const pipEl = h("div", { id: "v2PipWall", hidden: "" });
  const dossierEl = h("div", { id: "v2Dossier", hidden: "" });
  const noticeEl = h("div", { class: "v2-notice", hidden: "" });
  mapWrap.append(cesiumWrap, presetsEl, timelineEl, pipEl, dossierEl, noticeEl);

  const showNotice = (msg: string) => {
    noticeEl.textContent = msg;
    noticeEl.hidden = false;
    window.setTimeout(() => (noticeEl.hidden = true), 7000);
  };

  const corrEl = h("div", { id: "v2Correlations" });
  const panelsEl = panelCol.querySelector("#panels");
  if (panelsEl) panelCol.insertBefore(corrEl, panelsEl);
  else panelCol.prepend(corrEl);

  const harbourCtrl = attachHarbourOverlays(map, () => Date.now() + store.get().time.offsetMin * 60_000);
  let latestTunnels: HarbourTunnelStatus[] = parseHarbourTunnelStatus(null);
  let latestMicroclimate: { place: string; value: number }[] = [];
  let lockCycleIdx = 0;

  // God's Eye View Cockpit Telemetry HUD + Asset Target-Lock
  const gevHud = createGevHud({
    mapWrap,
    onLockNextAircraft: () => {
      const inHk = (tr: GpsTrack) => tr.lat >= 22.05 && tr.lat <= 22.62 && tr.lon >= 113.75 && tr.lon <= 114.5;
      const hkAirborne = aircraftTracks.filter((tr) => inHk(tr) && !tr.onGround);
      const hkAny = aircraftTracks.filter(inHk);
      const pool = hkAirborne.length > 0 ? hkAirborne : hkAny.length > 0 ? hkAny : aircraftTracks;
      if (pool.length === 0) {
        showNotice(lang() === "tc" ? "暫無區內實時航機可供鎖定" : "No live aircraft currently in range to lock");
        return;
      }
      const next = pool[lockCycleIdx % pool.length]!;
      lockCycleIdx = (lockCycleIdx + 1) % pool.length;
      engageAircraftLock(next, store.get().engine === "cesium");
    },
    onFollowLocked: async (track, follow) => {
      if (follow && store.get().engine !== "cesium") {
        store.patch({ engine: "cesium" });
        await syncEngine("cesium");
        history.replaceState(null, "", encodeTwinUrl(store.get()));
      }
      cesiumHandle?.lockAircraft(track.id, follow);
    },
    onUnlock: () => {
      gevHud.lockTarget(null, false);
      cesiumHandle?.lockAircraft(null, false);
    },
  });
  gevHud.setPose(store.get().camera);
  gevHud.setVitals({
    cameras: cameras.td.length + cameras.hko.length,
    ferries: estimateHarbourFerries().length,
  });

  deps.trafficCtrl.onUpdate((fc, summary) => {
    gevHud.setVitals({ roadSegments: summary.drawn, roadSlow: summary.slow });
    if (deps.trafficCtrl.isVisible()) {
      cesiumHandle?.setLiveTrafficRoads(fc);
    }
  });

  const engageAircraftLock = (track: GpsTrack, followIn3d = false) => {
    const pos = deadReckonGps(track, Date.now());
    gevHud.lockTarget(track, followIn3d);
    if (store.get().engine === "cesium" && cesiumHandle) {
      cesiumHandle.lockAircraft(track.id, followIn3d);
    } else {
      map.flyTo({ center: [pos.lon, pos.lat], zoom: Math.max(12.6, map.getZoom()), pitch: 54, duration: 900 });
    }
  };

  const applyPulseSnapshot = (snap: PulseSnapshot) => {
    const atmo = parseAtmosphereFromPulse(snap);
    store.patch({ atmosphere: atmo });
    cesiumHandle?.setAtmosphere(atmo);
    const jtXml = typeof snap.feeds["td_journey_time_v2"]?.data === "string" ? (snap.feeds["td_journey_time_v2"]!.data as string) : null;
    latestTunnels = parseHarbourTunnelStatus(jtXml);
    harbourCtrl.updateTunnels(latestTunnels);
    cesiumHandle?.setHarbourTunnels(latestTunnels);
    const spdXml = typeof snap.feeds["td_detector_avg_speed"]?.data === "string" ? (snap.feeds["td_detector_avg_speed"]!.data as string) : null;
    if (spdXml) void deps.trafficCtrl.applySpeedXml(spdXml);
    const rhr = snap.feeds["hko_rhrread"]?.data as { temperature?: { data?: { place?: string; value?: number }[] } } | undefined;
    latestMicroclimate = (rhr?.temperature?.data ?? [])
      .filter((t): t is { place: string; value: number } => Boolean(t.place) && Number.isFinite(Number(t.value)))
      .map((t) => ({ place: t.place, value: Number(t.value) }));
    cesiumHandle?.setMicroclimateTemps(latestMicroclimate);
    renderCorrelations(snap);
    presets.sync();
  };

  // 2D camera FOV cone / 360° ring + My Commute corridor + 500m Dossier Geo-Fence Radar Ring on MapLibre.
  const fovSrc = "v2-camera-fov";
  const commuteSrc = "v2-commute-corridor";
  const ringSrc = "v2-dossier-ring";
  const ensureOverlaySources = () => {
    if (!map.isStyleLoaded()) return false;
    if (!map.getSource(fovSrc)) {
      map.addSource(fovSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: `${fovSrc}-fill`,
        type: "fill",
        source: fovSrc,
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.18 },
      });
      map.addLayer({
        id: `${fovSrc}-line`,
        type: "line",
        source: fovSrc,
        paint: { "line-color": ["get", "color"], "line-width": 1.6, "line-opacity": 0.8 },
      });
    }
    if (!map.getSource(commuteSrc)) {
      map.addSource(commuteSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: `${commuteSrc}-line`,
        type: "line",
        source: commuteSrc,
        paint: { "line-color": "#fbbf24", "line-width": 3, "line-dasharray": [4, 2], "line-opacity": 0.9 },
      });
    }
    if (!map.getSource(ringSrc)) {
      map.addSource(ringSrc, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: `${ringSrc}-fill`,
        type: "fill",
        source: ringSrc,
        filter: ["==", ["get", "kind"], "outer"],
        paint: { "fill-color": "#22d3ee", "fill-opacity": 0.08 },
      });
      map.addLayer({
        id: `${ringSrc}-line`,
        type: "line",
        source: ringSrc,
        paint: {
          "line-color": "#22d3ee",
          "line-width": ["case", ["==", ["get", "kind"], "outer"], 2, 1],
          "line-dasharray": [4, 3],
          "line-opacity": ["case", ["==", ["get", "kind"], "outer"], 0.88, 0.42],
        },
      });
    }
    return true;
  };

  const paintDossierRing = (target: { lat: number; lon: number } | null) => {
    if (!ensureOverlaySources()) return;
    const src = map.getSource(ringSrc) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (!target) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    src.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [circleRingPolygon(target.lat, target.lon, 500, 48)] },
          properties: { kind: "outer" },
        },
        {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [circleRingPolygon(target.lat, target.lon, 250, 36)] },
          properties: { kind: "inner" },
        },
      ],
    });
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

  // Statusbar 18-district selector.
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

  let cesiumHandle: CesiumTwinHandle | null = null;
  let cesiumLoading = false;
  let kioskTimer: number | null = null;
  let kioskIdx = 0;
  let aircraftTracks: GpsTrack[] = [];
  let aircraftTick: number | null = null;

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
        (trackId) => {
          const found = aircraftTracks.find((t) => t.id === trackId);
          if (found) engageAircraftLock(found, false);
        },
      );
      cesiumHandle.setAtmosphere(store.get().atmosphere);
      cesiumHandle.setClockOffsetMinutes(store.get().time.offsetMin);
      cesiumHandle.setHarbourTunnels(latestTunnels);
      cesiumHandle.setMicroclimateTemps(latestMicroclimate);
      const latestRoads = deps.trafficCtrl.getLatest();
      if (latestRoads && deps.trafficCtrl.isVisible()) {
        cesiumHandle.setLiveTrafficRoads(latestRoads.fc);
      }
      if (aircraftTracks.length === 0) aircraftTracks = await fetchAircraftTracks();
      gevHud.setVitals({ aircraft: aircraftTracks.length });
      cesiumHandle.updateAircraft(aircraftTracks);
      if (aircraftTick === null) {
        aircraftTick = window.setInterval(() => {
          if (store.get().engine === "cesium" && cesiumHandle && aircraftTracks.length > 0) {
            cesiumHandle.updateAircraft(aircraftTracks);
          }
        }, 1500);
      }
      return cesiumHandle;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(`3D 實景模式啟動失敗：${msg}`);
      store.patch({ engine: "maplibre" });
      cesiumWrap.hidden = true;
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
    presets.sync();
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
    store.setCamera(pose);
    if (store.get().engine === "cesium" && cesiumHandle) cesiumHandle.flyToPose(pose, 1.3);
    else map.flyTo({ center: [pose.lon, pose.lat], zoom: pose.zoom, pitch: pose.pitch, bearing: pose.bearing, duration: 1000 });
    history.replaceState(null, "", encodeTwinUrl(store.get()));
  };

  const flyTo = (lat: number, lon: number, zoom = 14.2) => {
    applyPose({ ...store.get().camera, lat, lon, zoom });
  };

  const highlightCamera = (cam: Camera | null) => {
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

  const dossier = createDossier(
    dossierEl,
    cameras,
    store,
    (target) => {
      deps.onDossierOpen?.();
      paintDossierRing(target);
    },
    () => paintDossierRing(null),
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

  const presets = createPresetsBar({
    root: presetsEl,
    store,
    onViewpoint: (vp) => applyPose(vp.pose),
    onToggleEngine: async (next) => {
      store.patch({ engine: next });
      await syncEngine(next);
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    onLayout: (layout) => {
      store.patch({ layout });
      syncBodyLayout();
      syncKiosk(layout);
      presets.sync();
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    onMesh: (mode) => {
      store.patch({ meshMode: mode });
      presets.sync();
      void cesiumHandle?.setMeshMode(mode);
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    },
    onToggleHud: () => gevHud.setVisible(!gevHud.isVisible()),
    isHudOn: () => gevHud.isVisible(),
    onNearMe,
    getCanvas: () => (store.get().engine === "cesium" ? cesiumWrap.querySelector("canvas") : map.getCanvas()),
  });

  const timeline = createTimeline({
    root: timelineEl,
    store,
    onChange: async (cursor) => {
      cesiumHandle?.setClockOffsetMinutes(cursor.offsetMin);
      harbourCtrl.refreshFerries();
      if (cursor.mode === "past" && cursor.historyKey) {
        const snap = await fetchHistorySnapshot(cursor.historyKey);
        if (snap) applyPulseSnapshot(snap);
      } else if (cursor.mode === "live") {
        const snap = await fetchPulseSnapshot();
        if (snap) applyPulseSnapshot(snap);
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

  // Keyboard shortcuts: `[` / `]` cycle Tri-Layout, `3` toggles Cesium 3D Twin.
  const LAYOUT_ORDER: LayoutMode[] = ["split", "cinema", "kiosk"];
  document.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "[" || e.key === "]") {
      const idx = LAYOUT_ORDER.indexOf(store.get().layout);
      const next = LAYOUT_ORDER[(idx + (e.key === "]" ? 1 : -1) + LAYOUT_ORDER.length) % LAYOUT_ORDER.length]!;
      store.patch({ layout: next });
      syncBodyLayout();
      syncKiosk(next);
      presets.sync();
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    } else if (e.key === "3") {
      const next = store.get().engine === "cesium" ? "maplibre" : "cesium";
      store.patch({ engine: next });
      void syncEngine(next).then(() => history.replaceState(null, "", encodeTwinUrl(store.get())));
    } else if (e.key === "h" || e.key === "H") {
      gevHud.setVisible(!gevHud.isVisible());
      presets.sync();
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
  if (map.isStyleLoaded()) paintCommute();
  else map.once("load", paintCommute);
  if (store.get().engine === "cesium") void syncEngine("cesium");

  void fetchPulseSnapshot().then((pulse) => {
    if (!pulse) {
      // Fork / offline fallback: load live 4,512 traffic road speeds directly from CORS-open TD XML!
      if (deps.trafficCtrl.isVisible()) void deps.trafficCtrl.refreshDirect();
      return;
    }
    applyPulseSnapshot(pulse);
  });
  void fetchHistoryIndex().then((keys) => timeline.setHistoryKeys(keys));
  void fetchAircraftTracks().then((tracks) => {
    aircraftTracks = tracks;
    gevHud.setVitals({ aircraft: tracks.length });
    cesiumHandle?.updateAircraft(tracks);
  });
  // Refresh aircraft snapshots every 30s when in 3D Twin mode.
  window.setInterval(() => {
    if (store.get().engine !== "cesium") return;
    void fetchAircraftTracks().then((tracks) => {
      if (tracks.length > 0) aircraftTracks = tracks;
    });
  }, 30_000);

  let prevEngine = store.get().engine;
  let prevScope = store.get().scope;
  store.subscribe((s) => {
    if (s.engine !== prevEngine) {
      prevEngine = s.engine;
      void syncEngine(s.engine);
      syncBodyLayout();
      presets.sync();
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
    aircraftCount: () => aircraftTracks.length,
    harbourTunnels: () => latestTunnels,
  };

  return { store, dossier, flyTo, highlightCamera };
}

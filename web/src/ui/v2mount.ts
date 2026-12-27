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

import type maplibregl from "maplibre-gl";
import { h, clear } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { fetchDataFile } from "../lib/sources.ts";
import { HK_DISTRICTS } from "../data/hk_districts.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import { estimateHarbourFerries, fairwaysToGeoJson, ferriesToGeoJson } from "../data/harbour_fairways.ts";
import { cameraFovPolygon, cameraOrientation } from "../core/cameraMeta.ts";
import { createTwinStore, encodeTwinUrl, type CameraPose, type LayoutMode, type TwinStore } from "../core/twinStore.ts";
import type { GpsTrack } from "../core/kinetics.ts";
import { fetchHistoryIndex, fetchHistorySnapshot, fetchPulseSnapshot, parseAtmosphereFromPulse, type PulseSnapshot } from "../lib/pulse.ts";
import { detectCorrelations } from "../lib/correlation.ts";
import { createPresetsBar } from "./presets.ts";
import { createTimeline } from "./timeline.ts";
import { createPipWall } from "./pipwall.ts";
import { createDossier, type DossierHandle } from "./dossier.ts";
import type { Camera } from "../map/cameras.ts";
import type { CesiumTwinHandle } from "../twin/cesiumTwin.ts";

export interface V2MountDeps {
  map: maplibregl.Map;
  mapWrap: HTMLElement;
  panelCol: HTMLElement;
  cameras: { td: Camera[]; hko: Camera[] };
  onOpenCamera(cam: Camera): void;
}

export interface V2Handle {
  store: TwinStore;
  dossier: DossierHandle;
  flyTo(lat: number, lon: number, zoom?: number): void;
  highlightCamera(cam: Camera | null): void;
}

function attachHarbourFerries(map: maplibregl.Map): () => void {
  const fwSrc = "v2-ferry-fairways";
  const fSrc = "v2-ferries-live";
  let timer: number | null = null;

  const init = () => {
    if (map.getSource(fwSrc)) return;
    map.addSource(fwSrc, { type: "geojson", data: fairwaysToGeoJson() });
    map.addLayer({
      id: `${fwSrc}-line`,
      type: "line",
      source: fwSrc,
      paint: {
        "line-color": ["get", "color"],
        "line-width": 1.6,
        "line-opacity": 0.52,
        "line-dasharray": [4, 3],
      },
    });
    map.addSource(fSrc, { type: "geojson", data: ferriesToGeoJson(estimateHarbourFerries()) });
    map.addLayer({
      id: `${fSrc}-dot`,
      type: "circle",
      source: fSrc,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 3.2, 13, 5.0, 16, 6.8],
        "circle-color": "#34d399",
        "circle-stroke-color": "#05070d",
        "circle-stroke-width": 1.4,
      },
    });
    timer = window.setInterval(() => {
      const s = map.getSource(fSrc) as maplibregl.GeoJSONSource | undefined;
      if (s) s.setData(ferriesToGeoJson(estimateHarbourFerries()));
    }, 3000);
  };

  if (map.isStyleLoaded()) init();
  else map.once("load", init);

  return () => {
    if (timer !== null) window.clearInterval(timer);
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

  attachHarbourFerries(map);

  // 2D camera FOV cone / 360° ring + My Commute (0.5 km corridor) overlays on MapLibre.
  const fovSrc = "v2-camera-fov";
  const commuteSrc = "v2-commute-corridor";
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
    return true;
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
        (pose) => store.setCamera(pose),
        showNotice,
      );
      cesiumHandle.setAtmosphere(store.get().atmosphere);
      if (aircraftTracks.length === 0) aircraftTracks = await fetchAircraftTracks();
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

  const dossier = createDossier(dossierEl, cameras, store);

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
    onToggleEngine: (next) => {
      store.patch({ engine: next });
      void syncEngine(next);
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
    onNearMe,
    getCanvas: () => (store.get().engine === "cesium" ? cesiumWrap.querySelector("canvas") : map.getCanvas()),
  });

  const timeline = createTimeline({
    root: timelineEl,
    store,
    onChange: async (cursor) => {
      if (cursor.mode === "past" && cursor.historyKey) {
        const snap = await fetchHistorySnapshot(cursor.historyKey);
        if (snap) {
          const atmo = parseAtmosphereFromPulse(snap);
          store.patch({ atmosphere: atmo });
          cesiumHandle?.setAtmosphere(atmo);
          renderCorrelations(snap);
          presets.sync();
        }
      } else if (cursor.mode === "live") {
        const snap = await fetchPulseSnapshot();
        if (snap) {
          const atmo = parseAtmosphereFromPulse(snap);
          store.patch({ atmosphere: atmo });
          cesiumHandle?.setAtmosphere(atmo);
          renderCorrelations(snap);
          presets.sync();
        }
      } else if (cursor.mode === "forecast") {
        showNotice(
          lang() === "tc"
            ? `預報時段 +${cursor.offsetMin} 分鐘（請開啟「降雨臨近預報」圖層以檢視天文台格網）`
            : `Nowcast horizon +${cursor.offsetMin} min (enable Rain Nowcast layer for HKO grid)`,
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
      void syncEngine(next);
      history.replaceState(null, "", encodeTwinUrl(store.get()));
    }
  });

  map.on("contextmenu", (e) => {
    dossier.open({
      name: lang() === "tc" ? "選定位置" : "Selected Point",
      lat: e.lngLat.lat,
      lon: e.lngLat.lng,
    });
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
    if (!pulse) return;
    const atmo = parseAtmosphereFromPulse(pulse);
    store.patch({ atmosphere: atmo });
    cesiumHandle?.setAtmosphere(atmo);
    renderCorrelations(pulse);
    presets.sync();
  });
  void fetchHistoryIndex().then((keys) => timeline.setHistoryKeys(keys));
  void fetchAircraftTracks().then((tracks) => {
    aircraftTracks = tracks;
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
  };

  return { store, dossier, flyTo, highlightCamera };
}

// v2mount.ts — Orchestrates HK City Monitor 2.0 Digital Twin features cleanly alongside v0.2 panels:
//   - Unified TwinStore (shared camera pose, engine, layout, scope, time cursor, pinned PiPs)
//   - Lazy CesiumJS 3D Twin (LandsD 3dtiles/f2 + 3dsd, HKT sun/sky, HKO weather, 3D aircraft, honest camera cones)
//   - Animated Victoria Harbour & Outlying Island [推算] ferry fairways on MapLibre v5
//   - Tri-Layout switcher (Living Split / Full-Bleed Cinema / TV Kiosk Auto-Tour)
//   - 4D Time-Machine Scrubber (-24h R2 replay <-> LIVE <-> +2h forecast)
//   - Pinnable Multi-Cam PiP Wall (up to 4 live cameras)
//   - 500m Neighbourhood Dossier (click map with Alt/right-click or via ⌘K LandsD search)
//   - Evidence-First Deterministic Spatial Correlation strip (citing raw inputs + 1-click fly-to)
//   - Consolidated pulse.json hydration (0 cold-load Worker /proxy quota when R2 is bound)

import type maplibregl from "maplibre-gl";
import { h, clear } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { HK_DISTRICTS } from "../data/hk_districts.ts";
import { VIEWPOINTS } from "../data/viewpoints.ts";
import { estimateHarbourFerries, fairwaysToGeoJson, ferriesToGeoJson } from "../data/harbour_fairways.ts";
import { createTwinStore, encodeTwinUrl, type CameraPose, type TwinStore } from "../core/twinStore.ts";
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
  getAircraftTracks?(): GpsTrack[];
}

export interface V2Handle {
  store: TwinStore;
  dossier: DossierHandle;
  flyTo(lat: number, lon: number, zoom?: number): void;
  highlightCamera(cam: Camera | null): void;
}

/** Draw Victoria Harbour & Outlying Island fairways + smoothly gliding [推算] ferry markers on MapLibre. */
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

export function mountV2(deps: V2MountDeps): V2Handle {
  const { map, mapWrap, panelCol, cameras } = deps;
  const store = createTwinStore();

  // Mount v2 DOM layers over #mapWrap (zero changes required to index.html!).
  const cesiumWrap = h("div", { id: "cesiumWrap", hidden: "" });
  const presetsEl = h("div", { id: "v2Presets" });
  const timelineEl = h("div", { id: "v2Timeline" });
  const pipEl = h("div", { id: "v2PipWall", hidden: "" });
  const dossierEl = h("div", { id: "v2Dossier", hidden: "" });
  mapWrap.append(cesiumWrap, presetsEl, timelineEl, pipEl, dossierEl);

  // Evidence-First Correlation strip inside #panelCol right above #panels.
  const corrEl = h("div", { id: "v2Correlations" });
  const panelsEl = panelCol.querySelector("#panels");
  if (panelsEl) panelCol.insertBefore(corrEl, panelsEl);
  else panelCol.prepend(corrEl);

  // Attach Victoria Harbour animated [推算] ferry fairways on MapLibre immediately.
  attachHarbourFerries(map);

  // Add subtle 18-district selector to statusbar meta row.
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
            h(
              "button",
              { class: "v2-pill", type: "button", onclick: () => flyTo(c.lat, c.lon, 13.2) },
              tc ? "飛往位置" : "Fly to",
            ),
          ),
          h("p", { class: "corr-summary" }, tc ? c.summary.tc : c.summary.en),
          h(
            "div",
            { class: "corr-ev" },
            ...c.evidence.map((e) =>
              h("span", { title: e.url ?? "" }, `${tc ? e.label.tc : e.label.en}: ${e.value}`),
            ),
          ),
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
      cesiumHandle = await mountCesiumTwin(cesiumWrap, store.get().camera, store.get().meshMode, (pose) => {
        store.setCamera(pose);
      });
      cesiumHandle.setAtmosphere(store.get().atmosphere);
      if (deps.getAircraftTracks) cesiumHandle.updateAircraft(deps.getAircraftTracks());
      return cesiumHandle;
    } catch (err) {
      console.warn("[hkcm] Cesium 3D Twin failed to mount:", err);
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
      const vp = VIEWPOINTS[kioskIdx]!;
      applyPose(vp.pose);
    }, 12_000);
  };

  const applyPose = (pose: CameraPose) => {
    store.setCamera(pose);
    if (store.get().engine === "cesium" && cesiumHandle) {
      cesiumHandle.flyToPose(pose, 1.3);
    } else {
      map.flyTo({ center: [pose.lon, pose.lat], zoom: pose.zoom, pitch: pose.pitch, bearing: pose.bearing, duration: 1000 });
    }
  };

  const flyTo = (lat: number, lon: number, zoom = 14.2) => {
    applyPose({ ...store.get().camera, lat, lon, zoom });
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
    getCanvas: () => {
      if (store.get().engine === "cesium") {
        return cesiumWrap.querySelector("canvas");
      }
      return map.getCanvas();
    },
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
        }
      } else if (cursor.mode === "live") {
        const snap = await fetchPulseSnapshot();
        if (snap) {
          const atmo = parseAtmosphereFromPulse(snap);
          store.patch({ atmosphere: atmo });
          cesiumHandle?.setAtmosphere(atmo);
          renderCorrelations(snap);
        }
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

  const dossier = createDossier(dossierEl, cameras, store);

  // Right-click or Alt+click anywhere on MapLibre opens the 500m Neighbourhood Dossier.
  map.on("contextmenu", (e) => {
    dossier.open({
      name: lang() === "tc" ? "選定位置" : "Selected Point",
      lat: e.lngLat.lat,
      lon: e.lngLat.lng,
    });
  });

  // Keep TwinStore camera synced with MapLibre movement.
  map.on("moveend", () => {
    if (store.get().engine !== "maplibre") return;
    const c = map.getCenter();
    store.setCamera({
      lat: c.lat,
      lon: c.lng,
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing(),
    });
  });

  // Initial state apply + pulse.json hydration (0 cold-load Worker /proxy quota).
  syncBodyLayout();
  syncKiosk(store.get().layout);
  if (store.get().engine === "cesium") void syncEngine("cesium");

  void fetchPulseSnapshot().then((pulse) => {
    if (!pulse) return;
    const atmo = parseAtmosphereFromPulse(pulse);
    store.patch({ atmosphere: atmo });
    cesiumHandle?.setAtmosphere(atmo);
    renderCorrelations(pulse);
  });
  void fetchHistoryIndex().then((keys) => timeline.setHistoryKeys(keys));

  // React to store changes requesting 3D Twin (e.g. from 500m Dossier "Open in 3D Twin").
  let prevEngine = store.get().engine;
  store.subscribe((s) => {
    if (s.engine !== prevEngine) {
      prevEngine = s.engine;
      void syncEngine(s.engine);
      syncBodyLayout();
      presets.sync();
    }
  });

  (window as unknown as Record<string, unknown>)["__hkcmV2"] = {
    store: () => store.get(),
    flyTo,
    openDossier: (name: string, lat: number, lon: number) => dossier.open({ name, lat, lon }),
  };

  return {
    store,
    dossier,
    flyTo,
    highlightCamera: (cam) => cesiumHandle?.highlightCamera(cam),
  };
}

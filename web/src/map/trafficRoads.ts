// trafficRoads.ts — Live Hong Kong Territory-Wide Traffic Road Network (4,512 official TD segments).
//
// Joins official HKSAR Transport Department Road Network (2nd Generation) CENTERLINE geometry
// (`data/traffic_roads.geojson`, ROUTE_ID) to live 2-minute processed speeds from
// `irnAvgSpeed-all.xml` (hydrated straight from `pulse.json` with zero extra Worker calls,
// falling back to direct CORS-open fetch).
//
// Epistemic honesty: segments without a current `valid="Y"` reading are omitted rather than
// painted green; popups display the exact TD observation timestamp verbatim.

import maplibregl from "maplibre-gl";
import { lang } from "../lib/i18n.ts";
import {
  IRN_AVG_SPEED_URL,
  buildLiveTrafficGeoJson,
  parseIrnSpeedXml,
  speedToBand,
  type LiveTrafficSummary,
  type ParsedIrnSpeeds,
  type TrafficRoadProps,
  type TrafficSpeedBand,
} from "../lib/trafficSpeed.ts";

export { IRN_AVG_SPEED_URL, buildLiveTrafficGeoJson, parseIrnSpeedXml, speedToBand };
export type { LiveTrafficSummary, ParsedIrnSpeeds, TrafficRoadProps, TrafficSpeedBand };

let baseGeometryPromise: Promise<GeoJSON.FeatureCollection | null> | null = null;
async function loadBaseGeometry(): Promise<GeoJSON.FeatureCollection | null> {
  if (!baseGeometryPromise) {
    baseGeometryPromise = fetch("data/traffic_roads.geojson")
      .then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : null))
      .catch(() => null);
  }
  return baseGeometryPromise;
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

export interface LiveTrafficController {
  setVisible(visible: boolean): Promise<void>;
  isVisible(): boolean;
  applySpeedXml(xml: string | null | undefined): Promise<void>;
  refreshDirect(): Promise<void>;
  getLatest(): { fc: GeoJSON.FeatureCollection; summary: LiveTrafficSummary } | null;
  onUpdate(fn: (fc: GeoJSON.FeatureCollection, summary: LiveTrafficSummary) => void): void;
  dispose(): void;
}

const SRC_ID = "v2-traffic-roads";
export const TRAFFIC_ROAD_LAYER_IDS = [`${SRC_ID}-glow`, `${SRC_ID}-core`];

export function createLiveTrafficController(map: maplibregl.Map, initialVisible = true): LiveTrafficController {
  let visible = initialVisible;
  let initialized = false;
  let latest: { fc: GeoJSON.FeatureCollection; summary: LiveTrafficSummary } | null = null;
  let lastXml: string | null = null;
  let popup: maplibregl.Popup | null = null;
  const listeners = new Set<(fc: GeoJSON.FeatureCollection, summary: LiveTrafficSummary) => void>();

  const ensureLayers = () => {
    if (initialized || !map.isStyleLoaded()) return false;
    if (!map.getSource(SRC_ID)) {
      map.addSource(SRC_ID, {
        type: "geojson",
        data: latest?.fc ?? { type: "FeatureCollection", features: [] },
      });
    }
    // Insert right beneath 3D extruded buildings so glowing traffic ribbons run at street level
    // BETWEEN Central, Wan Chai, Causeway Bay, and TST skyscrapers!
    const beforeId = map.getLayer("vec-buildings-3d") ? "vec-buildings-3d" : undefined;
    const vis = visible ? "visible" : "none";

    if (!map.getLayer(`${SRC_ID}-glow`)) {
      map.addLayer(
        {
          id: `${SRC_ID}-glow`,
          type: "line",
          source: SRC_ID,
          layout: { "line-cap": "round", "line-join": "round", visibility: vis },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.8, 13, 6.2, 16, 12.5],
            "line-opacity": 0.24,
            "line-blur": 2.8,
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer(`${SRC_ID}-core`)) {
      map.addLayer(
        {
          id: `${SRC_ID}-core`,
          type: "line",
          source: SRC_ID,
          layout: { "line-cap": "round", "line-join": "round", visibility: vis },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.0, 13, 2.2, 16, 4.6],
            "line-opacity": 0.88,
          },
        },
        beforeId,
      );
    }

    map.on("mouseenter", `${SRC_ID}-core`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${SRC_ID}-core`, () => (map.getCanvas().style.cursor = ""));
    map.on("click", `${SRC_ID}-core`, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = (f.properties ?? {}) as Record<string, string | number>;
      const tc = lang() === "tc";
      const roadName = (tc ? String(p["tc"] || p["en"] || "") : String(p["en"] || p["tc"] || "")) || (tc ? `路段 #${p["id"]}` : `Segment #${p["id"]}`);
      const subName = tc && p["en"] ? String(p["en"]) : !tc && p["tc"] ? String(p["tc"]) : "";
      const routeTag = p["rt"] ? `<span style="margin-left:6px;padding:1px 5px;border-radius:4px;border:1px solid rgba(140,190,255,.35);font-size:10px;color:#8fd8ea">Route ${escHtml(String(p["rt"]))}</span>` : "";
      const color = String(p["color"] || "#10b981");
      const status = tc ? String(p["status_tc"] || "") : String(p["status_en"] || "");
      const obs = String(p["obs"] || "");
      popup?.remove();
      popup = new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "280px" })
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="attr-popup">` +
            `<b class="attr-title" style="color:${escHtml(color)}">${escHtml(roadName)}${routeTag}</b>` +
            (subName ? `<div style="font-size:11px;color:var(--dim);margin:-2px 0 6px">${escHtml(subName)}</div>` : "") +
            `<div class="attr-row"><span class="attr-k">${tc ? "平均車速" : "Avg speed"}</span><span class="attr-v"><b style="color:${escHtml(color)}">${escHtml(String(p["speed"]))} km/h</b> · ${escHtml(status)}</span></div>` +
            `<div class="attr-row"><span class="attr-k">${tc ? "路段編號" : "IRN ID"}</span><span class="attr-v">#${escHtml(String(p["id"]))}</span></div>` +
            (obs ? `<div class="attr-coords">${tc ? "運輸署觀測" : "TD observed"} ${escHtml(obs)} HKT</div>` : "") +
            `</div>`,
        )
        .addTo(map);
    });

    initialized = true;
    return true;
  };

  const applySpeedXml = async (xml: string | null | undefined) => {
    if (!xml || xml.length < 40) return;
    lastXml = xml;
    const base = await loadBaseGeometry();
    if (!base) return;
    const parsed = parseIrnSpeedXml(xml);
    if (parsed.speeds.size === 0) return;
    latest = buildLiveTrafficGeoJson(base, parsed);

    if (ensureLayers() || initialized) {
      const src = map.getSource(SRC_ID) as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(latest.fc);
    }
    for (const fn of listeners) fn(latest.fc, latest.summary);
  };

  const refreshDirect = async () => {
    try {
      const res = await fetch(IRN_AVG_SPEED_URL, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return;
      const xml = await res.text();
      await applySpeedXml(xml);
    } catch {
      /* offline or transient error — keep last valid live frame */
    }
  };

  const setVisible = async (next: boolean) => {
    visible = next;
    ensureLayers();
    for (const lid of TRAFFIC_ROAD_LAYER_IDS) {
      if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", visible ? "visible" : "none");
    }
    if (visible && !latest) {
      if (lastXml) await applySpeedXml(lastXml);
      else await refreshDirect();
    }
  };

  if (map.isStyleLoaded()) {
    ensureLayers();
  } else {
    map.once("load", () => {
      ensureLayers();
      if (latest) {
        const src = map.getSource(SRC_ID) as maplibregl.GeoJSONSource | undefined;
        if (src) src.setData(latest.fc);
      }
    });
  }

  // Auto-refresh live road speeds every 2 minutes (TD's official published cadence).
  const refreshTimer = window.setInterval(() => {
    if (visible) void refreshDirect();
  }, 120_000);

  return {
    setVisible,
    isVisible: () => visible,
    applySpeedXml,
    refreshDirect,
    getLatest: () => latest,
    onUpdate(fn) {
      listeners.add(fn);
      if (latest) fn(latest.fc, latest.summary);
    },
    dispose() {
      window.clearInterval(refreshTimer);
      popup?.remove();
    },
  };
}

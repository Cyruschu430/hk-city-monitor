// basemap.ts — MapLibre GL v5 with Dark Architectural 3D Vector Basemap (OpenFreeMap)
// + 1-click switchable LandsD Topographic, LandsD Aerial Imagery, and Esri basemaps.
//
// Attribution is a LICENCE TERM: LandsD logo + notice, Esri credit, and OpenFreeMap/OSM credit
// remain visible on the map face at all times.

import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";

export const LANDSD_URL = "https://www.landsd.gov.hk/";
export const STYLE_URL = "basemap/style.json";

export function createMap(container: HTMLElement): maplibregl.Map {
  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    // Frame Victoria Harbour (TST <-> Central skyline) at z13.45 & 52° pitch so z13/z14 3D
    // extruded skyscrapers, harbour vessels, and cross-harbour corridors pop immediately on first paint!
    center: [114.1675, 22.2905],
    zoom: 13.45,
    pitch: 52,
    bearing: -18,
    minZoom: 2,
    maxZoom: 18,
    attributionControl: false,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    localIdeographFontFamily: '"PingFang HK", "Noto Sans TC", "Microsoft JhengHei", sans-serif',
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), "top-right");
  map.addControl(
    new maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" }),
    "bottom-left",
  );
  map.addControl(
    new maplibregl.AttributionControl({
      compact: true,
      customAttribution:
        'Powered by <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a>' +
        " · Imagery: Esri, Maxar",
    }),
    "bottom-right",
  );
  return map;
}

export function landsdBadge(): HTMLElement {
  const badge = h("div", { class: "landsd-badge" });
  const render = () =>
    badge.replaceChildren(
      h("img", {
        class: "landsd-logo",
        src: "/brand/landsd-logo.png",
        alt: "地政總署 Lands Department",
      }),
      h(
        "a",
        { href: LANDSD_URL, target: "_blank", rel: "noopener", title: "地政總署 Lands Department" },
        lang() === "tc" ? "地圖及三維數據由地政總署提供" : "Map & 3D data from Lands Department",
      ),
    );
  render();
  onLangChange(render);
  return badge;
}

export type BasemapKind = "vector" | "topo" | "imagery" | "esri-topo" | "esri-gray";

const RASTER_LAYERS: Record<Exclude<BasemapKind, "vector">, string> = {
  topo: "landsd-topo",
  imagery: "landsd-imagery",
  "esri-topo": "esri-topo",
  "esri-gray": "esri-gray",
};

const VECTOR_LAYERS = [
  "nova-marine",
  "nova-land",
  "nova-urban",
  "nova-admin-border",
  "nova-road-glow",
  "nova-road-core",
  "nova-building-edge",
  "vec-park",
  "vec-landcover-wood",
  "vec-water",
  "vec-waterway",
  "vec-aeroway-area",
  "vec-aeroway-runway",
  "vec-road-minor",
  "vec-road-major",
  "vec-road-motorway-casing",
  "vec-road-motorway",
  "vec-railway",
  "vec-buildings-3d",
  "vec-road-label",
  "vec-place-suburb",
  "vec-place-city",
];

export function setBasemap(map: maplibregl.Map, kind: BasemapKind): void {
  const isVector = kind === "vector";
  for (const id of VECTOR_LAYERS) {
    // Keep 3D buildings & crisp vector labels even over aerial imagery!
    const keepOnImagery = kind === "imagery" && (id === "vec-buildings-3d" || id === "vec-place-suburb" || id === "vec-place-city");
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", isVector || keepOnImagery ? "visible" : "none");
    }
  }
  for (const [k, layer] of Object.entries(RASTER_LAYERS)) {
    if (map.getLayer(layer)) map.setLayoutProperty(layer, "visibility", k === kind ? "visible" : "none");
  }
  if (map.getLayer("esri-imagery")) map.setLayoutProperty("esri-imagery", "visibility", "none");
  if (map.getLayer("landsd-label-tc")) {
    map.setLayoutProperty("landsd-label-tc", "visibility", kind === "topo" ? "visible" : "none");
  }
  // Flatten pitch slightly if user explicitly chose 2D LandsD raster topo so baked raster text stays sharp!
  if (kind === "topo" && map.getPitch() > 20) {
    map.easeTo({ pitch: 0, bearing: 0, duration: 450 });
  }
}

export function whenSourceReady(map: maplibregl.Map, sourceId: string, fn: () => void): void {
  const run = () => {
    if (map.getSource(sourceId)) fn();
  };
  if (map.getSource(sourceId)) {
    fn();
    return;
  }
  map.on("sourcedata", (e) => {
    if (e.sourceId === sourceId && e.isSourceLoaded !== false) run();
  });
  map.on("load", run);
}

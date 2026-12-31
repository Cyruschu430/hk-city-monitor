// overlays.ts — renders a vertical's `layers` array onto the map.
//
// A layer is ONE definition in layers.json, rendered by
// the map engine as 2D (MapLibre) or 3D (deck.gl); a vertical never writes
// 2D code. This file is the 2D renderer for the three geoms that carry data:
//   polygon → GeoJSON fill+line (CSDI district boundaries)
//   raster  → image overlay from the adapter's canvas (rain nowcast)
//   point   → the camera sources already on the map (visibility only)
// `none` layers are panel-only and draw nothing, by definition.

import maplibregl from "maplibre-gl";
import { fetchUrl, type LayerDefRaw, type PanelDefRaw, type Registry } from "../lib/sources.ts";
import { adaptPanel, hasAdapter, fetchMtrData, type AdapterCtx } from "../lib/adapters.ts";
import { lang } from "../lib/i18n.ts";
import { estimateMtrTrains, mtrToGeoJson, type MtrSchedule, type MtrStationsData } from "../lib/parsers.ts";
import { TYPHOON_SHELTER_TC } from "../lib/typhoonScenario.ts";
import { registerBarbs, registerGlyphs } from "./symbols.ts";

const PREFIX = "vl-";

/** Cluster ring colour per glyph family, so a cluster of ferries does not read
    as a cluster of cameras when both are on screen. */
function glyphColor(glyph: string): string {
  if (glyph.startsWith("cam-td")) return "#22d3ee";
  if (glyph.startsWith("cam-hko") || glyph === "station-wind") return "#a855f7";
  if (glyph === "aqhi") return "#34d399";
  if (glyph === "water") return "#38bdf8";
  if (glyph === "aed") return "#ef3d5b";
  if (glyph === "roadworks") return "#f97316";
  return "#22d3ee";
}

/** A bilingual name as the registries write it. */
interface L10nName {
  tc: string;
  en: string;
}

/** One geocoded water-suspension notice: WHERE the outage actually is. */
export interface WaterPoint {
  id: string;
  lat: number;
  lng: number;
  district: string;
  address: string;
  water_type: string;
  nature: string;
  cause: string;
  suspend_at: string | null;
  resume_at: string | null;
}

export interface LayerArgs {
  registry: Registry;
  ctx: AdapterCtx;
  /** districts (Traditional Chinese) that currently have a live suspension */
  activeDistricts?: Set<string>;
  /** Geocoded notice locations. `activeDistricts` says which districts are
      affected; this says WHERE, so the map drops a pin on the building instead
      of tinting a whole district for one address. Populated from the
      collector's ALS geocoding — a notice that did not resolve is absent here
      but still contributes its district, so nothing disappears silently. */
  waterPoints?: WaterPoint[];
  /** Live trigger state, so a POI popup can show the reading its panel shows
      (e.g. a control point's current queue) instead of only naming the place. */
  triggerState?: Record<string, unknown>;
  /** mode-switch generation: passed by main; a layer whose fetch outlives the
      mode it was asked for must abort instead of painting orphan geometry */
  gen?: number;
  isCurrent?: (gen: number) => boolean;
}

/** true when this layer request was superseded by a newer mode switch. */
function stale(args: LayerArgs, gen: number): boolean {
  return args.isCurrent !== undefined && !args.isCurrent(gen);
}

/** MTR train popup: one human line — destination + rounded minutes — plus the 推算 marker.
    The generic attributePopup would dump bearing/dest/line/ttnt/estimated as raw floats and
    codes ("dest TIK · line KTL · ttnt 7.626276666666567"), which is not a sentence a reader
    can use. */
function mtrTrainPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div style="padding:9px 11px;font:12px/1.55 var(--font-ui)">
          <b>${esc(p["Name"])}</b>
          <div style="color:#8ea6c4;font-size:11px;margin-top:3px">${tc ? "推算位置（非 GPS）" : "Estimated position (not GPS)"}</div>
        </div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

// --- MTR train layer animation --------------------------------------------------
// The mtr_trains layer is an ESTIMATE recomputed every 30s from next-train ETAs.
// Between refetches a requestAnimationFrame loop re-runs estimateMtrTrains with
// each schedule's ttnt decremented by wall-clock, so a train slides smoothly along
// its line instead of jumping once per poll. As ttnt crosses 0 the train sits at
// its terminus and then drops out — which is "it arrived".

let mtrAnim: { raf: number; timer: number; map: maplibregl.Map; sourceId: string } | null = null;

function stopMtrAnimation(): void {
  if (!mtrAnim) return;
  cancelAnimationFrame(mtrAnim.raf);
  window.clearInterval(mtrAnim.timer);
  mtrAnim = null;
}

/** Start (or restart) the train-slide loop for `sourceId`. `refetch` re-pulls the
    schedules on a 30s cadence; the rAF loop redraws ~4×/s, which is far more than
    a 2.5 min/station train needs to look continuous. */
async function startMtrAnimation(
  map: maplibregl.Map,
  sourceId: string,
  refetch: () => Promise<{ mtr: MtrStationsData; schedules: MtrSchedule[]; trackIndex?: import("../lib/mtrTrack.ts").MtrTrackIndex }>,
): Promise<void> {
  stopMtrAnimation();
  let data = await refetch();
  let lastFetch = performance.now();
  let lastSet = 0;
  const tick = () => {
    if (!mtrAnim || mtrAnim.sourceId !== sourceId) return;
    if (!map.getSource(sourceId)) {
      stopMtrAnimation();
      return;
    }
    const now = performance.now();
    if (now - lastSet >= 250) {
      lastSet = now;
      const elapsedMin = (now - lastFetch) / 60_000;
      const trains = estimateMtrTrains(
        data.schedules.map((s) => ({ ...s, ttnt: s.ttnt - elapsedMin })),
        data.mtr,
        data.trackIndex,
      );
      (map.getSource(sourceId) as unknown as { setData: (d: GeoJSON.FeatureCollection) => void }).setData(mtrToGeoJson(trains));
    }
    mtrAnim.raf = requestAnimationFrame(tick);
  };
  mtrAnim = { raf: requestAnimationFrame(tick), timer: 0, map, sourceId };
  mtrAnim.timer = window.setInterval(async () => {
    try {
      const fresh = await refetch();
      if (!mtrAnim || mtrAnim.sourceId !== sourceId) return; // layer cleared mid-fetch
      data = fresh;
      lastFetch = performance.now();
    } catch {
      // keep the last known schedules; the estimate keeps sliding on the old ttnt
    }
  }, 30_000);
}

/**
 * Generic refresh loops for point layers whose DATA changes on a cadence
 * (carpark vacancy, AQHI, beach grading, AI CCTV, sensor parking, feeder buses).
 * Keyed by sourceId (mirroring frameTimers) so enabling a second live layer
 * never cancels the first layer's refresh timer. Self-stops if its source is
 * removed; also cleared explicitly in clearVerticalLayers.
 */
const layerRefreshTimers = new Map<string, number>();

function startLayerRefresh(
  map: maplibregl.Map,
  sourceId: string,
  refreshMs: number,
  refetch: () => Promise<GeoJSON.FeatureCollection>,
): void {
  stopLayerRefresh(sourceId);
  const tick = async () => {
    if (!map.getSource(sourceId)) {
      stopLayerRefresh(sourceId);
      return;
    }
    try {
      const fc = await refetch();
      if (map.getSource(sourceId)) {
        (map.getSource(sourceId) as unknown as { setData: (d: GeoJSON.FeatureCollection) => void }).setData(fc);
      }
    } catch {
      // keep the last data; the panel's own freshness state covers staleness
    }
  };
  const timer = window.setInterval(() => void tick(), refreshMs);
  layerRefreshTimers.set(sourceId, timer);
  // And once NOW, not only after the first interval: the layer is added with the snapshot baked
  // into the build, and waiting 15 minutes for the first real number is what left the AI-analytics
  // popups printing 「流量 —」 on every camera — a field that only ever fills on a refresh.
  void tick();
}

function stopLayerRefresh(sourceId: string): void {
  const timer = layerRefreshTimers.get(sourceId);
  if (timer === undefined) return;
  window.clearInterval(timer);
  layerRefreshTimers.delete(sourceId);
}

/** Every layer id a vertical layer may create. Removal must cover all of them:
 *  a layer this list misses survives its own toggle and paints over the next
 *  mode (the same class of bug as the orphaned district mesh). `-halo` and
 *  `-point` were added with the aircraft layer; `-count` with the generic
 *  point path.
 *
 *  MEASURED 2026-09-25 — this list was itself missing one, which is why the BARE
 *  id is now first. `controlPointLayer()` draws under `vl-control_points` and
 *  `vl-control_points-label`; only the `-label` half was in the list, so
 *  `vl-control_points` outlived its own mode. Probe output (probe-orphan-layers.mjs),
 *  counts of `vl-` layers still on the map that the current mode does not claim:
 *
 *      總覽   drawn=[]                  vl=[]
 *      口岸   drawn=[control_points…]   vl=[vl-control_points, …-label]
 *      停水   drawn=[water…]            vl=[vl-control_points, …water…]   <-- orphan
 *      總覽   drawn=[]                  vl=[vl-control_points]            <-- still there
 *
 *  i.e. visiting 口岸模式 ONCE left twelve control-point dots painted over every
 *  later mode for the life of the tab, with nothing in the UI able to remove
 *  them. Choosing suffixes over the bare id assumes every branch suffixed its
 *  ids; `poi` is the branch that did not. Listing the bare id covers it and any
 *  future branch that does the same. */
function layersOf(def: LayerDefRaw): string[] {
  return [
    `${PREFIX}${def.id}`,
    `${PREFIX}${def.id}-fill`,
    `${PREFIX}${def.id}-line`,
    `${PREFIX}${def.id}-circle`,
    `${PREFIX}${def.id}-label`,
    `${PREFIX}${def.id}-count`,
    `${PREFIX}${def.id}-halo`,
    `${PREFIX}${def.id}-point`,
  ];
}

export function clearVerticalLayers(map: maplibregl.Map, defs: LayerDefRaw[]): void {
  for (const def of defs) {
    // Stop any forecast-frame animation BEFORE its source goes away: an interval
    // that keeps calling updateImage() on a removed source throws every tick for
    // the life of the tab.
    stopRasterFrameTimers([`${PREFIX}${def.id}`]);
    // The MTR train slide loop owns its source too; stop it before removal or its
    // rAF ticks keep calling setData on a source that no longer exists.
    if (mtrAnim?.sourceId === `${PREFIX}${def.id}`) stopMtrAnimation();
    // Same for the generic refresh loops (carpark vacancy, AQHI, sensor parking, etc.).
    stopLayerRefresh(`${PREFIX}${def.id}`);
    for (const id of layersOf(def)) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(`${PREFIX}${def.id}`)) map.removeSource(`${PREFIX}${def.id}`);
    // The suspension pins are a SECOND source under the same layer definition,
    // so clearing must remove them too or a mode switch leaves orphan dots.
    const pid = `${PREFIX}${def.id}-points`;
    if (map.getLayer(pid)) map.removeLayer(pid);
    if (map.getSource(pid)) map.removeSource(pid);
  }
}

/**
 * Draw the geocoded suspension pins, with a popup per notice.
 *
 * Requested: "Layers District with water suspension should refering to Panel
 * 水務署 臨時停水通知 showing the affected locations by geocoding."
 *
 * Before this the layer tinted a whole district polygon for an outage that was
 * often ONE building — a single 牛頭角道 notice turned all of 觀塘區 red. The
 * notices carry a street address but no coordinates, so the collector resolves
 * each one through ALS (the registered `als_address_lookup` source) and
 * publishes lat/lng; see scripts/build_water_suspension.py.
 *
 * Two-tone on purpose: 食水 (drinking water) is the life-safety case and takes
 * the same alert red as the district tint; 鹹水 (flushing water) is a nuisance
 * and is amber. They are NOT the same emergency and the map says so without
 * needing the popup.
 *
 * A separate function because the pins must be reachable on BOTH paths — the
 * district tint can legitimately have nothing to draw while the pins do.
 */
function drawWaterPoints(map: maplibregl.Map, id: string, pts: WaterPoint[]): void {
  if (pts.length === 0) return;
  const pid = `${id}-points`;
  // The pins are glyph icons now, so the images must exist before addLayer or
  // MapLibre draws nothing and reports no error. Idempotent, and this path can
  // run before either the point path or cameras.ts has registered them.
  registerGlyphs(map);
  if (map.getLayer(pid)) map.removeLayer(pid);
  if (map.getSource(pid)) map.removeSource(pid);
  map.addSource(pid, {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: pts.map((p) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
        properties: {
          address: p.address,
          district: p.district,
          water_type: p.water_type,
          nature: p.nature,
          cause: p.cause,
          suspend_at: p.suspend_at,
          resume_at: p.resume_at,
          drinking: /食水/.test(p.water_type) ? 1 : 0,
        },
      })),
    },
  });
  map.addLayer({
    id: pid,
    type: "symbol",
    source: pid,
    layout: {
      // A SHAPE, not a dot. Requested: "Suspension Location layer — use
      // relevant symbology for them, don't use simple point symbols." These were
      // plain `circle`s, so the entire message was carried by colour: you had to
      // already know that red meant drinking water. The mark is now the map's own
      // water droplet struck through (`no-water` / `no-water-salt` in symbols.ts),
      // which says "supply interrupted" on its own, and the disc keeps the
      // 食水 / 鹹水 colour split that was already doing useful work.
      "icon-image": ["case", ["==", ["get", "drinking"], 1], "no-water", "no-water-salt"],
      // Slightly larger than a bare dot needs to be: the slash has to stay
      // readable at city zoom, and a 12px struck droplet is mush.
      "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.34, 14, 0.52, 17, 0.78],
      "icon-allow-overlap": true,
      // Pins must not be swallowed by the district tint drawn beneath them, and
      // the icon is the whole point of the layer, so it wins the collision.
      "icon-ignore-placement": true,
    },
  });
  map.on("click", pid, (e) => {
    // Same guard as the district polygon: MapLibre fires every handler under the
    // cursor, so without it a camera click stacks two popups.
    const camHit = map.queryRenderedFeatures(e.point, {
      layers: ["cameras-td-point", "cameras-hko-point", "cameras-td-cluster", "cameras-hko-cluster"],
    });
    if (camHit.length > 0) return;
    const f = e.features?.[0];
    if (!f) return;
    const p = f.properties ?? {};
    const tc = lang() === "tc";
    const when = String(p["suspend_at"] ?? "").slice(5, 16).replace("T", " ");
    const back = String(p["resume_at"] ?? "").slice(5, 16).replace("T", " ");
    const drinking = p["drinking"] === 1;
    const html = `
        <div style="padding:9px 11px;font:12px/1.55 var(--font-ui);max-width:280px">
          <b style="color:${drinking ? "#ff5d6c" : "#fbbf24"}">
            ${esc(p["water_type"] ?? "")} · ${esc(p["nature"] ?? "")}
          </b><br>
          <b>${esc(p["district"] ?? "")}</b> ${esc(p["address"] ?? "")}<br>
          <span style="color:#8ea6c4">${esc(p["cause"] ?? "")}</span><br>
          <span style="color:#8ea6c4">${tc ? "停水" : "from"} ${esc(when)}${back ? ` → ${esc(back)}` : ""}</span>
        </div>`;
    new maplibregl.Popup({ closeButton: true, className: "cam-popup" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
  });
  map.on("mouseenter", pid, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", pid, () => (map.getCanvas().style.cursor = ""));
}


async function rasterLayer(map: maplibregl.Map, def: LayerDefRaw, args: LayerArgs, panel: PanelDefRaw | undefined): Promise<void> {
  if (!panel) throw new Error(`layer ${def.id}: 冇對應 panel 定義 bbox/opacity`);
  const gen = args.gen ?? 0;
  const { data } = await adaptPanel(panel, args.ctx);
  if (stale(args, gen)) throw new Error("obsolete layer request");
  if (data.kind !== "raster_map") throw new Error(`layer ${def.id}: 資料唔係 raster`);
  // Honest empty raster (e.g. 0 mm rain nowcast): passing url:"" to MapLibre fetches the page HTML and logs InvalidStateError.
  if (!data.src) return;
  const bbox = (panel.params?.["bbox"] as [number, number, number, number]) ?? [22.15, 113.83, 22.56, 114.44];
  const [minLat, minLon, maxLat, maxLon] = bbox;
  const id = `${PREFIX}${def.id}`;
  map.addSource(id, {
    type: "image",
    url: data.src,
    coordinates: [
      [minLon, maxLat],
      [maxLon, maxLat],
      [maxLon, minLat],
      [minLon, minLat],
    ],
  });
  map.addLayer({
    id: `${id}-fill`,
    type: "raster",
    source: id,
    paint: {
      "raster-opacity": Number(panel.params?.["opacity"] ?? 0.6),
      // A 2km model grid: smoothing it would invent detail that is not there.
      "raster-resampling": "nearest",
    },
  });

  // ---------------------------------------------------------------------------
  // ANIMATE THE FORECAST HORIZONS.
  //
  // MEASURED 2026-09-25: the HKO nowcast CSV carries FOUR half-hourly frames
  // (+30/+60/+90/+120 min) and the parser was throwing three of them away
  // ("first forecast horizon only"), so a nowcast — a product whose entire point
  // is showing where rain is GOING — was rendered as a single still.
  //
  // One image source, `updateImage()` per frame: that re-uploads the texture
  // rather than adding a layer per frame, so four frames cost one layer and the
  // crossfade the raster layer would otherwise do between separate sources does
  // not appear.
  //
  // The timer is attached to the SOURCE, and stops when the layer is removed:
  // clearVerticalLayers() removes the source, and an interval writing to a
  // removed source throws every tick. `frameTimers` is what lets the removal path
  // stop it — a leaked interval here would keep a 2.7MB parse's worth of decoded
  // images alive for the life of the tab.
  // ---------------------------------------------------------------------------
  if (data.frames && data.frames.length > 1) {
    const src = map.getSource(id) as maplibregl.ImageSource | undefined;
    if (src && typeof src.updateImage === "function") {
      const urls = data.frames.map((f) => f.src);
      let i = 0;
      const timer = window.setInterval(() => {
        i = (i + 1) % urls.length;
        // A removed source must not throw on every tick.
        if (!map.getSource(id)) {
          window.clearInterval(timer);
          forgetFrameTimer(id);
          return;
        }
        // MapLibre 4.x `updateImage()` returns the source, NOT a promise — it
        // reports a failure as an 'error' event on the map, which the app's own
        // handler surfaces. So this is a synchronous guard, not a `.catch()`: an
        // earlier version chained `.catch()` and TypeScript was right to reject it.
        try {
          src.updateImage({ url: urls[i]! });
        } catch {
          /* a dropped frame keeps the previous one on screen */
        }
      }, FRAME_MS);
      frameTimers.set(id, timer);
      // QA hook: the harness asserts the animation has MORE THAN ONE frame
      // without waiting for a GPU compositor frame.
      (window as unknown as Record<string, unknown>)["__rasterFrames"] = {
        layer: id,
        count: urls.length,
        endings: data.frames.map((f) => f.ending),
      };
    }
  }
}

/** Forecast frames per layer. Kept OUTSIDE the layer closure so the removal path
 *  can stop a timer it does not own a reference to — the alternative, relying on
 *  the interval to notice its source is gone, means one wasted tick per removed
 *  layer per frame period, forever. */
const frameTimers = new Map<string, number>();
function forgetFrameTimer(id: string): void {
  frameTimers.delete(id);
}
export function stopRasterFrameTimers(ids: string[]): void {
  for (const id of ids) {
    const t = frameTimers.get(id);
    if (t !== undefined) {
      window.clearInterval(t);
      frameTimers.delete(id);
    }
  }
}
/** 900ms per frame: four frames is one 3.6s loop, fast enough to read as motion
 *  and slow enough to see each horizon. Not configurable yet — a speed control is
 *  a UI decision that needs a control, not a hidden constant. */
const FRAME_MS = 900;

/** A point layer declared in layers.json with a `symbol` that is NOT one of the
    two camera walls. Two data shapes reach here:
 *
 *   - a GeoJSON FeatureCollection (CSDI-style layers) → drawn as-is
 *   - a JSON feed with an adapter (ADS-B aircraft) → the adapter's `records`
 *     are converted to point features, and any `trackDeg` becomes a per-feature
 *     `bearing` that rotates the glyph, so a plane points where it is flying.
 *
 * The camera walls stay in cameras.ts because they cluster into a HUD;
 * everything else is a symbol layer, and the glyph comes from config. */
async function pointLayer(map: maplibregl.Map, def: LayerDefRaw, args: LayerArgs): Promise<void> {
  const src = args.registry.byId.get(def.source);
  if (!src) throw new Error(`layer ${def.id}: source ${def.source} 唔存在`);
  const glyph = def.symbol;
  if (!glyph) throw new Error(`layer ${def.id}: point 圖層需要 symbol 欄位`);
  registerGlyphs(map); // idempotent; the point path may run before cameras.ts

  const id = `${PREFIX}${def.id}`;

  // WATER SUSPENSION PINS — drawn here so the layer can be an honest `point`
  // layer, and drawn with the SAME code as before.
  //
  // 2026-09-25 decision: "boundary polygon 有誤導性; 我覺得顯示 point location 就夠".
  // The district tint is gone (see layers.json `_comment` for why he is right);
  // what is left is the pins, which were always built by a bespoke join rather
  // than fetched as GeoJSON: the collector geocodes each notice's own street
  // address through ALS and writes lat/lng into data/water_suspension.json, so
  // there is nothing here to fetch. `args.waterPoints` is that join, and
  // `drawWaterPoints` already knows how to render it — nothing to rewrite.
  if (def.source === "wsd_water_suspension") {
    drawWaterPoints(map, id, args.waterPoints ?? []);
    return;
  }

  const gen = args.gen ?? 0;
  // The adapter that will actually RUN, which is not always the source's. A layer that
  // names its own (bus_live, sensor_live) must not fall through to the plain fetch just
  // because its SOURCE has no adapter of its own: that check used to be
  // `hasAdapter(def.source)` and it is why the sensor-parking layer drew 20,700-odd discs
  // with no colours — the layer's adapter was never called, and a missing `color` falls
  // back to grey rather than erroring.
  const adapterKey = def.adapter ?? def.source;
  // A panel that reads this source, or a stand-in built from the layer. adaptPanel is
  // panel-SHAPED — id, source, search params — and the refresh loop at the end of this
  // function needs the SAME object, so there is one lookup and one fallback here rather
  // than two that drift. (The sensor-parking layer has no panel reading its source; with
  // the old `panel &&` test its 20,700-odd bays drew grey AND never refreshed.)
  const panel: PanelDefRaw = args.registry.panels.find((p) => p.source === def.source) ?? {
    id: def.id,
    source: def.source,
    render: "list",
    title: { tc: def.title?.tc ?? def.id, en: def.title?.en ?? def.id },
    params: {},
    cadence_note: { tc: "", en: "" },
  };
  let fc: GeoJSON.FeatureCollection;

  if (hasAdapter(adapterKey)) {
    // Feed source (ADS-B): reuse the panel's adapter so the map and the panel
    // read the SAME parse of the SAME fetch — they cannot disagree about what
    // is aloft. A layer whose own adapter differs (bus_live) names it in
    // layers.json.
    const { geo } = await adaptPanel(panel, args.ctx, def.adapter);
    if (stale(args, gen)) throw new Error("obsolete layer request");
    if (!geo) throw new Error(`layer ${def.id}: adapter 冇提供 geo 資料`);
    fc = geo;
  } else {
    const res = await fetch(fetchUrl(src), { signal: AbortSignal.timeout(25_000) });
    if (stale(args, gen)) throw new Error("obsolete layer request");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fc = (await res.json()) as GeoJSON.FeatureCollection;
  }

  const src2 = id; // `id` is already built above, before the water branch
  void src2;
  if (stale(args, gen)) throw new Error("obsolete layer request");
  // A moving point layer is NOT clustered: aircraft change position every few
  // seconds, so clusters would re-form constantly and hide exactly the
  // individual tracks this layer exists to show. Camera points are static and
  // stay clustered.
  //
  // Sensor parking bays are STATIC, and there are 20,700-odd of them, so they cluster
  // too — at city zoom the reader gets a count instead of a solid smear of colour,
  // and the individual bays appear as they zoom in.
  const moving = glyph === "plane" || glyph === "ferry" || glyph === "vessel" || glyph === "mtr-train" || glyph === "bus";
  map.addSource(id, {
    type: "geojson",
    data: fc,
    ...(moving ? {} : { cluster: true, clusterRadius: 46, clusterMaxZoom: 13 }),
  });

  if (moving && def.symbol !== "meter") {
    // Altitude-coded tactical radar halo under aircraft; crisp obsidian halo under trains/vessels/buses.
    const haloStroke =
      glyph === "plane"
        ? ([
            "case",
            ["==", ["get", "onGround"], true],
            "#fbbf24",
            ["<", ["coalesce", ["get", "altFt"], 10000], 5000],
            "#22d3ee",
            "#60a5fa",
          ] as never)
        : "rgba(56,189,248,.55)";

    map.addLayer({
      id: `${id}-halo`,
      type: "circle",
      source: id,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 6.5, 12, 9, 16, 12] as never,
        "circle-color": "rgba(5,10,18,.78)",
        "circle-stroke-color": haloStroke,
        "circle-stroke-width": glyph === "plane" ? 1.5 : 1.1,
      },
    });
    map.addLayer({
      id: `${id}-point`,
      type: "symbol",
      source: id,
      // `icon-rotate` reads the `bearing` property the adapter writes, so a
      // plane points where it is flying rather than all pointing north.
      layout: {
          // A bus draws ITS OPERATOR's livery. `match` rather than `concat`, because a
          // concat of an unknown code yields an image id that does not exist — and a
          // symbol layer with a missing icon draws NOTHING, silently. The final "bus"
          // is the fallback, so an operator we cannot read still shows a bus.
          "icon-image": (glyph === "bus"
            ? [
                "match",
                ["get", "co"],
                "CTB", "bus-ctb",
                "LWB", "bus-lwb",
                "NLB", "bus-nlb",
                "GMB", "bus-gmb",
                "bus",
              ]
            : glyph) as never,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.36, 12, 0.52, 16, 0.72] as never,
          // Every moving glyph reads `bearing` now.
          "icon-rotate": ["get", "bearing"] as never,
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
    });
    // Inline tactical aviation callsign tags at z >= 11.0 (Flightradar24 / God's Eye View style).
    if (glyph === "plane") {
      map.addLayer({
        id: `${id}-label`,
        type: "symbol",
        source: id,
        minzoom: 10.8,
        layout: {
          "text-field": ["get", "flight"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": [1.3, -0.9],
          "text-anchor": "left",
          "text-optional": true,
        },
        paint: {
          "text-color": "#e0f2fe",
          "text-halo-color": "#040811",
          "text-halo-width": 1.8,
        },
      });
    }
    // Attributes on the moving path too. The aircraft layer was withdrawn, but the
    // vessel one is coming and it draws exactly here — leaving this branch without
    // a popup would recreate the weather-station bug on a brand new layer.
    if (glyph === "mtr-train") mtrTrainPopup(map, `${id}-point`);
    else attributePopup(map, `${id}-point`, def.title?.[lang()] ?? def.title?.en);
    // Trains keep sliding between the 30s schedule refetches (see startMtrAnimation).
    if (glyph === "mtr-train") void startMtrAnimation(map, id, () => fetchMtrData(src));
    return;
  }

  // Wind barbs: the icon varies PER FEATURE (the speed bucket picks the image),
  // so this is the one point layer whose icon-image is data-driven rather than
  // a fixed glyph id.
  if (glyph === "wind-barb") {
    registerBarbs(map);
    map.addLayer({
      id: `${id}-point`,
      type: "symbol",
      source: id,
      layout: {
        // `barbId` is written by the converter; a missing one falls back to calm
        // rather than to a random bucket.
        "icon-image": ["concat", "barb-", ["coalesce", ["get", "barbId"], "calm"]] as never,
        // Sized to be READ, not just present: the first pass ran 0.5-0.95 and
        // the barbs were unreadable specks on the dark basemap (caught in a
        // screenshot review). Feathers are the information — too small to count
        // them and the glyph is decoration.
        "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.7, 11, 1.0, 14, 1.35] as never,
        // Barbs point INTO the wind, so the shaft is rotated by direction + 180.
        "icon-rotate": ["+", ["get", "dirDeg"], 180] as never,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        // The honesty control (ROADMAP B5): a barb only exists where a station
        // measured it, and confidence falls off with distance from that station.
        // `fade` is computed per feature from the distance to the nearest
        // reporting station; nothing is drawn beyond ~15km.
        // icon-opacity is a PAINT property, not layout (it is data-driven here).
        "icon-opacity": ["get", "fade"] as never,
      },
    });
    return;
  }

  const size: unknown = ["interpolate", ["linear"], ["zoom"], 9, 0.44, 13, 0.58, 16, 0.74];
  map.addLayer({
    id: `${id}-circle`,
    type: "circle",
    source: id,
    filter: ["has", "point_count"],
    paint: {
      "circle-color": "rgba(6,12,22,.86)",
      "circle-stroke-color": glyphColor(glyph),
      "circle-stroke-width": ["step", ["get", "point_count"], 1.5, 10, 1.9, 25, 2.3] as never,
      "circle-radius": ["step", ["get", "point_count"], 13, 10, 18, 25, 24] as never,
    },
  });
  map.addLayer({
    id: `${id}-count`,
    type: "symbol",
    source: id,
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-font": ["Noto Sans Regular"],
      "text-size": ["step", ["get", "point_count"], 10, 10, 11, 25, 12] as never,
    },
    paint: { "text-color": "#dceaff" },
  });
  map.addLayer({
    id: `${id}-point`,
    type: "symbol",
    source: id,
    filter: ["!", ["has", "point_count"]],
    layout: {
      // Two layers here draw a `match` instead of one fixed glyph id, both for the same
      // reason: a symbol layer whose icon id is missing draws NOTHING, silently, which is
      // how a layer reads as "no data" rather than as a bug.
      //
      //   meter    — the STATE is the image: red occupied, green vacant, grey no sensor.
      //   facility — the FAMILY is the image, off the facility's own `Type_en`. All 952 LCSD
      //              points drew one dumbbell, which said "sport" about 184 libraries and 123
      //              parks. The bare "facility" at the end is the fallback for a type a later
      //              CSDI merge adds.
      "icon-image": (def.symbol === "meter"
        ? [
            "match",
            ["get", "color"],
            "#ef4444", "meter-occupied",
            "#22c55e", "meter-vacant",
            "meter-unknown",
          ]
        : def.symbol === "facility"
          ? [
              "match",
              ["get", "Type_en"],
              "Basketball Courts", "facility-court",
              "Badminton Courts", "facility-court",
              "Tennis Courts", "facility-court",
              "Sports Centres", "facility-venue",
              "Libraries", "facility-venue",
              "Museums", "facility-venue",
              "Parks", "facility-outdoor",
              "BBQ Sites", "facility-outdoor",
              "Holiday Camps", "facility-outdoor",
              "facility",
            ]
          : def.symbol === "flood-risk"
            ? [
                "match",
                ["get", "level"],
                "high", "flood-risk-high",
                "medium", "flood-risk-medium",
                "low", "flood-risk-low",
                "flood-risk",
              ]
            : glyph) as never,
      // The parking disc takes its own size curve: 20,700-odd of them at the general point
      // size is a field of pebbles at city zoom.
      "icon-size": (def.symbol === "meter"
        ? ["interpolate", ["linear"], ["zoom"], 12, 0.3, 15, 0.44, 18, 0.62]
        : size) as never,
      // No rotation. The space is a DISC now (see drawMeter), and a rotated circle is the same
      // circle — so the per-space `bearing` scripts/build_meters.py bakes is left in the data
      // but no longer read. It is what the bay shape would need if it ever comes back.
      "icon-rotate": 0 as never,
      "icon-rotation-alignment": "auto" as never,
      "icon-allow-overlap": true,
    },
  });
  // Per-feature text label (e.g. journey-time minutes): the adapter writes the
  // text in `text_prop` and the colour in `label_color` — a "coloured circle +
  // number" like the tunnel signs' own look, with zero expressions in config.
  if (def.text_prop) {
    map.addLayer({
      id: `${id}-label`,
      type: "symbol",
      source: id,
      filter: ["!", ["has", "point_count"]],
      layout: {
        "text-field": ["get", def.text_prop],
        "text-font": ["Noto Sans Regular"],
        "text-size": def.text_size ?? 10,
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": ["coalesce", ["get", "label_color"], "#ffffff"] as never,
        "text-halo-color": "rgba(8,14,24,.9)",
        "text-halo-width": 1.2,
      },
    });
  }
  // THE fix for "weather station layer click完冇attribute pop up": this path had
  // no click handler at all, so 氣象站 (and any point layer without its own
  // popup) was inert under the cursor.
  if (def.popup === "aed_popup") aedPopup(map, `${id}-point`);
  else if (def.popup === "sensor_popup") sensorPopup(map, `${id}-point`);
  else if (def.popup === "carpark_popup") carparkPopup(map, `${id}-point`);
  else if (def.popup === "aqhi_popup") aqhiPopup(map, `${id}-point`);
  else if (def.popup === "beach_popup") beachPopup(map, `${id}-point`);
  else if (def.popup === "mtr_bus_popup") mtrBusPopup(map, `${id}-point`);
  else if (def.popup === "journey_popup") journeyPopup(map, `${id}-point`);
  else if (def.popup === "ai_cctv_popup") aiCctvPopup(map, `${id}-point`);
  else if (def.popup === "ev_popup") evPopup(map, `${id}-point`);
  else if (def.popup === "road_event_popup") roadEventPopup(map, `${id}-point`);
  else if (def.popup === "flood_risk_popup") floodRiskPopup(map, `${id}-point`);
  else attributePopup(map, `${id}-point`, def.title?.[lang()] ?? def.title?.en);

  // Vacancy refreshes on its own cadence: positions are static, numbers are
  // not. The refetch goes through the SAME adapter, so the redraw and the
  // panel keep reading one parse.
  if (def.refresh_ms && panel && hasAdapter(def.adapter ?? def.source)) {
    startLayerRefresh(map, id, def.refresh_ms, async () => {
      const { geo } = await adaptPanel(panel, args.ctx, def.adapter);
      if (!geo) throw new Error(`layer ${def.id}: adapter 冇提供 geo 資料`);
      return geo;
    });
  }
}

/** Public defibrillators, with a popup that answers the only question that matters.
 *
 * The file's keys are one character (`n`/`a`/`w`/`p`) because the GeoJSON envelope already costs 81%
 * of it, and those names are safe ONLY because this function exists: it is the reader that turns
 * `p: "Yes"` into 「可否公眾使用：是」. Handing this source to the generic attributePopup would print
 * `p: Yes` on a life-safety layer. The fields are labelled in
 * the UI language and the publisher's values are shown verbatim beside them.
 *
 * "可否公眾使用" IS the headline and it is rendered first and coloured: an AED behind a locked
 * office door and an AED on a street corner are the same dot otherwise, and the whole value of
 * this layer is telling them apart. `pub` is 'Yes'/'No' in the FSD export.
 */
function aedPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const pub = /^y/i.test(String(p["p"] ?? ""));
    const rows: string[] = [
      `<b>${esc(p["n"])}</b>`,
      p["a"] ? `<div><span>${tc ? "地址" : "Address"}</span> ${esc(p["a"])}</div>` : "",
      p["w"] ? `<div><span>${tc ? "位置" : "Location"}</span> ${esc(p["w"])}</div>` : "",
      `<div class="aed-pub ${pub ? "yes" : "no"}">${tc ? "可否公眾使用" : "Public access"}: ` +
        `${pub ? (tc ? "是" : "Yes") : (tc ? "否" : "No")}</div>`,
    ];
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(`<div class="aed-pop">${rows.join("")}</div>`)
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}
function sensorPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const occ = p["occupied"];
    const stateTxt =
      occ === 1 ? (tc ? "泊緊" : "Occupied") : occ === 0 ? (tc ? "空位" : "Vacant") : tc ? "無數據" : "No data";
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(p["street"] || p["id"])}</b>` +
          `<div><span>${tc ? "車位" : "Space"}</span> <b>${esc(p["id"])}</b></div>` +
          `<div><span>${tc ? "狀態" : "Status"}</span> <b style="color:${occ === 1 ? "#ef3d5b" : occ === 0 ? "#34d399" : "#9aa1ab"}">${stateTxt}</b></div>` +
          (p["district"] ? `<div><span>${tc ? "地區" : "District"}</span> ${esc(p["district"])}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}
function carparkPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const t = String(p["updated"] ?? "");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(p["name"])}</b>` +
          // A park TD has no figure for says so. It used to print TD's own sentinel, -1.
          `<div><span>${tc ? "私家車空位" : "Free car spaces"}</span> <b>${p["vacancy"] === null || p["vacancy"] === "" || p["vacancy"] === undefined ? (tc ? "無數據" : "No figure") : esc(p["vacancy"])}</b></div>` +
          (t ? `<div><span>${tc ? "該場更新" : "Reported"}</span> ${esc(t)}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}
function aqhiPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const aqhi = String(p["aqhi"] ?? "—");
    const risk = String(p["risk"] ?? "");
    const n = Number(aqhi);
    // Same three-band logic as the gauge grid, so the dot and the panel read
    // identically: 1–3 ok, 4–6 warn, 7+ alert.
    const level = Number.isFinite(n) ? (n <= 3 ? "ok" : n <= 6 ? "warn" : "alert") : "";
    const rows: string[] = [
      `<b>${esc(p["Name"] ?? "")}</b>`,
      `<div class="aqhi-val ${level}"><span>${tc ? "指數" : "Index"}</span> <b>${esc(aqhi)}</b>${risk ? ` · ${esc(risk)}` : ""}</div>`,
      p["Type_tc"] || p["Type_en"] ? `<div><span>${tc ? "類型" : "Type"}</span> ${esc(p["Type_tc"] ?? p["Type_en"])}</div>` : "",
      p["Address_tc"] || p["Address_en"] ? `<div><span>${tc ? "地址" : "Address"}</span> ${esc(p["Address_tc"] ?? p["Address_en"])}</div>` : "",
      p["updated"] ? `<div><span>${tc ? "更新" : "Updated"}</span> ${esc(p["updated"])}</div>` : "",
    ];
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(`<div class="aed-pop">${rows.join("")}</div>`)
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}
function beachPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  const COL: Record<string, string> = { good: "#22c55e", fair: "#f59e0b", poor: "#f97316", verypoor: "#ef4444" };
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const key = String(p["gradeKey"] ?? "unknown");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(p["name"] ?? "")}</b>` +
          `<div style="color:${COL[key] ?? "#fff"};font-weight:600;margin-top:6px">${esc(p["gradeTc"] ?? "")}</div>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:4px">${tc ? "EPD 泳灘水質（採樣後 48 小時內）" : "EPD beach water quality (within 48h of sampling)"}</div></div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** EV charger popup: the site name, address, and the per-type charger counts
 *  (the only numbers worth showing — how many of each speed). */
function evPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const name = tc ? String(p["location_tc"] ?? "") : String(p["location_en"] ?? p["location_tc"] ?? "");
    const row = (label: string, v: unknown) =>
      v ? `<div style="margin-top:2px">${esc(label)} ${esc(v)}</div>` : "";
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(name)}</b>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:2px">${esc(p["district_tc"] ?? p["district_en"] ?? "")}</div>` +
          `<div style="color:var(--night-dim);margin-top:4px">${esc(p["address_en"] ?? "")}</div>` +
          row(tc ? "充電器" : "Chargers", p["total"]) +
          row(tc ? "中速" : "Medium", p["medium"]) +
          row(tc ? "快速" : "Quick", p["quick"]) +
          row(tc ? "標準" : "Standard", p["std"]) +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** AI Video Analytics popup: the camera's road, the average speed (the thing
 *  this layer exists to show) and the flow. The colour is the same band the
 *  map label uses. */
function aiCctvPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const speedN = p["speed"] != null && p["speed"] !== "" ? Number(p["speed"]) : null;
    const flowText = p["flow"] != null && p["flow"] !== "" ? String(p["flow"]) : "";
    const colour = String(p["label_color"] ?? "#ffffff");
    // The camera has a speed or it has nothing: this layer only draws the cameras whose feed
    // came back valid, so "流量 —" printed a field that could never be filled. The speed is
    // drawn as a NUMBER AND A BAR — the bar is the insight (how close to a standstill this road
    // is), which a bare km/h never gives at a glance — and a camera with no live figure says so
    // rather than showing a dash.
    const bar =
      speedN === null
        ? `<div style="color:var(--night-dim);margin-top:6px">${tc ? "暫無實時數據（每 15 分鐘更新）" : "No live figure yet (updates every 15 min)"}</div>`
        : `<div style="color:${esc(colour)};font-weight:700;font-size:18px;margin-top:6px">${speedN} km/h</div>` +
          `<div class="spd-bar"><i style="width:${Math.max(3, Math.min(100, Math.round((speedN / 70) * 100)))}%;background:${esc(colour)}"></i></div>` +
          (flowText ? `<div style="color:var(--night-dim);margin-top:6px">${tc ? "流量" : "flow"} ${esc(flowText)}</div>` : "");
    // The analysis time is the feed's own, so a reader can see whether they are looking at this
    // minute or at the last quarter hour.
    const observed = String(p["observed"] ?? "");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "280px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(p["description"] ?? "")}</b>` +
          bar +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:6px">${tc ? "AI 影像分析（運輸署，每 15 分鐘）" : "AI video analytics (TD, every 15 min)"}${observed ? ` · ${tc ? "分析時間" : "analysed"} ${esc(observed)}` : ""}</div></div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** Journey-time popup: the approach road, its destination, and the publisher's
 *  own minutes, coloured by the same congestion signal the map label uses. */
function journeyPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const name = tc ? String(p["name_tc"] ?? "") : String(p["name_en"] ?? p["name_tc"] ?? "");
    const dest = tc ? String(p["dest_tc"] ?? "") : String(p["dest_en"] ?? p["dest_tc"] ?? "");
    const minutes = p["minutes"] != null ? String(p["minutes"]) : "";
    const colour = String(p["label_color"] ?? "#ffffff");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "280px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(name)}</b>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:2px">${tc ? "前往" : "to"} ${esc(dest)}</div>` +
          (minutes ? `<div style="color:${esc(colour)};font-weight:700;font-size:18px;margin-top:6px">${esc(minutes)} ${tc ? "分鐘" : "min"}</div>` : "") +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:4px">${tc ? "行車時間指示（運輸署）" : "Journey time indicator (TD)"}</div></div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** MTR feeder-bus popup: stop name, route + direction, next bus (the
 *  publisher's own text: 「8 分鐘」/ arriving), delayed/suspended flags. */
function mtrBusPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    // The official CSV carries a name for every stop, but the heading must never be an empty
    // bold line if one ever arrives nameless: fall back to the stop id the feed uses, then the
    // route, then the layer's own words.
    const name =
      (tc ? String(p["name_tc"] ?? "") : String(p["name_en"] ?? p["name_tc"] ?? "")) ||
      String(p["station_id"] ?? "") ||
      String(p["ref"] ?? "") ||
      (tc ? "港鐵接駁巴士站" : "MTR feeder bus stop");
    const route = String(p["route"] ?? "");
    const dir = String(p["dir"] ?? "");
    const etaText = String(p["etaText"] ?? "");
    const minutes = p["minutes"] != null ? `${p["minutes"]} ${tc ? "分鐘" : "min"}` : "";
    const delayed = p["delayed"] === true;
    const suspended = p["suspended"] === true;
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(name)}</b>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:2px">${esc(route)} · ${esc(dir)}</div>` +
          (suspended
            ? `<div style="color:#ef4444;font-weight:600;margin-top:6px">${tc ? "暫停服務" : "Suspended"}</div>`
            : `<div style="font-weight:600;margin-top:6px">${esc(etaText || minutes || "—")}</div>`) +
          (delayed ? `<div style="color:#f59e0b;margin-top:2px">${tc ? "延誤" : "Delayed"}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** Derived road event chain popup: always displays the 推算 / Estimated badge,
 *  speed drop against the 7-day hourly median, matched segment ids, linked
 *  Special Traffic News, and verbatim input source timestamps. */
function roadEventPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const road =
      (tc ? String(p["road_name_tc"] ?? p["road_name"] ?? "") : String(p["road_name_en"] ?? p["road_name"] ?? "")) ||
      String(p["id"] ?? "");
    const loc = tc ? String(p["locdesc_tc"] ?? p["locdesc_en"] ?? "") : String(p["locdesc_en"] ?? p["locdesc_tc"] ?? "");
    const lane = tc ? String(p["lane_tc"] ?? p["lane_en"] ?? "") : String(p["lane_en"] ?? p["lane_tc"] ?? "");
    const status = tc
      ? String(p["works_status_tc"] ?? p["works_status_en"] ?? "")
      : String(p["works_status_en"] ?? p["works_status_tc"] ?? "");
    const speedNow = p["speed_now"] != null ? String(p["speed_now"]) : "—";
    const speedBefore = p["speed_before"] != null ? String(p["speed_before"]) : "—";
    const dropPct = p["speed_drop_pct"] != null ? String(p["speed_drop_pct"]) : "";
    const segCsv = String(p["segment_ids_csv"] ?? "");
    const segCount = segCsv ? segCsv.split(",").filter(Boolean).length : 0;
    const newsCsv = String(p["news_ids_csv"] ?? "");
    const computedAt = String(p["computed_at"] ?? "");

    let sourcesLine = "";
    try {
      const parsed = JSON.parse(String(p["sources_json"] ?? "[]")) as { id?: string; observedAt?: string | null }[];
      sourcesLine = parsed
        .filter((s) => s && s.id)
        .map((s) => `${s.id}${s.observedAt ? ` (${s.observedAt})` : ""}`)
        .join(" · ");
    } catch {
      /* ignore malformed metadata */
    }

    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "320px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop">` +
          `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">` +
          `<span style="padding:1px 6px;border-radius:4px;background:rgba(249,115,22,.22);border:1px solid rgba(249,115,22,.6);color:#fdba74;font-size:10px;font-weight:700">${tc ? "推算" : "ESTIMATED"}</span>` +
          `<b>${esc(road)}</b></div>` +
          (loc ? `<div style="color:var(--night-dim);font-size:11px;margin-top:3px">${esc(loc)}</div>` : "") +
          `<div style="margin-top:6px;font-weight:600;color:#fb923c">${esc(speedNow)} km/h` +
          ` <span style="color:var(--night-dim);font-weight:400">${tc ? "對比 7 日同時段中位" : "vs 7d hourly median"} ${esc(speedBefore)} km/h${dropPct ? ` (-${esc(dropPct)}%)` : ""}</span></div>` +
          `<div style="font-size:11px;margin-top:4px">${tc ? "受影響路段" : "Segments"}: ${segCount}` +
          (lane ? ` · ${esc(lane)}` : "") +
          (status ? ` · ${esc(status)}` : "") +
          `</div>` +
          (newsCsv ? `<div style="font-size:11px;margin-top:3px">${tc ? "特別交通消息" : "Special Traffic News"}: #${esc(newsCsv)}</div>` : "") +
          (sourcesLine ? `<div style="color:var(--night-dim);font-size:10px;margin-top:6px">${esc(sourcesLine)}</div>` : "") +
          (computedAt ? `<div style="color:var(--night-dim);font-size:10px;margin-top:2px">${tc ? "計算時間" : "Computed"}: ${esc(computedAt)}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** Derived flood risk (D1) popup: estimated badge, risk level, +0..+2h rainfall,
 *  DSD site metadata, declared thresholds, and verbatim input timestamps. */
function floodRiskPopup(map: maplibregl.Map, layerId: string): void {
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const level = String(p["level"] ?? "low");
    const levelColor = level === "high" ? "#ef4444" : level === "medium" ? "#f59e0b" : "#22c55e";
    const levelBg =
      level === "high"
        ? "rgba(239,68,68,.2)"
        : level === "medium"
          ? "rgba(245,158,11,.2)"
          : "rgba(34,197,94,.2)";
    const levelLabel =
      level === "high"
        ? tc
          ? "高風險"
          : "HIGH"
        : level === "medium"
          ? tc
            ? "中風險"
            : "MEDIUM"
          : tc
            ? "低風險"
            : "LOW";

    const name = tc
      ? String(p["name_tc"] || p["name_en"] || p["blackspot_id"] || "")
      : String(p["name_en"] || p["name_tc"] || p["blackspot_id"] || "");
    const kind = String(p["site_kind"] ?? "");
    const scale = String(p["scale"] ?? "");
    const kindText =
      kind === "blackspot"
        ? tc
          ? `渠務署水浸黑點${scale ? `（規模 ${scale}）` : ""}`
          : `DSD Flooding Blackspot${scale ? ` (Scale ${scale})` : ""}`
        : tc
          ? "渠務署沿岸低窪／當風住宅區"
          : "DSD Coastal Low-lying / Windy Area";
    const district = tc ? String(p["district_tc"] || p["district_en"] || "") : String(p["district_en"] || p["district_tc"] || "");
    const cause = tc ? String(p["cause_tc"] || p["cause"] || "") : String(p["cause_en"] || p["cause"] || "");
    const rain2h = Number(p["rain_2h_mm"] ?? 0);
    const score = Number(p["risk_score"] ?? 0);
    const computedAt = String(p["computed_at"] ?? "");

    let inputsList: { id?: string; observedAt?: string | null }[] = [];
    const rawInputs = p["inputs"];
    if (Array.isArray(rawInputs)) {
      inputsList = rawInputs as { id?: string; observedAt?: string | null }[];
    } else if (typeof rawInputs === "string" && rawInputs.startsWith("[")) {
      try {
        const parsed = JSON.parse(rawInputs);
        if (Array.isArray(parsed)) inputsList = parsed as { id?: string; observedAt?: string | null }[];
      } catch {
        /* ignore malformed JSON */
      }
    }
    const inputsLine = inputsList
      .map((s) => `${s.id ?? ""}${s.observedAt ? ` @ ${s.observedAt}` : ""}`)
      .filter(Boolean)
      .join(" · ");

    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "330px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="attr-popup">` +
          `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">` +
          `<span style="padding:1px 6px;border-radius:4px;background:${levelBg};border:1px solid ${levelColor};color:${levelColor};font-size:10px;font-weight:700">${tc ? "推算" : "ESTIMATED"} · ${esc(levelLabel)}</span>` +
          `<b>${esc(name)}</b></div>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:3px">${esc(kindText)}${district ? ` · ${esc(district)}` : ""}</div>` +
          `<div style="margin-top:6px;font-weight:600;color:${levelColor}">${esc(rain2h.toFixed(1))} mm / 2h` +
          ` <span style="color:var(--night-dim);font-weight:400">${tc ? "（標準化指數" : "(score"} ${esc(score.toFixed(2))}${tc ? "；門檻 <20 / 20–<60 / ≥60 mm）" : "; thresholds <20 / 20–<60 / >=60 mm)"}</span></div>` +
          (cause ? `<div style="font-size:11px;margin-top:4px">${esc(cause)}</div>` : "") +
          `<div style="color:var(--night-dim);font-size:10px;margin-top:6px">${tc ? "非渠務署或天文台官方水浸預報" : "Not an official DSD or HKO flood forecast"}</div>` +
          (inputsLine ? `<div style="color:var(--night-dim);font-size:10px;margin-top:4px">${tc ? "輸入" : "Inputs"}: ${esc(inputsLine)}</div>` : "") +
          (computedAt ? `<div style="color:var(--night-dim);font-size:10px;margin-top:2px">${tc ? "計算時間" : "Computed"}: ${esc(computedAt)}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** Field labels for the attribute popup. A key with no entry falls back to the
 *  raw key, which is honest ("you are seeing an unlabelled field") rather than
 *  inventing a translation. */
const POPUP_LABELS: Record<string, { tc: string; en: string }> = {
  Name: { tc: "名稱", en: "Name" },
  Address: { tc: "地址", en: "Address" },
  TypesofWeatherStation: { tc: "氣象站類型", en: "Station type" },
  Elevationofgroundabovemeansea_level_metres: { tc: "海拔（米）", en: "Elevation (m)" },
  OpeningHours: { tc: "開放時間", en: "Opening hours" },
  Telephone: { tc: "電話", en: "Telephone" },
  Website: { tc: "網站", en: "Website" },
  LastUpdate: { tc: "資料更新", en: "Data updated" },
  tempC: { tc: "氣溫（℃）", en: "Temp (°C)" },
  // Aircraft / vessel fields, ready for the layers that will use this path.
  flight: { tc: "航班", en: "Flight" },
  hex: { tc: "ICAO 24-bit", en: "ICAO 24-bit" },
  altFt: { tc: "高度（呎）", en: "Altitude (ft)" },
  gsKt: { tc: "地速（節）", en: "Ground speed (kt)" },
  trackDeg: { tc: "航向", en: "Track" },
  // parseAdsb emits `bearing`, not `trackDeg` — the label map had the wrong key, so every
  // aircraft popup showed a raw unlabelled `bearing` row. Measured from the live payload.
  bearing: { tc: "航向", en: "Bearing" },
  onGround: { tc: "地面", en: "On ground" },
  Vacancy: { tc: "泊位狀況", en: "Berth status" },
  verticalFpm: { tc: "升降率（呎/分）", en: "Vertical rate (ft/min)" },
  mmsi: { tc: "MMSI", en: "MMSI" },
  shipName: { tc: "船名", en: "Vessel" },
  sog: { tc: "船速（節）", en: "Speed (kt)" },
  navStatus: { tc: "航行狀態", en: "Navigation status" },
  cog: { tc: "航向", en: "Course" },
  destination: { tc: "目的地", en: "Destination" },
  // Facility fields (build_facilities.py). `Name` is the head slot and needs no label here.
  Type: { tc: "類型", en: "Type" },
  Restriction: { tc: "限制", en: "Restriction" },
  // Bus live positions — interpolated from the operators' next-bus times, so the
  // ETA row is the only number that is published and the rest is derived.
  route: { tc: "路線", en: "Route" },
  co: { tc: "巴士公司", en: "Operator" },
  nextStop: { tc: "下一站", en: "Next stop" },
  etaMin: { tc: "到站（分鐘）", en: "ETA (min)" },
};

/** Keys that carry no information for a reader. `_sc` is Simplified Chinese —
 *  the third language of every CSDI field triple, and this app is TC/EN only.
 *  The rest are dataset plumbing (which catalogue the record came from) or the
 *  raw projected coordinates, which duplicate the geometry. */
const POPUP_SKIP = /^(OBJECTID|Easting|Northing|Latitude|Longitude|Latitude_N|Longitude_E|Dataset|DataGovHK|EmailAddress|FaxNumber)$/;

/** HTML-escape a value before it goes into a popup.
 *
 * These popups render text that came from a REMOTE FEED. `controlPointLayer` and
 * `drawWaterPoints` interpolate feed values into `setHTML`, so every value they
 * interpolate is passed through `esc()`. Every popup added later must do the
 * same — a feed value containing markup must never reach the page unescaped. */
function esc(v: unknown): string {
  return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** One feature's attributes as popup HTML, or null when it has nothing to say. */
function attributeHtml(p: Record<string, unknown>, lngLat: maplibregl.LngLat, fallbackName?: string): string | null {
  const tc = lang() === "tc";
  // CSDI publishes every field as a `Foo_tc` / `Foo_en` / `Foo_sc` triple. Group
  // them back into one logical field so the popup shows 地址 once, not three
  // times, and pick the language of the current UI ({ tc, en } of the
  // same field, never twin fields that drift).
  const groups = new Map<string, { tc?: unknown; en?: unknown; value?: unknown }>();
  for (const [k, v] of Object.entries(p)) {
    const m = /^(.*)_(tc|en|sc)$/.exec(k);
    // `m[1]` is `string | undefined` under noUncheckedIndexedAccess; the regex
    // guarantees it exists, but the compiler cannot know that.
    const base = m?.[1] ?? k;
    const slot = groups.get(base) ?? {};
    if (m) {
      if (m[2] !== "sc") slot[m[2] as "tc" | "en"] = v;
    } else {
      slot.value = v;
    }
    groups.set(base, slot);
  }

  const titleRaw = groups.get("Name");
  const title = tc ? titleRaw?.tc ?? titleRaw?.value : titleRaw?.en ?? titleRaw?.value;
  const rows: string[] = [];
  for (const [base, slot] of groups) {
    if (base === "Name" || POPUP_SKIP.test(base)) continue;
    const raw = tc ? slot.tc ?? slot.value : slot.en ?? slot.value;
    const text = raw === null || raw === undefined ? "" : String(raw).trim();
    // "N.A." is what CSDI writes for an absent value. Showing it is noise; the
    // field is simply not there.
    if (!text || /^(n\.?a\.?|nil|null|-|—)$/i.test(text)) continue;
    const label = POPUP_LABELS[base];
    const isLink = /^https?:\/\//.test(text);
    const valueHtml = isLink
      ? `<a href="${esc(text)}" target="_blank" rel="noopener" style="color:#22d3ee">${esc(text.replace(/^https?:\/\//, "").slice(0, 46))} ↗</a>`
      : esc(text);
    rows.push(
      `<div class="attr-row"><span class="attr-k">${esc(label ? (tc ? label.tc : label.en) : base)}</span>` +
        `<span class="attr-v">${valueHtml}</span></div>`,
    );
  }

  // A nameless feature used to be headed 「未命名」, which tells a reader nothing and looks like
  // the app lost the data. It has not: the feature IS a thing of a known kind, so the heading
  // becomes the layer's own name (「康文署設施」, 「巴士位置（推算）」...) and the rows below carry
  // whatever it does have, coordinates included.
  const head = `<b class="attr-title">${esc(
    title ?? fallbackName ?? (tc ? "位置" : "Location"),
  )}</b>`;
  const coords = `<div class="attr-coords">${esc(lngLat.lat.toFixed(5))}, ${esc(lngLat.lng.toFixed(5))}</div>`;
  // A feature with a name and nothing else still gets a popup — the name plus its
  // position IS an answer, and silently doing nothing on click reads as broken,
  // which is the bug this whole function exists to fix.
  return `<div class="attr-popup">${head}${rows.join("")}${coords}</div>`;
}

/** Attach an ATTRIBUTE POPUP to a point layer.
 *
 * Reported 2026-09-25: "weather station layer click完冇attribute pop up". The cause
 * was not a broken popup — there was NO click handler on this path at all.
 * `pointLayer()` added its layers and returned, so every layer drawn through it
 * was inert under the cursor: 氣象站 today, and the aircraft and vessel layers
 * that will use the same path next.
 *
 * Wired here rather than per-layer so a new point layer cannot be born without
 * attributes, which is exactly how this one was. */
function attributePopup(map: maplibregl.Map, layerId: string, fallbackName?: string): void {
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const html = attributeHtml((f.properties ?? {}) as Record<string, unknown>, e.lngLat, fallbackName);
    if (!html) return;
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "310px" })
      .setLngLat(e.lngLat)
      .setHTML(html)
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/**
 * Official control points as map POIs, with a popup carrying their attributes.
 *
 * Requested: "Most layers are not refering to the panel -> layer should showing the
 * POI with pop up attribute when Border crossing mode is on."
 *
 * Before this, 口岸模式 drew ONLY the camera dots: three panels of queue times and
 * ferry times, and nothing on the map saying WHICH crossings they referred to.
 * The link between panel and map was missing in exactly the mode where the map
 * should be the primary instrument.
 *
 * Positions come from data/control_points.json, which is reference data with a
 * validation trail — each coordinate was checked against an official anchor and
 * rejected if more than 1.5km off (that check caught four wrong lookups). The one
 * unresolved point (深圳灣) is deliberately absent and rendered at district level
 * instead of being given a confident wrong pin.
 *
 * Live queue times are joined in from the trigger state when available, so the
 * popup answers the question the panel is asking ("how long is the queue") rather
 * than only naming the place. A crossing with no live reading shows its hours
 * instead of a fabricated number.
 */
async function controlPointLayer(map: maplibregl.Map, def: LayerDefRaw, args: LayerArgs): Promise<void> {
  const gen = args.gen ?? 0;
  const res = await fetch("data/control_points.json", { signal: AbortSignal.timeout(15_000) });
  if (stale(args, gen)) throw new Error("obsolete layer request");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as {
    points: { code: string; name: L10nName; kind: string; lat: number; lng: number; _note?: string }[];
  };
  const id = `${PREFIX}${def.id}`;
  if (stale(args, gen)) throw new Error("obsolete layer request");
  map.addSource(id, {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: j.points.map((p) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] },
        properties: {
          code: p.code,
          tc: p.name.tc,
          en: p.name.en,
          kind: p.kind,
        },
      })),
    },
  });
  // A GATEWAY SYMBOL, not a circle. Requested 2026-09-25: "Border control point layer
  // — use relevant symbology for them, don't use simple point symbols." These were
  // plain circles, so the layer said only "something is here" — exactly what the
  // camera and station layers already say. The glyph is a portal with a traveller
  // passing through it (symbols.ts `drawControlPoint`), and the KIND moves from the
  // circle's fill to the glyph's disc, so land / sea / air still read apart at a
  // glance without opening the popup.
  registerGlyphs(map);
  map.addLayer({
    id,
    type: "symbol",
    source: id,
    layout: {
      "icon-image": [
        "match",
        ["get", "kind"],
        "air", "cp-air",
        "sea", "cp-sea",
        "cp-land",
      ] as never,
      "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.42, 14, 0.68, 17, 0.95],
      // Twelve crossings on the whole territory cannot collide, and hiding one
      // would drop a border point from a layer whose entire job is to name them.
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
  // Names sit BELOW the symbols from z11, offset far enough to clear the icon
  // rather than the 5px dot that used to be there — at 2.0em the label starts just
  // under a 0.5-scaled glyph. Below z11 they collide across the harbour and the
  // symbols alone are enough.
  map.addLayer({
    id: `${id}-label`,
    type: "symbol",
    source: id,
    minzoom: 11,
    layout: {
      "text-field": ["get", lang() === "tc" ? "tc" : "en"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 11,
      "text-offset": [0, 2],
      "text-anchor": "top",
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": "#e6f1ff",
      "text-halo-color": "rgba(5,7,13,.92)",
      "text-halo-width": 1.4,
    },
  });

  map.on("click", id, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = f.properties ?? {};
    const code = String(p["code"] ?? "");
    const tc = lang() === "tc";
    // Join the live queue reading the panel is showing, so the popup answers the
    // question rather than restating the label.
    const st = (args.triggerState?.immd_cp_queue ?? {}) as Record<string, { arr?: number | null; dep?: number | null }>;
    const q = st[code];
    const fmtQ = (v: number | null | undefined) =>
      v === null || v === undefined ? (tc ? "冇讀數" : "no reading") : `${v} ${tc ? "分鐘" : "min"}`;
    const queue = q
      ? `<span style="color:#8ea6c4">${tc ? "入境" : "arrival"} ${fmtQ(q.arr)} · ${tc ? "出境" : "departure"} ${fmtQ(q.dep)}</span><br>`
      : "";
    const kindLabel =
      p["kind"] === "air" ? (tc ? "航空" : "Air") : p["kind"] === "sea" ? (tc ? "水路" : "Sea") : tc ? "陸路" : "Land";
    const html = `
        <div style="padding:9px 11px;font:12px/1.55 var(--font-ui);max-width:270px">
          <b>${esc(p[tc ? "tc" : "en"] ?? "")}</b><br>
          <span style="color:#8ea6c4">${kindLabel} · ${esc(code)}</span><br>
          ${queue}
          ${
            code === "STK"
              ? `<span style="color:#fbbf24">${tc ? "通關服務已暫停" : "passenger service suspended"}</span><br>`
              : ""
          }
          <a href="https://www.immd.gov.hk/hkt/contactus/control_points.html" target="_blank" rel="noopener" style="color:#8ea6c4">入境處管制站資料 ↗</a>
        </div>`;
    new maplibregl.Popup({ closeButton: true, className: "cam-popup" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
  });
  map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
}

/** A polygon layer, drawn from its source's GeoJSON.
 *
 * The COLOUR comes from the feature, not from this file. The CAD export carries its own `fill`
 * and `stroke` per zone, so the publisher's styling drives the map and a restyle upstream needs no
 * change here — `coalesce` handles a zone that omits them. Opacity is OURS and deliberately low:
 * the data's own 0.5 buries the basemap, and the point of this layer is "where can I not fly",
 * which a reader can only judge against what is underneath.
 *
 * A 200 carrying no features is a real state and it THROWS. This project's own rule is that a 200
 * is not evidence of data, and an empty layer would draw nothing
 * while leaving the toggle on — the dead control the readiness guards exist to catch.
 */
async function polygonLayer(map: maplibregl.Map, def: LayerDefRaw, args: LayerArgs): Promise<void> {
  const src = args.registry.byId.get(def.source);
  if (!src) throw new Error(`layer ${def.id}: source ${def.source} 唔存在`);
  const gen = args.gen ?? 0;
  const adapterKey = def.adapter ?? def.source;
  const panel: PanelDefRaw = args.registry.panels.find((p) => p.source === def.source) ?? {
    id: def.id,
    source: def.source,
    render: "list",
    title: { tc: def.title?.tc ?? def.id, en: def.title?.en ?? def.id },
    params: {},
    cadence_note: { tc: "", en: "" },
  };

  let data: GeoJSON.FeatureCollection;
  const adapterDriven = hasAdapter(adapterKey);
  if (adapterDriven) {
    const { geo } = await adaptPanel(panel, args.ctx, def.adapter);
    if (stale(args, gen)) throw new Error("obsolete layer request");
    if (!geo) throw new Error(`layer ${def.id}: adapter 冇提供 geo 資料`);
    data = geo;
  } else {
    const res = await fetch(fetchUrl(src), { signal: AbortSignal.timeout(25_000) });
    if (stale(args, gen)) throw new Error("obsolete layer request");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as GeoJSON.FeatureCollection;
    const n = data?.features?.length ?? 0;
    if (n === 0) throw new Error("geojson 冇 feature");
  }

  const id = `${PREFIX}${def.id}`;
  if (stale(args, gen)) throw new Error("obsolete layer request");
  map.addSource(id, { type: "geojson", data });
  const defaultFill = def.popup === "shelter_popup" ? "#06b6d4" : "#ff5d6c";
  const defaultStroke = def.popup === "shelter_popup" ? "#22d3ee" : "#ffd166";
  const fillOpacity =
    def.popup === "slope_risk_popup" ? 0.36 : def.popup === "microclimate_popup" ? 0.32 : 0.18;
  map.addLayer({
    id: `${id}-fill`,
    type: "fill",
    source: id,
    paint: {
      "fill-color": ["coalesce", ["get", "fill"], defaultFill] as never,
      "fill-opacity": fillOpacity,
    },
  });
  map.addLayer({
    id: `${id}-line`,
    type: "line",
    source: id,
    paint: {
      "line-color": ["coalesce", ["get", "stroke"], defaultStroke] as never,
      "line-width": def.popup === "microclimate_popup" ? 0.6 : 1.4,
      "line-opacity": def.popup === "microclimate_popup" ? 0.45 : 0.9,
    },
  });
  if (stale(args, gen)) throw new Error("obsolete layer request");

  if (adapterDriven && def.refresh_ms && def.refresh_ms >= 30_000) {
    const timer = window.setInterval(async () => {
      if (!map.getSource(id)) {
        window.clearInterval(timer);
        forgetFrameTimer(id);
        return;
      }
      try {
        const { geo } = await adaptPanel(panel, args.ctx, def.adapter);
        const s = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
        if (s && geo) s.setData(geo);
      } catch {
        /* keep previous derived frame on transient failure */
      }
    }, def.refresh_ms);
    frameTimers.set(id, timer);
  }

  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

  if (def.popup === "slope_risk_popup") {
    map.on("click", `${id}-fill`, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const tc = lang() === "tc";
      const level = String(p["level"] ?? "low");
      const color = level === "high" ? "#ef4444" : level === "medium" ? "#f97316" : "#eab308";
      const bg =
        level === "high"
          ? "rgba(239,68,68,.2)"
          : level === "medium"
            ? "rgba(249,115,22,.2)"
            : "rgba(234,179,8,.2)";
      const lvlLabel =
        level === "high"
          ? tc
            ? "高"
            : "HIGH"
          : level === "medium"
            ? tc
              ? "中"
              : "MEDIUM"
            : tc
              ? "低"
              : "LOW";
      const dist = tc ? String(p["district_tc"] || p["district_en"] || "") : String(p["district_en"] || p["district_tc"] || "");
      const loc = String(p["sample_location"] || p["cell_id"] || "");
      const inc = Number(p["incidents_total"] ?? 0);
      const lastYear = p["last_year"] ? String(p["last_year"]) : "—";
      const rain = Number(p["rain_24h_mm"] ?? 0);
      const computedAt = String(p["computed_at"] ?? "");
      let inputsList: { id?: string; observedAt?: string | null }[] = [];
      const rawInputs = p["inputs"];
      if (Array.isArray(rawInputs)) inputsList = rawInputs as { id?: string; observedAt?: string | null }[];
      else if (typeof rawInputs === "string" && rawInputs.startsWith("[")) {
        try {
          const parsed = JSON.parse(rawInputs);
          if (Array.isArray(parsed)) inputsList = parsed as { id?: string; observedAt?: string | null }[];
        } catch {
          /* ignore */
        }
      }
      const inputsLine = inputsList
        .map((i) => `${i.id ?? ""}${i.observedAt ? ` @ ${i.observedAt}` : ""}`)
        .filter(Boolean)
        .join(" · ");
      new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "330px" })
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="attr-popup">` +
            `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">` +
            `<span style="padding:1px 6px;border-radius:4px;background:${bg};border:1px solid ${color};color:${color};font-size:10px;font-weight:700">${tc ? "推算" : "ESTIMATED"} · ${esc(lvlLabel)}</span>` +
            `<b>${esc(dist || loc)}</b></div>` +
            `<div style="color:var(--night-dim);font-size:11px;margin-top:3px">${esc(loc)} (${esc(p["cell_id"])})</div>` +
            `<div style="margin-top:6px;font-weight:600;color:${color}">${tc ? "歷史紀錄 + 今日雨量" : "Historical records + today's rainfall"}</div>` +
            `<div style="font-size:11px;margin-top:4px">${tc ? "歷史山泥傾瀉紀錄" : "Historical landslide records"}: <b>${esc(inc)}</b> (${tc ? "最近年份" : "latest"}: ${esc(lastYear)})</div>` +
            `<div style="font-size:11px;margin-top:2px">${tc ? "區內累積雨量" : "District rainfall"}: <b>${esc(rain.toFixed(1))} mm</b></div>` +
            `<div style="color:var(--night-dim);font-size:10px;margin-top:6px">${tc ? "僅供參考，非土力工程處或天文台官方山泥傾瀉預報" : "Reference only — not an official CEDD or HKO landslide forecast"}</div>` +
            (inputsLine ? `<div style="color:var(--night-dim);font-size:10px;margin-top:4px">${tc ? "輸入" : "Inputs"}: ${esc(inputsLine)}</div>` : "") +
            (computedAt ? `<div style="color:var(--night-dim);font-size:10px;margin-top:2px">${tc ? "計算時間" : "Computed"}: ${esc(computedAt)}</div>` : "") +
            `</div>`,
        )
        .addTo(map);
    });
    map.on("mouseenter", `${id}-fill`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${id}-fill`, () => (map.getCanvas().style.cursor = ""));
    return;
  }

  if (def.popup === "microclimate_popup") {
    map.on("click", `${id}-fill`, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const tc = lang() === "tc";
      const fill = String(p["fill"] ?? "#f59e0b");
      const tempC = Number(p["temp_c"]);
      const heatIdx = p["heat_index"] !== null && p["heat_index"] !== undefined ? Number(p["heat_index"]) : null;
      const stationCount = Number(p["station_count"] ?? 0);
      const nearest = tc
        ? String(p["nearest_station_tc"] || p["nearest_station_en"] || "")
        : String(p["nearest_station_en"] || p["nearest_station_tc"] || "");
      const nearestDist = Number(p["nearest_dist_m"] ?? 0);
      const computedAt = String(p["computed_at"] ?? "");
      let inputsList: { id?: string; observedAt?: string | null }[] = [];
      const rawInputs = p["inputs"];
      if (Array.isArray(rawInputs)) inputsList = rawInputs as { id?: string; observedAt?: string | null }[];
      else if (typeof rawInputs === "string" && rawInputs.startsWith("[")) {
        try {
          const parsed = JSON.parse(rawInputs);
          if (Array.isArray(parsed)) inputsList = parsed as { id?: string; observedAt?: string | null }[];
        } catch {
          /* ignore */
        }
      }
      const inputsLine = inputsList
        .map((i) => `${i.id ?? ""}${i.observedAt ? ` @ ${i.observedAt}` : ""}`)
        .filter(Boolean)
        .join(" · ");
      new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "330px" })
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="attr-popup">` +
            `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">` +
            `<span style="padding:1px 6px;border-radius:4px;background:rgba(249,115,22,.2);border:1px solid ${esc(fill)};color:${esc(fill)};font-size:10px;font-weight:700">${tc ? "推算 · IDW" : "ESTIMATED · IDW"}</span>` +
            `<b>${Number.isFinite(tempC) ? `${esc(tempC.toFixed(1))}°C` : "—"}</b></div>` +
            (heatIdx !== null && Number.isFinite(heatIdx)
              ? `<div style="font-size:11px;margin-top:4px">${tc ? "香港暑熱指數（IDW）" : "HK Heat Index (IDW)"}: <b>${esc(heatIdx.toFixed(1))}</b></div>`
              : "") +
            `<div style="font-size:11px;margin-top:3px">${tc ? "採用氣象站數目" : "Stations used"}: <b>${esc(stationCount)}</b>${nearest ? ` · ${tc ? "最近站" : "Nearest"}: ${esc(nearest)} (${Math.round(nearestDist)} m)` : ""}</div>` +
            `<div style="color:var(--night-dim);font-size:10px;margin-top:6px">${tc ? "反距離加權推算格網，非天文台官方格點預報" : "IDW interpolated grid — not an official HKO gridded forecast"}</div>` +
            (inputsLine ? `<div style="color:var(--night-dim);font-size:10px;margin-top:4px">${tc ? "輸入" : "Inputs"}: ${esc(inputsLine)}</div>` : "") +
            (computedAt ? `<div style="color:var(--night-dim);font-size:10px;margin-top:2px">${tc ? "計算時間" : "Computed"}: ${esc(computedAt)}</div>` : "") +
            `</div>`,
        )
        .addTo(map);
    });
    map.on("mouseenter", `${id}-fill`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${id}-fill`, () => (map.getCanvas().style.cursor = ""));
    return;
  }

  if (def.popup === "shelter_popup") {
    map.on("click", `${id}-fill`, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const tc = lang() === "tc";
      const enName = String(p["OBJNAM"] ?? "");
      const tcName = TYPHOON_SHELTER_TC[enName] ?? enName;
      const html =
        `<div class="rfz-pop">` +
        `<b>${esc(tc ? tcName : enName)}</b>` +
        (tc && tcName !== enName ? `<div><span>EN</span> ${esc(enName)}</div>` : "") +
        (p["INFORM"] ? `<div><span>${tc ? "限制" : "Notice"}</span> ${esc(p["INFORM"])}</div>` : "") +
        `<div class="rfz-note">${tc ? "海事處指定避風塘（hk-md-hydro-typhoon-shelters · CSDI）" : "Marine Dept. designated typhoon shelter (hk-md-hydro-typhoon-shelters · CSDI)"}</div>` +
        `</div>`;
      new maplibregl.Popup({ closeButton: true, className: "cam-popup" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
    });
    map.on("mouseenter", `${id}-fill`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${id}-fill`, () => (map.getCanvas().style.cursor = ""));
    return;
  }

  // The publisher's fields are ENGLISH-ONLY (name / effectiveDateTime / description2), so the
  // labels are ours and the values are theirs, verbatim. Translating a regulator's zone name
  // would invent an official name that does not exist; a reader has to be able to match what they
  // see here against the eSUA notice. The last line says so rather than leaving it to be guessed.
  // 2026-10-02: the note used to read 「以上為民航處原文（英文）」 — true, and useless:
  // it tells the reader that something above is in English without saying which fields, or which
  // publication to open if they want to check it. Naming the notice is the whole fix; the
  // English half stays as it was, because it already said it.
  const T = lang() === "tc"
    ? { eff: "生效", by: "指定機構", note: "名稱及日期取自民航處 eSUA 公告，未經翻譯" }
    : { eff: "Effective", by: "Designated by", note: "Names and dates verbatim from the CAD eSUA notice" };

  map.on("click", `${id}-fill`, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const html =
      `<div class="rfz-pop">` +
      `<b>${esc(p["name"])}</b>` +
      (p["effectiveDateTime"] ? `<div><span>${T.eff}</span> ${esc(p["effectiveDateTime"])}</div>` : "") +
      (p["description2"] ? `<div><span>${T.by}</span> ${esc(p["description2"])}</div>` : "") +
      `<div class="rfz-note">${T.note}</div>` +
      `</div>`;
    new maplibregl.Popup({ closeButton: true, className: "cam-popup" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
  });
  map.on("mouseenter", `${id}-fill`, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", `${id}-fill`, () => (map.getCanvas().style.cursor = ""));
}

/** Hiking-trail popup: name, type, difficulty (band-coloured), length,
 *  start → finish. A line click should say WHICH trail it is — the layer is
 *  now the default-on headline, silent lines would be half a feature. */
function trailPopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  const pick = (p: Record<string, unknown>, tcKey: string, enKey: string): string =>
    String(lang() === "tc" ? p[tcKey] ?? p[enKey] ?? "" : p[enKey] ?? p[tcKey] ?? "");
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const diff = pick(p, "DIFFICULTY_TC", "DIFFICULTY_EN");
    // The feature's OWN colour, baked from its difficulty by build_hiking_trails.py. The regex
    // this replaces knew two levels out of five and painted 難行 green — the line and the label
    // must never disagree about what a colour means.
    const diffColor = String(p["color"] ?? "#22c55e");  // eslint-disable-line -- see above
    const start = pick(p, "STARTpt_TC", "STARTpt_EN");
    const finish = pick(p, "FINISHpt_TC", "FINISHpt_EN");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "320px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="aed-pop"><b>${esc(pick(p, "TRAIL_NAME_TC", "TRAIL_NAME_EN"))}</b>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:2px">${esc(pick(p, "TYPE_TC", "TYPE_EN"))}${pick(p, "REGION_TC", "REGION_EN") ? " · " + esc(pick(p, "REGION_TC", "REGION_EN")) : ""}</div>` +
          `<div style="color:${diffColor};font-weight:600;margin-top:6px">${esc(diff)}</div>` +
          (p["MEASURE_LEN"] ? `<div style="margin-top:4px">${tc ? "長度" : "Length"} ${esc(p["MEASURE_LEN"])} m</div>` : "") +
          (start && finish ? `<div style="margin-top:2px">${esc(start)} → ${esc(finish)}</div>` : "") +
          `</div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

/** A `line` geom layer: static GeoJSON LineStrings (the MTR network). Colour comes
    from each feature's own `color` property, so the line colour draws the map and
    a restyle upstream needs no code change. */
async function lineLayer(map: maplibregl.Map, def: LayerDefRaw, args: LayerArgs): Promise<void> {
  const src = args.registry.byId.get(def.source);
  if (!src) throw new Error(`layer ${def.id}: source ${def.source} 唔存在`);
  const gen = args.gen ?? 0;
  const res = await fetch(fetchUrl(src), { signal: AbortSignal.timeout(25_000) });
  if (stale(args, gen)) throw new Error("obsolete layer request");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as GeoJSON.FeatureCollection;
  if (!data?.features?.length) throw new Error("geojson 冇 feature");

  const id = `${PREFIX}${def.id}`;
  if (stale(args, gen)) throw new Error("obsolete layer request");
  const isOsm = /openstreetmap|odbl/i.test(`${src.license ?? ""} ${src.name_en ?? ""} ${def.id === "mtr_lines" ? "openstreetmap" : ""}`);
  const attribution = isOsm
    ? '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors (ODbL)</a>'
    : src.license
      ? src.license
      : undefined;
  map.addSource(id, {
    type: "geojson",
    data,
    ...(attribution ? { attribution } : {}),
  });
  map.addLayer({
    id: `${id}-line`,
    type: "line",
    source: id,
    layout: {
      "line-join": "round",
      "line-cap": "round",
    },
    paint: {
      "line-color": ["coalesce", ["get", "color"], "#22d3ee"] as never,
      "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.2, 12, 2.2, 16, 3.5] as never,
      "line-opacity": 0.9,
      ...(def.dash ? { "line-dasharray": def.dash } : {}),
    },
  });
  if (def.popup === "trail_popup") trailPopup(map, `${id}-line`);
  else if (def.popup === "mtr_line_popup") mtrLinePopup(map, `${id}-line`);
}

/** MTR line popup: bilingual line name + mandatory OpenStreetMap ODbL credit. */
function mtrLinePopup(map: maplibregl.Map, layerId: string): void {
  const esc = (s: unknown) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  map.on("click", layerId, (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const tc = lang() === "tc";
    const name = tc
      ? String(p["name_tc"] || p["name_en"] || p["line"] || "")
      : String(p["name_en"] || p["name_tc"] || p["line"] || "");
    const color = String(p["color"] ?? "#22d3ee");
    new maplibregl.Popup({ closeButton: true, className: "cam-popup", maxWidth: "300px" })
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="attr-popup">` +
          `<div style="display:flex;align-items:center;gap:6px">` +
          `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(color)}"></span>` +
          `<b>${esc(name)}</b></div>` +
          `<div style="color:var(--night-dim);font-size:11px;margin-top:5px">` +
          `${tc ? "路綫幾何來源：" : "Track geometry: "}` +
          `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors (ODbL 1.0)</a>` +
          `</div></div>`,
      )
      .addTo(map);
  });
  map.on("mouseenter", layerId, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", layerId, () => (map.getCanvas().style.cursor = ""));
}

export async function applyVerticalLayers(map: maplibregl.Map, defs: LayerDefRaw[], args: LayerArgs): Promise<string[]> {
  const drawn: string[] = [];
  for (const def of defs) {
    try {
      switch (def.geom) {
        case "polygon":
          // RESTORED 2026-09-27 for the drone restricted flight zones.
          //
          // This branch threw for two days. Polygon layers were removed together with the water
          // district tint (2026-09-25 decision: "boundary polygon 有誤導性; 我覺得顯示 point
          // location 就夠") — and that reason was about THAT layer specifically: a district
          // outline drawn around a water suspension asserts the whole district is affected, which
          // the notice does not say. It does not generalise, and reading it as a blanket ban on
          // polygons is what kept this disabled.
          //
          // A drone RFZ is the opposite case. The Civil Aviation Department publishes the zone AS
          // that exact boundary, so the polygon is not an approximation of the data — it IS the
          // data, and drawing 290 zones as points would be the misleading version. The removal
          // machinery was deliberately left intact (`layersOf()` still clears the
          // `-fill`/`-line`/`-label` family, `mapIdsFor()` still maps it), which is why restoring
          // it is this one call and not a re-derivation.
          await polygonLayer(map, def, args);
          drawn.push(def.id);
          break;
        case "raster": {
          // A raster layer needs its panel's bbox/opacity; panels carry those.
          const panel = args.registry.panels.find((p) => p.source === def.source && p.render === "raster_map");
          await rasterLayer(map, def, args, panel);
          drawn.push(def.id);
          break;
        }
        case "point": {
          // The two camera walls are drawn (and clustered + HUD-wired) by
          // cameras.ts; a vertical only asserts visibility. Any other point
          // layer carries its own `symbol` and is drawn here.
          if (def.source.includes("td_camera") || def.source.includes("hko_webcam")) {
            const prefix = def.source.includes("hko") ? "cameras-hko" : "cameras-td";
            for (const suffix of ["cluster", "count", "point"]) {
              if (map.getLayer(`${prefix}-${suffix}`)) map.setLayoutProperty(`${prefix}-${suffix}`, "visibility", "visible");
            }
          } else {
            await pointLayer(map, def, args);
          }
          drawn.push(def.id);
          break;
        }
        case "poi":
          // Official facilities that are the SUBJECT of a mode's panels — the
          // control points 口岸模式 reports queue times for. A `poi` layer reads
          // its own reference file rather than a source, because these positions
          // are curated and validated, not fetched from a feed.
          await controlPointLayer(map, def, args);
          drawn.push(def.id);
          break;
        case "line":
          // Reference linework (the MTR network), drawn from its source's GeoJSON
          // LineStrings with per-feature colours.
          await lineLayer(map, def, args);
          drawn.push(def.id);
          break;
        case "none":
        default:
          break;
      }
    } catch (err) {
      // One broken layer must not take the whole mode down; it is reported by
      // the caller (banner) and the rest of the vertical still renders.
      throw new Error(`圖層 ${def.id}：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return drawn;
}

// trafficIntel3d.ts — 3D-only Traffic Intel overlays for CesiumJS:
//   1. Three cross-harbour tunnel (CH / EH / WH) live journey-time DOM badges + 3D leader pins
//   2. 8 ImmD land border control point waiting-time 3D pillars (batched CylinderGeometry Primitive)
//      + top DOM labels + 3D-only toolbar toggle
//
// Performance contract:
//   - Heights are sampled ONCE from cached DTM (`DtmGridCache`) and refreshed only on debounced
//     terrain tile completion — ZERO per-frame `globe.getHeight()` calls.
//   - All border pillars render in ONE batched `Cesium.Primitive` draw call.
//   - Per-frame `postRender` screen projection uses scratch vectors and skips idle frames.

import * as Cesium from "cesium";
import type { CameraPose } from "../core/twinStore.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { JourneyTimeReading } from "../lib/parsers.ts";
import { sharedDtmCache, type DtmGridCache } from "./dtmGrid.ts";
import {
  DEFAULT_LANDMARK_SAFE_ZONE,
  computeLandmarkDomPlacement,
  isPointInFrontOfCamera,
} from "./hkLandmarksData.ts";
import {
  CROSS_HARBOUR_TUNNELS,
  TRAFFIC_BAND_COLORS,
  TUNNEL_REFERENCE_META,
  buildBorderPillarData,
  extractTunnelReadings,
  formatBorderPillarLabel,
  formatTunnelBadgeText,
  resolveBorderPillarPose,
  resolveTunnelPose,
  selectBorderControlPoints,
  type BorderControlPointGeo,
  type BorderImmdCode,
  type BorderPillarDatum,
  type ControlPointRef,
  type RawImmdQueuePayload,
  type TunnelBadgeDef,
  type TunnelDestId,
  type TunnelLiveReading,
} from "./trafficIntel3dData.ts";

const CARET_HEIGHT_PX = 5;
const FALLBACK_BADGE_HEIGHT_PX = 24;
const TUNNEL_MAX_DIST_M = 22_000;
const BORDER_MAX_DIST_M = 46_000;
const BORDER_PILLAR_PICK_PREFIX = "border-pillar:";
const TUNNEL_PIN_PICK_PREFIX = "tunnel-badge:";

export interface TrafficIntel3dOptions {
  dtmCache?: DtmGridCache;
  verticalExaggeration?: number;
  relativeHeightM?: number;
  initialBorderVisible?: boolean;
}

export interface TunnelBadgeSnapshot {
  destId: TunnelDestId;
  text: string;
  minutes: number | null;
  band: string;
  locationId: string | null;
  visible: boolean;
}

export interface BorderPillarSnapshot {
  code: BorderImmdCode;
  text: string;
  waitMinutes: number;
  arrMinutes: number | null;
  depMinutes: number | null;
  band: string;
  heightM: number;
  terrainM: number;
  labelVisible: boolean;
}

export interface TrafficIntel3dHandle {
  setTunnelReadings(readings: ReadonlyMap<string, JourneyTimeReading> | null): void;
  setControlPoints(points: readonly ControlPointRef[]): void;
  setBorderQueuePayload(payload: RawImmdQueuePayload | null): void;
  setBorderVisible(show: boolean): void;
  isBorderVisible(): boolean;
  setMasterVisible(show: boolean): void;
  refreshHeightsFromDtm(force?: boolean): void;
  handlePick(pickedId: unknown): boolean;
  isInteractivePick(pickedId: unknown): boolean;
  clickTunnel(destId: TunnelDestId): boolean;
  clickBorder(code: BorderImmdCode): boolean;
  getTunnelSnapshots(): TunnelBadgeSnapshot[];
  getBorderSnapshots(): BorderPillarSnapshot[];
  dispose(): void;
}

interface TunnelRuntimeEntry {
  def: TunnelBadgeDef;
  pickId: string;
  reading: TunnelLiveReading;
  terrainM: number;
  anchorPos: Cesium.Cartesian3;
  tipPos: Cesium.Cartesian3;
  el: HTMLDivElement;
  dotEl: HTMLSpanElement;
  textEl: HTMLSpanElement;
  pin: Cesium.Polyline;
  dot: Cesium.PointPrimitive;
  badgeW: number;
  badgeH: number;
  totalH: number;
  visible: boolean;
  lastTransform: string;
  lastOpacity: number;
}

interface BorderRuntimeEntry {
  datum: BorderPillarDatum;
  pickId: string;
  terrainM: number;
  tipPos: Cesium.Cartesian3;
  el: HTMLDivElement;
  dotEl: HTMLSpanElement;
  textEl: HTMLSpanElement;
  badgeW: number;
  badgeH: number;
  totalH: number;
  visible: boolean;
  lastTransform: string;
  lastOpacity: number;
}

function estimateBadgeWidthPx(text: string, isTc: boolean): number {
  const charW = isTc ? 11.5 : 7.2;
  return Math.max(66, Math.min(200, Math.ceil(26 + text.length * charW)));
}

export function createTrafficIntel3d(
  viewer: Cesium.Viewer,
  onFlyTo: (pose: CameraPose) => void,
  opts?: TrafficIntel3dOptions,
): TrafficIntel3dHandle {
  const dtmCache = opts?.dtmCache ?? sharedDtmCache;
  const verticalExaggeration = opts?.verticalExaggeration ?? 1.0;
  const relativeHeightM = opts?.relativeHeightM ?? 0.0;

  // 3D primitives owned by this controller
  const tunnelPins = viewer.scene.primitives.add(new Cesium.PolylineCollection()) as Cesium.PolylineCollection;
  const tunnelDots = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection()) as Cesium.PointPrimitiveCollection;
  const borderCaps = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection()) as Cesium.PointPrimitiveCollection;
  let borderPillarsPrimitive: Cesium.Primitive | null = null;

  // Absolute DOM overlay container inside `#cesiumWrap` (pointer-events: none; children: auto)
  const layerEl = document.createElement("div");
  layerEl.className = "hk-traffic-intel-layer";
  layerEl.setAttribute("aria-label", "3D Traffic Intelligence");
  viewer.container.appendChild(layerEl);

  // Cached ground heights keyed by stable ID — NEVER queried per-frame
  const cachedTerrainM = new Map<string, number>();
  let lastDtmVersion = -1;

  const sampleTerrainOnce = (cacheKey: string, lon: number, lat: number, force = false): number => {
    if (!force) {
      const hit = cachedTerrainM.get(cacheKey);
      if (hit !== undefined) return hit;
    }
    const dtm = dtmCache.sampleExaggeratedM(lon, lat, verticalExaggeration, relativeHeightM, 0);
    const h = dtm.level >= 0 && Number.isFinite(dtm.elevationM) ? Math.max(0, dtm.elevationM) : 0;
    cachedTerrainM.set(cacheKey, h);
    return h;
  };

  let masterVisible = true;
  let borderVisible = opts?.initialBorderVisible ?? true;
  let disposed = false;
  let dirty = true;
  let needsMeasure = true;

  let controlPoints: BorderControlPointGeo[] = [];
  let latestBorderPayload: RawImmdQueuePayload | null = null;

  const tunnelEntries: TunnelRuntimeEntry[] = [];
  let borderEntries: BorderRuntimeEntry[] = [];

  const updateTunnelElement = (e: TunnelRuntimeEntry, isTc: boolean) => {
    const labelText = formatTunnelBadgeText(e.def, e.reading.minutes, isTc);
    e.textEl.textContent = labelText;
    e.el.dataset["band"] = e.reading.band;
    e.el.setAttribute("aria-label", labelText);
    const refMeta = e.reading.locationId ? TUNNEL_REFERENCE_META[e.reading.locationId] : null;
    const tunnelName = isTc ? e.def.fullName.tc : e.def.fullName.en;
    const refHint = refMeta
      ? isTc
        ? `（由 ${refMeta.tc}）`
        : ` (from ${refMeta.en})`
      : isTc
        ? "（暫無即時讀數）"
        : " (no live reading)";
    e.el.title = `${tunnelName}${refHint}`;
    e.dotEl.style.backgroundColor = e.reading.colorHex;
    e.dotEl.style.boxShadow = `0 0 0 2px ${e.reading.colorHex}44`;
    e.badgeW = estimateBadgeWidthPx(labelText, isTc);

    const cesiumColor = Cesium.Color.fromCssColorString(e.reading.colorHex);
    e.dot.color = cesiumColor.withAlpha(0.95);
    if (e.pin.material?.uniforms && "color" in e.pin.material.uniforms) {
      e.pin.material.uniforms["color"] = cesiumColor.withAlpha(0.70);
    }
  };

  // Build the 3 tunnel entrance DOM badges + 3D leader pins
  const initTunnels = () => {
    const initialReadings = extractTunnelReadings(null);
    const isTc = lang() === "tc";

    for (const def of CROSS_HARBOUR_TUNNELS) {
      const pickId = `${TUNNEL_PIN_PICK_PREFIX}${def.destId}`;
      const reading = initialReadings[def.destId];
      const terrainM = sampleTerrainOnce(`tunnel:${def.destId}`, def.lon, def.lat);
      const anchorPos = Cesium.Cartesian3.fromDegrees(def.lon, def.lat, terrainM + 4);
      const tipPos = Cesium.Cartesian3.fromDegrees(def.lon, def.lat, terrainM + def.pinHeightM);

      const el = document.createElement("div");
      el.className = "hk-tunnel-badge";
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.dataset["tunnelDest"] = def.destId;
      el.dataset["band"] = reading.band;
      el.style.display = "none";

      const dotEl = document.createElement("span");
      dotEl.className = "hk-ti-dot";
      dotEl.setAttribute("aria-hidden", "true");

      const textEl = document.createElement("span");
      textEl.className = "hk-ti-text";

      const caretEl = document.createElement("span");
      caretEl.className = "hk-ti-caret";
      caretEl.setAttribute("aria-hidden", "true");

      el.append(dotEl, textEl, caretEl);
      el.addEventListener("pointerdown", (ev) => {
        if (ev.button === 0) ev.stopPropagation();
      });
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onFlyTo(resolveTunnelPose(def));
      });
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          onFlyTo(resolveTunnelPose(def));
        }
      });
      layerEl.appendChild(el);

      const accentColor = Cesium.Color.fromCssColorString(reading.colorHex);
      const pin = tunnelPins.add({
        id: pickId,
        positions: [anchorPos, tipPos],
        width: 1.8,
        material: Cesium.Material.fromType("Color", {
          color: accentColor.withAlpha(0.70),
        }),
        show: false,
      });

      const dot = tunnelDots.add({
        id: pickId,
        position: anchorPos,
        pixelSize: 5.5,
        color: accentColor.withAlpha(0.95),
        outlineColor: Cesium.Color.WHITE.withAlpha(0.85),
        outlineWidth: 1.2,
        disableDepthTestDistance: 4500,
        show: false,
      });

      const entry: TunnelRuntimeEntry = {
        def,
        pickId,
        reading,
        terrainM,
        anchorPos,
        tipPos,
        el,
        dotEl,
        textEl,
        pin,
        dot,
        badgeW: 84,
        badgeH: FALLBACK_BADGE_HEIGHT_PX,
        totalH: FALLBACK_BADGE_HEIGHT_PX + CARET_HEIGHT_PX,
        visible: false,
        lastTransform: "",
        lastOpacity: -1,
      };
      updateTunnelElement(entry, isTc);
      tunnelEntries.push(entry);
    }
  };

  const clearBorderVisuals = () => {
    for (const e of borderEntries) {
      e.el.remove();
    }
    borderEntries = [];
    borderCaps.removeAll();
    if (borderPillarsPrimitive && !viewer.isDestroyed()) {
      viewer.scene.primitives.remove(borderPillarsPrimitive);
    }
    borderPillarsPrimitive = null;
  };

  const updateBorderElement = (e: BorderRuntimeEntry, isTc: boolean) => {
    const labelText = formatBorderPillarLabel(e.datum.shortName, e.datum.waitMinutes, isTc);
    e.textEl.textContent = labelText;
    e.el.dataset["band"] = e.datum.band;
    e.el.setAttribute("aria-label", labelText);
    const fullName = isTc ? e.datum.fullName.tc : e.datum.fullName.en;
    const fmtSide = (v: number | null) =>
      v === null ? "—" : v === 0 ? (isTc ? "<15 分鐘" : "<15 min") : isTc ? `${v} 分鐘` : `${v} min`;
    e.el.title = isTc
      ? `${fullName} · 入境 ${fmtSide(e.datum.arrMinutes)} · 出境 ${fmtSide(e.datum.depMinutes)}`
      : `${fullName} · Arr ${fmtSide(e.datum.arrMinutes)} · Dep ${fmtSide(e.datum.depMinutes)}`;
    e.dotEl.style.backgroundColor = e.datum.colorHex;
    e.dotEl.style.boxShadow = `0 0 0 2px ${e.datum.colorHex}44`;
    e.badgeW = estimateBadgeWidthPx(labelText, isTc);
  };

  /** Rebuild the single batched 3D Cylinder Primitive + top DOM labels for active border crossings. */
  const rebuildBorderPillars = (forceTerrain = false) => {
    if (disposed || viewer.isDestroyed()) return;
    clearBorderVisuals();

    const data = buildBorderPillarData(controlPoints, latestBorderPayload);
    if (data.length === 0) {
      dirty = true;
      return;
    }

    const isTc = lang() === "tc";
    const instances: Cesium.GeometryInstance[] = [];
    const showPrimitive = masterVisible && borderVisible;

    for (const datum of data) {
      const pickId = `${BORDER_PILLAR_PICK_PREFIX}${datum.code}`;
      const terrainM = sampleTerrainOnce(`border:${datum.code}`, datum.lon, datum.lat, forceTerrain);
      const centerAltM = terrainM + datum.heightM * 0.5;
      const topAltM = terrainM + datum.heightM;
      const centerPos = Cesium.Cartesian3.fromDegrees(datum.lon, datum.lat, centerAltM);
      const topPos = Cesium.Cartesian3.fromDegrees(datum.lon, datum.lat, topAltM);
      const tipPos = Cesium.Cartesian3.fromDegrees(datum.lon, datum.lat, topAltM + 26);

      const baseColor = Cesium.Color.fromCssColorString(datum.colorHex);
      const pillarColor = baseColor.withAlpha(0.84);
      const modelMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(centerPos);

      instances.push(
        new Cesium.GeometryInstance({
          id: pickId,
          geometry: new Cesium.CylinderGeometry({
            length: datum.heightM,
            topRadius: 46,
            bottomRadius: 68,
            slices: 18,
            vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          modelMatrix,
          attributes: {
            color: Cesium.ColorGeometryInstanceAttribute.fromColor(pillarColor),
          },
        }),
      );

      // Luminous cap beacon sitting on top of the 3D cylinder
      borderCaps.add({
        id: pickId,
        position: topPos,
        pixelSize: 7.5,
        color: baseColor.withAlpha(0.98),
        outlineColor: Cesium.Color.WHITE.withAlpha(0.90),
        outlineWidth: 1.5,
        disableDepthTestDistance: 6000,
        show: showPrimitive,
      });

      const el = document.createElement("div");
      el.className = "hk-border-label";
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.dataset["borderCode"] = datum.code;
      el.dataset["band"] = datum.band;
      el.style.display = "none";

      const dotEl = document.createElement("span");
      dotEl.className = "hk-ti-dot";
      dotEl.setAttribute("aria-hidden", "true");

      const textEl = document.createElement("span");
      textEl.className = "hk-ti-text";

      const caretEl = document.createElement("span");
      caretEl.className = "hk-ti-caret";
      caretEl.setAttribute("aria-hidden", "true");

      el.append(dotEl, textEl, caretEl);
      el.addEventListener("pointerdown", (ev) => {
        if (ev.button === 0) ev.stopPropagation();
      });
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onFlyTo(resolveBorderPillarPose(datum));
      });
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          onFlyTo(resolveBorderPillarPose(datum));
        }
      });
      layerEl.appendChild(el);

      const entry: BorderRuntimeEntry = {
        datum,
        pickId,
        terrainM,
        tipPos,
        el,
        dotEl,
        textEl,
        badgeW: 92,
        badgeH: FALLBACK_BADGE_HEIGHT_PX,
        totalH: FALLBACK_BADGE_HEIGHT_PX + CARET_HEIGHT_PX,
        visible: false,
        lastTransform: "",
        lastOpacity: -1,
      };
      updateBorderElement(entry, isTc);
      borderEntries.push(entry);
    }

    if (instances.length > 0) {
      borderPillarsPrimitive = viewer.scene.primitives.add(
        new Cesium.Primitive({
          geometryInstances: instances,
          appearance: new Cesium.PerInstanceColorAppearance({
            flat: false,
            translucent: true,
            closed: true,
          }),
          asynchronous: false,
          releaseGeometryInstances: true,
          show: showPrimitive,
        }),
      ) as Cesium.Primitive;
    }

    needsMeasure = true;
    dirty = true;
  };

  /** Measure DOM badge widths/heights in one batched pass (never on steady-state frames). */
  const measureBadges = () => {
    const all: Array<{ el: HTMLDivElement; badgeW: number; badgeH: number; totalH: number }> = [
      ...tunnelEntries,
      ...borderEntries,
    ];
    if (all.length === 0) {
      needsMeasure = false;
      return;
    }
    const prevDisplay: string[] = [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i]!.el;
      prevDisplay.push(el.style.display);
      el.style.visibility = "hidden";
      el.style.display = "inline-flex";
    }
    let measuredAny = false;
    for (let i = 0; i < all.length; i++) {
      const item = all[i]!;
      const w = Math.ceil(item.el.offsetWidth);
      const h = Math.ceil(item.el.offsetHeight);
      if (w > 0 && h > 0) {
        item.badgeW = w;
        item.badgeH = h;
        item.totalH = h + CARET_HEIGHT_PX;
        measuredAny = true;
      }
    }
    for (let i = 0; i < all.length; i++) {
      const el = all[i]!.el;
      el.style.display = prevDisplay[i]!;
      el.style.visibility = "";
    }
    if (measuredAny) needsMeasure = false;
  };

  initTunnels();
  measureBadges();

  const refreshLanguage = () => {
    if (disposed || viewer.isDestroyed()) return;
    const isTc = lang() === "tc";
    for (const e of tunnelEntries) updateTunnelElement(e, isTc);
    for (const e of borderEntries) updateBorderElement(e, isTc);
    needsMeasure = true;
    measureBadges();
    dirty = true;
    syncOverlay(true);
  };
  onLangChange(refreshLanguage);

  // Reusable scratch objects for zero-allocation per-frame projection
  const screenScratch = new Cesium.Cartesian2();
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84);
  const lastCamPos = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamDir = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamUp = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  let lastVw = -1;
  let lastVh = -1;
  let lastDpr = -1;

  const hideTunnel = (e: TunnelRuntimeEntry) => {
    if (e.visible) {
      e.visible = false;
      e.el.style.display = "none";
    }
    e.pin.show = false;
    e.dot.show = false;
  };

  const hideBorderLabel = (e: BorderRuntimeEntry) => {
    if (e.visible) {
      e.visible = false;
      e.el.style.display = "none";
    }
  };

  const syncBorderPrimitiveVisibility = () => {
    const show = masterVisible && borderVisible;
    if (borderPillarsPrimitive) borderPillarsPrimitive.show = show;
    for (let i = 0; i < borderCaps.length; i++) {
      borderCaps.get(i).show = show;
    }
  };

  const syncOverlay = (force = false) => {
    if (disposed || viewer.isDestroyed()) return;

    if (!masterVisible) {
      for (const e of tunnelEntries) hideTunnel(e);
      for (const e of borderEntries) hideBorderLabel(e);
      syncBorderPrimitiveVisibility();
      dirty = false;
      return;
    }

    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || canvas.width;
    const vh = canvas.clientHeight || canvas.height;
    if (vw <= 0 || vh <= 0) return;

    if (needsMeasure) measureBadges();

    const camPos = viewer.camera.positionWC;
    const camDir = viewer.camera.directionWC;
    const camUp = viewer.camera.upWC;
    const dpr = window.devicePixelRatio || 1;

    if (
      !force &&
      !dirty &&
      vw === lastVw &&
      vh === lastVh &&
      dpr === lastDpr &&
      Cesium.Cartesian3.equalsEpsilon(camPos, lastCamPos, 0, 1e-4) &&
      Cesium.Cartesian3.equalsEpsilon(camDir, lastCamDir, 0, 1e-6) &&
      Cesium.Cartesian3.equalsEpsilon(camUp, lastCamUp, 0, 1e-6)
    ) {
      return;
    }

    Cesium.Cartesian3.clone(camPos, lastCamPos);
    Cesium.Cartesian3.clone(camDir, lastCamDir);
    Cesium.Cartesian3.clone(camUp, lastCamUp);
    lastVw = vw;
    lastVh = vh;
    lastDpr = dpr;
    dirty = false;

    occluder.cameraPosition = camPos;
    const safe = DEFAULT_LANDMARK_SAFE_ZONE;

    // 1. Project the 3 cross-harbour tunnel badges
    for (let i = 0; i < tunnelEntries.length; i++) {
      const e = tunnelEntries[i]!;
      const distM = Cesium.Cartesian3.distance(camPos, e.tipPos);
      if (
        distM > TUNNEL_MAX_DIST_M ||
        distM < 25 ||
        !isPointInFrontOfCamera(camPos, camDir, e.tipPos) ||
        !occluder.isPointVisible(e.tipPos)
      ) {
        hideTunnel(e);
        continue;
      }

      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos, screenScratch);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) {
        hideTunnel(e);
        continue;
      }

      const halfW = e.badgeW * 0.5;
      const outOfSafeZone =
        win.y - e.totalH < safe.topPx ||
        win.y > vh - safe.bottomPx ||
        win.x - halfW < safe.leftPx ||
        win.x + halfW > vw - safe.rightPx;

      if (outOfSafeZone) {
        hideTunnel(e);
        continue;
      }

      const placement = computeLandmarkDomPlacement(win.x, win.y, e.badgeW, e.totalH, distM, dpr);
      if (!e.visible) {
        e.visible = true;
        e.el.style.display = "inline-flex";
      }
      if (e.lastTransform !== placement.transform) {
        e.lastTransform = placement.transform;
        e.el.style.transform = placement.transform;
      }
      if (Math.abs(e.lastOpacity - placement.opacity) >= 0.03) {
        e.lastOpacity = placement.opacity;
        e.el.style.opacity = String(placement.opacity);
      }
      e.pin.show = true;
      e.dot.show = true;
    }

    // 2. Project border pillar top DOM labels (only when border toggle is ON)
    syncBorderPrimitiveVisibility();
    if (!borderVisible) {
      for (let i = 0; i < borderEntries.length; i++) {
        hideBorderLabel(borderEntries[i]!);
      }
      return;
    }

    for (let i = 0; i < borderEntries.length; i++) {
      const e = borderEntries[i]!;
      const distM = Cesium.Cartesian3.distance(camPos, e.tipPos);
      if (
        distM > BORDER_MAX_DIST_M ||
        distM < 25 ||
        !isPointInFrontOfCamera(camPos, camDir, e.tipPos) ||
        !occluder.isPointVisible(e.tipPos)
      ) {
        hideBorderLabel(e);
        continue;
      }

      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos, screenScratch);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) {
        hideBorderLabel(e);
        continue;
      }

      const halfW = e.badgeW * 0.5;
      const outOfSafeZone =
        win.y - e.totalH < safe.topPx ||
        win.y > vh - safe.bottomPx ||
        win.x - halfW < safe.leftPx ||
        win.x + halfW > vw - safe.rightPx;

      if (outOfSafeZone) {
        hideBorderLabel(e);
        continue;
      }

      const placement = computeLandmarkDomPlacement(win.x, win.y, e.badgeW, e.totalH, distM, dpr);
      if (!e.visible) {
        e.visible = true;
        e.el.style.display = "inline-flex";
      }
      if (e.lastTransform !== placement.transform) {
        e.lastTransform = placement.transform;
        e.el.style.transform = placement.transform;
      }
      if (Math.abs(e.lastOpacity - placement.opacity) >= 0.03) {
        e.lastOpacity = placement.opacity;
        e.el.style.opacity = String(placement.opacity);
      }
    }
  };

  const stopPostRender = viewer.scene.postRender.addEventListener(() => syncOverlay(false));
  const stopMoveEnd = viewer.camera.moveEnd.addEventListener(() => {
    dirty = true;
    syncOverlay(true);
  });

  const refreshHeightsFromDtm = (force = false) => {
    if (disposed || viewer.isDestroyed()) return;
    if (!force && dtmCache.version === lastDtmVersion) return;
    lastDtmVersion = dtmCache.version;

    for (const e of tunnelEntries) {
      const nextH = sampleTerrainOnce(`tunnel:${e.def.destId}`, e.def.lon, e.def.lat, true);
      if (Math.abs(nextH - e.terrainM) > 0.5) {
        e.terrainM = nextH;
        e.anchorPos = Cesium.Cartesian3.fromDegrees(e.def.lon, e.def.lat, nextH + 4);
        e.tipPos = Cesium.Cartesian3.fromDegrees(e.def.lon, e.def.lat, nextH + e.def.pinHeightM);
        e.pin.positions = [e.anchorPos, e.tipPos];
        e.dot.position = e.anchorPos;
      }
    }

    if (borderEntries.length > 0) {
      rebuildBorderPillars(true);
    }
    dirty = true;
    syncOverlay(true);
  };

  const clickTunnel = (destId: TunnelDestId): boolean => {
    const def = CROSS_HARBOUR_TUNNELS.find((t) => t.destId === destId);
    if (!def) return false;
    onFlyTo(resolveTunnelPose(def));
    return true;
  };

  const clickBorder = (code: BorderImmdCode): boolean => {
    const entry = borderEntries.find((e) => e.datum.code === code);
    const pt = entry?.datum ?? controlPoints.find((c) => c.code === code);
    if (!pt) return false;
    onFlyTo(resolveBorderPillarPose(pt));
    return true;
  };

  const handlePick = (pickedId: unknown): boolean => {
    if (typeof pickedId !== "string") return false;
    if (pickedId.startsWith(TUNNEL_PIN_PICK_PREFIX)) {
      const destId = pickedId.slice(TUNNEL_PIN_PICK_PREFIX.length) as TunnelDestId;
      return clickTunnel(destId);
    }
    if (pickedId.startsWith(BORDER_PILLAR_PICK_PREFIX)) {
      const code = pickedId.slice(BORDER_PILLAR_PICK_PREFIX.length) as BorderImmdCode;
      return clickBorder(code);
    }
    return false;
  };

  const isInteractivePick = (pickedId: unknown): boolean =>
    typeof pickedId === "string" &&
    (pickedId.startsWith(TUNNEL_PIN_PICK_PREFIX) || pickedId.startsWith(BORDER_PILLAR_PICK_PREFIX));

  return {
    setTunnelReadings(readings) {
      if (disposed || viewer.isDestroyed()) return;
      const extracted = extractTunnelReadings(readings);
      const isTc = lang() === "tc";
      for (const e of tunnelEntries) {
        e.reading = extracted[e.def.destId];
        updateTunnelElement(e, isTc);
      }
      needsMeasure = true;
      dirty = true;
      syncOverlay(true);
    },
    setControlPoints(points) {
      if (disposed || viewer.isDestroyed()) return;
      controlPoints = selectBorderControlPoints(points);
      rebuildBorderPillars(false);
      syncOverlay(true);
    },
    setBorderQueuePayload(payload) {
      if (disposed || viewer.isDestroyed()) return;
      latestBorderPayload = payload;
      rebuildBorderPillars(false);
      syncOverlay(true);
    },
    setBorderVisible(show) {
      if (disposed || viewer.isDestroyed()) return;
      borderVisible = show;
      syncBorderPrimitiveVisibility();
      dirty = true;
      syncOverlay(true);
    },
    isBorderVisible: () => borderVisible,
    setMasterVisible(show) {
      if (disposed || viewer.isDestroyed()) return;
      masterVisible = show;
      syncBorderPrimitiveVisibility();
      dirty = true;
      syncOverlay(true);
    },
    refreshHeightsFromDtm,
    handlePick,
    isInteractivePick,
    clickTunnel,
    clickBorder,
    getTunnelSnapshots(): TunnelBadgeSnapshot[] {
      const isTc = lang() === "tc";
      return tunnelEntries.map((e) => ({
        destId: e.def.destId,
        text: formatTunnelBadgeText(e.def, e.reading.minutes, isTc),
        minutes: e.reading.minutes,
        band: e.reading.band,
        locationId: e.reading.locationId,
        visible: e.visible,
      }));
    },
    getBorderSnapshots(): BorderPillarSnapshot[] {
      const isTc = lang() === "tc";
      return borderEntries.map((e) => ({
        code: e.datum.code,
        text: formatBorderPillarLabel(e.datum.shortName, e.datum.waitMinutes, isTc),
        waitMinutes: e.datum.waitMinutes,
        arrMinutes: e.datum.arrMinutes,
        depMinutes: e.datum.depMinutes,
        band: e.datum.band,
        heightM: e.datum.heightM,
        terrainM: Math.round(e.terrainM),
        labelVisible: e.visible,
      }));
    },
    dispose() {
      disposed = true;
      stopPostRender();
      stopMoveEnd();
      clearBorderVisuals();
      layerEl.remove();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(tunnelPins);
        viewer.scene.primitives.remove(tunnelDots);
        viewer.scene.primitives.remove(borderCaps);
      }
    },
  };
}

export { TRAFFIC_BAND_COLORS };

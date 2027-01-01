// hkLandmarks.ts — 3D-only Crisp DOM Frosted-Glass Landmark Labels with 3D Leader Pins, LOD & Declutter.
//
// Mounted exclusively inside CesiumJS 3D view (`cesiumTwin.ts`, never shown in 2.5D MapLibre).
// Features:
//   - Crisp native CSS frosted-glass pills rendered in an absolute DOM overlay container
//     (`pointer-events: none` on container, `pointer-events: auto` on each pill) — razor-sharp at any DPR
//   - Per-frame screen projection via `Cesium.SceneTransforms.worldToWindowCoordinates` with
//     behind-camera dot-product rejection and `Cesium.EllipsoidalOccluder` horizon occlusion
//   - Delicate translucent 3D vertical leader pins & rooftop/deck anchor dots
//   - Automatic distance + altitude LOD + top-toolbar/timeline safe-zone exclusion + AABB declutter
//   - Click any landmark pill (or its 3D pin) to fly smoothly to its linked VIEWPOINTS preset or calibrated pose
//   - Bilingual (`tc` / `en`) live refresh via `onLangChange`

import * as Cesium from "cesium";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { CameraPose } from "../core/twinStore.ts";
import {
  HK_LANDMARKS,
  LANDMARK_CATEGORY_ACCENT,
  computeLandmarkDomPlacement,
  computeLandmarkVisibility,
  formatLandmarkPickId,
  getLandmarkById,
  isPointInFrontOfCamera,
  parseLandmarkPickId,
  resolveLandmarkPose,
  type HkLandmarkDef,
  type LandmarkScreenCandidate,
} from "./hkLandmarksData.ts";

const CARET_HEIGHT_PX = 5;
const FALLBACK_PILL_HEIGHT_PX = 22;

function estimatePillWidthPx(text: string, isTc: boolean): number {
  const textW = text.length * (isTc ? 12 : 7);
  return Math.max(52, Math.min(168, 24 + textW));
}

interface LandmarkRuntimeEntry {
  def: HkLandmarkDef;
  pickId: string;
  anchorPos: Cesium.Cartesian3;
  tipPos: Cesium.Cartesian3;
  el: HTMLDivElement;
  textEl: HTMLSpanElement;
  pin: Cesium.Polyline;
  dot: Cesium.PointPrimitive;
  pillW: number;
  pillH: number;
  totalH: number;
  visible: boolean;
  lastTransform: string;
  lastOpacity: number;
  screenX: number;
  screenY: number;
  distM: number;
}

export interface HkLandmarksHandle {
  count(): number;
  getVisibleIds(): string[];
  setVisible(show: boolean): void;
  handlePick(pickedId: unknown): boolean;
  isLandmarkPick(pickedId: unknown): boolean;
  clickById(id: string): boolean;
  projectToScreen(id: string): { x: number; y: number } | null;
  dispose(): void;
}

export function addHkLandmarks(
  viewer: Cesium.Viewer,
  onFlyTo: (pose: CameraPose, landmark: HkLandmarkDef) => void,
): HkLandmarksHandle {
  const pins = viewer.scene.primitives.add(new Cesium.PolylineCollection()) as Cesium.PolylineCollection;
  const anchorDots = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection()) as Cesium.PointPrimitiveCollection;

  // Absolute overlay container inside `#cesiumWrap` (z-index below top toolbar / presets / timeline)
  const layerEl = document.createElement("div");
  layerEl.className = "hk-landmark-layer";
  layerEl.setAttribute("aria-label", "3D Landmarks");
  viewer.container.appendChild(layerEl);

  const entries: LandmarkRuntimeEntry[] = [];
  let masterVisible = true;
  let disposed = false;
  let dirty = true;
  let needsMeasure = true;
  let visibleIds: string[] = [];

  const clickById = (id: string): boolean => {
    const lm = getLandmarkById(id);
    if (!lm) return false;
    const pose = resolveLandmarkPose(lm);
    onFlyTo(pose, lm);
    return true;
  };

  const buildEntries = () => {
    const isTc = lang() === "tc";
    for (const lm of HK_LANDMARKS) {
      const pickId = formatLandmarkPickId(lm.id);
      const anchorPos = Cesium.Cartesian3.fromDegrees(lm.lon, lm.lat, lm.anchorAltM);
      const tipPos = Cesium.Cartesian3.fromDegrees(lm.lon, lm.lat, lm.anchorAltM + lm.pinHeightM);
      const accentHex = LANDMARK_CATEGORY_ACCENT[lm.category];
      const accentColor = Cesium.Color.fromCssColorString(accentHex);
      const labelText = isTc ? lm.label.tc : lm.label.en;

      const el = document.createElement("div");
      el.className = "hk-landmark-pill";
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.dataset["landmarkId"] = lm.id;
      el.dataset["category"] = lm.category;
      el.setAttribute("aria-label", labelText);
      el.style.display = "none";

      const dotEl = document.createElement("span");
      dotEl.className = "hk-lm-dot";
      dotEl.setAttribute("aria-hidden", "true");
      dotEl.style.backgroundColor = accentHex;
      dotEl.style.boxShadow = `0 0 0 2px ${accentHex}33`;

      const textEl = document.createElement("span");
      textEl.className = "hk-lm-text";
      textEl.textContent = labelText;

      const caretEl = document.createElement("span");
      caretEl.className = "hk-lm-caret";
      caretEl.setAttribute("aria-hidden", "true");

      el.append(dotEl, textEl, caretEl);
      el.addEventListener("pointerdown", (ev) => {
        if (ev.button === 0) ev.stopPropagation();
      });
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        clickById(lm.id);
      });
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          clickById(lm.id);
        }
      });
      layerEl.appendChild(el);

      const pin = pins.add({
        id: pickId,
        positions: [anchorPos, tipPos],
        width: 1.25,
        material: Cesium.Material.fromType("Color", {
          color: Cesium.Color.fromCssColorString("#bae6fd").withAlpha(0.52),
        }),
        show: false,
      });

      const dot = anchorDots.add({
        id: pickId,
        position: anchorPos,
        pixelSize: 4.5,
        color: accentColor.withAlpha(0.90),
        outlineColor: Cesium.Color.WHITE.withAlpha(0.75),
        outlineWidth: 1,
        disableDepthTestDistance: 3500,
        show: false,
      });

      const estW = estimatePillWidthPx(labelText, isTc);
      entries.push({
        def: lm,
        pickId,
        anchorPos,
        tipPos,
        el,
        textEl,
        pin,
        dot,
        pillW: estW,
        pillH: FALLBACK_PILL_HEIGHT_PX,
        totalH: FALLBACK_PILL_HEIGHT_PX + CARET_HEIGHT_PX,
        visible: false,
        lastTransform: "",
        lastOpacity: -1,
        screenX: 0,
        screenY: 0,
        distM: 0,
      });
    }
  };

  /** Measure pill dimensions in one batched pass (never called during per-frame steady-state render). */
  const measurePills = () => {
    const prevDisplay: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const el = entries[i]!.el;
      prevDisplay.push(el.style.display);
      el.style.visibility = "hidden";
      el.style.display = "inline-flex";
    }
    let measuredAny = false;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const w = Math.ceil(e.el.offsetWidth);
      const h = Math.ceil(e.el.offsetHeight);
      if (w > 0 && h > 0) {
        e.pillW = w;
        e.pillH = h;
        e.totalH = h + CARET_HEIGHT_PX;
        measuredAny = true;
      }
    }
    for (let i = 0; i < entries.length; i++) {
      const el = entries[i]!.el;
      el.style.display = prevDisplay[i]!;
      el.style.visibility = "";
    }
    if (measuredAny) needsMeasure = false;
  };

  buildEntries();
  measurePills();

  const refreshLanguage = () => {
    if (disposed || viewer.isDestroyed()) return;
    const isTc = lang() === "tc";
    for (const e of entries) {
      const labelText = isTc ? e.def.label.tc : e.def.label.en;
      e.textEl.textContent = labelText;
      e.el.setAttribute("aria-label", labelText);
      e.pillW = estimatePillWidthPx(labelText, isTc);
    }
    needsMeasure = true;
    measurePills();
    dirty = true;
  };
  onLangChange(refreshLanguage);

  // Reusable scratch objects so per-frame updates allocate zero Cesium vectors
  const screenScratch = new Cesium.Cartesian2();
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84);
  const candidatesScratch: LandmarkScreenCandidate[] = [];
  const lastCamPos = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamDir = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamUp = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  let lastVw = -1;
  let lastVh = -1;
  let lastDpr = -1;

  const hideEntry = (e: LandmarkRuntimeEntry) => {
    if (e.visible) {
      e.visible = false;
      e.el.style.display = "none";
    }
    e.pin.show = false;
    e.dot.show = false;
  };

  const syncOverlay = (force = false) => {
    if (disposed || viewer.isDestroyed()) return;

    if (!masterVisible) {
      if (visibleIds.length > 0 || dirty) {
        for (const e of entries) hideEntry(e);
        visibleIds = [];
        dirty = false;
      }
      return;
    }

    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || canvas.width;
    const vh = canvas.clientHeight || canvas.height;
    if (vw <= 0 || vh <= 0) return;

    if (needsMeasure) measurePills();

    const camPos = viewer.camera.positionWC;
    const camDir = viewer.camera.directionWC;
    const camUp = viewer.camera.upWC;
    const dpr = window.devicePixelRatio || 1;

    // Skip work on idle frames when camera and viewport are unchanged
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

    const camAltM = viewer.camera.positionCartographic?.height ?? 2200;
    occluder.cameraPosition = camPos;

    candidatesScratch.length = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const distM = Cesium.Cartesian3.distance(camPos, e.tipPos);
      if (distM > e.def.maxDistM) continue;

      // Reject points behind camera plane or occluded behind Earth's horizon
      if (!isPointInFrontOfCamera(camPos, camDir, e.tipPos)) continue;
      if (!occluder.isPointVisible(e.tipPos)) continue;

      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos, screenScratch);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue;
      if (win.x < -200 || win.x > vw + 200 || win.y < -200 || win.y > vh + 200) continue;

      e.screenX = win.x;
      e.screenY = win.y;
      e.distM = distM;

      candidatesScratch.push({
        id: e.def.id,
        tier: e.def.tier,
        priority: e.def.priority,
        maxDistM: e.def.maxDistM,
        distM,
        screenX: win.x,
        screenY: win.y,
        widthPx: e.pillW,
        heightPx: e.totalH,
      });
    }

    const accepted = computeLandmarkVisibility(candidatesScratch, vw, vh, camAltM);
    const nextIds: string[] = [];

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const show = accepted.has(e.def.id);
      if (!show) {
        hideEntry(e);
        continue;
      }

      const placement = computeLandmarkDomPlacement(
        e.screenX,
        e.screenY,
        e.pillW,
        e.totalH,
        e.distM,
        dpr,
      );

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
      nextIds.push(e.def.id);
    }

    visibleIds = nextIds;
  };

  // Update every rendered frame right after Cesium finishes camera/render so DOM pills stay
  // frame-locked to 3D leader pins with zero lag.
  const stopPostRender = viewer.scene.postRender.addEventListener(() => syncOverlay(false));
  const stopMoveEnd = viewer.camera.moveEnd.addEventListener(() => {
    dirty = true;
    syncOverlay(true);
  });

  const handlePick = (pickedId: unknown): boolean => {
    const id = parseLandmarkPickId(pickedId);
    if (!id) return false;
    return clickById(id);
  };

  return {
    count: () => entries.length,
    getVisibleIds: () => [...visibleIds],
    setVisible(show: boolean) {
      masterVisible = show;
      dirty = true;
      syncOverlay(true);
    },
    handlePick,
    isLandmarkPick: (pickedId: unknown) => parseLandmarkPickId(pickedId) !== null,
    clickById,
    projectToScreen(id: string) {
      const e = entries.find((x) => x.def.id === id);
      if (!e || !e.visible) return null;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos);
      if (!win) return null;
      return { x: Math.round(win.x), y: Math.round(win.y - e.totalH * 0.5) };
    },
    dispose() {
      disposed = true;
      stopPostRender();
      stopMoveEnd();
      layerEl.remove();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(pins);
        viewer.scene.primitives.remove(anchorDots);
      }
    },
  };
}

// vehicleDomOverlay.ts — Pooled, zero-reflow 3D DOM overlay for Live Vehicles (aircraft, ferry,
// MTR train, HK bus) modeled after `hkLandmarks.ts`.
//
// Architecture & performance guarantees:
//   - Single absolute overlay container (`pointer-events: none`) inside `viewer.container`;
//     each visible vehicle gets a pooled DOM button (`pointer-events: auto`) with inline SVG.
//   - Fixed DOM node pool (<= 76 nodes matching `computeVehicleDeclutter` maxVisible) with stable
//     `pickId -> slot` affinity: steady-state frames NEVER create/destroy DOM nodes, NEVER touch
//     innerHTML, and NEVER trigger layout reflows — only `transform` / `opacity` / `display`.
//   - Per-frame `postRender` projection via `Cesium.SceneTransforms.worldToWindowCoordinates`
//     with behind-camera dot check, `EllipsoidalOccluder` horizon check, and device-pixel snapping.
//   - Idle frames skip all work (0 ms); continuous camera motion re-projects active slots every
//     frame while throttling full declutter to 120 ms (plus immediate refresh on moveEnd / data).

import * as Cesium from "cesium";
import type { AssetKind } from "../core/twinStore.ts";
import { isPointInFrontOfCamera, snapToDevicePixel } from "./hkLandmarksData.ts";
import { computeVehicleDeclutter, type VehicleScreenCandidate } from "./hkLive3d.ts";
import {
  VEHICLE_DOM_ICON_SIZES,
  buildVehicleIconSvg,
  computeVehicleDomPlacement,
  resolveVehicleVisualSpec,
  vehicleVisualKey,
  type VehicleIconVisualSpec,
} from "./vehicleDomIcons.ts";

const MAX_POOL_SIZE = 76;
const DECLUTTER_THROTTLE_MS = 120;
const TRACKED_PILL_CARET_PX = 5;

export interface VehicleOverlayItem {
  pickId: string;
  kind: AssetKind;
  id: string;
  title: string;
  subtitle: string;
  accentHex: string;
  underground?: boolean;
  frozen?: boolean;
  operator?: string;
  lineCode?: string;
  bbPos: Cesium.Cartesian3;
  stem: Cesium.Polyline;
}

export interface VehicleDomOverlayStats {
  mode: "dom";
  poolSize: number;
  visible: number;
  total: number;
  byKindVisible: Record<AssetKind, number>;
}

export interface VehicleDomOverlayHandle {
  /** Mark vehicle dataset or positions as changed; reconciles on the next rendered frame. */
  markDirty(): void;
  /** Toggle visibility of the entire vehicle overlay layer (does not alter stems on its own). */
  setMasterVisible(show: boolean): void;
  /** Hide the locked vehicle's overview DOM icon and show a crisp DOM callout above its active GLB. */
  setLocked(pickId: string, labelPos: Cesium.Cartesian3, labelText: string, accentHex: string): void;
  /** Update the 3D anchor of the currently locked vehicle's floating DOM callout (zero allocation). */
  updateLockedLabelPos(labelPos: Cesium.Cartesian3): void;
  /** Release the locked vehicle callout and restore overview DOM icons. */
  clearLocked(): void;
  /** Returns true iff `pickId` is currently displayed as a visible DOM icon. */
  isVisible(pickId: string): boolean;
  /** Returns screen center (CSS px) of a visible vehicle DOM icon, or null if hidden. */
  getScreenCenter(pickId: string): { x: number; y: number } | null;
  /** Current DOM pool & visibility telemetry for QA / performance inspection. */
  getStats(): VehicleDomOverlayStats;
  dispose(): void;
}

interface VehicleDomSlot {
  el: HTMLDivElement;
  badgeEl: HTMLSpanElement;
  caretEl: HTMLSpanElement;
  pickId: string | null;
  kind: AssetKind | null;
  vehicleId: string;
  visualKey: string;
  svgKey: string;
  ariaLabel: string;
  widthPx: number;
  totalHeightPx: number;
  alpha: number;
  visible: boolean;
  lastTransform: string;
  lastOpacity: number;
  screenX: number;
  screenY: number;
}

export interface VehicleDomOverlayCallbacks {
  getRecords(): ReadonlyMap<string, VehicleOverlayItem>;
  onSelect(kind: AssetKind, id: string): void;
  onHover(item: VehicleOverlayItem, x: number, y: number): void;
  onHoverEnd(pickId: string): void;
}

export function createVehicleDomOverlay(
  viewer: Cesium.Viewer,
  callbacks: VehicleDomOverlayCallbacks,
): VehicleDomOverlayHandle {
  const layerEl = document.createElement("div");
  layerEl.className = "hk-vehicle-layer";
  layerEl.setAttribute("aria-label", "3D Live Vehicles");
  viewer.container.appendChild(layerEl);

  // Single pooled crisp DOM callout pill for the currently locked/tracked GLB vehicle
  const trackedPillEl = document.createElement("div");
  trackedPillEl.className = "hk-vehicle-tracked-pill";
  trackedPillEl.style.display = "none";
  const trackedDotEl = document.createElement("span");
  trackedDotEl.className = "hk-vtp-dot";
  trackedDotEl.setAttribute("aria-hidden", "true");
  const trackedTextEl = document.createElement("span");
  trackedTextEl.className = "hk-vtp-text";
  const trackedCaretEl = document.createElement("span");
  trackedCaretEl.className = "hk-vtp-caret";
  trackedCaretEl.setAttribute("aria-hidden", "true");
  trackedPillEl.append(trackedDotEl, trackedTextEl, trackedCaretEl);
  layerEl.appendChild(trackedPillEl);

  // Pre-parsed inline SVG templates cached by visual silhouette key (built at most once per kind/accent)
  const svgTemplates = new Map<string, SVGElement>();
  const svgParser = document.createElement("div");
  const getSvgTemplate = (kind: AssetKind, lampHex?: string): { key: string; node: SVGElement } => {
    const key = kind === "bus" ? `bus:${(lampHex || "#fef2f2").toLowerCase()}` : kind;
    let node = svgTemplates.get(key);
    if (!node) {
      svgParser.innerHTML = buildVehicleIconSvg(kind, lampHex);
      const parsed = svgParser.firstElementChild as SVGElement | null;
      if (!parsed) {
        node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      } else {
        node = parsed;
        svgParser.innerHTML = "";
      }
      svgTemplates.set(key, node);
    }
    return { key, node };
  };

  // DOM node pool with stable pickId affinity
  const allSlots: VehicleDomSlot[] = [];
  const freeSlots: VehicleDomSlot[] = [];
  const activeSlots = new Map<string, VehicleDomSlot>();

  let hoveredPickId: string | null = null;
  let lockedPickId: string | null = null;
  const lockedLabelPos = new Cesium.Cartesian3();
  let hasLockedLabelPos = false;
  let trackedPillVisible = false;
  let trackedPillW = 96;
  let trackedPillH = 24;
  let trackedPillLastTransform = "";

  let masterVisible = true;
  let disposed = false;
  let dirty = true;
  let declutterDirty = true;
  let lastDeclutterMs = 0;

  const createPooledSlot = (): VehicleDomSlot => {
    const el = document.createElement("div");
    el.className = "hk-vehicle-icon";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.style.display = "none";

    const badgeEl = document.createElement("span");
    badgeEl.className = "hk-veh-badge";
    badgeEl.setAttribute("aria-hidden", "true");

    const caretEl = document.createElement("span");
    caretEl.className = "hk-veh-caret";
    caretEl.setAttribute("aria-hidden", "true");

    el.append(badgeEl, caretEl);

    const slot: VehicleDomSlot = {
      el,
      badgeEl,
      caretEl,
      pickId: null,
      kind: null,
      vehicleId: "",
      visualKey: "",
      svgKey: "",
      ariaLabel: "",
      widthPx: 28,
      totalHeightPx: 32,
      alpha: 1,
      visible: false,
      lastTransform: "",
      lastOpacity: -1,
      screenX: 0,
      screenY: 0,
    };

    const resolveHoverCoords = (ev: PointerEvent | FocusEvent): { x: number; y: number } => {
      if ("clientX" in ev && Number.isFinite(ev.clientX)) {
        const rect = viewer.container.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      }
      return { x: slot.screenX, y: slot.screenY - slot.totalHeightPx * 0.5 };
    };

    el.addEventListener("pointerdown", (ev) => {
      if (ev.button === 0) ev.stopPropagation();
    });
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!slot.pickId || !slot.kind) return;
      if (hoveredPickId === slot.pickId) {
        hoveredPickId = null;
        callbacks.onHoverEnd(slot.pickId);
      }
      callbacks.onSelect(slot.kind, slot.vehicleId);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        if (slot.kind && slot.vehicleId) {
          callbacks.onSelect(slot.kind, slot.vehicleId);
        }
      }
    });
    el.addEventListener("pointerenter", (ev) => {
      if (!slot.pickId) return;
      const item = callbacks.getRecords().get(slot.pickId);
      if (!item) return;
      hoveredPickId = slot.pickId;
      const pt = resolveHoverCoords(ev);
      callbacks.onHover(item, pt.x, pt.y);
    });
    el.addEventListener("pointermove", (ev) => {
      if (!slot.pickId) return;
      const item = callbacks.getRecords().get(slot.pickId);
      if (!item) return;
      hoveredPickId = slot.pickId;
      const pt = resolveHoverCoords(ev);
      callbacks.onHover(item, pt.x, pt.y);
    });
    el.addEventListener("pointerleave", () => {
      if (!slot.pickId) return;
      if (hoveredPickId === slot.pickId) {
        hoveredPickId = null;
        callbacks.onHoverEnd(slot.pickId);
      }
    });
    el.addEventListener("focus", (ev) => {
      if (!slot.pickId) return;
      const item = callbacks.getRecords().get(slot.pickId);
      if (!item) return;
      hoveredPickId = slot.pickId;
      const pt = resolveHoverCoords(ev);
      callbacks.onHover(item, pt.x, pt.y);
    });
    el.addEventListener("blur", () => {
      if (!slot.pickId) return;
      if (hoveredPickId === slot.pickId) {
        hoveredPickId = null;
        callbacks.onHoverEnd(slot.pickId);
      }
    });

    layerEl.appendChild(el);
    allSlots.push(slot);
    return slot;
  };

  const applySlotVisual = (slot: VehicleDomSlot, item: VehicleOverlayItem, spec: VehicleIconVisualSpec) => {
    const sz = VEHICLE_DOM_ICON_SIZES[item.kind];
    slot.widthPx = sz.width;
    slot.totalHeightPx = sz.totalHeight;
    slot.kind = item.kind;
    slot.vehicleId = item.id;

    if (slot.ariaLabel !== item.title) {
      slot.ariaLabel = item.title;
      slot.el.setAttribute("aria-label", item.title);
    }

    const vKey = vehicleVisualKey(spec);
    if (slot.visualKey === vKey) return;
    slot.visualKey = vKey;

    slot.el.dataset["kind"] = item.kind;
    if (spec.underground) {
      slot.el.dataset["underground"] = "true";
    } else if ("underground" in slot.el.dataset) {
      delete slot.el.dataset["underground"];
    }
    if (spec.frozen) {
      slot.el.dataset["frozen"] = "true";
    } else if ("frozen" in slot.el.dataset) {
      delete slot.el.dataset["frozen"];
    }

    slot.el.style.width = `${sz.width}px`;
    slot.el.style.height = `${sz.height}px`;
    slot.el.style.setProperty("--veh-fill", spec.innerFillHex);
    slot.el.style.setProperty("--veh-accent", spec.accentHex);
    slot.el.style.setProperty("--veh-rim", spec.rimHex);
    slot.caretEl.style.borderTopColor = spec.accentHex;

    const lampHex = item.kind === "bus" ? spec.rimHex : undefined;
    const tpl = getSvgTemplate(item.kind, lampHex);
    if (slot.svgKey !== tpl.key) {
      slot.svgKey = tpl.key;
      slot.badgeEl.replaceChildren(tpl.node.cloneNode(true));
    }
  };

  const hideSlotVisual = (slot: VehicleDomSlot) => {
    if (slot.visible) {
      slot.visible = false;
      slot.el.style.display = "none";
    }
  };

  const releaseSlot = (pickId: string, slot: VehicleDomSlot) => {
    if (hoveredPickId === pickId) {
      hoveredPickId = null;
      callbacks.onHoverEnd(pickId);
    }
    hideSlotVisual(slot);
    slot.pickId = null;
    slot.kind = null;
    slot.vehicleId = "";
    delete slot.el.dataset["pickId"];
    activeSlots.delete(pickId);
    freeSlots.push(slot);
  };

  const acquireSlot = (pickId: string): VehicleDomSlot | null => {
    const existing = activeSlots.get(pickId);
    if (existing) return existing;
    let slot = freeSlots.pop();
    if (!slot) {
      if (allSlots.length >= MAX_POOL_SIZE) return null;
      slot = createPooledSlot();
    }
    slot.pickId = pickId;
    slot.el.dataset["pickId"] = pickId;
    activeSlots.set(pickId, slot);
    return slot;
  };

  const hideTrackedPill = () => {
    if (trackedPillVisible) {
      trackedPillVisible = false;
      trackedPillEl.style.display = "none";
    }
  };

  const measureTrackedPillOnce = () => {
    const prevDisplay = trackedPillEl.style.display;
    trackedPillEl.style.visibility = "hidden";
    trackedPillEl.style.display = "inline-flex";
    const w = Math.ceil(trackedPillEl.offsetWidth);
    const h = Math.ceil(trackedPillEl.offsetHeight);
    if (w > 0 && h > 0) {
      trackedPillW = w;
      trackedPillH = h;
    }
    trackedPillEl.style.display = prevDisplay;
    trackedPillEl.style.visibility = "";
  };

  // Reusable scratch objects for zero per-frame allocations
  const screenScratch = new Cesium.Cartesian2();
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84);
  const candidatesScratch: VehicleScreenCandidate[] = [];
  const screenMapScratch = new Map<string, { x: number; y: number }>();
  const lastCamPos = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamDir = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  const lastCamUp = new Cesium.Cartesian3(Number.NaN, Number.NaN, Number.NaN);
  let lastVw = -1;
  let lastVh = -1;
  let lastDpr = -1;

  const syncTrackedPill = (
    vw: number,
    vh: number,
    dpr: number,
    camPos: Cesium.Cartesian3,
    camDir: Cesium.Cartesian3,
  ) => {
    if (!lockedPickId || !hasLockedLabelPos || !masterVisible) {
      hideTrackedPill();
      return;
    }
    if (!isPointInFrontOfCamera(camPos, camDir, lockedLabelPos) || !occluder.isPointVisible(lockedLabelPos)) {
      hideTrackedPill();
      return;
    }
    const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, lockedLabelPos, screenScratch);
    if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) {
      hideTrackedPill();
      return;
    }
    if (win.x < -160 || win.x > vw + 160 || win.y < -80 || win.y > vh + 80) {
      hideTrackedPill();
      return;
    }
    const leftPx = snapToDevicePixel(win.x - trackedPillW * 0.5, dpr);
    const topPx = snapToDevicePixel(win.y - (trackedPillH + TRACKED_PILL_CARET_PX + 10), dpr);
    const tr = `translate3d(${leftPx}px, ${topPx}px, 0)`;
    if (!trackedPillVisible) {
      trackedPillVisible = true;
      trackedPillEl.style.display = "inline-flex";
    }
    if (trackedPillLastTransform !== tr) {
      trackedPillLastTransform = tr;
      trackedPillEl.style.transform = tr;
    }
  };

  const syncOverlay = (forceDeclutter = false) => {
    if (disposed || viewer.isDestroyed()) return;

    const records = callbacks.getRecords();

    if (!masterVisible) {
      if (activeSlots.size > 0 || trackedPillVisible || dirty) {
        for (const [pid, slot] of [...activeSlots.entries()]) {
          const item = records.get(pid);
          if (item) item.stem.show = false;
          releaseSlot(pid, slot);
        }
        hideTrackedPill();
        dirty = false;
        declutterDirty = false;
      }
      return;
    }

    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || viewer.container.clientWidth || canvas.width;
    const vh = canvas.clientHeight || viewer.container.clientHeight || canvas.height;
    if (vw <= 0 || vh <= 0) return;

    const camPos = viewer.camera.positionWC;
    const camDir = viewer.camera.directionWC;
    const camUp = viewer.camera.upWC;
    const dpr = window.devicePixelRatio || 1;

    const cameraChanged =
      vw !== lastVw ||
      vh !== lastVh ||
      dpr !== lastDpr ||
      !Cesium.Cartesian3.equalsEpsilon(camPos, lastCamPos, 0, 1e-4) ||
      !Cesium.Cartesian3.equalsEpsilon(camDir, lastCamDir, 0, 1e-6) ||
      !Cesium.Cartesian3.equalsEpsilon(camUp, lastCamUp, 0, 1e-6);

    if (!forceDeclutter && !dirty && !declutterDirty && !cameraChanged && !lockedPickId) {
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
    syncTrackedPill(vw, vh, dpr, camPos, camDir);

    const nowMs = performance.now();
    const shouldRunDeclutter =
      forceDeclutter ||
      declutterDirty ||
      (cameraChanged && nowMs - lastDeclutterMs >= DECLUTTER_THROTTLE_MS);

    if (shouldRunDeclutter) {
      declutterDirty = false;
      lastDeclutterMs = nowMs;
      const camAltM = Math.max(80, viewer.camera.positionCartographic?.height ?? 2200);

      candidatesScratch.length = 0;
      screenMapScratch.clear();

      for (const item of records.values()) {
        if (item.pickId === lockedPickId) {
          item.stem.show = false;
          continue;
        }
        if (!isPointInFrontOfCamera(camPos, camDir, item.bbPos)) {
          item.stem.show = false;
          continue;
        }
        if (!occluder.isPointVisible(item.bbPos)) {
          item.stem.show = false;
          continue;
        }
        const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, item.bbPos, screenScratch);
        if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) {
          item.stem.show = false;
          continue;
        }
        if (win.x < -64 || win.x > vw + 64 || win.y < -64 || win.y > vh + 64) {
          item.stem.show = false;
          continue;
        }
        const distM = Cesium.Cartesian3.distance(camPos, item.bbPos);
        const sz = VEHICLE_DOM_ICON_SIZES[item.kind];
        candidatesScratch.push({
          pickId: item.pickId,
          kind: item.kind,
          screenX: win.x,
          screenY: win.y,
          distM,
          sizePx: sz.totalHeight,
        });
        screenMapScratch.set(item.pickId, { x: win.x, y: win.y });
      }

      const decisions = computeVehicleDeclutter(candidatesScratch, vw, vh, camAltM, {
        maxVisible: MAX_POOL_SIZE,
      });

      // 1) Release slots for any vehicle no longer accepted or removed
      for (const [pid, slot] of [...activeSlots.entries()]) {
        const item = records.get(pid);
        const d = item && pid !== lockedPickId ? decisions.get(pid) : undefined;
        if (!item || !d || !d.visible) {
          if (item) item.stem.show = false;
          releaseSlot(pid, slot);
        }
      }

      // 2) Assign/update slots for every accepted vehicle
      for (const [pid, d] of decisions.entries()) {
        if (!d.visible || pid === lockedPickId) {
          const item = records.get(pid);
          if (item) item.stem.show = false;
          continue;
        }
        const item = records.get(pid);
        const pt = screenMapScratch.get(pid);
        if (!item || !pt) continue;

        const slot = acquireSlot(pid);
        if (!slot) {
          item.stem.show = false;
          continue;
        }

        const spec = resolveVehicleVisualSpec({
          kind: item.kind,
          accentHex: item.accentHex,
          underground: item.underground,
          frozen: item.frozen,
          operator: item.operator,
          lineCode: item.lineCode,
        });
        applySlotVisual(slot, item, spec);

        slot.alpha = d.alpha;
        slot.screenX = pt.x;
        slot.screenY = pt.y;

        const placement = computeVehicleDomPlacement(
          pt.x,
          pt.y,
          slot.widthPx,
          slot.totalHeightPx,
          d.alpha,
          dpr,
        );

        if (!slot.visible) {
          slot.visible = true;
          slot.el.style.display = "inline-flex";
        }
        if (slot.lastTransform !== placement.transform) {
          slot.lastTransform = placement.transform;
          slot.el.style.transform = placement.transform;
        }
        if (Math.abs(slot.lastOpacity - placement.opacity) >= 0.03) {
          slot.lastOpacity = placement.opacity;
          slot.el.style.opacity = String(placement.opacity);
        }
        item.stem.show = true;
      }
      return;
    }

    // Fast path between declutter intervals: re-project only the <=76 active slots so DOM icons
    // remain 100% frame-locked to 3D stems during smooth camera orbit/pan with zero DOM churn.
    for (const [pid, slot] of [...activeSlots.entries()]) {
      const item = records.get(pid);
      if (!item || pid === lockedPickId) {
        if (item) item.stem.show = false;
        releaseSlot(pid, slot);
        continue;
      }

      if (!isPointInFrontOfCamera(camPos, camDir, item.bbPos) || !occluder.isPointVisible(item.bbPos)) {
        hideSlotVisual(slot);
        item.stem.show = false;
        continue;
      }

      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, item.bbPos, screenScratch);
      if (
        !win ||
        !Number.isFinite(win.x) ||
        !Number.isFinite(win.y) ||
        win.x < -48 ||
        win.x > vw + 48 ||
        win.y < 64 ||
        win.y > vh - 20
      ) {
        hideSlotVisual(slot);
        item.stem.show = false;
        continue;
      }

      slot.screenX = win.x;
      slot.screenY = win.y;
      const placement = computeVehicleDomPlacement(
        win.x,
        win.y,
        slot.widthPx,
        slot.totalHeightPx,
        slot.alpha,
        dpr,
      );

      if (!slot.visible) {
        slot.visible = true;
        slot.el.style.display = "inline-flex";
      }
      if (slot.lastTransform !== placement.transform) {
        slot.lastTransform = placement.transform;
        slot.el.style.transform = placement.transform;
      }
      item.stem.show = true;
    }
  };

  const stopPostRender = viewer.scene.postRender.addEventListener(() => syncOverlay(false));
  const stopMoveEnd = viewer.camera.moveEnd.addEventListener(() => {
    declutterDirty = true;
    dirty = true;
    syncOverlay(true);
  });

  return {
    markDirty() {
      dirty = true;
      declutterDirty = true;
    },
    setMasterVisible(show: boolean) {
      masterVisible = show;
      dirty = true;
      declutterDirty = true;
      syncOverlay(true);
    },
    setLocked(pickId: string, labelPos: Cesium.Cartesian3, labelText: string, accentHex: string) {
      lockedPickId = pickId;
      Cesium.Cartesian3.clone(labelPos, lockedLabelPos);
      hasLockedLabelPos = true;

      const existing = activeSlots.get(pickId);
      if (existing) {
        releaseSlot(pickId, existing);
      }

      trackedTextEl.textContent = labelText;
      trackedDotEl.style.backgroundColor = accentHex;
      trackedDotEl.style.boxShadow = `0 0 0 2px ${accentHex}44`;
      trackedPillEl.style.borderColor = `${accentHex}cc`;
      trackedCaretEl.style.borderTopColor = accentHex;
      trackedPillLastTransform = "";
      measureTrackedPillOnce();

      dirty = true;
      declutterDirty = true;
    },
    updateLockedLabelPos(labelPos: Cesium.Cartesian3) {
      Cesium.Cartesian3.clone(labelPos, lockedLabelPos);
      hasLockedLabelPos = true;
    },
    clearLocked() {
      lockedPickId = null;
      hasLockedLabelPos = false;
      hideTrackedPill();
      dirty = true;
      declutterDirty = true;
    },
    isVisible(pickId: string): boolean {
      const slot = activeSlots.get(pickId);
      return Boolean(slot && slot.visible);
    },
    getScreenCenter(pickId: string): { x: number; y: number } | null {
      const slot = activeSlots.get(pickId);
      if (!slot || !slot.visible) return null;
      return {
        x: Math.round(slot.screenX),
        y: Math.round(slot.screenY - slot.totalHeightPx * 0.5),
      };
    },
    getStats(): VehicleDomOverlayStats {
      const byKindVisible: Record<AssetKind, number> = {
        aircraft: 0,
        ferry: 0,
        train: 0,
        bus: 0,
      };
      let visible = 0;
      for (const slot of activeSlots.values()) {
        if (slot.visible && slot.kind) {
          visible++;
          byKindVisible[slot.kind]++;
        }
      }
      return {
        mode: "dom",
        poolSize: allSlots.length,
        visible,
        total: callbacks.getRecords().size,
        byKindVisible,
      };
    },
    dispose() {
      disposed = true;
      stopPostRender();
      stopMoveEnd();
      activeSlots.clear();
      freeSlots.length = 0;
      allSlots.length = 0;
      svgTemplates.clear();
      layerEl.remove();
    },
  };
}

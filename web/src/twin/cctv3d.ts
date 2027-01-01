// cctv3d.ts — 3D Decluttered TD + HKO CCTV Camera Billboards for CesiumJS 3D Twin.
//
// Displays crisp HiDPI camera billboards (cyan TD traffic cameras + violet HKO weather
// cameras) using the existing `cameras_td.json` + `cameras_hko.json` catalog.
//   - Two-stage geographic + screen-space decluttering (`cameraDeclutter.ts`), capped so
//     all 1,047 cameras are NEVER drawn simultaneously.
//   - Heights sampled ONCE from cached `DtmGridCache` (ZERO per-frame `globe.getHeight()`,
//     ZERO per-frame `preRender` work).
//   - Clicking any 3D camera opens the official snapshot drawer with 1-click Pin to PiP.

import * as Cesium from "cesium";
import {
  filterNonOverlappingBoxes,
  selectDeclutteredCameras,
  type ScreenBox,
} from "../core/cameraDeclutter.ts";
import { lang } from "../lib/i18n.ts";
import type { Camera } from "../map/cameras.ts";
import { sharedDtmCache, type DtmGridCache } from "./dtmGrid.ts";
import { isPointInFrontOfCamera } from "./hkLandmarksData.ts";
import { VEHICLE_ICON_DISPLAY_SIZE, makeCctvBillboardIcon } from "./transitIcons.ts";

export const CCTV_PICK_PREFIX = "cctv:";

export function formatCctvPickId(id: string): string {
  return `${CCTV_PICK_PREFIX}${id}`;
}

export function parseCctvPickId(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith(CCTV_PICK_PREFIX)) return null;
  const id = raw.slice(CCTV_PICK_PREFIX.length);
  return id.length > 0 ? id : null;
}

export interface Cctv3dStats {
  totalCameras: number;
  tdTotal: number;
  hkoTotal: number;
  visibleCount: number;
  visibleTdCount: number;
  visibleHkoCount: number;
  visible: boolean;
}

export interface Cctv3dHoverInfo {
  title: string;
  subtitle: string;
  accentHex: string;
}

export interface Cctv3dHandle {
  setCameras(cameras: { td: Camera[]; hko: Camera[] }): void;
  setVisible(on: boolean): void;
  isVisible(): boolean;
  setMasterVisible(on: boolean): void;
  refreshHeightsFromDtm(force?: boolean): void;
  handlePick(pickedId: unknown): boolean;
  isCctvPick(pickedId: unknown): boolean;
  getHoverInfo(pickedId: unknown): Cctv3dHoverInfo | null;
  clickCameraById(id: string): boolean;
  getVisibleCameraIds(): string[];
  getStats(): Cctv3dStats;
  dispose(): void;
}

const M_PER_LON_HK = 102_900;
const M_PER_LAT = 110_540;
const CCTV_STEM_HEIGHT_M = 34;
const MAX_VISIBLE_CCTV = 20;
const TOP_SAFE_PX = 86;
const BOTTOM_SAFE_PX = 42;

export function createCctv3d(
  viewer: Cesium.Viewer,
  onSelectCamera: (cam: Camera) => void,
  opts?: {
    dtmCache?: DtmGridCache;
    verticalExaggeration?: number;
    relativeHeightM?: number;
    initialVisible?: boolean;
  },
): Cctv3dHandle {
  const dtmCache = opts?.dtmCache ?? sharedDtmCache;
  const verticalExaggeration = opts?.verticalExaggeration ?? 1.0;
  const relativeHeightM = opts?.relativeHeightM ?? 0.0;

  const billboards = viewer.scene.primitives.add(
    new Cesium.BillboardCollection({ scene: viewer.scene }),
  ) as Cesium.BillboardCollection;
  const stems = viewer.scene.primitives.add(
    new Cesium.PolylineCollection(),
  ) as Cesium.PolylineCollection;

  const scaleByDistance = new Cesium.NearFarScalar(350, 1.12, 16_000, 0.56);
  const translucencyByDistance = new Cesium.NearFarScalar(2_800, 1.0, 20_000, 0.55);

  let tdCameras: Camera[] = [];
  let hkoCameras: Camera[] = [];
  const byId = new Map<string, Camera>();
  const groundCache = new Map<string, { dtmVersion: number; h: number }>();

  let userVisible = opts?.initialVisible ?? true;
  let masterVisible = true;
  let disposed = false;
  let visibleIds: string[] = [];
  let visibleTdCount = 0;
  let visibleHkoCount = 0;
  let lastDtmVersion = -1;

  const sampleGroundOnce = (cam: Camera): number => {
    const ver = dtmCache.version;
    const hit = groundCache.get(cam.id);
    if (hit && hit.dtmVersion === ver) return hit.h;
    const dtm = dtmCache.sampleExaggeratedM(cam.lon, cam.lat, verticalExaggeration, relativeHeightM, 0);
    const h = dtm.level >= 0 && Number.isFinite(dtm.elevationM) ? Math.max(0, dtm.elevationM) : 0;
    groundCache.set(cam.id, { dtmVersion: ver, h });
    return h;
  };

  const computeCameraFocus = (): { lon: number; lat: number; altM: number } => {
    const cam = viewer.camera;
    const carto = cam.positionCartographic;
    if (!carto) return { lon: 114.1675, lat: 22.2905, altM: 2200 };
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const altM = Math.max(80, carto.height);
    const pitchDeg = Cesium.Math.toDegrees(cam.pitch);
    const tiltFactor = Math.max(0, Math.min(1, (pitchDeg + 90) / 70));
    const lookAheadM = Math.min(3600, altM * 0.85 * tiltFactor);
    const heading = cam.heading;
    return {
      lon: lon + (Math.sin(heading) * lookAheadM) / M_PER_LON_HK,
      lat: lat + (Math.cos(heading) * lookAheadM) / M_PER_LAT,
      altM,
    };
  };

  const screenScratch = new Cesium.Cartesian2();

  const clearPrimitives = () => {
    billboards.removeAll();
    stems.removeAll();
    visibleIds = [];
    visibleTdCount = 0;
    visibleHkoCount = 0;
  };

  const refreshVisibleCameras = () => {
    if (disposed || viewer.isDestroyed()) return;
    if (!userVisible || !masterVisible || byId.size === 0) {
      clearPrimitives();
      return;
    }

    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || viewer.container.clientWidth || 1440;
    const vh = canvas.clientHeight || viewer.container.clientHeight || 900;
    const focus = computeCameraFocus();
    const camPosWC = viewer.camera.positionWC;
    const camDirWC = viewer.camera.directionWC;

    // Stage 1: Geographic greedy separation — reserve slots for HKO weather cams + TD traffic cams
    const hkoCandidates = selectDeclutteredCameras(hkoCameras, focus.lat, focus.lon, focus.altM, 6);
    const tdCandidates = selectDeclutteredCameras(tdCameras, focus.lat, focus.lon, focus.altM, 34);
    const merged: Camera[] = [...hkoCandidates, ...tdCandidates];

    // Stage 2: Project DTM-cached positions to screen space & apply AABB decollision + toolbar safe zone
    interface ProjectedCamBox extends ScreenBox {
      cam: Camera;
      groundH: number;
      topPos: Cesium.Cartesian3;
      botPos: Cesium.Cartesian3;
    }

    const boxes: ProjectedCamBox[] = [];
    const sz = VEHICLE_ICON_DISPLAY_SIZE.cctv;
    for (const cam of merged) {
      const groundH = sampleGroundOnce(cam);
      const topH = groundH + CCTV_STEM_HEIGHT_M;
      const topPos = Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, topH);
      if (!isPointInFrontOfCamera(camPosWC, camDirWC, topPos)) continue;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, topPos, screenScratch);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue;
      if (win.y - sz.height < TOP_SAFE_PX || win.y > vh - BOTTOM_SAFE_PX) continue;
      const botPos = Cesium.Cartesian3.fromDegrees(cam.lon, cam.lat, groundH + 2);
      boxes.push({
        id: cam.id,
        x: win.x,
        y: win.y,
        width: sz.width,
        height: sz.height,
        cam,
        groundH,
        topPos,
        botPos,
      });
    }

    const accepted = filterNonOverlappingBoxes(boxes, vw, vh, 16).slice(0, MAX_VISIBLE_CCTV);

    billboards.removeAll();
    stems.removeAll();
    visibleIds = [];
    visibleTdCount = 0;
    visibleHkoCount = 0;

    const tdIcon = makeCctvBillboardIcon("td");
    const hkoIcon = makeCctvBillboardIcon("hko");

    for (const item of accepted) {
      const cam = item.cam;
      const pickId = formatCctvPickId(cam.id);
      const accentHex = cam.kind === "hko" ? "#a855f7" : "#22d3ee";

      billboards.add({
        id: pickId,
        position: item.topPos,
        image: cam.kind === "hko" ? hkoIcon : tdIcon,
        width: sz.width,
        height: sz.height,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        scaleByDistance,
        translucencyByDistance,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      stems.add({
        id: pickId,
        positions: [item.botPos, item.topPos],
        width: 1.4,
        material: Cesium.Material.fromType("Color", {
          color: Cesium.Color.fromCssColorString(accentHex).withAlpha(0.68),
        }),
      });

      visibleIds.push(cam.id);
      if (cam.kind === "hko") visibleHkoCount++;
      else visibleTdCount++;
    }
    lastDtmVersion = dtmCache.version;
  };

  let camTimer = 0;
  const scheduleRefresh = (delayMs: number) => {
    if (disposed || !userVisible || !masterVisible) return;
    window.clearTimeout(camTimer);
    camTimer = window.setTimeout(() => {
      if (!disposed) refreshVisibleCameras();
    }, delayMs);
  };

  const stopCamChanged = viewer.camera.changed.addEventListener(() => scheduleRefresh(280));
  const stopCamMoveEnd = viewer.camera.moveEnd.addEventListener(() => scheduleRefresh(90));

  return {
    setCameras(cameras) {
      tdCameras = cameras.td;
      hkoCameras = cameras.hko;
      byId.clear();
      for (const c of tdCameras) byId.set(c.id, c);
      for (const c of hkoCameras) byId.set(c.id, c);
      refreshVisibleCameras();
      scheduleRefresh(300);
    },
    setVisible(on) {
      if (userVisible === on) return;
      userVisible = on;
      refreshVisibleCameras();
    },
    isVisible: () => userVisible,
    setMasterVisible(on) {
      if (masterVisible === on) return;
      masterVisible = on;
      refreshVisibleCameras();
    },
    refreshHeightsFromDtm(force = false) {
      if (disposed || (!force && dtmCache.version === lastDtmVersion)) return;
      groundCache.clear();
      refreshVisibleCameras();
    },
    handlePick(pickedId) {
      const id = parseCctvPickId(pickedId);
      if (!id) return false;
      const cam = byId.get(id);
      if (!cam) return false;
      onSelectCamera(cam);
      return true;
    },
    isCctvPick(pickedId) {
      const id = parseCctvPickId(pickedId);
      return id !== null && byId.has(id);
    },
    getHoverInfo(pickedId) {
      const id = parseCctvPickId(pickedId);
      if (!id) return null;
      const cam = byId.get(id);
      if (!cam) return null;
      const tc = lang() === "tc";
      const op = cam.kind === "hko" ? (tc ? "天文台鏡頭" : "HKO Camera") : tc ? "運輸署鏡頭" : "TD Traffic Camera";
      const distPart = cam.district ? ` · ${cam.district}` : "";
      return {
        title: cam.name,
        subtitle: `${op}${distPart} · ${tc ? "點擊開啟快拍" : "Click for snapshot"}`,
        accentHex: cam.kind === "hko" ? "#a855f7" : "#22d3ee",
      };
    },
    clickCameraById(id) {
      const cam = byId.get(id);
      if (!cam) return false;
      onSelectCamera(cam);
      return true;
    },
    getVisibleCameraIds: () => [...visibleIds],
    getStats(): Cctv3dStats {
      return {
        totalCameras: byId.size,
        tdTotal: tdCameras.length,
        hkoTotal: hkoCameras.length,
        visibleCount: visibleIds.length,
        visibleTdCount,
        visibleHkoCount,
        visible: userVisible && masterVisible,
      };
    },
    dispose() {
      disposed = true;
      window.clearTimeout(camTimer);
      stopCamChanged();
      stopCamMoveEnd();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(stems);
      }
      groundCache.clear();
      byId.clear();
    },
  };
}

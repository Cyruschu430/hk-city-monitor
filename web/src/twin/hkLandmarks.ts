// hkLandmarks.ts — 3D-only Frosted Glass Landmark Billboards with Leader Pins, LOD & Declutter.
//
// Mounted exclusively inside CesiumJS 3D view (`cesiumTwin.ts`, never shown in 2.5D MapLibre).
// Features:
//   - Crisp 2x DPR frosted-glass pills with category accent dot, subtle hairline border & pointer
//   - Delicate translucent vertical leader pins anchored to real WGS84 coordinates & roof/deck heights
//   - Automatic distance + altitude LOD + top-toolbar/timeline safe-zone exclusion + AABB declutter
//   - Click any landmark pill to fly smoothly to its linked VIEWPOINTS preset or calibrated pose
//   - Bilingual (`tc` / `en`) live refresh via `onLangChange`

import * as Cesium from "cesium";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { CameraPose } from "../core/twinStore.ts";
import {
  HK_LANDMARKS,
  LANDMARK_CATEGORY_ACCENT,
  computeLandmarkVisibility,
  formatLandmarkPickId,
  getLandmarkById,
  parseLandmarkPickId,
  resolveLandmarkPose,
  type HkLandmarkDef,
  type LandmarkScreenCandidate,
} from "./hkLandmarksData.ts";

interface GlassSprite {
  url: string;
  widthCss: number;
  heightCss: number;
}

const spriteCache = new Map<string, GlassSprite>();

/** Draw a refined 2x retina frosted-glass pill sprite (quiet, crisp, non-intrusive). */
function makeGlassLandmarkSprite(lm: HkLandmarkDef, isTc: boolean): GlassSprite {
  const text = isTc ? lm.label.tc : lm.label.en;
  const accent = LANDMARK_CATEGORY_ACCENT[lm.category];
  const key = `${lm.id}:${isTc ? "tc" : "en"}:${text}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;

  const dpr = 2;
  const fontCss = isTc
    ? "600 11.5px 'Noto Sans TC', 'PingFang HK', 'Microsoft JhengHei', sans-serif"
    : "600 11px 'Inter', 'Segoe UI', system-ui, sans-serif";

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  let textW = text.length * (isTc ? 12 : 7);
  if (mctx) {
    mctx.font = fontCss;
    textW = Math.ceil(mctx.measureText(text).width);
  }

  const padLeft = 18; // jewel dot + gap
  const padRight = 10;
  const pillW = Math.max(52, Math.min(148, padLeft + textW + padRight));
  const pillH = 22;
  const caretH = 5;
  const pad = 4; // drop shadow breathing room

  const widthCss = pillW + pad * 2;
  const heightCss = pillH + caretH + pad * 2;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(widthCss * dpr);
  canvas.height = Math.round(heightCss * dpr);
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.scale(dpr, dpr);
    const x = pad;
    const y = pad;
    const r = pillH * 0.5;

    // Soft ambient drop shadow
    ctx.save();
    ctx.shadowColor = "rgba(2, 8, 20, 0.55)";
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2;

    // Translucent dark frosted-glass fill
    ctx.beginPath();
    ctx.roundRect(x, y, pillW, pillH, r);
    const bgGrad = ctx.createLinearGradient(x, y, x, y + pillH);
    bgGrad.addColorStop(0, "rgba(13, 24, 42, 0.78)");
    bgGrad.addColorStop(1, "rgba(6, 13, 26, 0.70)");
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.restore();

    // Subtle top specular glass sheen
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x + 1, y + 1, pillW - 2, pillH * 0.52, [r - 1, r - 1, 2, 2]);
    const sheen = ctx.createLinearGradient(x, y, x, y + pillH * 0.55);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.16)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0.0)");
    ctx.fillStyle = sheen;
    ctx.fill();
    ctx.restore();

    // Fine 1px frosted glass rim
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, pillW - 1, pillH - 1, r);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(176, 218, 255, 0.36)";
    ctx.stroke();

    // Tiny pointer caret connecting seamlessly into the vertical leader pin
    const cx = x + pillW * 0.5;
    ctx.beginPath();
    ctx.moveTo(cx - 4, y + pillH - 0.5);
    ctx.lineTo(cx + 4, y + pillH - 0.5);
    ctx.lineTo(cx, y + pillH + caretH - 0.5);
    ctx.closePath();
    ctx.fillStyle = "rgba(148, 210, 255, 0.58)";
    ctx.fill();

    // Category jewel dot with soft halo
    const dotX = x + 10.5;
    const dotY = y + pillH * 0.5;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = `${accent}33`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(dotX, dotY, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();

    // Crisp fine label text
    ctx.fillStyle = "rgba(241, 247, 255, 0.94)";
    ctx.font = fontCss;
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + padLeft, y + pillH * 0.5 + 0.5, pillW - padLeft - padRight + 2);
  }

  const sprite: GlassSprite = {
    url: canvas.toDataURL("image/png"),
    widthCss,
    heightCss,
  };
  spriteCache.set(key, sprite);
  return sprite;
}

interface LandmarkRuntimeEntry {
  def: HkLandmarkDef;
  pickId: string;
  anchorPos: Cesium.Cartesian3;
  tipPos: Cesium.Cartesian3;
  billboard: Cesium.Billboard;
  pin: Cesium.Polyline;
  dot: Cesium.PointPrimitive;
  widthCss: number;
  heightCss: number;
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
  const billboards = viewer.scene.primitives.add(
    new Cesium.BillboardCollection({ scene: viewer.scene }),
  ) as Cesium.BillboardCollection;
  const pins = viewer.scene.primitives.add(new Cesium.PolylineCollection()) as Cesium.PolylineCollection;
  const anchorDots = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection()) as Cesium.PointPrimitiveCollection;

  const scaleByDist = new Cesium.NearFarScalar(600, 1.0, 18_000, 0.78);
  const translucencyByDist = new Cesium.NearFarScalar(900, 0.96, 22_000, 0.72);

  const entries: LandmarkRuntimeEntry[] = [];
  let masterVisible = true;
  let disposed = false;
  let visibleIds: string[] = [];

  const buildEntries = () => {
    const isTc = lang() === "tc";
    for (const lm of HK_LANDMARKS) {
      const pickId = formatLandmarkPickId(lm.id);
      const anchorPos = Cesium.Cartesian3.fromDegrees(lm.lon, lm.lat, lm.anchorAltM);
      const tipPos = Cesium.Cartesian3.fromDegrees(lm.lon, lm.lat, lm.anchorAltM + lm.pinHeightM);
      const sprite = makeGlassLandmarkSprite(lm, isTc);
      const accent = Cesium.Color.fromCssColorString(LANDMARK_CATEGORY_ACCENT[lm.category]);

      const billboard = billboards.add({
        id: pickId,
        position: tipPos,
        image: sprite.url,
        width: sprite.widthCss,
        height: sprite.heightCss,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        scaleByDistance: scaleByDist,
        translucencyByDistance: translucencyByDist,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        show: false,
      });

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
        color: accent.withAlpha(0.90),
        outlineColor: Cesium.Color.WHITE.withAlpha(0.75),
        outlineWidth: 1,
        disableDepthTestDistance: 3500,
        show: false,
      });

      entries.push({
        def: lm,
        pickId,
        anchorPos,
        tipPos,
        billboard,
        pin,
        dot,
        widthCss: sprite.widthCss,
        heightCss: sprite.heightCss,
      });
    }
  };

  buildEntries();

  const refreshLanguage = () => {
    if (disposed || viewer.isDestroyed()) return;
    const isTc = lang() === "tc";
    for (const e of entries) {
      const sprite = makeGlassLandmarkSprite(e.def, isTc);
      e.billboard.image = sprite.url;
      e.billboard.width = sprite.widthCss;
      e.billboard.height = sprite.heightCss;
      e.widthCss = sprite.widthCss;
      e.heightCss = sprite.heightCss;
    }
    updateVisibility(true);
  };
  onLangChange(refreshLanguage);

  // Scratch objects & throttled camera-driven visibility update (zero per-frame allocations)
  const screenScratch = new Cesium.Cartesian2();
  const candidatesScratch: LandmarkScreenCandidate[] = [];
  let lastUpdateMs = 0;

  const updateVisibility = (force = false) => {
    if (viewer.isDestroyed()) return;
    if (!masterVisible) {
      if (visibleIds.length > 0) {
        for (const e of entries) {
          e.billboard.show = false;
          e.pin.show = false;
          e.dot.show = false;
        }
        visibleIds = [];
      }
      return;
    }

    const nowMs = performance.now();
    if (!force && nowMs - lastUpdateMs < 95) return;
    lastUpdateMs = nowMs;

    const canvas = viewer.scene.canvas;
    const vw = canvas.clientWidth || canvas.width;
    const vh = canvas.clientHeight || canvas.height;
    const camPos = viewer.camera.positionWC;
    const camAltM = viewer.camera.positionCartographic?.height ?? 2200;

    candidatesScratch.length = 0;
    for (const e of entries) {
      const distM = Cesium.Cartesian3.distance(camPos, e.tipPos);
      if (distM > e.def.maxDistM) continue;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos, screenScratch);
      if (!win) continue;
      // Reject points behind camera clip plane
      if (win.x < -200 || win.x > vw + 200 || win.y < -200 || win.y > vh + 200) continue;

      candidatesScratch.push({
        id: e.def.id,
        tier: e.def.tier,
        priority: e.def.priority,
        maxDistM: e.def.maxDistM,
        distM,
        screenX: win.x,
        screenY: win.y,
        widthPx: e.widthCss,
        heightPx: e.heightCss,
      });
    }

    const accepted = computeLandmarkVisibility(candidatesScratch, vw, vh, camAltM);
    const nextIds: string[] = [];
    for (const e of entries) {
      const show = accepted.has(e.def.id);
      e.billboard.show = show;
      e.pin.show = show;
      e.dot.show = show;
      if (show) nextIds.push(e.def.id);
    }
    visibleIds = nextIds;
  };

  const stopCameraChanged = viewer.camera.changed.addEventListener(() => updateVisibility(false));
  const stopMoveEnd = viewer.camera.moveEnd.addEventListener(() => updateVisibility(true));
  // One-time refresh after first scene render so initial pose projects accurately
  let initialSynced = false;
  const stopPostRender = viewer.scene.postRender.addEventListener(() => {
    if (!initialSynced) {
      initialSynced = true;
      updateVisibility(true);
    }
  });

  const clickById = (id: string): boolean => {
    const lm = getLandmarkById(id);
    if (!lm) return false;
    const pose = resolveLandmarkPose(lm);
    onFlyTo(pose, lm);
    return true;
  };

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
      updateVisibility(true);
    },
    handlePick,
    isLandmarkPick: (pickedId: unknown) => parseLandmarkPickId(pickedId) !== null,
    clickById,
    projectToScreen(id: string) {
      const e = entries.find((x) => x.def.id === id);
      if (!e || !e.billboard.show) return null;
      const win = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, e.tipPos);
      if (!win) return null;
      // Return click point near the center of the glass pill (just above the tipPos bottom origin)
      return { x: Math.round(win.x), y: Math.round(win.y - e.heightCss * 0.5) };
    },
    dispose() {
      disposed = true;
      stopCameraChanged();
      stopMoveEnd();
      stopPostRender();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(pins);
        viewer.scene.primitives.remove(anchorDots);
      }
    },
  };
}

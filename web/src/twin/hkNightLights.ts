// hkNightLights.ts — Cached night-only street-light glow layer for CesiumJS 3D view.
//
// Samples warm sodium/LED street-light positions every ~40 m along official TD road geometry
// (`traffic_roads.geojson`), strictly capped at <= 4,000 points, rendered in a SINGLE GPU
// `PointPrimitiveCollection` draw call (`BlendOption.TRANSLUCENT`) with distance scaling & fade.
// Heights are sampled once from `DtmGridCache` (with vertical exaggeration + road/flyover offset)
// and re-cached only when newer DTM tiles finish streaming — ZERO per-frame computation.

import * as Cesium from "cesium";
import { sharedDtmCache, type DtmGridCache } from "./dtmGrid.ts";
import { sampleStreetLightPoints, type SampledStreetLight } from "./hkRoadLogic.ts";

export interface HkNightLightsHandle {
  setRoadGeometry(fc: GeoJSON.FeatureCollection | null): void;
  setIntensity(intensity: number): void;
  refreshHeightsFromDtm(force?: boolean): void;
  getPointCount(): number;
  isVisible(): boolean;
  dispose(): void;
}

const MAX_STREET_LIGHTS = 4000;
const LAMP_SPACING_M = 40;

export function createHkNightLights(
  viewer: Cesium.Viewer,
  opts?: {
    dtmCache?: DtmGridCache;
    verticalExaggeration?: number;
    relativeHeightM?: number;
  },
): HkNightLightsHandle {
  const dtmCache = opts?.dtmCache ?? sharedDtmCache;
  const verticalExaggeration = opts?.verticalExaggeration ?? 1.0;
  const relativeHeightM = opts?.relativeHeightM ?? 0.0;

  const collection = viewer.scene.primitives.add(
    new Cesium.PointPrimitiveCollection({
      blendOption: Cesium.BlendOption.TRANSLUCENT,
    }),
  ) as Cesium.PointPrimitiveCollection;
  collection.show = false;

  const scaleByDistance = new Cesium.NearFarScalar(350, 1.45, 12_000, 0.42);
  const translucencyByDistance = new Cesium.NearFarScalar(400, 0.96, 15_000, 0.14);
  const distanceDisplayCondition = new Cesium.DistanceDisplayCondition(0, 18_000);

  let sampled: SampledStreetLight[] = [];
  let points: Cesium.PointPrimitive[] = [];
  let pointLevels: Int8Array = new Int8Array(0);
  let lastDtmVersion = -1;
  let lastIntensity = 0;
  let disposed = false;

  const computeLampHeightM = (lamp: SampledStreetLight): { heightM: number; level: number } => {
    const hit = dtmCache.sampleExaggeratedM(
      lamp.lon,
      lamp.lat,
      verticalExaggeration,
      relativeHeightM,
      0,
    );
    const heightM = Math.max(lamp.minAbsHeightM, hit.elevationM + lamp.groundOffsetM);
    return { heightM, level: hit.level };
  };

  const makeLampColors = (lamp: SampledStreetLight, intensity: number) => {
    const a = Math.max(0, Math.min(1, intensity));
    // Warm HK sodium-amber / warm-white LED palette variation
    const coreR = 1.0;
    const coreG = 0.84 + lamp.warmVariant * 0.12;
    const coreB = 0.50 + lamp.warmVariant * 0.24;
    const haloR = 1.0;
    const haloG = 0.62 + lamp.warmVariant * 0.12;
    const haloB = 0.20 + lamp.warmVariant * 0.14;
    return {
      core: new Cesium.Color(coreR, coreG, coreB, Math.min(0.98, 0.94 * a)),
      halo: new Cesium.Color(haloR, haloG, haloB, Math.min(0.46, 0.34 * a)),
    };
  };

  const rebuildCollection = () => {
    if (disposed || viewer.isDestroyed()) return;
    collection.removeAll();
    points = [];
    pointLevels = new Int8Array(sampled.length);

    if (sampled.length === 0) {
      collection.show = false;
      return;
    }

    const alphaLevel = Math.max(0.05, lastIntensity);
    for (let i = 0; i < sampled.length; i++) {
      const lamp = sampled[i]!;
      const { heightM, level } = computeLampHeightM(lamp);
      pointLevels[i] = level;
      const { core, halo } = makeLampColors(lamp, alphaLevel);
      const pt = collection.add({
        position: Cesium.Cartesian3.fromDegrees(lamp.lon, lamp.lat, heightM),
        pixelSize: lamp.isMajor ? 3.8 : 2.9,
        color: core,
        outlineColor: halo,
        outlineWidth: lamp.isMajor ? 5.6 : 4.2,
        scaleByDistance,
        translucencyByDistance,
        distanceDisplayCondition,
      });
      points.push(pt);
    }

    lastDtmVersion = dtmCache.version;
    collection.show = lastIntensity > 0.01 && points.length > 0;
  };

  const refreshHeightsFromDtm = (force = false) => {
    if (disposed || viewer.isDestroyed() || sampled.length === 0 || points.length !== sampled.length) return;
    if (!force && dtmCache.version === lastDtmVersion) return;

    const posScratch = new Cesium.Cartesian3();
    for (let i = 0; i < sampled.length; i++) {
      const lamp = sampled[i]!;
      const { heightM, level } = computeLampHeightM(lamp);
      if (!force && level <= pointLevels[i]!) continue;
      pointLevels[i] = level;
      Cesium.Cartesian3.fromDegrees(lamp.lon, lamp.lat, heightM, Cesium.Ellipsoid.WGS84, posScratch);
      points[i]!.position = Cesium.Cartesian3.clone(posScratch);
    }
    lastDtmVersion = dtmCache.version;
  };

  let lastAppliedAlpha = -1;
  const setIntensity = (intensity: number) => {
    if (disposed || viewer.isDestroyed()) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(intensity) ? intensity : 0));
    lastIntensity = clamped;
    const visible = clamped > 0.01 && points.length > 0;
    collection.show = visible;
    if (!visible) return;

    // Only touch point colors when intensity changes meaningfully (e.g. twilight timeline scrub)
    if (Math.abs(clamped - lastAppliedAlpha) < 0.04) return;
    lastAppliedAlpha = clamped;
    for (let i = 0; i < points.length; i++) {
      const lamp = sampled[i]!;
      const { core, halo } = makeLampColors(lamp, clamped);
      points[i]!.color = core;
      points[i]!.outlineColor = halo;
    }
  };

  const setRoadGeometry = (fc: GeoJSON.FeatureCollection | null) => {
    if (disposed || viewer.isDestroyed()) return;
    // Cache road lamp positions once — never recomputed on live 2-min speed updates if already built
    if (sampled.length > 0 && fc && fc.features.length > 0) return;
    sampled = fc ? sampleStreetLightPoints(fc, LAMP_SPACING_M, MAX_STREET_LIGHTS) : [];
    lastAppliedAlpha = -1;
    rebuildCollection();
  };

  return {
    setRoadGeometry,
    setIntensity,
    refreshHeightsFromDtm,
    getPointCount: () => points.length,
    isVisible: () => Boolean(collection.show && points.length > 0),
    dispose() {
      disposed = true;
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(collection);
      }
      points = [];
      sampled = [];
    },
  };
}

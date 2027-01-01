// mtrRailway3d.ts — 3D Photorealistic MTR Railway Network Overlay for CesiumJS.
//
// Renders Hong Kong's curved MTR heavy-rail tracks from the existing 2.5D GeoJSON
// (`data/mtr_lines.json` + `data/mtr_stations.json`):
//   - Surface & elevated viaduct tracks: crisp solid 3D lines coloured by official MTR line colour
//   - Underground tunnel sections: semi-transparent dashed 3D lines with `depthFailAppearance` so
//     tunnels read subtly beneath the city and glow vividly during MTR F2 80% transparency X-ray
//   - Absolute 3D heights sampled ONCE from cached `DtmGridCache` (ZERO `clampToGround`,
//     ZERO per-frame `globe.getHeight()`, ZERO per-frame CPU overhead).

import * as Cesium from "cesium";
import type { MtrStationsData } from "../lib/parsers.ts";
import { sharedDtmCache, type DtmGridCache } from "./dtmGrid.ts";
import { buildPreparedMtrTrackSegments, type PreparedMtrTrackSegment } from "./mtrRailway3dData.ts";

export interface MtrRailway3dStats {
  totalSegments: number;
  surfaceSegments: number;
  tunnelSegments: number;
  primitiveCount: number;
  visible: boolean;
  xrayBoost: boolean;
  dtmVersion: number;
}

export interface MtrRailway3dHandle {
  setVisible(on: boolean): void;
  isVisible(): boolean;
  /** Boost underground tunnel dash visibility while tracking an MTR train (F2 80% transparent). */
  setXrayBoost(on: boolean): void;
  refreshHeightsFromDtm(force?: boolean): void;
  getStats(): MtrRailway3dStats;
  dispose(): void;
}

interface TunnelMaterialEntry {
  baseColor: Cesium.Color;
  normalMat: Cesium.Material;
  depthFailMat: Cesium.Material;
}

export function createMtrRailway3d(
  viewer: Cesium.Viewer,
  opts?: {
    dtmCache?: DtmGridCache;
    verticalExaggeration?: number;
    relativeHeightM?: number;
    initialVisible?: boolean;
  },
): MtrRailway3dHandle {
  const dtmCache = opts?.dtmCache ?? sharedDtmCache;
  const verticalExaggeration = opts?.verticalExaggeration ?? 1.0;
  const relativeHeightM = opts?.relativeHeightM ?? 0.0;

  let visible = opts?.initialVisible ?? true;
  let xrayBoost = false;
  let disposed = false;
  let segments: PreparedMtrTrackSegment[] = [];
  let surfaceSegmentsCount = 0;
  let tunnelSegmentsCount = 0;
  let lastBuildDtmVersion = -1;

  let primitives: Cesium.Primitive[] = [];
  let tunnelMaterials: TunnelMaterialEntry[] = [];

  const clearPrimitives = () => {
    if (!viewer.isDestroyed()) {
      for (const p of primitives) {
        viewer.scene.primitives.remove(p);
      }
    }
    primitives = [];
    tunnelMaterials = [];
  };

  const applyTunnelAlpha = () => {
    const normalAlpha = xrayBoost ? 0.92 : 0.62;
    const depthFailAlpha = xrayBoost ? 0.78 : 0.34;
    for (const entry of tunnelMaterials) {
      if (entry.normalMat.uniforms?.color) {
        entry.normalMat.uniforms.color = entry.baseColor.withAlpha(normalAlpha);
      }
      if (entry.depthFailMat.uniforms?.color) {
        entry.depthFailMat.uniforms.color = entry.baseColor.withAlpha(depthFailAlpha);
      }
    }
  };

  const sampleSegmentCartesian = (seg: PreparedMtrTrackSegment): Cesium.Cartesian3[] => {
    const flat: number[] = new Array(seg.coords.length * 3);
    for (let i = 0; i < seg.coords.length; i++) {
      const [lon, lat] = seg.coords[i]!;
      const dtm = dtmCache.sampleExaggeratedM(lon, lat, verticalExaggeration, relativeHeightM, 0);
      const baseH = dtm.level >= 0 ? Math.max(0, dtm.elevationM) : 0;
      const h = seg.underground
        ? Math.max(seg.minAbsHeightM, baseH + seg.groundOffsetM)
        : Math.max(seg.minAbsHeightM, baseH + seg.groundOffsetM);
      flat[i * 3] = lon;
      flat[i * 3 + 1] = lat;
      flat[i * 3 + 2] = h;
    }
    return Cesium.Cartesian3.fromDegreesArrayHeights(flat);
  };

  const rebuildPrimitives = (force = false) => {
    if (disposed || viewer.isDestroyed() || segments.length === 0) return;
    if (!force && lastBuildDtmVersion === dtmCache.version && primitives.length > 0) return;
    lastBuildDtmVersion = dtmCache.version;

    clearPrimitives();

    const surfaceInstances: Cesium.GeometryInstance[] = [];
    const tunnelsByColor = new Map<string, Cesium.GeometryInstance[]>();

    for (const seg of segments) {
      const positions = sampleSegmentCartesian(seg);
      if (positions.length < 2) continue;

      if (!seg.underground) {
        const col = Cesium.Color.fromCssColorString(seg.colorHex).withAlpha(0.95);
        surfaceInstances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.PolylineGeometry({
              positions,
              width: seg.grade === "elevated" ? 5.0 : 4.4,
              vertexFormat: Cesium.PolylineColorAppearance.VERTEX_FORMAT,
              arcType: Cesium.ArcType.NONE,
            }),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(col),
            },
          }),
        );
      } else {
        const key = seg.colorHex.toLowerCase();
        let list = tunnelsByColor.get(key);
        if (!list) {
          list = [];
          tunnelsByColor.set(key, list);
        }
        list.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.PolylineGeometry({
              positions,
              width: 3.8,
              vertexFormat: Cesium.PolylineMaterialAppearance.VERTEX_FORMAT,
              arcType: Cesium.ArcType.NONE,
            }),
          }),
        );
      }
    }

    // 1 single batched draw call for all surface + elevated MTR tracks across all 10 lines
    if (surfaceInstances.length > 0) {
      const surfacePrim = new Cesium.Primitive({
        geometryInstances: surfaceInstances,
        appearance: new Cesium.PolylineColorAppearance({ translucent: true }),
        asynchronous: false,
        allowPicking: false,
        show: visible,
      });
      viewer.scene.primitives.add(surfacePrim);
      primitives.push(surfacePrim);
    }

    // Batched dashed semi-transparent primitives per line colour for underground tunnels
    const normalAlpha = xrayBoost ? 0.92 : 0.62;
    const depthFailAlpha = xrayBoost ? 0.78 : 0.34;
    for (const [hex, instances] of tunnelsByColor.entries()) {
      const baseColor = Cesium.Color.fromCssColorString(hex);
      const normalMat = Cesium.Material.fromType("PolylineDash", {
        color: baseColor.withAlpha(normalAlpha),
        gapColor: Cesium.Color.TRANSPARENT,
        dashLength: 20,
        dashPattern: 255,
      });
      const depthFailMat = Cesium.Material.fromType("PolylineDash", {
        color: baseColor.withAlpha(depthFailAlpha),
        gapColor: Cesium.Color.TRANSPARENT,
        dashLength: 20,
        dashPattern: 255,
      });
      const tunnelPrim = new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PolylineMaterialAppearance({
          material: normalMat,
          translucent: true,
        }),
        depthFailAppearance: new Cesium.PolylineMaterialAppearance({
          material: depthFailMat,
          translucent: true,
        }),
        asynchronous: false,
        allowPicking: false,
        show: visible,
      });
      viewer.scene.primitives.add(tunnelPrim);
      primitives.push(tunnelPrim);
      tunnelMaterials.push({ baseColor, normalMat, depthFailMat });
    }
  };

  // Lazily fetch static 2.5D MTR track & station JSON once (no runtime external API calls)
  void Promise.all([
    fetch("data/mtr_lines.json").then((r) => (r.ok ? (r.json() as Promise<GeoJSON.FeatureCollection>) : null)).catch(() => null),
    fetch("data/mtr_stations.json").then((r) => (r.ok ? (r.json() as Promise<MtrStationsData>) : null)).catch(() => null),
  ]).then(([linesFc, stationsData]) => {
    if (disposed || viewer.isDestroyed() || !linesFc) return;
    segments = buildPreparedMtrTrackSegments(linesFc, stationsData);
    surfaceSegmentsCount = segments.filter((s) => !s.underground).length;
    tunnelSegmentsCount = segments.length - surfaceSegmentsCount;
    rebuildPrimitives(true);
  });

  return {
    setVisible(on) {
      visible = on;
      for (const p of primitives) p.show = on;
    },
    isVisible: () => visible,
    setXrayBoost(on) {
      if (xrayBoost === on) return;
      xrayBoost = on;
      applyTunnelAlpha();
    },
    refreshHeightsFromDtm(force = false) {
      if (disposed || segments.length === 0) return;
      if (!force && dtmCache.version === lastBuildDtmVersion) return;
      rebuildPrimitives(true);
    },
    getStats(): MtrRailway3dStats {
      return {
        totalSegments: segments.length,
        surfaceSegments: surfaceSegmentsCount,
        tunnelSegments: tunnelSegmentsCount,
        primitiveCount: primitives.length,
        visible,
        xrayBoost,
        dtmVersion: dtmCache.version,
      };
    },
    dispose() {
      disposed = true;
      clearPrimitives();
      segments = [];
    },
  };
}

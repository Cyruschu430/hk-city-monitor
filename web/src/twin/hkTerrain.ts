// hkTerrain.ts — Lightweight 65x65 Esri WorldElevation3D/Terrain3D DTM provider for CesiumJS
// with real oct-encoded per-vertex ECEF normals for solar mountain relief & shared DTM height cache.
//
// Esri's public keyless Terrain3D ImageServer delivers 257x257 LERC tiles up to LOD 15
// (~17m post spacing across Hong Kong). Downsampling each decoded LERC grid to 65x65
// (8,192 triangles, exact edge alignment) cuts geometry 16x and aligns imagery 1:1 with
// terrain tiles. Converting the 65x65 grid to `QuantizedMeshTerrainData` with computed
// oct-encoded vertex normals unlocks Cesium's native `ENABLE_VERTEX_LIGHTING` real-time
// solar mountain shading (zero fake lights) while caching each decoded grid in `sharedDtmCache`
// for O(1) absolute height queries by 3D traffic flow and night street lights.

import * as Cesium from "cesium";
import Lerc from "lerc";
import {
  DTM_GRID_SIZE,
  buildQuantizedMeshBuffers,
  downsampleHeightmap,
  sharedDtmCache,
  type DtmGridCache,
} from "./dtmGrid.ts";

export const WORLD_TERRAIN_URL =
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";

const ALL_CHILDREN = 15;

export function createHkTerrainProvider(
  baseUrl = WORLD_TERRAIN_URL,
  maxLevel = 15,
  dtmCache: DtmGridCache = sharedDtmCache,
): Cesium.TerrainProvider {
  const cleanUrl = baseUrl.replace(/\/+$/, "");
  const tilingScheme = new Cesium.WebMercatorTilingScheme();
  const ellipsoid = tilingScheme.ellipsoid;
  const credit = new Cesium.Credit("Powered by Esri — World Elevation 3D");
  const errorEvent = new Cesium.Event();
  const levelZeroMaxError = Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
    ellipsoid,
    DTM_GRID_SIZE,
    tilingScheme.getNumberOfXTilesAtLevel(0),
  );
  const occluder = new Cesium.EllipsoidalOccluder(ellipsoid, Cesium.Cartesian3.ZERO);

  const provider = {
    tilingScheme,
    credit,
    errorEvent,
    hasWaterMask: false,
    hasVertexNormals: true,
    availability: undefined,

    getLevelMaximumGeometricError(level: number): number {
      return levelZeroMaxError / (1 << level);
    },

    getTileDataAvailable(_x: number, _y: number, level: number): boolean {
      return level <= maxLevel;
    },

    loadTileDataAvailability(): undefined {
      return undefined;
    },

    requestTileGeometry(
      x: number,
      y: number,
      level: number,
      request?: Cesium.Request,
    ): Promise<Cesium.TerrainData> | undefined {
      const resource = new Cesium.Resource({
        url: `${cleanUrl}/tile/${level}/${y}/${x}`,
        request,
      });
      const bufPromise = resource.fetchArrayBuffer();
      if (!bufPromise) return undefined;

      return bufPromise.then((buffer) => {
        if (!buffer || buffer.byteLength < 32) {
          throw new Error(`Empty Terrain3D tile ${level}/${y}/${x}`);
        }
        const decoded = Lerc.decode(buffer);
        const band = decoded.pixels[0];
        if (!band) {
          throw new Error(`Invalid LERC band for tile ${level}/${y}/${x}`);
        }
        const noData = decoded.statistics?.[0]?.noDataValue;
        const grid = downsampleHeightmap(band, decoded.width, decoded.height, noData, DTM_GRID_SIZE);

        // Cache decoded raw DTM grid for O(1) absolute elevation queries (traffic flow & street lights)
        dtmCache.setTile(level, x, y, grid, DTM_GRID_SIZE);

        const rect = tilingScheme.tileXYToRectangle(x, y, level);
        const mesh = buildQuantizedMeshBuffers(
          grid,
          DTM_GRID_SIZE,
          rect.west,
          rect.south,
          rect.east,
          rect.north,
        );

        const geomError = levelZeroMaxError / (1 << level);
        const skirtHeight = Math.max(20.0, Math.min(2500.0, geomError * 5.0));
        const boundingSphere = Cesium.BoundingSphere.fromRectangle3D(rect, ellipsoid, mesh.maximumHeight);

        const centerLon = (rect.west + rect.east) * 0.5;
        const centerLat = (rect.south + rect.north) * 0.5;
        const cornerPoints = [
          Cesium.Cartesian3.fromRadians(rect.west, rect.south, mesh.maximumHeight, ellipsoid),
          Cesium.Cartesian3.fromRadians(rect.east, rect.south, mesh.maximumHeight, ellipsoid),
          Cesium.Cartesian3.fromRadians(rect.west, rect.north, mesh.maximumHeight, ellipsoid),
          Cesium.Cartesian3.fromRadians(rect.east, rect.north, mesh.maximumHeight, ellipsoid),
          Cesium.Cartesian3.fromRadians(centerLon, centerLat, mesh.maximumHeight, ellipsoid),
        ];
        const horizonOcclusionPoint =
          occluder.computeHorizonCullingPoint(
            Cesium.Cartesian3.fromRadians(centerLon, centerLat, mesh.maximumHeight, ellipsoid),
            cornerPoints,
          ) ?? Cesium.Cartesian3.fromRadians(centerLon, centerLat, mesh.maximumHeight + 50, ellipsoid);

        return new Cesium.QuantizedMeshTerrainData({
          quantizedVertices: mesh.quantizedVertices,
          indices: mesh.indices,
          minimumHeight: mesh.minimumHeight,
          maximumHeight: mesh.maximumHeight,
          boundingSphere,
          horizonOcclusionPoint,
          westIndices: mesh.westIndices,
          southIndices: mesh.southIndices,
          eastIndices: mesh.eastIndices,
          northIndices: mesh.northIndices,
          westSkirtHeight: skirtHeight,
          southSkirtHeight: skirtHeight,
          eastSkirtHeight: skirtHeight,
          northSkirtHeight: skirtHeight,
          childTileMask: level < maxLevel ? ALL_CHILDREN : 0,
          encodedNormals: mesh.encodedNormals,
        });
      });
    },
  };

  return provider as unknown as Cesium.TerrainProvider;
}

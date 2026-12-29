// hkTerrain.ts — Lightweight 65×65 Esri WorldElevation3D/Terrain3D DTM provider for CesiumJS.
//
// Esri's public keyless Terrain3D ImageServer delivers 257×257 LERC tiles up to LOD 15
// (~17m post spacing across Hong Kong). Standard ArcGISTiledElevationTerrainProvider
// tessellates all 257×257 vertices (131,072 triangles per tile) and forces Cesium to
// download 16 World_Imagery tiles per terrain tile. Downsampling each decoded LERC grid
// to 65×65 (8,192 triangles, exact edge alignment) cuts geometry 16× and aligns imagery
// 1:1 with terrain tiles for rapid, crisp DTM streaming on all GPUs.

import * as Cesium from "cesium";
import Lerc from "lerc";
import { DTM_GRID_SIZE, downsampleHeightmap } from "./dtmGrid.ts";

export const WORLD_TERRAIN_URL =
  "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";

const ALL_CHILDREN = 15;

export function createHkTerrainProvider(
  baseUrl = WORLD_TERRAIN_URL,
  maxLevel = 15,
): Cesium.TerrainProvider {
  const cleanUrl = baseUrl.replace(/\/+$/, "");
  const tilingScheme = new Cesium.WebMercatorTilingScheme();
  const credit = new Cesium.Credit("Powered by Esri — World Elevation 3D");
  const errorEvent = new Cesium.Event();
  const levelZeroMaxError = Cesium.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
    tilingScheme.ellipsoid,
    DTM_GRID_SIZE,
    tilingScheme.getNumberOfXTilesAtLevel(0),
  );
  const structure = {
    heightScale: 1.0,
    heightOffset: 0.0,
    elementsPerHeight: 1,
    stride: 1,
    elementMultiplier: 1.0,
    isBigEndian: false,
  };

  const provider = {
    tilingScheme,
    credit,
    errorEvent,
    hasWaterMask: false,
    hasVertexNormals: false,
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
        return new Cesium.HeightmapTerrainData({
          buffer: grid,
          width: DTM_GRID_SIZE,
          height: DTM_GRID_SIZE,
          childTileMask: level < maxLevel ? ALL_CHILDREN : 0,
          structure,
          encoding: Cesium.HeightmapEncoding.NONE,
        });
      });
    },
  };

  return provider as unknown as Cesium.TerrainProvider;
}

// dtmGrid.ts — Pure heightmap downsampling & sanitization for 3D DTM terrain tiles.
//
// Esri WorldElevation3D/Terrain3D serves 257×257 LERC elevation grids (131,072 tris/tile).
// Downsampling with exact edge-preserving stride (257→65) cuts mesh geometry by 16×
// (4,225 verts / 8,192 tris) while keeping tile borders identical across neighbours so
// adjacent tiles stitch with zero cracks, and aligns WebMercator imagery 1:1.

export const DTM_GRID_SIZE = 65;

const MIN_VALID_ELEV_M = -500;
const MAX_VALID_ELEV_M = 9000;

/**
 * Downsample a decoded DTM heightmap (typically 257×257) to an edge-preserving
 * `targetSize × targetSize` Float32Array (default 65×65) with noData / NaN
 * samples clamped safely to sea level (0 m).
 */
export function downsampleHeightmap(
  pixels: ArrayLike<number>,
  srcW: number,
  srcH: number,
  noDataValue?: number,
  targetSize = DTM_GRID_SIZE,
): Float32Array {
  const out = new Float32Array(targetSize * targetSize);
  if (srcW < 2 || srcH < 2 || targetSize < 2) return out;

  const scaleX = (srcW - 1) / (targetSize - 1);
  const scaleY = (srcH - 1) / (targetSize - 1);

  for (let r = 0; r < targetSize; r++) {
    const sy = Math.min(srcH - 1, Math.round(r * scaleY));
    const rowOff = sy * srcW;
    const dstOff = r * targetSize;
    for (let c = 0; c < targetSize; c++) {
      const sx = Math.min(srcW - 1, Math.round(c * scaleX));
      const v = pixels[rowOff + sx] ?? 0;
      const isNoData =
        !Number.isFinite(v) ||
        v < MIN_VALID_ELEV_M ||
        v > MAX_VALID_ELEV_M ||
        (noDataValue !== undefined && Number.isFinite(noDataValue) && Math.abs(v - noDataValue) < 1e-3);
      out[dstOff + c] = isNoData ? 0 : v;
    }
  }
  return out;
}

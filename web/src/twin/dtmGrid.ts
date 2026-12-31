// dtmGrid.ts — Pure heightmap downsampling, sanitization, DTM tile cache, and
// quantized-mesh vertex-normal builder for 3D DTM terrain tiles.
//
// Pure TypeScript (zero DOM / Cesium runtime dependency) so unit tests run directly under Node.
//
// Esri WorldElevation3D/Terrain3D serves 257x257 LERC elevation grids (131,072 tris/tile).
// Downsampling with exact edge-preserving stride (257->65) cuts mesh geometry by 16x
// (4,225 verts / 8,192 tris) while keeping tile borders identical across neighbours so
// adjacent tiles stitch with zero cracks, aligns WebMercator imagery 1:1, and feeds both:
//   1. Oct-encoded per-vertex ECEF normals for real-time solar mountain relief shading.
//   2. A fast in-memory WebMercator DTM height cache (`DtmGridCache`) so 3D traffic flow
//      and night street lights sample absolute DTM elevations once without clampToGround
//      or per-frame `globe.getHeight()` calls.

export const DTM_GRID_SIZE = 65;

const MIN_VALID_ELEV_M = -500;
const MAX_VALID_ELEV_M = 9000;
const MAX_SHORT = 32767;
const WGS84_SEMI_MAJOR_M = 6_378_137.0;

/**
 * Downsample a decoded DTM heightmap (typically 257x257) to an edge-preserving
 * `targetSize x targetSize` Float32Array (default 65x65) with noData / NaN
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

/** Apply Cesium's exact vertical exaggeration formula relative to a reference datum height. */
export function exaggerateHeightM(
  rawHeightM: number,
  verticalExaggeration = 1.0,
  relativeHeightM = 0.0,
): number {
  if (!Number.isFinite(rawHeightM)) return relativeHeightM;
  return (rawHeightM - relativeHeightM) * verticalExaggeration + relativeHeightM;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function toSNormByte(v: number): number {
  return Math.round((clamp(v, -1, 1) * 0.5 + 0.5) * 255);
}

/** Octahedral unit-vector encoding matching Cesium's `AttributeCompression.octEncode`. */
export function octEncodeUnitVector(nx: number, ny: number, nz: number): [number, number] {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  if (l1 < 1e-9) return [128, 128];
  let ox = nx / l1;
  let oy = ny / l1;
  if (nz < 0) {
    const tx = ox;
    const ty = oy;
    ox = (1.0 - Math.abs(ty)) * (tx >= 0 ? 1 : -1);
    oy = (1.0 - Math.abs(tx)) * (ty >= 0 ? 1 : -1);
  }
  return [toSNormByte(ox), toSNormByte(oy)];
}

/** Inverse of `octEncodeUnitVector` (for unit verification). */
export function octDecodeUnitVector(bx: number, by: number): [number, number, number] {
  let x = (bx / 255) * 2 - 1;
  let y = (by / 255) * 2 - 1;
  const z = 1.0 - (Math.abs(x) + Math.abs(y));
  if (z < 0) {
    const tx = x;
    const ty = y;
    x = (1.0 - Math.abs(ty)) * (tx >= 0 ? 1 : -1);
    y = (1.0 - Math.abs(tx)) * (ty >= 0 ? 1 : -1);
  }
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

export interface QuantizedMeshBuffers {
  quantizedVertices: Uint16Array;
  indices: Uint16Array;
  minimumHeight: number;
  maximumHeight: number;
  westIndices: number[];
  southIndices: number[];
  eastIndices: number[];
  northIndices: number[];
  encodedNormals: Uint8Array;
}

// Precomputed reusable triangle index & edge-index templates for the default 65x65 grid
const gridTopologyCache = new Map<
  number,
  {
    indices: Uint16Array;
    westIndices: number[];
    southIndices: number[];
    eastIndices: number[];
    northIndices: number[];
    uTemplate: Uint16Array;
    vTemplate: Uint16Array;
  }
>();

function getGridTopology(size: number) {
  const hit = gridTopologyCache.get(size);
  if (hit) return hit;

  const vertexCount = size * size;
  const cells = size - 1;
  const indices = new Uint16Array(cells * cells * 6);
  let ptr = 0;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const tl = r * size + c;
      const tr = tl + 1;
      const bl = tl + size;
      const br = bl + 1;
      // CCW winding viewed from above: NW -> SW -> SE and NW -> SE -> NE
      indices[ptr++] = tl;
      indices[ptr++] = bl;
      indices[ptr++] = br;
      indices[ptr++] = tl;
      indices[ptr++] = br;
      indices[ptr++] = tr;
    }
  }

  const westIndices: number[] = new Array(size);
  const eastIndices: number[] = new Array(size);
  const northIndices: number[] = new Array(size);
  const southIndices: number[] = new Array(size);
  for (let i = 0; i < size; i++) {
    westIndices[i] = i * size;
    eastIndices[i] = i * size + (size - 1);
    northIndices[i] = i;
    southIndices[i] = (size - 1) * size + i;
  }

  const uTemplate = new Uint16Array(vertexCount);
  const vTemplate = new Uint16Array(vertexCount);
  for (let r = 0; r < size; r++) {
    const rawV = Math.round(((size - 1 - r) / (size - 1)) * MAX_SHORT);
    const rowOff = r * size;
    for (let c = 0; c < size; c++) {
      uTemplate[rowOff + c] = Math.round((c / (size - 1)) * MAX_SHORT);
      vTemplate[rowOff + c] = rawV;
    }
  }

  const topo = { indices, westIndices, southIndices, eastIndices, northIndices, uTemplate, vTemplate };
  gridTopologyCache.set(size, topo);
  return topo;
}

/**
 * Convert a downsampled `size x size` DTM height grid + tile geographic bounds (radians)
 * into Cesium `QuantizedMeshTerrainData` buffers with real oct-encoded ECEF vertex normals
 * for genuine real-time solar hillshading (zero fake lights).
 */
export function buildQuantizedMeshBuffers(
  grid: Float32Array,
  size: number,
  westRad: number,
  southRad: number,
  eastRad: number,
  northRad: number,
  normalReliefGain = 1.15,
): QuantizedMeshBuffers {
  const vertexCount = size * size;
  const topo = getGridTopology(size);

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertexCount; i++) {
    const h = grid[i] ?? 0;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  if (!Number.isFinite(minH) || !Number.isFinite(maxH)) {
    minH = 0;
    maxH = 1;
  }
  const spanH = maxH - minH;
  const safeMaxH = spanH < 1e-3 ? minH + 1.0 : maxH;
  const invSpanH = 1.0 / (safeMaxH - minH);

  const quantizedVertices = new Uint16Array(vertexCount * 3);
  quantizedVertices.set(topo.uTemplate, 0);
  quantizedVertices.set(topo.vTemplate, vertexCount);

  const hOffset = vertexCount * 2;
  for (let i = 0; i < vertexCount; i++) {
    const norm = clamp(((grid[i] ?? 0) - minH) * invSpanH, 0, 1);
    quantizedVertices[hOffset + i] = Math.round(norm * MAX_SHORT);
  }

  // Compute real terrain slope normals in local ENU, transform to WGS84 ECEF, and oct-encode.
  // Cesium's GlobeVS automatically rescales horizontal normal components by `scene.verticalExaggeration`.
  const encodedNormals = new Uint8Array(vertexCount * 2);
  const dLonRad = (eastRad - westRad) / (size - 1);
  const dLatRad = (northRad - southRad) / (size - 1);
  const dyM = Math.max(0.5, dLatRad * WGS84_SEMI_MAJOR_M);

  for (let r = 0; r < size; r++) {
    const lat = northRad - r * dLatRad;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const dxM = Math.max(0.5, dLonRad * WGS84_SEMI_MAJOR_M * Math.max(0.05, cosLat));
    const rN = r > 0 ? r - 1 : 0;
    const rS = r < size - 1 ? r + 1 : size - 1;
    const spanY = (r === 0 || r === size - 1 ? 1 : 2) * dyM;
    const rowOff = r * size;

    for (let c = 0; c < size; c++) {
      const cW = c > 0 ? c - 1 : 0;
      const cE = c < size - 1 ? c + 1 : size - 1;
      const spanX = (c === 0 || c === size - 1 ? 1 : 2) * dxM;

      const dhDx = (((grid[rowOff + cE] ?? 0) - (grid[rowOff + cW] ?? 0)) / spanX) * normalReliefGain;
      // Row rN is north of row rS, so positive dhDy means rising northward
      const dhDy = (((grid[rN * size + c] ?? 0) - (grid[rS * size + c] ?? 0)) / spanY) * normalReliefGain;

      const invLen = 1.0 / Math.hypot(-dhDx, -dhDy, 1.0);
      const ne = -dhDx * invLen;
      const nn = -dhDy * invLen;
      const nu = invLen;

      const lon = westRad + c * dLonRad;
      const sinLon = Math.sin(lon);
      const cosLon = Math.cos(lon);

      // ENU -> ECEF rotation
      const nx = ne * -sinLon + nn * (-sinLat * cosLon) + nu * (cosLat * cosLon);
      const ny = ne * cosLon + nn * (-sinLat * sinLon) + nu * (cosLat * sinLon);
      const nz = nn * cosLat + nu * sinLat;

      const [bx, by] = octEncodeUnitVector(nx, ny, nz);
      const outIdx = (rowOff + c) * 2;
      encodedNormals[outIdx] = bx;
      encodedNormals[outIdx + 1] = by;
    }
  }

  return {
    quantizedVertices,
    indices: topo.indices,
    minimumHeight: minH,
    maximumHeight: safeMaxH,
    westIndices: topo.westIndices,
    southIndices: topo.southIndices,
    eastIndices: topo.eastIndices,
    northIndices: topo.northIndices,
    encodedNormals,
  };
}

export interface DtmSample {
  elevationM: number;
  level: number;
}

interface CachedDtmTile {
  grid: Float32Array;
  size: number;
}

/** Convert WGS84 (lonDeg, latDeg) into fractional WebMercator tile coordinates at `level`. */
export function lonLatToWebMercatorTile(lonDeg: number, latDeg: number, level: number): { x: number; y: number } {
  const n = 2 ** level;
  const clampedLat = clamp(latDeg, -85.05112878, 85.05112878);
  const latRad = (clampedLat * Math.PI) / 180;
  const x = ((lonDeg + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/**
 * Lightweight in-memory cache of decoded WebMercator DTM tiles (`65x65` Float32Arrays).
 * Populated automatically by `hkTerrain.ts` as Terrain3D tiles stream in, enabling instant
 * O(1) bilinear elevation sampling for 3D traffic roads & night street lights with ZERO
 * `clampToGround` overhead and ZERO per-frame `globe.getHeight()` calls.
 */
export class DtmGridCache {
  private readonly tilesByLevel = new Map<number, Map<string, CachedDtmTile>>();
  private readonly insertionOrder: { level: number; key: string }[] = [];
  private readonly maxTiles: number;
  private _version = 0;
  private totalCount = 0;

  constructor(maxTiles = 512) {
    this.maxTiles = Math.max(16, maxTiles);
  }

  get version(): number {
    return this._version;
  }

  get size(): number {
    return this.totalCount;
  }

  setTile(level: number, x: number, y: number, grid: Float32Array, size = DTM_GRID_SIZE): void {
    let lvlMap = this.tilesByLevel.get(level);
    if (!lvlMap) {
      lvlMap = new Map();
      this.tilesByLevel.set(level, lvlMap);
    }
    const key = `${x}:${y}`;
    const existed = lvlMap.has(key);
    lvlMap.set(key, { grid, size });
    if (!existed) {
      this.insertionOrder.push({ level, key });
      this.totalCount++;
      while (this.totalCount > this.maxTiles && this.insertionOrder.length > 0) {
        const oldest = this.insertionOrder.shift()!;
        const oldLvl = this.tilesByLevel.get(oldest.level);
        if (oldLvl?.delete(oldest.key)) {
          this.totalCount--;
          if (oldLvl.size === 0) this.tilesByLevel.delete(oldest.level);
        }
      }
    }
    this._version++;
  }

  /** Bilinearly sample raw (un-exaggerated) DTM elevation (m) from the finest cached tile. */
  sample(lonDeg: number, latDeg: number): DtmSample | null {
    if (this.tilesByLevel.size === 0 || !Number.isFinite(lonDeg) || !Number.isFinite(latDeg)) {
      return null;
    }
    // Check stored levels from finest to coarsest (typically <= 8 distinct levels)
    const levels = Array.from(this.tilesByLevel.keys()).sort((a, b) => b - a);
    for (const level of levels) {
      const lvlMap = this.tilesByLevel.get(level)!;
      const { x, y } = lonLatToWebMercatorTile(lonDeg, latDeg, level);
      const tx = Math.floor(x);
      const ty = Math.floor(y);
      const tile = lvlMap.get(`${tx}:${ty}`);
      if (!tile) continue;

      const fx = clamp(x - tx, 0, 1);
      const fy = clamp(y - ty, 0, 1);
      const last = tile.size - 1;
      const gx = fx * last;
      const gy = fy * last;
      const c0 = Math.floor(gx);
      const r0 = Math.floor(gy);
      const c1 = Math.min(last, c0 + 1);
      const r1 = Math.min(last, r0 + 1);
      const txFrac = gx - c0;
      const tyFrac = gy - r0;

      const g = tile.grid;
      const h00 = g[r0 * tile.size + c0] ?? 0;
      const h10 = g[r0 * tile.size + c1] ?? 0;
      const h01 = g[r1 * tile.size + c0] ?? 0;
      const h11 = g[r1 * tile.size + c1] ?? 0;
      const top = h00 + (h10 - h00) * txFrac;
      const bot = h01 + (h11 - h01) * txFrac;
      return { elevationM: top + (bot - top) * tyFrac, level };
    }
    return null;
  }

  /** Sample elevation with Cesium vertical exaggeration applied, falling back to `fallbackM`. */
  sampleExaggeratedM(
    lonDeg: number,
    latDeg: number,
    verticalExaggeration = 1.0,
    relativeHeightM = 0.0,
    fallbackM = 0,
  ): DtmSample {
    const hit = this.sample(lonDeg, latDeg);
    if (!hit) {
      return {
        elevationM: exaggerateHeightM(fallbackM, verticalExaggeration, relativeHeightM),
        level: -1,
      };
    }
    return {
      elevationM: exaggerateHeightM(Math.max(0, hit.elevationM), verticalExaggeration, relativeHeightM),
      level: hit.level,
    };
  }

  clear(): void {
    this.tilesByLevel.clear();
    this.insertionOrder.length = 0;
    this.totalCount = 0;
    this._version++;
  }
}

/** Shared singleton DTM tile cache populated by `createHkTerrainProvider`. */
export const sharedDtmCache = new DtmGridCache(512);

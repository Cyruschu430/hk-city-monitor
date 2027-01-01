// hk_coastline.ts — Static Hong Kong coastline & island land polygons for offshore
// ferry validation & clamping (zero runtime network/OSM requests, pure TypeScript).
//
// Island polygons are derived directly from the repository's `web/public/water/hk-water.geojson`
// (OSM ODbL), refined along Victoria Harbour's modern seawalls (Central Piers, Wan Chai
// reclamation, North Point) and paired with Kowloon / Kai Tak / Kwun Tong waterfront
// polygons so interpolated harbour & outlying-island ferries never drift onto land.

export interface LandPolygon {
  id: string;
  /** Closed [lon, lat][] ring defining a land mass. */
  ring: readonly [number, number][];
  bbox: { minLon: number; maxLon: number; minLat: number; maxLat: number };
}

const M_PER_LAT = 110_950;
const M_PER_LON_HK = 111_320 * Math.cos((22.29 * Math.PI) / 180);

function makePoly(id: string, ring: readonly [number, number][]): LandPolygon {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { id, ring, bbox: { minLon, maxLon, minLat, maxLat } };
}

/** Static Hong Kong land polygons covering Victoria Harbour & Outlying Island ferry routes. */
export const HK_LAND_POLYGONS: readonly LandPolygon[] = [
  // Hong Kong Island (from hk-water.geojson ring 21 with refined north-shore seawalls:
  // Kennedy Town -> Sheung Wan -> Central Piers 1-8 -> HKCEC/Wan Chai -> CWB -> North Point -> Quarry Bay)
  makePoly("hk_island", [
    [114.11634, 22.27481],
    [114.11882, 22.28138],
    [114.1292, 22.2869],
    [114.13472, 22.28789],
    [114.13177, 22.28953],
    [114.14571, 22.29049],
    [114.1518, 22.2886],
    [114.1568, 22.2882],
    [114.162, 22.2875],
    [114.1665, 22.284],
    [114.17022, 22.2836],
    [114.1753, 22.2848],
    [114.18237, 22.28559],
    [114.1835, 22.2866],
    [114.1912, 22.2912],
    [114.2008, 22.29484],
    [114.2125, 22.292],
    [114.22221, 22.28822],
    [114.22627, 22.283],
    [114.2346, 22.28445],
    [114.24434, 22.27269],
    [114.24312, 22.26822],
    [114.24499, 22.27374],
    [114.25705, 22.26218],
    [114.25442, 22.24914],
    [114.24661, 22.2453],
    [114.25629, 22.22905],
    [114.25029, 22.22771],
    [114.25446, 22.21148],
    [114.25853, 22.21105],
    [114.26111, 22.20858],
    [114.26057, 22.20688],
    [114.2425, 22.20809],
    [114.24189, 22.21804],
    [114.2376, 22.21882],
    [114.24125, 22.22165],
    [114.23552, 22.22264],
    [114.23482, 22.24048],
    [114.22603, 22.24135],
    [114.22412, 22.24706],
    [114.22161, 22.24481],
    [114.23009, 22.23154],
    [114.22298, 22.23281],
    [114.2142, 22.22166],
    [114.22214, 22.21558],
    [114.21832, 22.20882],
    [114.22411, 22.19762],
    [114.21394, 22.194],
    [114.21079, 22.20009],
    [114.21339, 22.21636],
    [114.21032, 22.21854],
    [114.20529, 22.21234],
    [114.19722, 22.21054],
    [114.20198, 22.21773],
    [114.19377, 22.22423],
    [114.19738, 22.22492],
    [114.19831, 22.23453],
    [114.18854, 22.23721],
    [114.18724, 22.24473],
    [114.17921, 22.2445],
    [114.171, 22.22993],
    [114.16263, 22.2379],
    [114.16427, 22.24533],
    [114.13615, 22.24887],
    [114.11634, 22.27481],
  ]),

  // Kowloon Peninsula, Stonecutters Island, West Kowloon, TST, Hung Hom, To Kwa Wan,
  // Kai Tak Runway Peninsula, Kwun Tong Promenade, Cha Kwo Ling & Lei Yue Mun
  makePoly("kowloon_peninsula", [
    [114.122, 22.345],
    [114.1225, 22.321],
    [114.133, 22.3185],
    [114.1425, 22.3235],
    [114.1515, 22.316],
    [114.1558, 22.2995],
    [114.1632, 22.2982],
    [114.1662, 22.2952],
    [114.1688, 22.2938],
    [114.1752, 22.2932],
    [114.1805, 22.2975],
    [114.1848, 22.3016],
    [114.1918, 22.3036],
    [114.193, 22.3156],
    [114.1942, 22.3176],
    [114.1995, 22.322],
    [114.2022, 22.3192],
    // Kai Tak Runway & Cruise Terminal protruding SE into Kowloon Bay
    [114.215, 22.3046],
    [114.2174, 22.306],
    [114.2072, 22.3185],
    [114.212, 22.32],
    [114.2178, 22.3125],
    [114.2212, 22.3074],
    [114.2275, 22.3005],
    [114.2368, 22.2882],
    [114.252, 22.295],
    [114.252, 22.365],
    [114.122, 22.365],
    [114.122, 22.345],
  ]),

  // Green Island (off Kennedy Town / Sulphur Channel)
  makePoly("green_island", [
    [114.1098, 22.2848],
    [114.1112, 22.2862],
    [114.1142, 22.2856],
    [114.1145, 22.2836],
    [114.1118, 22.2828],
    [114.1098, 22.2848],
  ]),

  // Lantau Island (from hk-water.geojson ring 3)
  makePoly("lantau", [
    [113.84158, 22.23398],
    [113.84593, 22.2355],
    [113.84906, 22.23019],
    [113.85262, 22.2322],
    [113.85126, 22.24317],
    [113.86173, 22.2468],
    [113.86043, 22.25224],
    [113.86419, 22.25516],
    [113.86942, 22.25333],
    [113.86267, 22.25802],
    [113.8704, 22.26802],
    [113.88315, 22.27273],
    [113.88759, 22.26955],
    [113.88633, 22.27776],
    [113.89405, 22.28253],
    [113.89675, 22.29178],
    [113.92177, 22.29145],
    [113.93386, 22.27943],
    [113.93661, 22.29063],
    [113.95824, 22.30678],
    [113.97064, 22.30065],
    [114.02002, 22.33377],
    [114.02432, 22.33232],
    [114.02118, 22.32587],
    [114.03053, 22.33633],
    [114.04456, 22.34326],
    [114.04524, 22.34735],
    [114.05817, 22.3356],
    [114.05479, 22.33387],
    [114.05639, 22.32073],
    [114.05301, 22.31954],
    [114.05539, 22.3109],
    [114.04011, 22.3059],
    [114.02964, 22.31298],
    [114.0179, 22.31041],
    [114.01574, 22.30401],
    [114.02073, 22.30129],
    [114.01573, 22.30025],
    [114.01595, 22.29695],
    [114.02481, 22.29924],
    [114.02783, 22.29176],
    [114.02428, 22.29484],
    [114.02402, 22.29153],
    [114.01927, 22.29291],
    [114.02356, 22.26594],
    [114.01396, 22.26531],
    [114.00288, 22.27251],
    [113.9984, 22.26809],
    [114.01221, 22.25264],
    [114.00101, 22.24855],
    [113.99405, 22.24069],
    [113.99897, 22.24081],
    [114.00527, 22.23324],
    [114.01063, 22.23552],
    [114.02038, 22.23018],
    [114.00426, 22.21492],
    [113.99729, 22.2182],
    [113.98721, 22.21229],
    [113.98051, 22.21724],
    [113.98414, 22.2226],
    [113.97771, 22.22847],
    [113.98215, 22.23551],
    [113.98243, 22.23856],
    [113.98084, 22.23937],
    [113.98038, 22.24185],
    [113.97982, 22.24217],
    [113.9815, 22.23706],
    [113.9728, 22.24043],
    [113.95817, 22.2316],
    [113.9522, 22.23404],
    [113.93297, 22.22514],
    [113.92366, 22.22609],
    [113.91904, 22.21805],
    [113.93104, 22.21559],
    [113.9306, 22.21006],
    [113.92308, 22.20715],
    [113.91598, 22.21144],
    [113.91244, 22.20635],
    [113.90863, 22.20747],
    [113.89859, 22.21455],
    [113.89811, 22.22195],
    [113.89275, 22.22322],
    [113.883, 22.21948],
    [113.87944, 22.21087],
    [113.87128, 22.2094],
    [113.86753, 22.20275],
    [113.85724, 22.20326],
    [113.854, 22.19712],
    [113.84506, 22.19569],
    [113.84903, 22.20337],
    [113.84196, 22.20819],
    [113.84158, 22.23398],
  ]),

  // Lamma Island (from hk-water.geojson ring 20)
  makePoly("lamma", [
    [114.10242, 22.21874],
    [114.11131, 22.22539],
    [114.10583, 22.23421],
    [114.11803, 22.24116],
    [114.1228, 22.23762],
    [114.1205, 22.22978],
    [114.12728, 22.2199],
    [114.13051, 22.21798],
    [114.13372, 22.22175],
    [114.13684, 22.2188],
    [114.12699, 22.20955],
    [114.13001, 22.20211],
    [114.13429, 22.20786],
    [114.14474, 22.20786],
    [114.15035, 22.21189],
    [114.16042, 22.20827],
    [114.13976, 22.19798],
    [114.14907, 22.1812],
    [114.13586, 22.19169],
    [114.13723, 22.17778],
    [114.13205, 22.18327],
    [114.12743, 22.1786],
    [114.11841, 22.18],
    [114.11395, 22.18461],
    [114.12255, 22.2041],
    [114.11986, 22.21828],
    [114.11345, 22.22011],
    [114.11169, 22.21361],
    [114.10484, 22.2163],
    [114.10791, 22.21404],
    [114.10497, 22.21125],
    [114.10242, 22.21874],
  ]),

  // Cheung Chau (from hk-water.geojson ring 13)
  makePoly("cheung_chau", [
    [114.01723, 22.20094],
    [114.02869, 22.20774],
    [114.02209, 22.21315],
    [114.02677, 22.22156],
    [114.03461, 22.22337],
    [114.03238, 22.2183],
    [114.03587, 22.21716],
    [114.02937, 22.21162],
    [114.04118, 22.20566],
    [114.03626, 22.20026],
    [114.03285, 22.20329],
    [114.02158, 22.19588],
    [114.01723, 22.20094],
  ]),

  // Peng Chau (from hk-water.geojson ring 16)
  makePoly("peng_chau", [
    [114.03518, 22.28924],
    [114.04584, 22.29109],
    [114.04092, 22.28498],
    [114.04752, 22.28417],
    [114.04117, 22.27965],
    [114.03518, 22.28924],
  ]),

  // Hei Ling Chau (from hk-water.geojson ring 15)
  makePoly("hei_ling_chau", [
    [114.02766, 22.25412],
    [114.02811, 22.25875],
    [114.04497, 22.25709],
    [114.04711, 22.24557],
    [114.04368, 22.24104],
    [114.03247, 22.25438],
    [114.02766, 22.25412],
  ]),

  // Sunshine Island / Chau Kung To (from hk-water.geojson ring 17)
  makePoly("sunshine_island", [
    [114.04742, 22.26217],
    [114.05528, 22.2647],
    [114.05493, 22.26019],
    [114.04882, 22.25723],
    [114.04742, 22.26217],
  ]),

  // Tsing Yi (from hk-water.geojson ring 19)
  makePoly("tsing_yi", [
    [114.08016, 22.35968],
    [114.10741, 22.36318],
    [114.11767, 22.33099],
    [114.10837, 22.32555],
    [114.10387, 22.32832],
    [114.09194, 22.32607],
    [114.08917, 22.33084],
    [114.09283, 22.33831],
    [114.08868, 22.33943],
    [114.09145, 22.34187],
    [114.08577, 22.34261],
    [114.08016, 22.35968],
  ]),

  // Ap Lei Chau (from hk-water.geojson ring 22)
  makePoly("ap_lei_chau", [
    [114.14482, 22.2446],
    [114.15941, 22.24515],
    [114.16316, 22.23637],
    [114.15954, 22.2335],
    [114.16247, 22.22888],
    [114.14482, 22.2446],
  ]),
];

function pointInRing(lon: number, lat: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function closestPointOnRing(
  lon: number,
  lat: number,
  ring: readonly [number, number][],
): { lon: number; lat: number; distM: number } {
  let bestDistSq = Infinity;
  let bestLon = lon;
  let bestLat = lat;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[i + 1]!;
    const dax = (lon - ax) * M_PER_LON_HK;
    const day = (lat - ay) * M_PER_LAT;
    const vbx = (bx - ax) * M_PER_LON_HK;
    const vby = (by - ay) * M_PER_LAT;
    const lenSq = vbx * vbx + vby * vby;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, (dax * vbx + day * vby) / lenSq)) : 0;
    const cx = ax + (bx - ax) * t;
    const cy = ay + (by - ay) * t;
    const dx = (lon - cx) * M_PER_LON_HK;
    const dy = (lat - cy) * M_PER_LAT;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLon = cx;
      bestLat = cy;
    }
  }
  return { lon: bestLon, lat: bestLat, distM: Math.sqrt(bestDistSq) };
}

/**
 * Signed distance in metres from `(lon, lat)` to the nearest Hong Kong coastline:
 *   - `<= 0`: inside a land polygon
 *   - `> 0`: open-water clearance distance (metres) from the nearest shore
 */
export function distanceToHkLandM(lon: number, lat: number): number {
  let minOpenDistM = Infinity;
  for (const poly of HK_LAND_POLYGONS) {
    // Quick bbox reject when testing strictly outside
    const inside =
      lon >= poly.bbox.minLon &&
      lon <= poly.bbox.maxLon &&
      lat >= poly.bbox.minLat &&
      lat <= poly.bbox.maxLat &&
      pointInRing(lon, lat, poly.ring);
    const closest = closestPointOnRing(lon, lat, poly.ring);
    if (inside) return -closest.distM;
    if (closest.distM < minOpenDistM) minOpenDistM = closest.distM;
  }
  return minOpenDistM;
}

/** Returns true if `(lon, lat)` falls on Hong Kong land or closer than `minClearanceM` to shore. */
export function isPointOnHkLand(lon: number, lat: number, minClearanceM = 0): boolean {
  return distanceToHkLandM(lon, lat) <= minClearanceM;
}

/**
 * Offshore safety clamp: if `(lon, lat)` lies on land or within `minClearanceM` of a land edge,
 * nudges the coordinate outward into open water away from the nearest coastline edge.
 */
export function clampPointOffshore(
  lon: number,
  lat: number,
  minClearanceM = 30,
): { lon: number; lat: number; clamped: boolean } {
  let curLon = lon;
  let curLat = lat;
  let clamped = false;

  for (let iter = 0; iter < 4; iter++) {
    let hitPoly: LandPolygon | null = null;
    let hitInside = false;
    let hitClosest = { lon: curLon, lat: curLat, distM: Infinity };

    for (const poly of HK_LAND_POLYGONS) {
      const inside =
        curLon >= poly.bbox.minLon &&
        curLon <= poly.bbox.maxLon &&
        curLat >= poly.bbox.minLat &&
        curLat <= poly.bbox.maxLat &&
        pointInRing(curLon, curLat, poly.ring);
      const closest = closestPointOnRing(curLon, curLat, poly.ring);
      if (inside) {
        hitPoly = poly;
        hitInside = true;
        hitClosest = closest;
        break;
      }
      if (closest.distM < minClearanceM && closest.distM < hitClosest.distM) {
        hitPoly = poly;
        hitInside = false;
        hitClosest = closest;
      }
    }

    if (!hitPoly) break;
    clamped = true;

    const dxM = (curLon - hitClosest.lon) * M_PER_LON_HK;
    const dyM = (curLat - hitClosest.lat) * M_PER_LAT;
    const len = Math.hypot(dxM, dyM);
    // When inside land, step from inside -> edge -> beyond edge into open water.
    // When outside but too close, push further away from the edge.
    let ux: number;
    let uy: number;
    if (len > 1e-3) {
      ux = hitInside ? -dxM / len : dxM / len;
      uy = hitInside ? -dyM / len : dyM / len;
    } else {
      // Directly on an edge: probe 8 compass directions to pick open water
      ux = 0;
      uy = 1;
      for (let k = 0; k < 8; k++) {
        const ang = (k * Math.PI) / 4;
        const pLon = curLon + (Math.cos(ang) * (minClearanceM + 5)) / M_PER_LON_HK;
        const pLat = curLat + (Math.sin(ang) * (minClearanceM + 5)) / M_PER_LAT;
        if (!pointInRing(pLon, pLat, hitPoly.ring)) {
          ux = Math.cos(ang);
          uy = Math.sin(ang);
          break;
        }
      }
    }

    const targetPushM = minClearanceM + 6;
    curLon = hitClosest.lon + (ux * targetPushM) / M_PER_LON_HK;
    curLat = hitClosest.lat + (uy * targetPushM) / M_PER_LAT;
  }

  return { lon: curLon, lat: curLat, clamped };
}

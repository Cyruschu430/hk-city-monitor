// microclimate.ts — TypeScript Microclimate Hotspots (D6) types, deterministic IDW builder, and helpers.
//
// Mirrors worker/src/microclimate.js so the front end can consume `pulse.derived.microclimate`
// directly OR compute deterministically in tests / worker-less previews.
//
// Epistemic honesty:
//   - Deterministic IDW (p = 2) interpolation only — zero LLM calls.
//   - Always labelled 推算 / Estimated (`estimated: true`) with exact `station_count`,
//     legend bands, `computed_at`, and verbatim `inputs`.
//   - Zero stations -> zero features (`status: "no_stations"`).

export const MICROCLIMATE_STEP_LAT = 0.02;
export const MICROCLIMATE_STEP_LON = 0.022;
export const MICROCLIMATE_MIN_LAT = 22.18;
export const MICROCLIMATE_MAX_LAT = 22.56;
export const MICROCLIMATE_MIN_LON = 113.84;
export const MICROCLIMATE_MAX_LON = 114.42;
export const MICROCLIMATE_IDW_POWER = 2;
export const MICROCLIMATE_MAX_DIST_M = 7500;
export const MICROCLIMATE_HEAT_MAX_DIST_M = 12_000;

export const MICROCLIMATE_METHOD_ID = "d6_microclimate_idw_v1";
export const MICROCLIMATE_METHOD_URL =
  "https://github.com/Cyruschu430/hk-city-monitor/blob/master/docs/DERIVED_LAYERS.md#d6-microclimate-hotspots";

export interface MicroclimateLegendBand {
  id: "cool" | "mild" | "warm" | "hot" | "very_hot";
  min_c?: number;
  max_c?: number;
  tc: string;
  en: string;
  color: string;
}

export const MICROCLIMATE_LEGEND: MicroclimateLegendBand[] = [
  { id: "cool", max_c: 16, tc: "<16°C 偏涼", en: "<16°C Cool", color: "#3b82f6" },
  { id: "mild", min_c: 16, max_c: 22, tc: "16–21.9°C 溫和", en: "16–21.9°C Mild", color: "#06b6d4" },
  { id: "warm", min_c: 22, max_c: 28, tc: "22–27.9°C 溫暖", en: "22–27.9°C Warm", color: "#22c55e" },
  { id: "hot", min_c: 28, max_c: 33, tc: "28–32.9°C 炎熱", en: "28–32.9°C Hot", color: "#f59e0b" },
  { id: "very_hot", min_c: 33, tc: "≥33°C 酷熱", en: "≥33°C Very hot", color: "#ef4444" },
];

export interface HkoStationCoord {
  name_en: string;
  name_tc: string;
  lat: number;
  lon: number;
}

export interface HkoStationsFile {
  fetched_at: string;
  source_id?: string;
  dataset_id?: string;
  stations: HkoStationCoord[];
}

export interface MicroclimateInputStamp {
  id: string;
  observedAt: string | null;
  stationCount?: number;
}

export interface MicroclimateStationSample {
  name_en: string;
  name_tc: string;
  lat: number;
  lon: number;
  temp_c: number;
}

export interface MicroclimateCollection {
  type: "FeatureCollection";
  estimated: true;
  label: { tc: string; en: string };
  status: "ok" | "no_stations";
  computed_at: string;
  method: {
    id: string;
    interpolation: "IDW";
    power: number;
    step_lat_deg: number;
    step_lon_deg: number;
    max_station_dist_m: number;
    description_tc: string;
    description_en: string;
  };
  method_url: string;
  legend: MicroclimateLegendBand[];
  inputs: MicroclimateInputStamp[];
  station_count: number;
  heat_index_station_count: number;
  summary: {
    station_count: number;
    heat_index_station_count: number;
    cell_count: number;
    min_temp_c: number | null;
    max_temp_c: number | null;
    mean_temp_c: number | null;
    max_heat_index: number | null;
    hottest_station: { name_en: string; name_tc: string; temp_c: number } | null;
    coolest_station: { name_en: string; name_tc: string; temp_c: number } | null;
  };
  stations: MicroclimateStationSample[];
  features: GeoJSON.Feature[];
}

interface PositionedValue {
  name: string;
  name_en: string;
  name_tc: string;
  lat: number;
  lon: number;
  value: number;
}

interface RhrreadTempLike {
  updateTime?: string;
  temperature?: { recordTime?: string; data?: { place?: string; value?: number }[] };
}

export interface BuildMicroclimateInput {
  stations?: HkoStationCoord[] | HkoStationsFile | null;
  tempCsv?: string | null;
  heatIndexCsv?: string | null;
  rhrread?: RhrreadTempLike | null;
  rhrreadObservedAt?: string | null;
  nowIso?: string;
}

const M_PER_DEG_LAT = 111_132.95;
const M_PER_DEG_LON_HK = 111_319.49 * Math.cos((22.3 * Math.PI) / 180);

const STATION_ALIAS: Record<string, string> = {
  "hk observatory": "hong kong observatory",
  "hk park": "hong kong park",
  "tsing yi shell oil depot": "tsing yi",
  "cheung chau beach": "cheung chau",
};

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round5(n: number): number {
  return Math.round(n * 100_000) / 100_000;
}

function distMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dy = (lat2 - lat1) * M_PER_DEG_LAT;
  const dx = (lon2 - lon1) * M_PER_DEG_LON_HK;
  return Math.hypot(dx, dy);
}

export function stationKey(name: string | null | undefined): string {
  const raw = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ");
  if (!raw) return "";
  return STATION_ALIAS[raw] ?? raw;
}

export function parseHkoStampToIso(stamp: string | null | undefined): string | null {
  const s = String(stamp ?? "").trim();
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`;
}

export function classifyTemperatureBand(tempC: number): MicroclimateLegendBand {
  if (tempC >= 33) return MICROCLIMATE_LEGEND[4]!;
  if (tempC >= 28) return MICROCLIMATE_LEGEND[3]!;
  if (tempC >= 22) return MICROCLIMATE_LEGEND[2]!;
  if (tempC >= 16) return MICROCLIMATE_LEGEND[1]!;
  return MICROCLIMATE_LEGEND[0]!;
}

export function parse1MinTempCsv(csv: string | null | undefined): {
  observedAt: string | null;
  readings: { key: string; name: string; tempC: number; stamp: string }[];
} {
  if (typeof csv !== "string" || !csv.trim()) return { observedAt: null, readings: [] };
  const byKey = new Map<string, { key: string; name: string; tempC: number; stamp: string }>();
  let latestStamp = "";
  const lines = csv.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const cols = line.split(",");
    if (cols.length < 3) continue;
    const stamp = cols[0]!.trim();
    const name = cols[1]!.trim();
    const temp = Number(cols[2]!.trim());
    if (!name || !Number.isFinite(temp) || temp < -10 || temp > 55) continue;
    const key = stationKey(name);
    if (!key) continue;
    if (stamp > latestStamp) latestStamp = stamp;
    const prev = byKey.get(key);
    if (!prev || stamp >= prev.stamp) {
      byKey.set(key, { key, name, tempC: round1(temp), stamp });
    }
  }
  return { observedAt: parseHkoStampToIso(latestStamp), readings: [...byKey.values()] };
}

export function parseHeatIndexCsv(csv: string | null | undefined): {
  observedAt: string | null;
  readings: { key: string; name: string; heatIndex: number; stamp: string }[];
} {
  if (typeof csv !== "string" || !csv.trim()) return { observedAt: null, readings: [] };
  const byKey = new Map<string, { key: string; name: string; heatIndex: number; stamp: string }>();
  let latestStamp = "";
  const lines = csv.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const cols = line.split(",");
    if (cols.length < 3) continue;
    const stamp = cols[0]!.trim();
    const name = cols[1]!.trim();
    const val = Number(cols[2]!.trim());
    if (!name || !Number.isFinite(val) || val < 0 || val > 65) continue;
    const key = stationKey(name);
    if (!key) continue;
    if (stamp > latestStamp) latestStamp = stamp;
    const prev = byKey.get(key);
    if (!prev || stamp >= prev.stamp) {
      byKey.set(key, { key, name, heatIndex: round1(val), stamp });
    }
  }
  return { observedAt: parseHkoStampToIso(latestStamp), readings: [...byKey.values()] };
}

export function parseRhrreadTemps(rhrread: RhrreadTempLike | null | undefined): {
  observedAt: string | null;
  readings: { key: string; name: string; tempC: number; stamp: string }[];
} {
  const rows = rhrread?.temperature?.data;
  if (!Array.isArray(rows)) return { observedAt: null, readings: [] };
  const observedAt = rhrread?.temperature?.recordTime ?? rhrread?.updateTime ?? null;
  const readings: { key: string; name: string; tempC: number; stamp: string }[] = [];
  for (const r of rows) {
    const place = String(r?.place ?? "").trim();
    const temp = Number(r?.value);
    if (!place || !Number.isFinite(temp) || temp < -10 || temp > 55) continue;
    readings.push({ key: stationKey(place), name: place, tempC: round1(temp), stamp: observedAt ?? "" });
  }
  return { observedAt, readings };
}

export function idwInterpolate(
  lat: number,
  lon: number,
  points: PositionedValue[],
  maxDistM = MICROCLIMATE_MAX_DIST_M,
  power = MICROCLIMATE_IDW_POWER,
): { value: number; contributors: number; nearestName: string; nearestNameTc: string; nearestDistM: number } | null {
  let wSum = 0;
  let vSum = 0;
  let nearest: PositionedValue | null = null;
  let nearestDist = Infinity;
  let contributors = 0;

  for (const pt of points) {
    const d = distMeters(lat, lon, pt.lat, pt.lon);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = pt;
    }
    if (d <= maxDistM) {
      const eff = Math.max(d, 150);
      const w = 1 / Math.pow(eff, power);
      wSum += w;
      vSum += w * pt.value;
      contributors += 1;
    }
  }
  if (contributors === 0 || wSum <= 0 || !nearest) return null;
  return {
    value: round1(vSum / wSum),
    contributors,
    nearestName: nearest.name_en || nearest.name,
    nearestNameTc: nearest.name_tc || nearest.name,
    nearestDistM: Math.round(nearestDist),
  };
}

export function buildMicroclimateHotspots(input: BuildMicroclimateInput = {}): MicroclimateCollection {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const rawStations = input.stations;
  const stationList: HkoStationCoord[] = Array.isArray(rawStations)
    ? rawStations
    : rawStations && Array.isArray(rawStations.stations)
      ? rawStations.stations
      : [];
  const stationObj = !Array.isArray(rawStations) && rawStations ? rawStations : null;

  const coordByKey = new Map<string, HkoStationCoord>();
  for (const s of stationList) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const kEn = stationKey(s.name_en);
    const kTc = stationKey(s.name_tc);
    if (kEn) coordByKey.set(kEn, s);
    if (kTc) coordByKey.set(kTc, s);
  }

  const parsed1m = parse1MinTempCsv(input.tempCsv);
  const usedFallbackRhrread = parsed1m.readings.length === 0 && Boolean(input.rhrread);
  const tempSourceId = usedFallbackRhrread ? "hko_rhrread" : "hko_1min_temperature";
  const tempParsed = usedFallbackRhrread ? parseRhrreadTemps(input.rhrread) : parsed1m;
  const tempObservedAt = tempParsed.observedAt ?? (usedFallbackRhrread ? (input.rhrreadObservedAt ?? null) : null);

  const parsedHeat = parseHeatIndexCsv(input.heatIndexCsv);

  const tempPoints: PositionedValue[] = [];
  const seenTemp = new Set<string>();
  for (const r of tempParsed.readings) {
    const coord = coordByKey.get(r.key);
    if (!coord) continue;
    const dedup = `${coord.lat},${coord.lon}`;
    if (seenTemp.has(dedup)) continue;
    seenTemp.add(dedup);
    tempPoints.push({
      name: r.name,
      name_en: coord.name_en,
      name_tc: coord.name_tc,
      lat: coord.lat,
      lon: coord.lon,
      value: r.tempC,
    });
  }

  const heatPoints: PositionedValue[] = [];
  const seenHeat = new Set<string>();
  for (const r of parsedHeat.readings) {
    const coord = coordByKey.get(r.key);
    if (!coord) continue;
    const dedup = `${coord.lat},${coord.lon}`;
    if (seenHeat.has(dedup)) continue;
    seenHeat.add(dedup);
    heatPoints.push({
      name: r.name,
      name_en: coord.name_en,
      name_tc: coord.name_tc,
      lat: coord.lat,
      lon: coord.lon,
      value: r.heatIndex,
    });
  }

  const label = { tc: "推算", en: "Estimated" };
  const inputs: MicroclimateInputStamp[] = [
    { id: tempSourceId, observedAt: tempObservedAt, stationCount: tempPoints.length },
    ...(parsedHeat.readings.length > 0
      ? [{ id: "hko_heat_index", observedAt: parsedHeat.observedAt, stationCount: heatPoints.length }]
      : []),
    { id: "hko_stations_network", observedAt: stationObj?.fetched_at ?? null, stationCount: stationList.length },
  ];

  const method = {
    id: MICROCLIMATE_METHOD_ID,
    interpolation: "IDW" as const,
    power: MICROCLIMATE_IDW_POWER,
    step_lat_deg: MICROCLIMATE_STEP_LAT,
    step_lon_deg: MICROCLIMATE_STEP_LON,
    max_station_dist_m: MICROCLIMATE_MAX_DIST_M,
    description_tc:
      `推算方法：以反距離加權（IDW, p=${MICROCLIMATE_IDW_POWER}）將天文台實測氣溫（${tempPoints.length} 站）` +
      `${heatPoints.length > 0 ? `及香港暑熱指數（${heatPoints.length} 站）` : ""}內插至粗格網（約 2.2 公里，僅覆蓋距氣象站 ${(MICROCLIMATE_MAX_DIST_M / 1000).toFixed(1)} 公里內範圍）。非官方格點氣溫預報。`,
    description_en:
      `Estimated method: Inverse Distance Weighting (IDW, p=${MICROCLIMATE_IDW_POWER}) interpolating HKO observed station temperatures (${tempPoints.length} stations)` +
      `${heatPoints.length > 0 ? ` and HK Heat Index (${heatPoints.length} stations)` : ""} onto a coarse ~2.2 km grid (masked beyond ${(MICROCLIMATE_MAX_DIST_M / 1000).toFixed(1)} km from any station). Not an official gridded forecast.`,
  };

  if (tempPoints.length === 0) {
    return {
      type: "FeatureCollection",
      estimated: true,
      label,
      status: "no_stations",
      computed_at: nowIso,
      method,
      method_url: MICROCLIMATE_METHOD_URL,
      legend: MICROCLIMATE_LEGEND,
      inputs,
      station_count: 0,
      heat_index_station_count: heatPoints.length,
      summary: {
        station_count: 0,
        heat_index_station_count: heatPoints.length,
        cell_count: 0,
        min_temp_c: null,
        max_temp_c: null,
        mean_temp_c: null,
        max_heat_index: null,
        hottest_station: null,
        coolest_station: null,
      },
      stations: [],
      features: [],
    };
  }

  const itemInputs = inputs.map((i) => ({ id: i.id, observedAt: i.observedAt }));
  const features: GeoJSON.Feature[] = [];
  let rowIdx = 0;
  for (let lat = MICROCLIMATE_MIN_LAT; lat < MICROCLIMATE_MAX_LAT - 1e-9; lat += MICROCLIMATE_STEP_LAT, rowIdx++) {
    let colIdx = 0;
    for (let lon = MICROCLIMATE_MIN_LON; lon < MICROCLIMATE_MAX_LON - 1e-9; lon += MICROCLIMATE_STEP_LON, colIdx++) {
      const cLat = lat + MICROCLIMATE_STEP_LAT / 2;
      const cLon = lon + MICROCLIMATE_STEP_LON / 2;
      const interp = idwInterpolate(cLat, cLon, tempPoints, MICROCLIMATE_MAX_DIST_M);
      if (!interp) continue;

      const heatInterp =
        heatPoints.length > 0 ? idwInterpolate(cLat, cLon, heatPoints, MICROCLIMATE_HEAT_MAX_DIST_M) : null;
      const band = classifyTemperatureBand(interp.value);
      const x0 = round5(lon);
      const x1 = round5(lon + MICROCLIMATE_STEP_LON);
      const y0 = round5(lat);
      const y1 = round5(lat + MICROCLIMATE_STEP_LAT);

      features.push({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
        },
        properties: {
          cell_id: `mc-${colIdx}-${rowIdx}`,
          lat: round5(cLat),
          lon: round5(cLon),
          temp_c: interp.value,
          heat_index: heatInterp ? heatInterp.value : null,
          band: band.id,
          fill: band.color,
          stroke: band.color,
          station_count: tempPoints.length,
          cell_contributors: interp.contributors,
          nearest_station_en: interp.nearestName,
          nearest_station_tc: interp.nearestNameTc,
          nearest_dist_m: interp.nearestDistM,
          computed_at: nowIso,
          estimated: true,
          label,
          inputs: itemInputs,
          method: MICROCLIMATE_METHOD_ID,
          method_url: MICROCLIMATE_METHOD_URL,
        },
      });
    }
  }

  const sortedStations = [...tempPoints].sort((a, b) => b.value - a.value || a.name_en.localeCompare(b.name_en));
  const hottest = sortedStations[0]!;
  const coolest = sortedStations[sortedStations.length - 1]!;
  const meanTemp = round1(tempPoints.reduce((s, p) => s + p.value, 0) / tempPoints.length);
  const maxHeat = heatPoints.length > 0 ? Math.max(...heatPoints.map((p) => p.value)) : null;

  return {
    type: "FeatureCollection",
    estimated: true,
    label,
    status: "ok",
    computed_at: nowIso,
    method,
    method_url: MICROCLIMATE_METHOD_URL,
    legend: MICROCLIMATE_LEGEND,
    inputs,
    station_count: tempPoints.length,
    heat_index_station_count: heatPoints.length,
    summary: {
      station_count: tempPoints.length,
      heat_index_station_count: heatPoints.length,
      cell_count: features.length,
      min_temp_c: coolest.value,
      max_temp_c: hottest.value,
      mean_temp_c: meanTemp,
      max_heat_index: maxHeat,
      hottest_station: { name_en: hottest.name_en, name_tc: hottest.name_tc, temp_c: hottest.value },
      coolest_station: { name_en: coolest.name_en, name_tc: coolest.name_tc, temp_c: coolest.value },
    },
    stations: sortedStations.map((s) => ({
      name_en: s.name_en,
      name_tc: s.name_tc,
      lat: s.lat,
      lon: s.lon,
      temp_c: s.value,
    })),
    features,
  };
}

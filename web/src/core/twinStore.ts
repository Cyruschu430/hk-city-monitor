// twinStore.ts — Unified application state shared between MapLibre v5 and lazy CesiumJS 3D Twin.
// Neither renderer owns state: switching 2.5D <-> 3D Twin, Split <-> Cinema <-> Kiosk,
// or jumping via URL deep links / ⌘K / Presets reads and writes this single store.

export type EngineMode = "maplibre" | "cesium";
export type LayoutMode = "split" | "cinema" | "kiosk";
/** 3D Tiles LOD mode: auto (F1 translucent overview -> F2 close-zoom detail), f1 (high-transparency overview), f2 (detailed close-zoom). */
export type MeshMode = "auto" | "f1" | "f2";
export type ScopeKind = "hk" | "district" | "route";
export type AssetKind = "aircraft" | "ferry" | "train" | "bus";
export type ChaseCamMode = "orbit" | "tail" | "top";

export interface TrackedAsset {
  kind: AssetKind;
  id: string;
  title: string;
  subtitle: string;
  lat: number;
  lon: number;
  altM: number;
  bearingDeg: number;
  speedKmh: number | null;
  verticalFpm?: number;
  underground?: boolean;
  gradeLabel?: string;
  roadName?: string;
  estimated: boolean;
  frozen?: boolean;
  ageS?: number;
}

export interface CameraPose {
  lat: number;
  lon: number;
  zoom: number;
  pitch: number;
  bearing: number;
  /** Approximate camera height in metres (used by CesiumJS & share links). */
  altitudeM: number;
}

export interface TimeCursor {
  mode: "live" | "past" | "forecast";
  /** Offset from NOW in minutes: negative = -24h replay, 0 = live, positive = +2h/+9d forecast. */
  offsetMin: number;
  /** R2 history snapshot key when mode === "past" */
  historyKey?: string;
}

export interface ScopeState {
  kind: ScopeKind;
  district: string | null;
  /** Optional A -> B waypoints [lat, lon] for My Commute 0.5 km corridor */
  route: [number, number][];
  routeLabel?: string;
}

export interface PinnedCamera {
  id: string;
  name: string;
  src: string;
  kind: "td" | "hko";
  lat: number;
  lon: number;
}

export interface RoadSpeedStats {
  validSegments: number;
  avgKmh: number;
  slow: number;
  busy: number;
  smooth: number;
}

export interface TwinAtmosphere {
  visibilityKm: number | null;
  lightningPastHour: number;
  lightningByRegion?: Record<string, number>;
  maxDistrictRainMm: number;
  tempC: number | null;
  warnings: string[];
  roadSpeed?: RoadSpeedStats | null;
}

export interface TwinState {
  engine: EngineMode;
  layout: LayoutMode;
  meshMode: MeshMode;
  camera: CameraPose;
  time: TimeCursor;
  scope: ScopeState;
  pinnedCameras: PinnedCamera[];
  atmosphere: TwinAtmosphere;
}

export const HK_DEFAULT_POSE: CameraPose = {
  lat: 22.2905,
  lon: 114.1675,
  zoom: 13.45,
  pitch: 52,
  bearing: -18,
  altitudeM: 2200,
};

/** Approximate Web Mercator zoom -> camera altitude in metres at Hong Kong latitude (22.3°N). */
export function zoomToAltitudeM(zoom: number): number {
  const metersPerPx = (156543.03392 * Math.cos((22.3193 * Math.PI) / 180)) / Math.pow(2, zoom);
  return Math.max(120, Math.min(250_000, Math.round(metersPerPx * 720)));
}

/** Inverse of zoomToAltitudeM. */
export function altitudeMToZoom(altitudeM: number): number {
  const metersPerPx = Math.max(0.2, altitudeM) / 720;
  const z = Math.log2((156543.03392 * Math.cos((22.3193 * Math.PI) / 180)) / metersPerPx);
  return Math.max(8, Math.min(18, Math.round(z * 100) / 100));
}

export const F2_ENTER_ALT_M = 900;
export const F2_EXIT_ALT_M = 1150;

/** Determine active 3D tileset tier (F1 high-transparency overview vs F2 close-zoom detail) with hysteresis. */
export function resolve3dLodTier(mode: MeshMode, altitudeM: number, prevTier: "f1" | "f2" = "f1"): "f1" | "f2" {
  if (mode === "f1") return "f1";
  if (mode === "f2") return "f2";
  if (prevTier === "f2") return altitudeM >= F2_EXIT_ALT_M ? "f1" : "f2";
  return altitudeM <= F2_ENTER_ALT_M ? "f2" : "f1";
}

export function readInitialTwinState(search = typeof location !== "undefined" ? location.search : ""): TwinState {
  const p = new URLSearchParams(search);
  const view = p.get("view");
  const layoutParam = p.get("layout");
  const mesh = p.get("mesh");
  const lat = parseFloat(p.get("lat") ?? "");
  const lon = parseFloat(p.get("lon") ?? "");
  const zoom = parseFloat(p.get("z") ?? "");
  const pitch = parseFloat(p.get("pitch") ?? "");
  const bearing = parseFloat(p.get("bearing") ?? "");

  const finalZoom = Number.isFinite(zoom) ? Math.min(18, Math.max(8, zoom)) : HK_DEFAULT_POSE.zoom;
  const camera: CameraPose = {
    lat: Number.isFinite(lat) ? Math.min(22.65, Math.max(22.05, lat)) : HK_DEFAULT_POSE.lat,
    lon: Number.isFinite(lon) ? Math.min(114.55, Math.max(113.7, lon)) : HK_DEFAULT_POSE.lon,
    zoom: finalZoom,
    pitch: Number.isFinite(pitch) ? Math.min(80, Math.max(0, pitch)) : HK_DEFAULT_POSE.pitch,
    bearing: Number.isFinite(bearing) ? bearing : HK_DEFAULT_POSE.bearing,
    altitudeM: zoomToAltitudeM(finalZoom),
  };

  let savedRoute: [number, number][] = [];
  let savedRouteLabel: string | undefined;
  let savedDistrict: string | null = p.get("district") || null;
  try {
    const raw = localStorage.getItem("hkcm.commute.v2");
    if (raw) {
      const parsed = JSON.parse(raw) as { route?: [number, number][]; label?: string };
      if (Array.isArray(parsed.route) && parsed.route.length >= 2) {
        savedRoute = parsed.route;
        savedRouteLabel = parsed.label;
      }
    }
  } catch {
    /* private mode */
  }

  const scopeKind: ScopeKind =
    p.get("scope") === "route" && savedRoute.length >= 2
      ? "route"
      : savedDistrict
        ? "district"
        : "hk";

  return {
    engine: view === "3d" ? "cesium" : "maplibre",
    layout:
      layoutParam === "cinema" || layoutParam === "kiosk" || layoutParam === "split"
        ? layoutParam
        : view === "3d"
          ? "cinema"
          : "split",
    meshMode: mesh === "f1" || mesh === "f2" ? mesh : "auto",
    camera,
    time: { mode: "live", offsetMin: 0 },
    scope: { kind: scopeKind, district: savedDistrict, route: savedRoute, routeLabel: savedRouteLabel },
    pinnedCameras: [],
    atmosphere: {
      visibilityKm: null,
      lightningPastHour: 0,
      maxDistrictRainMm: 0,
      tempC: null,
      warnings: [],
    },
  };
}

export function encodeTwinUrl(state: TwinState, baseHref = location.href): string {
  const url = new URL(baseHref);
  if (state.engine === "cesium") url.searchParams.set("view", "3d");
  else url.searchParams.delete("view");
  if (state.layout !== "split") url.searchParams.set("layout", state.layout);
  else url.searchParams.delete("layout");
  if (state.meshMode !== "auto") url.searchParams.set("mesh", state.meshMode);
  else url.searchParams.delete("mesh");
  url.searchParams.set("lat", state.camera.lat.toFixed(5));
  url.searchParams.set("lon", state.camera.lon.toFixed(5));
  url.searchParams.set("z", state.camera.zoom.toFixed(2));
  url.searchParams.set("pitch", String(Math.round(state.camera.pitch)));
  url.searchParams.set("bearing", String(Math.round(state.camera.bearing)));
  if (state.scope.kind === "district" && state.scope.district) {
    url.searchParams.set("district", state.scope.district);
    url.searchParams.delete("scope");
  } else if (state.scope.kind === "route") {
    url.searchParams.set("scope", "route");
    url.searchParams.delete("district");
  } else {
    url.searchParams.delete("district");
    url.searchParams.delete("scope");
  }
  return url.toString();
}

type Listener = (state: TwinState) => void;

export interface TwinStore {
  get(): TwinState;
  patch(partial: Partial<TwinState>): void;
  setCamera(cam: Partial<CameraPose>): void;
  setScope(scope: ScopeState): void;
  setTime(time: TimeCursor): void;
  togglePinCamera(cam: PinnedCamera): boolean;
  unpinCamera(id: string): void;
  subscribe(fn: Listener): () => void;
}

export const MAX_PINNED_CAMS = 4;

export function createTwinStore(initial: TwinState = readInitialTwinState()): TwinStore {
  let state = initial;
  const listeners = new Set<Listener>();
  const notify = () => {
    for (const fn of listeners) fn(state);
  };

  return {
    get: () => state,
    patch(partial) {
      state = { ...state, ...partial };
      notify();
    },
    setCamera(cam) {
      const next = { ...state.camera, ...cam };
      if (cam.zoom !== undefined && cam.altitudeM === undefined) next.altitudeM = zoomToAltitudeM(cam.zoom);
      if (cam.altitudeM !== undefined && cam.zoom === undefined) next.zoom = altitudeMToZoom(cam.altitudeM);
      state = { ...state, camera: next };
      notify();
    },
    setScope(scope) {
      if (scope.route.length >= 2) {
        try {
          localStorage.setItem("hkcm.commute.v2", JSON.stringify({ route: scope.route, label: scope.routeLabel }));
        } catch {
          /* ignore */
        }
      }
      state = { ...state, scope };
      notify();
    },
    setTime(time) {
      state = { ...state, time };
      notify();
    },
    togglePinCamera(cam) {
      const exists = state.pinnedCameras.some((c) => c.id === cam.id);
      if (exists) {
        state = { ...state, pinnedCameras: state.pinnedCameras.filter((c) => c.id !== cam.id) };
        notify();
        return false;
      }
      const next = [...state.pinnedCameras, cam].slice(-MAX_PINNED_CAMS);
      state = { ...state, pinnedCameras: next };
      notify();
      return true;
    },
    unpinCamera(id) {
      state = { ...state, pinnedCameras: state.pinnedCameras.filter((c) => c.id !== id) };
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

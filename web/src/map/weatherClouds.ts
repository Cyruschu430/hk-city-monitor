// weatherClouds.ts — Live Keyless Typhoon Satellite IR Clouds (NASA GIBS Himawari-9)
// + Live Animated Precipitation Radar (RainViewer API) for MapLibre 2.5D & CesiumJS 3D.
//
// Sources (100% keyless, CORS open):
//   1. NASA GIBS / JMA Himawari-9 AHI Band 13 Clean Infrared (10.4 µm) — Western Pacific,
//      South China Sea, Taiwan & Hong Kong typhoon spirals and deep convective cloud tops.
//   2. RainViewer Global Composite Precipitation Radar (`api.rainviewer.com/public/weather-maps.json`)
//      — 13 ten-minute animated past frames for real-time rainband & typhoon eyewall tracking.

import maplibregl from "maplibre-gl";

export const HIMAWARI_IR_TEMPLATE =
  "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Himawari_AHI_Band13_Clean_Infrared/default/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png";

export const RAINVIEWER_API_URL = "https://api.rainviewer.com/public/weather-maps.json";

export interface WeatherCloudState {
  visible: boolean;
  himawariUrl: string;
  radarUrl: string | null;
  radarFrameTime: Date | null;
  radarFrames: { time: number; url: string }[];
  frameIdx: number;
}

export interface WeatherCloudsController {
  setVisible(on: boolean): Promise<void>;
  isVisible(): boolean;
  /** Sync radar frame to the 4D timeline offset (negative minutes = past RainViewer frames). */
  setTimelineOffset(offsetMin: number): void;
  getState(): WeatherCloudState;
  onChange(fn: (state: WeatherCloudState) => void): void;
  dispose(): void;
}

const SAT_SRC = "v2-himawari-ir";
const RADAR_SRC = "v2-rainviewer-radar";

interface RainViewerManifest {
  host?: string;
  radar?: {
    past?: { time: number; path: string }[];
  };
}

export function createWeatherCloudsController(map: maplibregl.Map): WeatherCloudsController {
  let visible = false;
  let radarFrames: { time: number; url: string }[] = [];
  let frameIdx = -1;
  const listeners = new Set<(s: WeatherCloudState) => void>();

  const getState = (): WeatherCloudState => {
    const cur = frameIdx >= 0 ? radarFrames[frameIdx] : undefined;
    return {
      visible,
      himawariUrl: HIMAWARI_IR_TEMPLATE,
      radarUrl: cur?.url ?? null,
      radarFrameTime: cur ? new Date(cur.time * 1000) : null,
      radarFrames,
      frameIdx,
    };
  };

  const emit = () => {
    const st = getState();
    for (const fn of listeners) fn(st);
  };

  const refreshRainViewer = async () => {
    try {
      const res = await fetch(RAINVIEWER_API_URL, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return;
      const j = (await res.json()) as RainViewerManifest;
      const host = j.host || "https://tilecache.rainviewer.com";
      const past = j.radar?.past ?? [];
      if (past.length === 0) return;
      radarFrames = past.map((f) => ({
        time: f.time,
        url: `${host}${f.path}/256/{z}/{x}/{y}/6/1_1.png`,
      }));
      frameIdx = radarFrames.length - 1;
      syncMapLayers();
      emit();
    } catch {
      /* offline or transient RainViewer outage — Himawari IR still works independently */
    }
  };

  const syncMapLayers = () => {
    if (!map.isStyleLoaded()) return;
    const vis = visible ? "visible" : "none";
    const beforeId = map.getLayer("v2-traffic-roads-glow")
      ? "v2-traffic-roads-glow"
      : map.getLayer("vec-buildings-3d")
        ? "vec-buildings-3d"
        : undefined;

    if (!map.getSource(SAT_SRC)) {
      map.addSource(SAT_SRC, {
        type: "raster",
        tiles: [HIMAWARI_IR_TEMPLATE],
        tileSize: 256,
        maxzoom: 6,
        attribution: "NASA GIBS / JMA Himawari-9 IR",
      });
      map.addLayer(
        {
          id: `${SAT_SRC}-lyr`,
          type: "raster",
          source: SAT_SRC,
          layout: { visibility: vis },
          paint: {
            "raster-opacity": 0.42,
            "raster-contrast": 0.25,
            "raster-saturation": -0.35,
            "raster-fade-duration": 250,
          },
        },
        beforeId,
      );
    } else if (map.getLayer(`${SAT_SRC}-lyr`)) {
      map.setLayoutProperty(`${SAT_SRC}-lyr`, "visibility", vis);
    }

    const curRadar = frameIdx >= 0 ? radarFrames[frameIdx] : undefined;
    if (curRadar) {
      if (map.getLayer(`${RADAR_SRC}-lyr`)) map.removeLayer(`${RADAR_SRC}-lyr`);
      if (map.getSource(RADAR_SRC)) map.removeSource(RADAR_SRC);
      map.addSource(RADAR_SRC, {
        type: "raster",
        tiles: [curRadar.url],
        tileSize: 256,
        maxzoom: 7,
        attribution: "RainViewer Live Radar",
      });
      map.addLayer(
        {
          id: `${RADAR_SRC}-lyr`,
          type: "raster",
          source: RADAR_SRC,
          layout: { visibility: vis },
          paint: {
            "raster-opacity": 0.62,
            "raster-fade-duration": 200,
          },
        },
        beforeId,
      );
    } else if (map.getLayer(`${RADAR_SRC}-lyr`)) {
      map.setLayoutProperty(`${RADAR_SRC}-lyr`, "visibility", vis);
    }
  };

  const setVisible = async (on: boolean) => {
    visible = on;
    if (on && radarFrames.length === 0) {
      await refreshRainViewer();
    }
    syncMapLayers();
    emit();
  };

  const setTimelineOffset = (offsetMin: number) => {
    if (radarFrames.length === 0) return;
    if (offsetMin >= 0) {
      frameIdx = radarFrames.length - 1;
    } else {
      const targetSec = Date.now() / 1000 + offsetMin * 60;
      let bestIdx = radarFrames.length - 1;
      let bestDiff = Infinity;
      for (let i = 0; i < radarFrames.length; i++) {
        const d = Math.abs(radarFrames[i]!.time - targetSec);
        if (d < bestDiff) {
          bestDiff = d;
          bestIdx = i;
        }
      }
      frameIdx = bestIdx;
    }
    if (visible) {
      syncMapLayers();
      emit();
    }
  };

  // Refresh RainViewer radar manifest every 5 minutes when enabled
  const refreshTimer = window.setInterval(() => {
    if (visible) void refreshRainViewer();
  }, 300_000);

  return {
    setVisible,
    isVisible: () => visible,
    setTimelineOffset,
    getState,
    onChange(fn) {
      listeners.add(fn);
      fn(getState());
    },
    dispose() {
      window.clearInterval(refreshTimer);
    },
  };
}

// dossier.ts — 500m Neighbourhood Dossier ("My Area" hyper-local situational brief).
// Fuses real local HK datasets around any clicked point, "Near Me" GPS fix, or ⌘K LandsD search:
//   - Nearest 3 live TD/HKO cameras (with 1-click Pin to PiP Wall)
//   - Nearest MTR station
//   - Nearest Public AED (with explicit public-access status!)
//   - Nearest EV charger & off-street carpark
//   - Active WSD drinking/flushing water suspension within 500m
//   - Live weather & road speed stats from pulse.json
// Zero LLM calls.

import { clear, h } from "../lib/dom.ts";
import { distanceKm } from "../lib/context.ts";
import { lang } from "../lib/i18n.ts";
import { proxied } from "../config.ts";
import { hkoStandardUrl, type Camera } from "../map/cameras.ts";
import { getCachedPulse, parseAtmosphereFromPulse } from "../lib/pulse.ts";
import type { PinnedCamera, TwinStore } from "../core/twinStore.ts";

export interface DossierTarget {
  name: string;
  lat: number;
  lon: number;
  district?: string;
}

export interface DossierHandle {
  open(target: DossierTarget): void;
  close(): void;
}

interface MtrEntry { code: string; name_tc: string; name_en: string; lat: number; lon: number }
interface CarparkEntry { park_id: string; name_tc?: string; name_en?: string; latitude?: number; longitude?: number }
interface AedFeature { geometry?: { coordinates?: [number, number] }; properties?: { n?: string; p?: string; a?: string } }
interface EvFeature { geometry?: { coordinates?: [number, number] }; properties?: { location_tc?: string; location_en?: string; total?: number } }
interface WaterRec { district?: string; address?: string; water_type?: string; status?: string; lat?: number; lng?: number }

let localCache: {
  mtr: MtrEntry[];
  carparks: CarparkEntry[];
  aeds: AedFeature[];
  evs: EvFeature[];
  water: WaterRec[];
} | null = null;

async function ensureLocalDatasets() {
  if (localCache) return localCache;
  const safeJson = async <T>(path: string, fallback: T): Promise<T> => {
    try {
      const r = await fetch(path);
      return r.ok ? ((await r.json()) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const [mtrJ, cpJ, aedJ, evJ, waterJ] = await Promise.all([
    safeJson<{ stations?: Record<string, MtrEntry> }>("data/mtr_stations.json", {}),
    safeJson<{ car_park?: CarparkEntry[] }>("data/carpark_info.json", {}),
    safeJson<{ features?: AedFeature[] }>("data/aed.json", {}),
    safeJson<{ features?: EvFeature[] }>("data/ev_chargers.geojson", {}),
    safeJson<{ records?: WaterRec[] }>("data/water_suspension.json", {}),
  ]);
  localCache = {
    mtr: Object.values(mtrJ.stations ?? {}),
    carparks: cpJ.car_park ?? [],
    aeds: aedJ.features ?? [],
    evs: evJ.features ?? [],
    water: waterJ.records ?? [],
  };
  return localCache;
}

export function createDossier(
  root: HTMLElement,
  cameras: { td: Camera[]; hko: Camera[] },
  store: TwinStore,
  onOpen?: (target: DossierTarget) => void,
  onClose?: () => void,
): DossierHandle {
  const close = () => {
    root.hidden = true;
    clear(root);
    onClose?.();
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !root.hidden) close();
  });

  const open = (target: DossierTarget) => {
    onOpen?.(target);
    const tc = lang() === "tc";
    const allCams = [...cameras.td, ...cameras.hko];
    const nearest = allCams
      .map((c) => ({ cam: c, km: distanceKm(target.lat, target.lon, c.lat, c.lon) }))
      .sort((a, b) => a.km - b.km)
      .slice(0, 3);

    const pulse = getCachedPulse();
    const atmo = parseAtmosphereFromPulse(pulse);

    clear(root);
    root.hidden = false;

    const civicBox = h("div", { class: "dos-civic" }, h("span", { class: "dos-sub" }, tc ? "載入社區設施中…" : "Loading local civic assets…"));

    root.append(
      h(
        "div",
        { class: "dos-head" },
        h(
          "div",
          { class: "dos-title-wrap" },
          h("span", { class: "dos-kicker" }, tc ? "500 米社區簡報" : "500M NEIGHBOURHOOD"),
          h("h3", { class: "dos-title" }, target.name),
          h("span", { class: "dos-sub" }, `${target.district ? `${target.district} · ` : ""}${target.lat.toFixed(5)}, ${target.lon.toFixed(5)}`),
        ),
        h("button", { class: "dos-close", type: "button", "aria-label": tc ? "關閉" : "Close", onclick: close }, "×"),
      ),
      h(
        "div",
        { class: "dos-metrics" },
        h("div", { class: "dos-m" }, h("span", {}, tc ? "氣溫" : "Temp"), h("b", {}, atmo.tempC !== null ? `${atmo.tempC}°C` : "—")),
        h("div", { class: "dos-m" }, h("span", {}, tc ? "能見度" : "Vis"), h("b", {}, atmo.visibilityKm !== null ? `${atmo.visibilityKm} km` : "—")),
        h("div", { class: "dos-m" }, h("span", {}, tc ? "閃電/小時" : "Lightning"), h("b", {}, String(atmo.lightningPastHour))),
      ),
      civicBox,
      h("div", { class: "dos-sec-h" }, tc ? "最近實時鏡頭（可釘選至畫面）" : "Nearest Live Cameras (Pin to PiP)"),
      h(
        "div",
        { class: "dos-cams" },
        ...nearest.map(({ cam, km }) => {
          const src = cam.kind === "hko" ? proxied(hkoStandardUrl(cam.img)) : cam.img;
          const pinItem: PinnedCamera = { id: cam.id, name: cam.name, src, kind: cam.kind, lat: cam.lat, lon: cam.lon };
          const pinBtn = h(
            "button",
            {
              class: "dos-pin",
              type: "button",
              onclick: () => {
                const pinned = store.togglePinCamera(pinItem);
                pinBtn.textContent = pinned ? (tc ? "已釘選" : "Pinned") : tc ? "釘選 PiP" : "Pin PiP";
              },
            },
            store.get().pinnedCameras.some((c) => c.id === cam.id)
              ? tc ? "已釘選" : "Pinned"
              : tc ? "釘選 PiP" : "Pin PiP",
          );
          const imgEl = h("img", { src, alt: cam.name, loading: "lazy" }) as HTMLImageElement;
          imgEl.addEventListener("error", () => imgEl.classList.add("is-dead"));
          return h(
            "div",
            { class: "dos-cam-row" },
            imgEl,
            h(
              "div",
              { class: "dos-cam-meta" },
              h("b", {}, cam.name),
              h("span", {}, `${Math.round(km * 1000)} m · ${cam.kind === "hko" ? (tc ? "天文台" : "HKO") : tc ? "運輸署" : "TD"}`),
            ),
            pinBtn,
          );
        }),
      ),
      h(
        "div",
        { class: "dos-actions" },
        h(
          "button",
          {
            class: "v2-pill v2-pill-accent",
            type: "button",
            onclick: () => {
              store.setCamera({ lat: target.lat, lon: target.lon, zoom: 15.2, pitch: 58, altitudeM: 650 });
              store.patch({ engine: "cesium", layout: "cinema" });
              close();
            },
          },
          tc ? "切換至 3D 實景檢視" : "Open in 3D Twin",
        ),
        h(
          "button",
          {
            class: "v2-pill",
            type: "button",
            onclick: () => {
              store.setScope({
                kind: "route",
                district: null,
                route: [[target.lat, target.lon], [22.2819, 114.158]],
                routeLabel: tc ? `${target.name} → 中環` : `${target.name} → Central`,
              });
              close();
            },
          },
          tc ? "設為通勤走廊 (0.5km)" : "Set Commute (0.5km)",
        ),
        h(
          "a",
          {
            class: "v2-pill",
            href: "https://3d.map.gov.hk/",
            target: "_blank",
            rel: "noopener noreferrer",
            title: tc
              ? "開啟地政總署 3D 地圖（360° 街景、3D 室內大廈／港鐵站、3D 行人路線搜尋）"
              : "Open LandsD 3D Map (Streetscape 360, 3D Indoor Building/MTR, 3D Pedestrian Route)",
          },
          tc ? "360° 街景 / 室內 ↗" : "360° / Indoor ↗",
        ),
      ),
    );

    // Populate real nearest MTR, AED, EV charger, carpark, and WSD water suspension check.
    void ensureLocalDatasets().then((ds) => {
      if (root.hidden) return;
      clear(civicBox);

      const bestMtr = ds.mtr
        .map((m) => ({ m, km: distanceKm(target.lat, target.lon, m.lat, m.lon) }))
        .sort((a, b) => a.km - b.km)[0];
      const bestCp = ds.carparks
        .filter((c) => Number.isFinite(c.latitude) && Number.isFinite(c.longitude))
        .map((c) => ({ c, km: distanceKm(target.lat, target.lon, c.latitude!, c.longitude!) }))
        .sort((a, b) => a.km - b.km)[0];
      const bestAed = ds.aeds
        .filter((a) => Array.isArray(a.geometry?.coordinates))
        .map((a) => ({ a, km: distanceKm(target.lat, target.lon, a.geometry!.coordinates![1], a.geometry!.coordinates![0]) }))
        .sort((a, b) => a.km - b.km)[0];
      const bestEv = ds.evs
        .filter((e) => Array.isArray(e.geometry?.coordinates))
        .map((e) => ({ e, km: distanceKm(target.lat, target.lon, e.geometry!.coordinates![1], e.geometry!.coordinates![0]) }))
        .sort((a, b) => a.km - b.km)[0];
      const nearbyWater = ds.water.filter(
        (w) => w.status === "現正停水" && Number.isFinite(w.lat) && Number.isFinite(w.lng) && distanceKm(target.lat, target.lon, w.lat!, w.lng!) <= 0.5,
      );

      const row = (label: string, text: string, warn = false) =>
        h("div", { class: `dos-c-row${warn ? " is-warn" : ""}` }, h("span", { class: "dos-c-k" }, label), h("b", { class: "dos-c-v" }, text));

      if (bestMtr) {
        civicBox.append(row(tc ? "最近港鐵" : "MTR", `${tc ? bestMtr.m.name_tc : bestMtr.m.name_en} · ${Math.round(bestMtr.km * 1000)} m`));
      }
      if (bestAed) {
        const pub = /^y/i.test(String(bestAed.a.properties?.p ?? ""));
        civicBox.append(
          row(
            tc ? "最近 AED" : "AED",
            `${bestAed.a.properties?.n ?? "AED"} · ${Math.round(bestAed.km * 1000)} m · ${pub ? (tc ? "公眾可用" : "Public") : (tc ? "限制使用" : "Restricted")}`,
          ),
        );
      }
      if (bestCp) {
        civicBox.append(row(tc ? "最近停車場" : "Carpark", `${tc ? bestCp.c.name_tc || bestCp.c.name_en : bestCp.c.name_en || bestCp.c.name_tc} · ${Math.round(bestCp.km * 1000)} m`));
      }
      if (bestEv) {
        civicBox.append(
          row(
            tc ? "最近充電站" : "EV",
            `${tc ? bestEv.e.properties?.location_tc || bestEv.e.properties?.location_en : bestEv.e.properties?.location_en || bestEv.e.properties?.location_tc} · ${Math.round(bestEv.km * 1000)} m`,
          ),
        );
      }
      if (nearbyWater.length > 0) {
        civicBox.append(row(tc ? "500m 停水" : "Water Cut", `${nearbyWater.length} 宗現正停水`, true));
      }
    });
  };

  return { open, close };
}

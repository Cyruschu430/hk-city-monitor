// dossier.ts — 500m Neighbourhood Dossier ("My Area" hyper-local situational brief).
// Fuses nearest cameras (with 1-click PiP pin), nearest district microclimate & AQHI,
// and coordinates from LandsD ALS search or any map click. Zero LLM calls.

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

export function createDossier(
  root: HTMLElement,
  cameras: { td: Camera[]; hko: Camera[] },
  store: TwinStore,
): DossierHandle {
  const close = () => {
    root.hidden = true;
    clear(root);
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !root.hidden) close();
  });

  const open = (target: DossierTarget) => {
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
        h(
          "div",
          { class: "dos-m" },
          h("span", {}, tc ? "氣溫" : "Temp"),
          h("b", {}, atmo.tempC !== null ? `${atmo.tempC}°C` : "—"),
        ),
        h(
          "div",
          { class: "dos-m" },
          h("span", {}, tc ? "能見度" : "Vis"),
          h("b", {}, atmo.visibilityKm !== null ? `${atmo.visibilityKm} km` : "—"),
        ),
        h(
          "div",
          { class: "dos-m" },
          h("span", {}, tc ? "閃電/小時" : "Lightning"),
          h("b", {}, String(atmo.lightningPastHour)),
        ),
      ),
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
              ? tc
                ? "已釘選"
                : "Pinned"
              : tc
                ? "釘選 PiP"
                : "Pin PiP",
          );
          return h(
            "div",
            { class: "dos-cam-row" },
            h("img", { src, alt: cam.name, loading: "lazy" }),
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
              store.setScope({ kind: "route", district: null, route: [[target.lat, target.lon], [22.2819, 114.158]], routeLabel: `${target.name} → 中環` });
              close();
            },
          },
          tc ? "設為通勤起點" : "Set Commute Start",
        ),
      ),
    );
  };

  return { open, close };
}

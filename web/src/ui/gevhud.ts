// gevhud.ts — God's Eye View (GEV) Tactical Telemetry HUD:
//   - Hairline 4-corner tactical viewfinder frame
//   - 60fps Top-Center Aviation Heading Compass Tape (N · 015 · 030 · NE ...)
//   - Bottom-Left Live Camera Pose & 2.5D Network Telemetry Strip

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { CameraPose } from "../core/twinStore.ts";

export interface GevVitals {
  ferries: number;
  roadSegments: number;
  roadSlow: number;
  cameras: number;
}

export interface GevHudDeps {
  mapWrap: HTMLElement;
}

export interface GevHudHandle {
  setVisible(on: boolean): void;
  isVisible(): boolean;
  setPose(pose: CameraPose): void;
  setVitals(v: Partial<GevVitals>): void;
}

const CARDINAL: Record<number, string> = {
  0: "N",
  45: "NE",
  90: "E",
  135: "SE",
  180: "S",
  225: "SW",
  270: "W",
  315: "NW",
};

export function createGevHud(deps: GevHudDeps): GevHudHandle {
  let visible = false;
  let pose: CameraPose = { lat: 22.2905, lon: 114.1675, zoom: 13.45, pitch: 52, bearing: -18, altitudeM: 2200 };
  let vitals: GevVitals = { ferries: 0, roadSegments: 0, roadSlow: 0, cameras: 1047 };

  // 1. Hairline tactical corner brackets
  const frameEl = h(
    "div",
    { id: "v2GevFrame", "aria-hidden": "true" },
    h("span", { class: "gev-c gev-tl" }),
    h("span", { class: "gev-c gev-tr" }),
    h("span", { class: "gev-c gev-bl" }),
    h("span", { class: "gev-c gev-br" }),
  );

  // 2. Top-Center 60fps Tactical Heading Compass Tape
  const compassEl = h("div", { id: "v2GevCompass", "aria-hidden": "true" });
  const compassTicks = h("div", { class: "gev-cmp-ticks" });
  const compassVal = h("span", { class: "gev-cmp-val" }, "342°");
  compassEl.append(compassTicks, compassVal);

  // 3. Bottom-Left Live Camera Pose & 2.5D Vitals Telemetry
  const telemEl = h("div", { id: "v2GevTelem" });
  const poseRow = h("div", { class: "gev-pose" });
  const vitalsRow = h("div", { class: "gev-vitals" });
  telemEl.append(poseRow, vitalsRow);

  deps.mapWrap.append(frameEl, compassEl, telemEl);

  const normHdg = (b: number) => ((Math.round(b) % 360) + 360) % 360;

  const paintCompass = (hdg: number) => {
    compassVal.textContent = `${String(hdg).padStart(3, "0")}°`;
    const base = Math.floor(hdg / 15) * 15;
    const parts: string[] = [];
    for (let step = -3; step <= 3; step++) {
      const deg = (((base + step * 15) % 360) + 360) % 360;
      const lbl = CARDINAL[deg] ?? String(deg).padStart(3, "0");
      parts.push(lbl);
    }
    compassTicks.textContent = parts.join(" · ");
  };

  const paintPose = () => {
    const hdg = normHdg(pose.bearing);
    const alt = Math.max(80, Math.round(pose.altitudeM)).toLocaleString("en-US");
    poseRow.textContent = `${pose.lat.toFixed(4)}°N ${pose.lon.toFixed(4)}°E · ALT ${alt}m · HDG ${String(hdg).padStart(3, "0")}° · PITCH ${Math.round(pose.pitch)}°`;
    paintCompass(hdg);
  };

  const paintVitals = () => {
    const tc = lang() === "tc";
    clear(vitalsRow);
    vitalsRow.append(
      h("span", { class: "gev-v-chip" }, `⛴ ${vitals.ferries}`),
      h(
        "span",
        { class: "gev-v-chip" },
        `🛣 ${vitals.roadSegments.toLocaleString("en-US")}`,
        vitals.roadSlow > 0 ? h("b", { class: "gev-v-slow" }, ` · ${tc ? "慢" : "Slow"} ${vitals.roadSlow}`) : "",
      ),
      h("span", { class: "gev-v-chip" }, `📷 ${vitals.cameras.toLocaleString("en-US")}`),
    );
  };

  const syncVisible = () => {
    frameEl.hidden = !visible;
    compassEl.hidden = !visible;
    telemEl.hidden = !visible;
  };

  paintPose();
  paintVitals();
  syncVisible();
  onLangChange(paintVitals);

  return {
    setVisible(on) {
      visible = on;
      syncVisible();
    },
    isVisible: () => visible,
    setPose(next) {
      pose = next;
      paintPose();
    },
    setVitals(partial) {
      vitals = { ...vitals, ...partial };
      paintVitals();
    },
  };
}

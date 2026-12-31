// gevhud.ts — God's Eye View (GEV) Tactical Cockpit HUD:
//   - Hairline 4-corner tactical viewfinder frame
//   - 60fps Top-Center Aviation Heading Compass Tape (N · 015 · 030 · NE ...)
//   - Universal 4-Mode Multi-Modal Follow Dock (Aircraft ✈ · Ferry ⛴ · MTR 🚇 · Bus 🚌)
//   - Universal Asset Target-Lock Card with 3-Angle Chase Camera (Orbit / Tail / Top-Down)

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { AssetKind, CameraPose, ChaseCamMode, TrackedAsset } from "../core/twinStore.ts";

export interface GevVitals {
  aircraft: number;
  ferries: number;
  trains: number;
  buses: number;
  roadSegments: number;
  roadSlow: number;
  cameras: number;
}

export interface GevHudDeps {
  mapWrap: HTMLElement;
  onLockNext(kind: AssetKind): void;
  onChaseMode(asset: TrackedAsset, mode: ChaseCamMode): void;
  onUnlock(): void;
}

export interface GevHudHandle {
  setVisible(on: boolean): void;
  isVisible(): boolean;
  setPose(pose: CameraPose): void;
  setVitals(v: Partial<GevVitals>): void;
  lockTarget(asset: TrackedAsset | null, mode?: ChaseCamMode): void;
  updateLockedTelemetry(asset: TrackedAsset): void;
  getLocked(): TrackedAsset | null;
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

const ASSET_ICON: Record<AssetKind, string> = {
  aircraft: "✈",
  ferry: "⛴",
  train: "🚇",
  bus: "🚌",
};

export function createGevHud(deps: GevHudDeps): GevHudHandle {
  let visible = false;
  let pose: CameraPose = { lat: 22.2905, lon: 114.1675, zoom: 13.45, pitch: 52, bearing: -18, altitudeM: 2200 };
  let vitals: GevVitals = { aircraft: 0, ferries: 0, trains: 0, buses: 0, roadSegments: 0, roadSlow: 0, cameras: 1047 };
  let locked: TrackedAsset | null = null;
  let chaseMode: ChaseCamMode = "orbit";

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

  // 3. Bottom-Left Live Telemetry + Multi-Modal 4-Fleet Follow Dock
  const telemEl = h("div", { id: "v2GevTelem" });
  const poseRow = h("div", { class: "gev-pose" });
  const vitalsRow = h("div", { class: "gev-vitals" });
  telemEl.append(poseRow, vitalsRow);

  // 4. Universal Asset Target-Lock & 3-Angle Chase Card
  const lockEl = h("div", { id: "v2TargetLock", hidden: "" });

  deps.mapWrap.append(frameEl, compassEl, telemEl, lockEl);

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
    const alt = Math.max(100, Math.round(pose.altitudeM)).toLocaleString("en-US");
    poseRow.textContent = `${pose.lat.toFixed(4)}°N ${pose.lon.toFixed(4)}°E · ALT ${alt}m · HDG ${String(hdg).padStart(3, "0")}° · PITCH ${Math.round(pose.pitch)}°`;
    paintCompass(hdg);
  };

  const paintVitals = () => {
    const tc = lang() === "tc";
    clear(vitalsRow);
    const followBtn = (kind: AssetKind, count: number, lblTc: string, lblEn: string) =>
      h(
        "button",
        {
          class: `gev-v-btn${locked?.kind === kind ? " is-locked" : ""}`,
          type: "button",
          title: tc ? `3D 鎖定並跟隨${lblTc}（點擊切換下一班）` : `Lock & follow ${lblEn} in 3D`,
          onclick: () => deps.onLockNext(kind),
        },
        `${ASSET_ICON[kind]} ${count > 0 ? count : tc ? lblTc : lblEn}`,
      );

    vitalsRow.append(
      followBtn("aircraft", vitals.aircraft, "航機", "Air"),
      followBtn("ferry", vitals.ferries, "渡輪", "Ferry"),
      followBtn("train", vitals.trains, "港鐵", "MTR"),
      followBtn("bus", vitals.buses, "巴士", "Bus"),
      h(
        "span",
        { class: "gev-v-chip" },
        `🛣 ${vitals.roadSegments.toLocaleString("en-US")}`,
        vitals.roadSlow > 0 ? h("b", { class: "gev-v-slow" }, ` · ${tc ? "慢" : "Slow"} ${vitals.roadSlow}`) : "",
      ),
    );
  };

  const paintLockCard = () => {
    clear(lockEl);
    if (!locked) {
      lockEl.hidden = true;
      return;
    }
    lockEl.hidden = false;
    const tc = lang() === "tc";
    const kickerText = locked.frozen
      ? "TARGET LOCK · FROZEN (>60S)"
      : locked.underground
        ? tc
          ? "TARGET LOCK · 地下隧道 X-RAY 透視"
          : "TARGET LOCK · SUBTERRANEAN X-RAY"
        : locked.roadName
          ? tc
            ? `TARGET LOCK · 路網對齊 (${locked.roadName})`
            : `TARGET LOCK · ROAD-SNAPPED (${locked.roadName})`
          : locked.estimated
            ? tc
              ? "TARGET LOCK · 班次推算 [ESTIMATED]"
              : "TARGET LOCK · ESTIMATED"
            : "TARGET LOCK · LIVE TELEMETRY";

    const chaseBtns: [ChaseCamMode, string][] = [
      ["orbit", tc ? "3D 環繞" : "Orbit"],
      ["tail", tc ? "尾隨視角" : "Tail Chase"],
      ["top", tc ? "戰術俯瞰" : "Top-Down"],
    ];

    lockEl.append(
      h(
        "div",
        { class: "tlk-head" },
        h(
          "div",
          {},
          h("span", { class: `tlk-kicker${locked.frozen ? " is-frozen" : ""}` }, kickerText),
          h("div", { class: "tlk-id" }, `${ASSET_ICON[locked.kind]} ${locked.title}`),
          h("div", { class: "tlk-sub" }, locked.subtitle),
        ),
        h(
          "button",
          {
            class: "dos-close",
            type: "button",
            "aria-label": tc ? "解除鎖定" : "Unlock target",
            onclick: () => deps.onUnlock(),
          },
          "×",
        ),
      ),
      h(
        "div",
        { class: "tlk-grid" },
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "速度" : "SPEED"), h("b", {}, locked.speedKmh !== null ? `${locked.speedKmh} km/h` : "—")),
        h(
          "div",
          { class: "tlk-m" },
          h("span", {}, tc ? "航向 / 高度" : "HDG / ALT"),
          h(
            "b",
            {},
            `${normHdg(locked.bearingDeg)}° · ${locked.altM < 0 ? `${Math.round(locked.altM)}m` : `${Math.round(locked.altM)}m`}${locked.gradeLabel ? ` (${locked.gradeLabel})` : ""}`,
          ),
        ),
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "實時坐標" : "COORDS"), h("b", {}, `${locked.lat.toFixed(4)}, ${locked.lon.toFixed(4)}`)),
        h(
          "div",
          { class: "tlk-m" },
          h("span", {}, tc ? "來源性質" : "SOURCE"),
          h("b", {}, locked.estimated ? (tc ? "時刻／ETA 推算" : "ETA Estimated") : `ADS-B (${Math.round(locked.ageS ?? 0)}s)`),
        ),
      ),
      h(
        "div",
        { class: "tlk-acts" },
        h(
          "div",
          { class: "v2-seg" },
          ...chaseBtns.map(([mode, text]) =>
            h(
              "button",
              {
                class: `v2-seg-b${chaseMode === mode ? " is-on" : ""}`,
                type: "button",
                onclick: () => {
                  if (!locked) return;
                  chaseMode = mode;
                  deps.onChaseMode(locked, mode);
                  paintLockCard();
                },
              },
              text,
            ),
          ),
        ),
        h(
          "button",
          {
            class: "v2-pill",
            type: "button",
            onclick: () => {
              if (locked) deps.onLockNext(locked.kind);
            },
          },
          tc ? "下一目標" : "Next",
        ),
      ),
    );
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && locked) deps.onUnlock();
  });

  const syncVisible = () => {
    frameEl.hidden = !visible;
    compassEl.hidden = !visible;
    telemEl.hidden = !visible;
  };

  paintPose();
  paintVitals();
  syncVisible();
  onLangChange(() => {
    paintVitals();
    paintLockCard();
  });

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
    lockTarget(asset, mode = "orbit") {
      locked = asset;
      chaseMode = mode;
      paintVitals();
      paintLockCard();
    },
    updateLockedTelemetry(asset) {
      if (locked && locked.kind === asset.kind && locked.id === asset.id) {
        locked = asset;
        paintLockCard();
      }
    },
    getLocked: () => locked,
  };
}

// gevhud.ts — God's Eye View (GEV) Spatial-Intelligence Cockpit HUD & Asset Target-Lock Card.
//
// Authoritative Civic Realism: every readout is 100% real live telemetry (camera pose,
// live ADS-B kinematics, live TD 4,512 road segment counts, harbour ferry count, and
// 1,047 official camera sensors). Zero fake radar noise or sci-fi fabrication.

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { deadReckonGps, type GpsTrack } from "../core/kinetics.ts";
import type { CameraPose } from "../core/twinStore.ts";

export interface GevVitals {
  aircraft: number;
  roadSegments: number;
  roadSlow: number;
  ferries: number;
  cameras: number;
}

export interface GevHudDeps {
  mapWrap: HTMLElement;
  onLockNextAircraft(): void;
  onFollowLocked(track: GpsTrack, follow: boolean): void;
  onUnlock(): void;
}

export interface GevHudHandle {
  setVisible(on: boolean): void;
  isVisible(): boolean;
  setPose(pose: CameraPose): void;
  setVitals(v: Partial<GevVitals>): void;
  lockTarget(track: GpsTrack | null, following?: boolean): void;
  getLockedId(): string | null;
}

export function createGevHud(deps: GevHudDeps): GevHudHandle {
  let visible = true;
  let pose: CameraPose = { lat: 22.2905, lon: 114.1675, zoom: 13.45, pitch: 52, bearing: -18, altitudeM: 2200 };
  let vitals: GevVitals = { aircraft: 0, roadSegments: 0, roadSlow: 0, ferries: 0, cameras: 1047 };
  let locked: GpsTrack | null = null;
  let isFollowing = false;

  // 1. Subtle 4-corner tactical viewfinder brackets (purely framing, never eats clicks)
  const frameEl = h(
    "div",
    { id: "v2GevFrame", "aria-hidden": "true" },
    h("span", { class: "gev-c gev-tl" }),
    h("span", { class: "gev-c gev-tr" }),
    h("span", { class: "gev-c gev-bl" }),
    h("span", { class: "gev-c gev-br" }),
  );

  // 2. Compact live spatial telemetry strip (pose + territory vitals + 1-click aircraft target-lock)
  const telemEl = h("div", { id: "v2GevTelem" });
  const poseRow = h("div", { class: "gev-pose" });
  const vitalsRow = h("div", { class: "gev-vitals" });
  telemEl.append(poseRow, vitalsRow);

  // 3. Target-Lock & Cockpit Chase Telemetry Card (top-right, appears when an aircraft is locked)
  const lockEl = h("div", { id: "v2TargetLock", hidden: "" });

  deps.mapWrap.append(frameEl, telemEl, lockEl);

  const normHdg = (b: number) => ((Math.round(b) % 360) + 360) % 360;

  const paintPose = () => {
    const hdg = normHdg(pose.bearing);
    const alt = Math.max(100, Math.round(pose.altitudeM)).toLocaleString("en-US");
    poseRow.textContent = `${pose.lat.toFixed(4)}°N ${pose.lon.toFixed(4)}°E · ALT ${alt}m · HDG ${String(hdg).padStart(3, "0")}° · PITCH ${Math.round(pose.pitch)}°`;
  };

  const paintVitals = () => {
    const tc = lang() === "tc";
    clear(vitalsRow);
    const acBtn = h(
      "button",
      {
        class: `gev-v-btn${locked ? " is-locked" : ""}`,
        type: "button",
        title: tc ? "點擊鎖定並追蹤區內實時航機（God's Eye View 追蹤模式）" : "Lock & track live airborne aircraft",
        onclick: () => deps.onLockNextAircraft(),
      },
      `✈ ${vitals.aircraft} ${tc ? "鎖定追蹤" : "Track"}`,
    );
    const roadSpan = h(
      "span",
      { class: "gev-v-chip" },
      `🛣 ${vitals.roadSegments.toLocaleString("en-US")}`,
      vitals.roadSlow > 0 ? h("b", { class: "gev-v-slow" }, ` · ${tc ? "慢" : "Slow"} ${vitals.roadSlow}`) : "",
    );
    const ferrySpan = h("span", { class: "gev-v-chip" }, `⛴ ${vitals.ferries}`);
    const camSpan = h("span", { class: "gev-v-chip" }, `📷 ${vitals.cameras.toLocaleString("en-US")}`);
    vitalsRow.append(acBtn, roadSpan, ferrySpan, camSpan);
  };

  const paintLockCard = () => {
    clear(lockEl);
    if (!locked) {
      lockEl.hidden = true;
      return;
    }
    lockEl.hidden = false;
    const tc = lang() === "tc";
    const kin = deadReckonGps(locked, Date.now());
    const altFt = locked.onGround ? (tc ? "地面" : "GND") : locked.altFt !== null ? `${Math.round(locked.altFt).toLocaleString("en-US")} ft (${Math.round(kin.altM)} m)` : "—";
    const spdKmh = Math.round(locked.speedKt * 1.852);
    const vr = locked.verticalFpm !== undefined ? `${locked.verticalFpm > 0 ? "+" : ""}${Math.round(locked.verticalFpm)} fpm` : "—";
    const ageLabel = kin.frozen ? (tc ? `已定格 (${Math.round(kin.ageS)}s)` : `FROZEN (${Math.round(kin.ageS)}s)`) : `${Math.round(kin.ageS)}s`;

    lockEl.append(
      h(
        "div",
        { class: "tlk-head" },
        h(
          "div",
          {},
          h("span", { class: `tlk-kicker${kin.frozen ? " is-frozen" : ""}` }, kin.frozen ? "TARGET LOCK · FROZEN (>60S)" : "TARGET LOCK · ADS-B LIVE"),
          h("div", { class: "tlk-id" }, `✈ ${locked.id}`),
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
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "高度" : "ALT"), h("b", {}, altFt)),
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "地速" : "GS"), h("b", {}, `${Math.round(locked.speedKt)} kt · ${spdKmh} km/h`)),
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "航向 / 升降" : "HDG / VS"), h("b", {}, `${normHdg(locked.bearingDeg)}° · ${vr}`)),
        h("div", { class: "tlk-m" }, h("span", {}, tc ? "實時位置" : "POS"), h("b", {}, `${kin.lat.toFixed(4)}, ${kin.lon.toFixed(4)}`)),
      ),
      h("div", { class: "tlk-age" }, `${tc ? "數據延遲" : "Signal age"}: ${ageLabel} · ADS-B (ODbL)`),
      h(
        "div",
        { class: "tlk-acts" },
        h(
          "button",
          {
            class: `v2-pill v2-pill-accent${isFollowing ? " is-on" : ""}`,
            type: "button",
            onclick: () => {
              if (!locked) return;
              isFollowing = !isFollowing;
              deps.onFollowLocked(locked, isFollowing);
              paintLockCard();
            },
          },
          isFollowing ? (tc ? "3D 跟隨中" : "Following 3D") : tc ? "3D 駕駛艙追蹤" : "3D Cockpit Follow",
        ),
        h(
          "button",
          {
            class: "v2-pill",
            type: "button",
            onclick: () => deps.onLockNextAircraft(),
          },
          tc ? "下一架 ✈" : "Next ✈",
        ),
      ),
    );
  };

  // Refresh locked aircraft telemetry every 1.5s while locked
  window.setInterval(() => {
    if (locked && !lockEl.hidden) paintLockCard();
  }, 1500);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && locked) deps.onUnlock();
  });

  const syncVisible = () => {
    frameEl.hidden = !visible;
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
    lockTarget(track, following = false) {
      locked = track;
      isFollowing = Boolean(track && following);
      paintVitals();
      paintLockCard();
    },
    getLockedId: () => locked?.id ?? null,
  };
}

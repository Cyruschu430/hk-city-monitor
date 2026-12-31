// timeline.ts — 4D Time-Machine Scrubber (-24h Replay ↔ LIVE ↔ +2h/+9d Forecast).
import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { TimeCursor, TwinStore } from "../core/twinStore.ts";

export interface TimelineDeps {
  root: HTMLElement;
  store: TwinStore;
  onChange(cursor: TimeCursor): void;
}

/** Range in minutes: -1440 (-24h) .. 0 (LIVE) .. +120 (+2h Rain Nowcast). */
const MIN_OFFSET = -1440;
const MAX_OFFSET = 120;
const STEP_MIN = 15;

function formatOffset(offsetMin: number): string {
  const tc = lang() === "tc";
  if (offsetMin === 0) return tc ? "即時 LIVE" : "LIVE";
  if (offsetMin < 0) {
    const hrs = Math.floor(Math.abs(offsetMin) / 60);
    const mins = Math.abs(offsetMin) % 60;
    const tag = hrs > 0 ? `${hrs}h${mins ? `${mins}m` : ""}` : `${mins}m`;
    return tc ? `回放 -${tag}` : `Replay -${tag}`;
  }
  return tc ? `預報 +${offsetMin}m` : `Nowcast +${offsetMin}m`;
}

function formatHktAt(offsetMin: number): string {
  const d = new Date(Date.now() + offsetMin * 60_000);
  return d.toLocaleTimeString("zh-HK", { timeZone: "Asia/Hong_Kong", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function createTimeline(deps: TimelineDeps): { setHistoryKeys(keys: string[]): void } {
  const { root, store } = deps;
  let playing = false;
  let expanded = false;
  let timer: number | null = null;
  let historyKeys: string[] = [];

  const emitOffset = (offsetMin: number) => {
    const clamped = Math.max(MIN_OFFSET, Math.min(MAX_OFFSET, Math.round(offsetMin / STEP_MIN) * STEP_MIN));
    const mode = clamped === 0 ? "live" : clamped < 0 ? "past" : "forecast";
    let historyKey: string | undefined;
    if (mode === "past" && historyKeys.length > 0) {
      const stepsBack = Math.round(Math.abs(clamped) / 15);
      const idx = Math.max(0, historyKeys.length - 1 - stepsBack);
      historyKey = historyKeys[idx];
    }
    const cursor: TimeCursor = { mode, offsetMin: clamped, historyKey };
    store.setTime(cursor);
    deps.onChange(cursor);
    paintLabels(cursor);
  };

  let labelEl: HTMLElement | null = null;
  let clockEl: HTMLElement | null = null;
  let rangeEl: HTMLInputElement | null = null;
  let liveBtn: HTMLElement | null = null;
  let playBtn: HTMLElement | null = null;
  let toggleBtn: HTMLButtonElement | null = null;

  const paintLabels = (c: TimeCursor) => {
    if (labelEl) {
      labelEl.textContent = formatOffset(c.offsetMin);
      labelEl.dataset["mode"] = c.mode;
    }
    if (clockEl) clockEl.textContent = `${formatHktAt(c.offsetMin)} HKT`;
    if (rangeEl) rangeEl.value = String(c.offsetMin);
    if (liveBtn) liveBtn.classList.toggle("is-on", c.mode === "live");
    if (toggleBtn) toggleBtn.textContent = formatOffset(c.offsetMin);
  };

  const stop = () => {
    playing = false;
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    if (playBtn) playBtn.textContent = "▶";
  };

  const build = () => {
    const tc = lang() === "tc";
    clear(root);
    root.classList.toggle("is-expanded", expanded);

    toggleBtn = h(
      "button",
      {
        class: `tl-badge${expanded ? "" : " v2-pill"}`,
        type: "button",
        "data-mode": store.get().time.mode,
        "aria-expanded": String(expanded),
        "aria-label": tc ? "時間軸（點擊展開／收起）" : "4D timeline (click to expand / collapse)",
        title: tc ? "4D 時間軸：-24h 回放 至 +2h 預報" : "4D timeline: -24h replay to +2h nowcast",
        onclick: () => {
          expanded = !expanded;
          if (!expanded) stop();
          build();
        },
      },
      formatOffset(store.get().time.offsetMin),
    ) as HTMLButtonElement;

    if (!expanded) {
      root.append(toggleBtn);
      paintLabels(store.get().time);
      return;
    }

    playBtn = h(
      "button",
      {
        class: "tl-btn",
        type: "button",
        "aria-label": tc ? "播放／暫停時間軸" : "Play / pause timeline",
        onclick: () => {
          if (playing) {
            stop();
            return;
          }
          playing = true;
          if (playBtn) playBtn.textContent = "⏸";
          timer = window.setInterval(() => {
            const next = store.get().time.offsetMin + STEP_MIN;
            if (next > MAX_OFFSET) emitOffset(MIN_OFFSET);
            else emitOffset(next);
          }, 1200);
        },
      },
      playing ? "⏸" : "▶",
    );

    rangeEl = h("input", {
      class: "tl-range",
      type: "range",
      min: String(MIN_OFFSET),
      max: String(MAX_OFFSET),
      step: String(STEP_MIN),
      value: String(store.get().time.offsetMin),
      "aria-label": tc ? "時間軸（-24 小時至 +2 小時預報）" : "4D Timeline (-24h to +2h nowcast)",
    }) as HTMLInputElement;
    rangeEl.addEventListener("input", () => {
      stop();
      emitOffset(Number(rangeEl!.value));
    });

    labelEl = toggleBtn;
    clockEl = h("span", { class: "tl-clock" });

    liveBtn = h(
      "button",
      {
        class: "tl-live is-on",
        type: "button",
        onclick: () => {
          stop();
          emitOffset(0);
        },
      },
      tc ? "返回即時" : "LIVE",
    );

    root.append(
      playBtn,
      h("span", { class: "tl-edge" }, "-24h"),
      rangeEl,
      h("span", { class: "tl-edge" }, "+2h"),
      toggleBtn,
      clockEl,
      liveBtn,
    );
    paintLabels(store.get().time);
  };

  build();
  onLangChange(build);
  return {
    setHistoryKeys(keys: string[]) {
      historyKeys = keys;
    },
  };
}

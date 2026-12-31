// citybrain.ts — Civic AI City Brain Tactical Spatial Reasoning & Decision Drawer.
// Presents live geocoded HK incidents (Special Traffic News, unreported congestion clusters,
// A&E surges, active water cuts) with cited cross-layer evidence, 1-click 3D fly-to,
// nearest live TD camera verification, and actionable decision recommendations.

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { BrainCameraRef, BrainInsight, BrainTelemetry } from "../lib/spatialBrain.ts";

export interface CityBrainDeps {
  root: HTMLElement;
  onFocusInsight(insight: BrainInsight): void;
  onInspectCamera(cam: BrainCameraRef): void;
  onSyncPanel?(insight: BrainInsight): void;
  onRefresh?(): void;
  onClose(): void;
}

export interface CityBrainHandle {
  setInsights(insights: BrainInsight[], telemetry?: BrainTelemetry): void;
  open(focusId?: string): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  count(): number;
}

function fmtHktClock(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 19);
  const d = new Date(ms + 8 * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} HKT`;
}

export function createCityBrainDrawer(deps: CityBrainDeps): CityBrainHandle {
  const { root } = deps;
  let insights: BrainInsight[] = [];
  let telemetry: BrainTelemetry | null = null;
  let activeId: string | null = null;
  let openState = false;

  const sevLabel = (s: BrainInsight["severity"], tc: boolean) =>
    s === "critical" ? (tc ? "嚴重" : "CRITICAL") : s === "high" ? (tc ? "高影響" : "HIGH") : tc ? "提示" : "ADVISORY";

  const render = () => {
    clear(root);
    root.hidden = !openState;
    if (!openState) return;
    const tc = lang() === "tc";

    const head = h(
      "div",
      { class: "cb-head" },
      h(
        "div",
        {},
        h("span", { class: "cb-kicker" }, tc ? "CIVIC AI · 實時多源空間推理引擎（非模擬）" : "CIVIC AI · LIVE MULTI-SOURCE ENGINE"),
        h("h3", { class: "cb-title" }, tc ? `城市智腦決策簡報 (${insights.length})` : `City Brain Insights (${insights.length})`),
      ),
      h(
        "div",
        { style: "display:flex;align-items:center;gap:6px" },
        ...(deps.onRefresh
          ? [
              h(
                "button",
                {
                  class: "v2-pill",
                  type: "button",
                  title: tc ? "立即重新拉取官方實時數據並推理" : "Refresh live official feeds now",
                  onclick: () => deps.onRefresh?.(),
                },
                tc ? "↻ 更新" : "↻ Live",
              ),
            ]
          : []),
        h(
          "button",
          {
            class: "dos-close",
            type: "button",
            "aria-label": tc ? "關閉" : "Close",
            onclick: () => close(),
          },
          "×",
        ),
      ),
    );

    const liveStrip = telemetry
      ? h(
          "div",
          {
            class: "cb-ev",
            style: "padding:8px 12px;border-bottom:1px solid rgba(120,175,230,.14);background:rgba(4,16,30,.55);display:flex;flex-wrap:wrap;gap:6px;align-items:center",
          },
          h(
            "span",
            { class: "cb-ev-chip", style: "color:#5eead4;border-color:rgba(94,234,212,.35)" },
            tc
              ? `● 實時 ${telemetry.liveFeedIds.length} 源 · ${fmtHktClock(telemetry.computedAt)}`
              : `● LIVE ${telemetry.liveFeedIds.length} feeds · ${fmtHktClock(telemetry.computedAt)}`,
          ),
          ...(telemetry.cityAvgKmh !== null
            ? [
                h(
                  "span",
                  { class: "cb-ev-chip" },
                  tc
                    ? `全港均速 ${telemetry.cityAvgKmh} km/h (${telemetry.slowSegments} 慢 / ${telemetry.roadSegments} 段)`
                    : `Avg ${telemetry.cityAvgKmh} km/h (${telemetry.slowSegments} slow / ${telemetry.roadSegments})`,
                ),
              ]
            : []),
          ...(telemetry.maxAeWaitHrs !== null
            ? [
                h(
                  "span",
                  { class: "cb-ev-chip" },
                  tc ? `急症室最長 ${telemetry.maxAeWaitHrs}h+` : `Max A&E ${telemetry.maxAeWaitHrs}h+`,
                ),
              ]
            : []),
          ...(telemetry.activeWarnings > 0
            ? [
                h(
                  "span",
                  { class: "cb-ev-chip", style: "color:#fbbf24;border-color:rgba(251,191,36,.4)" },
                  tc ? `天文台警告 ${telemetry.activeWarnings} 項` : `${telemetry.activeWarnings} HKO warning(s)`,
                ),
              ]
            : []),
        )
      : null;

    const list = h("div", { class: "cb-list" });
    if (insights.length === 0) {
      list.append(
        h(
          "div",
          { class: "cb-empty" },
          tc
            ? "全港目前無異常空間疊加事件 — 實時路網、急症室及水務運作平穩。"
            : "No active spatial anomalies detected — road network, A&E, and water supply nominal.",
        ),
      );
    } else {
      for (const ins of insights) {
        const isSel = ins.id === activeId;
        const obsLabel = ins.observedAt ? fmtHktClock(ins.observedAt) : "";
        const card = h(
          "article",
          { class: `cb-card sev-${ins.severity}${isSel ? " is-sel" : ""}`, "data-insight-id": ins.id },
          h(
            "div",
            { class: "cb-card-top" },
            h("span", { class: `cb-sev sev-${ins.severity}` }, sevLabel(ins.severity, tc)),
            h("b", { class: "cb-card-title" }, tc ? ins.title.tc : ins.title.en),
          ),
          h("p", { class: "cb-reason" }, tc ? ins.reasoning.tc : ins.reasoning.en),
          h(
            "div",
            { class: "cb-decision" },
            h("span", { class: "cb-dec-tag" }, tc ? "決策建議" : "DECISION"),
            h("span", {}, tc ? ins.decision.tc : ins.decision.en),
          ),
          h(
            "div",
            { class: "cb-ev" },
            ...ins.evidence.map((e) => h("span", { class: "cb-ev-chip" }, e)),
            ...(obsLabel ? [h("span", { class: "cb-ev-chip", style: "opacity:.78" }, obsLabel)] : []),
          ),
          h(
            "div",
            { class: "cb-acts" },
            h(
              "button",
              {
                class: "v2-pill v2-pill-accent",
                type: "button",
                onclick: () => {
                  activeId = ins.id;
                  deps.onFocusInsight(ins);
                  render();
                },
              },
              tc ? "定位分析 (1.2km)" : "Fly & Inspect",
            ),
            ...(deps.onSyncPanel
              ? [
                  h(
                    "button",
                    {
                      class: "v2-pill",
                      type: "button",
                      onclick: () => {
                        activeId = ins.id;
                        deps.onSyncPanel?.(ins);
                        render();
                      },
                    },
                    tc ? "對應面板" : "Info Panel",
                  ),
                ]
              : []),
            ...(ins.nearestCameras[0]
              ? [
                  h(
                    "button",
                    {
                      class: "v2-pill",
                      type: "button",
                      onclick: () => deps.onInspectCamera(ins.nearestCameras[0]!),
                    },
                    tc ? `現場鏡頭 (${ins.nearestCameras[0]!.distM}m)` : `Live Cam (${ins.nearestCameras[0]!.distM}m)`,
                  ),
                ]
              : []),
          ),
        );
        list.append(card);
      }
    }

    if (liveStrip) root.append(head, liveStrip, list);
    else root.append(head, list);

    if (activeId) {
      const selEl = list.querySelector<HTMLElement>(".cb-card.is-sel");
      selEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const close = () => {
    openState = false;
    activeId = null;
    root.hidden = true;
    clear(root);
    deps.onClose();
  };

  const open = (focusId?: string) => {
    openState = true;
    if (focusId) activeId = focusId;
    render();
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openState) close();
  });

  onLangChange(() => {
    if (openState) render();
  });

  return {
    setInsights(next, nextTelemetry) {
      insights = next;
      if (nextTelemetry !== undefined) telemetry = nextTelemetry;
      if (openState) render();
    },
    open,
    close,
    toggle() {
      if (openState) close();
      else open();
    },
    isOpen: () => openState,
    count: () => insights.length,
  };
}

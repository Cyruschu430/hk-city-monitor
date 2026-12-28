// citybrain.ts — Civic AI City Brain Tactical Spatial Reasoning & Decision Drawer.
// Presents live geocoded HK incidents (Special Traffic News, unreported congestion clusters,
// A&E surges, active water cuts) with cited cross-layer evidence, 1-click 3D fly-to,
// nearest live TD camera verification, and actionable decision recommendations.

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import type { BrainCameraRef, BrainInsight } from "../lib/spatialBrain.ts";

export interface CityBrainDeps {
  root: HTMLElement;
  onFocusInsight(insight: BrainInsight): void;
  onInspectCamera(cam: BrainCameraRef): void;
  onClose(): void;
}

export interface CityBrainHandle {
  setInsights(insights: BrainInsight[]): void;
  open(focusId?: string): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  count(): number;
}

export function createCityBrainDrawer(deps: CityBrainDeps): CityBrainHandle {
  const { root } = deps;
  let insights: BrainInsight[] = [];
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
        h("span", { class: "cb-kicker" }, tc ? "CIVIC AI · 城市空間推理引擎" : "CIVIC AI · SPATIAL REASONING"),
        h("h3", { class: "cb-title" }, tc ? `城市智腦決策簡報 (${insights.length})` : `City Brain Insights (${insights.length})`),
      ),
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
    );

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
        const card = h(
          "article",
          { class: `cb-card sev-${ins.severity}${isSel ? " is-sel" : ""}` },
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

    root.append(head, list);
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
    setInsights(next) {
      insights = next;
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

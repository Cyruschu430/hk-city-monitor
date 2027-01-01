// presets.ts — Iconic 3D viewpoint pills, Split/Cinema switcher, Near Me GPS button
// and the 4D timeline slot (only mounted while the 3D view is on).
import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { VIEWPOINTS, type Viewpoint } from "../data/viewpoints.ts";
import type { LayoutMode, TwinStore } from "../core/twinStore.ts";

export interface PresetsBarDeps {
  root: HTMLElement;
  store: TwinStore;
  onViewpoint(vp: Viewpoint): void;
  onToggleEngine(next: "maplibre" | "cesium"): void;
  onLayout(layout: LayoutMode): void;
  onOpenGuide(): void;
  onToggleBrain(): void;
  getBrainCount(): number;
  isBrainOpen(): boolean;
  onToggleClouds(): void;
  isCloudsOn(): boolean;
  onToggleGlobal(): void;
  isGlobalOn(): boolean;
  onToggleRoadSpeed(): void;
  isRoadSpeedOn(): boolean;
  onToggleBorderQueue(): void;
  isBorderQueueOn(): boolean;
  onToggleMtrRail(): void;
  isMtrRailOn(): boolean;
  onToggleCctv3d(): void;
  isCctv3dOn(): boolean;
  onNearMe(): void;
  timelineEl: HTMLElement;
}

export function createPresetsBar(deps: PresetsBarDeps): { sync(): void } {
  const { root, store } = deps;
  const render = () => {
    const st = store.get();
    const tc = lang() === "tc";
    const is3d = st.engine === "cesium";
    clear(root);

    const engineBtn = h(
      "button",
      {
        class: `v2-pill v2-pill-accent${is3d ? " is-on" : ""}`,
        type: "button",
        "aria-pressed": String(is3d),
        title: tc ? "切換 2.5D 建築底圖 ／ CesiumJS 3D 實景底座（快捷鍵 3）" : "Switch 2.5D / CesiumJS 3D Open3D HK Base (Shortcut: 3)",
        onclick: () => deps.onToggleEngine(is3d ? "maplibre" : "cesium"),
      },
      is3d ? (tc ? "3D 實景 · 開" : "3D Twin ON") : tc ? "3D 實景" : "3D Twin",
    );

    // 2.5D-only live stream overlays (hidden while in Open3D HK base-only 3D mode)
    const cloudsBtn = !is3d
      ? h(
          "button",
          {
            class: `v2-pill${deps.isCloudsOn() ? " is-hud-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isCloudsOn()),
            title: tc
              ? "疊加 NASA Himawari-9 紅外線颱風雲圖 + RainViewer 實時降雨雷達（快捷鍵 C）"
              : "Overlay NASA Himawari-9 IR Typhoon Clouds + RainViewer Live Radar (Shortcut: C)",
            onclick: () => {
              deps.onToggleClouds();
              render();
            },
          },
          tc ? "雲圖/雷達" : "Clouds/Radar",
        )
      : null;

    const globalBtn = !is3d
      ? h(
          "button",
          {
            class: `v2-pill v2-pill-global${deps.isGlobalOn() ? " is-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isGlobalOn()),
            title: tc
              ? "疊加 Esri ArcGIS Living Atlas 全球實時情報（颱風／USGS 地震／NASA VIIRS 山火熱點／NOAA 航空氣象站，快捷鍵 G）"
              : "Overlay Esri ArcGIS Living Atlas Global Live Feeds (Cyclones, USGS Quakes, VIIRS Fires, NOAA METAR — Shortcut: G)",
            onclick: () => {
              deps.onToggleGlobal();
              render();
            },
          },
          tc ? "全球態勢" : "Global Live",
        )
      : null;

    const brainCnt = deps.getBrainCount();
    const brainBtn = h(
      "button",
      {
        class: `v2-pill v2-pill-brain${deps.isBrainOpen() ? " is-on" : ""}`,
        type: "button",
        title: tc ? "開啟城市智腦空間推理及決策建議（快捷鍵 B）" : "Open Civic AI City Brain spatial reasoning (Shortcut: B)",
        onclick: () => {
          deps.onToggleBrain();
          render();
        },
      },
      tc ? `智腦${brainCnt > 0 ? ` ${brainCnt}` : ""}` : `Brain${brainCnt > 0 ? ` ${brainCnt}` : ""}`,
    );

    const layoutWrap = h(
      "div",
      { class: "v2-seg", role: "group", "aria-label": tc ? "版面模式" : "Workspace layout" },
      ...(
        [
          ["split", tc ? "分割" : "Split"],
          ["cinema", tc ? "沉浸" : "Cinema"],
        ] as [LayoutMode, string][]
      ).map(([mode, text]) =>
        h(
          "button",
          {
            class: `v2-seg-b${st.layout === mode ? " is-on" : ""}`,
            type: "button",
            "aria-pressed": String(st.layout === mode),
            onclick: () => deps.onLayout(mode),
          },
          text,
        ),
      ),
    );

    const nearBtn = h(
      "button",
      {
        class: "v2-pill",
        type: "button",
        title: tc ? "定位至我附近 500 米社區簡報" : "Open 500m dossier near my location",
        onclick: () => deps.onNearMe(),
      },
      tc ? "附近 500m" : "Near 500m",
    );

    const vps = h(
      "div",
      { class: "v2-vp-list" },
      ...VIEWPOINTS.map((vp) =>
        h(
          "button",
          { class: "v2-vp", type: "button", onclick: () => deps.onViewpoint(vp) },
          tc ? vp.label.tc : vp.label.en,
        ),
      ),
    );

    const guideBtn = h(
      "button",
      {
        class: "v2-pill v2-pill-guide",
        type: "button",
        title: tc ? "開啟互動功能導覽簡報（快捷鍵 ?）" : "Open interactive feature walkthrough presentation (Shortcut: ?)",
        onclick: () => deps.onOpenGuide(),
      },
      tc ? "📖 導覽" : "📖 Guide",
    );

    const roadSpeedBtn = is3d
      ? h(
          "button",
          {
            class: `v2-pill${deps.isRoadSpeedOn() ? " is-hud-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isRoadSpeedOn()),
            title: tc
              ? "切換 3D 地面運輸署即時道路車速疊層"
              : "Toggle 3D ground-clamped TD live road speed overlay",
            onclick: () => {
              deps.onToggleRoadSpeed();
              render();
            },
          },
          tc ? "即時路速" : "Road Speed",
        )
      : null;

    const borderQueueBtn = is3d
      ? h(
          "button",
          {
            class: `v2-pill${deps.isBorderQueueOn() ? " is-hud-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isBorderQueueOn()),
            "data-action": "toggle-border-queue",
            title: tc
              ? "切換 3D 邊境管制站即時等候時間柱（入境事務處）"
              : "Toggle 3D border control point waiting-time pillars (ImmD)",
            onclick: () => {
              deps.onToggleBorderQueue();
              render();
            },
          },
          tc ? "口岸等候" : "Border Queue",
        )
      : null;

    const mtrRailBtn = is3d
      ? h(
          "button",
          {
            class: `v2-pill${deps.isMtrRailOn() ? " is-hud-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isMtrRailOn()),
            "data-action": "toggle-mtr-rail",
            title: tc
              ? "切換 3D 港鐵路軌（地面段實線 · 隧道段虛線）"
              : "Toggle 3D MTR railway tracks (solid surface · dashed tunnels)",
            onclick: () => {
              deps.onToggleMtrRail();
              render();
            },
          },
          tc ? "MTR 路軌" : "MTR Rail",
        )
      : null;

    const cctv3dBtn = is3d
      ? h(
          "button",
          {
            class: `v2-pill${deps.isCctv3dOn() ? " is-hud-on" : ""}`,
            type: "button",
            "aria-pressed": String(deps.isCctv3dOn()),
            "data-action": "toggle-3d-cctv",
            title: tc
              ? "切換 3D 運輸署及天文台實時鏡頭（點擊開快拍及釘選 PiP）"
              : "Toggle 3D TD & HKO CCTV billboards (click for snapshot & PiP pin)",
            onclick: () => {
              deps.onToggleCctv3d();
              render();
            },
          },
          tc ? "3D 鏡頭" : "3D CCTV",
        )
      : null;

    root.append(engineBtn);
    if (is3d) root.append(deps.timelineEl);
    if (roadSpeedBtn) root.append(roadSpeedBtn);
    if (borderQueueBtn) root.append(borderQueueBtn);
    if (mtrRailBtn) root.append(mtrRailBtn);
    if (cctv3dBtn) root.append(cctv3dBtn);
    if (cloudsBtn) root.append(cloudsBtn);
    if (globalBtn) root.append(globalBtn);
    root.append(layoutWrap, brainBtn, nearBtn, guideBtn, vps);
  };

  render();
  onLangChange(render);
  return { sync: render };
}

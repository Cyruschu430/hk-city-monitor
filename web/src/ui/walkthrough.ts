// walkthrough.ts — Interactive Bilingual (TC/EN) User Guide Walkthrough Presentation.
// Teaches users every major capability of HK City Monitor in an 8-slide visual deck
// with keyboard navigation (Left/Right/Esc), progress dots, and live Try-It actions.

import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";

export interface WalkthroughAction {
  id: "try3d" | "tryBrain" | "tryNearMe" | "tryClouds" | "tryHud";
  label: { tc: string; en: string };
}

export interface WalkthroughSlide {
  id: string;
  kicker: { tc: string; en: string };
  title: { tc: string; en: string };
  summary: { tc: string; en: string };
  bullets: { tc: string; en: string }[];
  icon: string;
  accent: string;
  action?: WalkthroughAction;
}

export const WALKTHROUGH_SLIDES: WalkthroughSlide[] = [
  {
    id: "welcome",
    kicker: { tc: "01 / 08 · 歡迎使用", en: "01 / 08 · WELCOME" },
    title: { tc: "HK City Monitor 香港實時城市監察", en: "HK City Monitor — Real-Time Digital Twin" },
    summary: {
      tc: "聚合香港政府及公營機構官方開放數據，無模擬數據、每個數字皆可溯源。透過 10 種情景模式一眼掌握全港交通、天氣、急症室、口岸與海空動態。",
      en: "Aggregates official HKSAR open data feeds with zero mock data and full source provenance. Switch across 10 operational modes for traffic, weather, A&E, borders, air & sea.",
    },
    bullets: [
      { tc: "頂部「模式」選單一鍵切換：颱風、口岸、停水、天氣、交通、無人機、貨運、醫療、民生、直擊", en: "Top Mode picker switches across Typhoon, Border, Water Cut, Weather, Traffic, Drone, Freight, Health, Civic & Live" },
      { tc: "點擊任何面板頁腳的數據來源即可開啟溯源抽屜，查閱發布機構、原始端點與授權", en: "Click any panel footer source label to open the Provenance Drawer with publisher, endpoint & licence" },
      { tc: "底部狀態列誠實顯示實時面板來源健康度，資料過期或推算圖層均會明確標示", en: "Live coverage strip honestly reports healthy, stale, or failed feeds, and derived layers carry Estimated badges" },
    ],
    icon: "🏙️",
    accent: "#22d3ee",
  },
  {
    id: "twin3d",
    kicker: { tc: "02 / 08 · 3D 實景與雙層變焦", en: "02 / 08 · 3D TWIN & F1/F2 LOD" },
    title: { tc: "高清實景山海 · F1 高透視與 F2 近距精細", en: "Photorealistic Mountains & Sea · Auto F1 / F2 Zoom LOD" },
    summary: {
      tc: "預設採用高清實景衛星底圖與地形，山脈與維港海面清晰立體。遠景自動使用 F1 高透明玻璃建築快速渲染（帶賽博質感），拉近至 900 米內自動切換 F2 精細 3D 環境。",
      en: "Photorealistic satellite imagery & terrain keep Hong Kong's peaks and Victoria Harbour crystal clear. Overview renders fast high-transparency F1 glass buildings; zooming closer (<900 m) switches automatically to F2 close-zoom detail.",
    },
    bullets: [
      { tc: "點擊工具列「3D 實景」或按快捷鍵 3 進入 CesiumJS 3D 數碼分身", en: "Click '3D Twin' or press shortcut 3 to enter the CesiumJS 3D Digital Twin" },
      { tc: "點擊「自動 · F1/F2」藥丸可按需鎖定 F1 高透視 或 F2 近距精細", en: "Click the 'Auto · F1/F2' pill anytime to lock F1 Holo Glass or F2 Close Detail" },
      { tc: "點擊「維港 / 中環 / 機場 / 青馬」等視角按鈕一秒飛往經典地標", en: "One-click viewpoint pills fly smoothly to Victoria Harbour, Central, HKIA, Tsing Ma, and APAC Globe" },
    ],
    icon: "🌐",
    accent: "#38bdf8",
    action: { id: "try3d", label: { tc: "立即開啟 3D 實景", en: "Launch 3D Twin" } },
  },
  {
    id: "transit",
    kicker: { tc: "03 / 08 · 立體交通追蹤", en: "03 / 08 · LIVE TRANSIT & FLEETS" },
    title: { tc: "拓高 2D 巴士／港鐵監察牌 · 寫實 3D 航機與渡輪", en: "Elevated 2D Bus/MTR Monitor Pins · Photorealistic Air & Ferry" },
    summary: {
      tc: "九巴、城巴與港鐵列車以高辨識度 2D 路線監察牌配合垂直引線拓高顯示（如同 3D 鏡頭），絕不被大廈遮擋；高空航機與維港天星小輪則採用高精度 PBR 3D 寫實模型。",
      en: "KMB/CTB buses and MTR trains render as crisp 2D live-tracking badges elevated on vertical stems (just like 3D cameras) so they never clip into buildings, while aircraft and Star Ferries use photorealistic PBR 3D models.",
    },
    bullets: [
      { tc: "2D 監察牌以路線及營辦商專屬色（九巴紅、城巴藍、港鐵各線色）即時標示班次", en: "2D badges display operator livery & line colours (KMB red, CTB blue, official MTR line colours)" },
      { tc: "點擊任何航機、渡輪、港鐵或巴士即可鎖定並啟動 3D 環繞／尾隨／俯瞰跟拍鏡頭", en: "Click any aircraft, ferry, train, or bus to lock on with Orbit, Tail Chase, or Top-Down camera" },
      { tc: "開關「光軌」可檢視全港 4,512 條實時車速驅動的動態車流光軌", en: "Toggle 'Flow' to display live speed-driven 3D traffic light trails across 4,512 road segments" },
    ],
    icon: "🚌",
    accent: "#f59e0b",
  },
  {
    id: "incidents",
    kicker: { tc: "04 / 08 · 實時事件聯動", en: "04 / 08 · CLICKABLE INCIDENTS" },
    title: { tc: "發光閃爍實時事件 · 點擊同步定位右側面板", en: "Glowing Live Incidents Synced with Info Panels" },
    summary: {
      tc: "特別交通消息、路網異常擠塞、急症室高負荷、現正停水及天文台警告均在地圖以發光閃爍光點標示。點擊任何事件點，系統會即時開啟決策分析並自動捲動高亮右側對應面板。",
      en: "Special Traffic News, road congestion clusters, A&E wait surges, active water cuts, and HKO warnings glow and pulse on both 2D & 3D maps. Click any point to open analysis and auto-highlight & scroll to its exact info panel.",
    },
    bullets: [
      { tc: "交通受阻 → 同步高亮「特別交通消息」或「路網車速」面板", en: "Traffic disruptions sync directly to Special Traffic News / AI Road Speed panels" },
      { tc: "急症室高負荷 → 同步「急症室輪候時間」並提示最近較快替代醫院", en: "A&E surges sync to A&E Waiting Times and compute the nearest shorter-wait hospital" },
      { tc: "城市智腦固定停靠於右側資訊欄，絕不遮擋 3D 地圖畫面", en: "City Brain docks cleanly inside the right panel column—never floating over the 3D map" },
    ],
    icon: "🚨",
    accent: "#ff5d6c",
    action: { id: "tryBrain", label: { tc: "開啟城市智腦簡報", en: "Open City Brain" } },
  },
  {
    id: "dossier",
    kicker: { tc: "05 / 08 · 社區微觀情報", en: "05 / 08 · 500M DOSSIER & 360°" },
    title: { tc: "500 米社區簡報 · 一鍵直達地政署 360° 街景及室內圖", en: "500m Neighbourhood Dossier & LandsD 360° / Indoor Map" },
    summary: {
      tc: "在地圖任意位置右鍵點擊（或按「附近 500m」），即時聚合方圓 500 米內最近 3 個實時鏡頭、港鐵站、公眾 AED、充電站、停車場與停水通知。",
      en: "Right-click anywhere on the map (or tap 'Near 500m') to assemble the nearest 3 live CCTV cameras, MTR station, Public AED, EV chargers, carparks, and active water cuts.",
    },
    bullets: [
      { tc: "鏡頭支援一鍵「釘選 PiP」，最多同時監看 4 個現場實時畫面", en: "Pin up to 4 live cameras to the floating Picture-in-Picture (PiP) wall" },
      { tc: "可設為「通勤走廊 (0.5km)」持續監察上班路線沿途狀況", en: "Set any point as your 0.5 km Commute Corridor to watch your daily route" },
      { tc: "內附「360° 街景 / 室內 ↗」捷徑直達地政總署 3D 街景、室內大廈／港鐵站及步行路線", en: "Direct '360° / Indoor ↗' shortcut opens LandsD Streetscape 360, 3D Indoor Building/MTR & Pedestrian Route" },
    ],
    icon: "📍",
    accent: "#34d399",
    action: { id: "tryNearMe", label: { tc: "試用附近 500m 簡報", en: "Try Near 500m Dossier" } },
  },
  {
    id: "weather",
    kicker: { tc: "06 / 08 · 氣象與全球態勢", en: "06 / 08 · WEATHER & GLOBAL" },
    title: { tc: "3D 實時鏡頭牆 · 颱風衛星雲圖與全球災害態勢", en: "3D CCTV Wall · Typhoon IR Clouds & Global Feeds" },
    summary: {
      tc: "隨時在 3D 實景投射附近運輸署及天文台實時鏡頭畫面，並疊加 NASA Himawari-9 紅外線衛星雲圖、RainViewer 降雨雷達及 Esri Living Atlas 全球地震與熱帶氣旋。",
      en: "Project live TD/HKO CCTV billboards into 3D space, and overlay NASA Himawari-9 IR typhoon clouds, RainViewer live radar, and Esri Living Atlas global earthquakes, cyclones & wildfires.",
    },
    bullets: [
      { tc: "在 3D 模式開啟「3D 鏡頭」可自動避讓重疊並點擊預覽實時路況影像", en: "Enable '3D Cams' in 3D Twin for screen-space decluttered clickable CCTV billboards" },
      { tc: "按「雲圖/雷達」(快捷鍵 C) 檢視南海颱風雲系與實時雨帶", en: "Toggle 'Clouds/Radar' (key C) for South China Sea satellite IR clouds & live rain radar" },
      { tc: "按「全球態勢」(快捷鍵 G) 配合「亞太球體」視角總覽西太平洋地震與氣旋", en: "Toggle 'Global Live' (key G) with APAC Globe viewpoint for regional quakes & cyclones" },
    ],
    icon: "🛰️",
    accent: "#a855f7",
    action: { id: "tryClouds", label: { tc: "切換雲圖／雷達", en: "Toggle Clouds/Radar" } },
  },
  {
    id: "workspace",
    kicker: { tc: "07 / 08 · 時光機與版面工具", en: "07 / 08 · TIME-MACHINE & LAYOUT" },
    title: { tc: "24 小時時光回放 · ⌘K 快速搜尋 · 分享截圖", en: "24h Time-Machine · ⌘K Search · Tri-Layout & Export" },
    summary: {
      tc: "拖動底部時間軸可回顧過去 24 小時數據快照或預覽未來 +2 小時日照與渡輪推算；按 ⌘K 搜尋任何香港地址、鏡頭或面板；一鍵匯出 16:9 或 9:16 附時間戳分享圖。",
      en: "Scrub the bottom timeline from -24h snapshots to +2h nowcast, press ⌘K to jump to any HK address, camera or panel, and export watermarked 16:9 or 9:16 PNG cards.",
    },
    bullets: [
      { tc: "三種版面自由切換：分割 (地圖+面板)、沉浸 (全螢幕地圖)、輪播 (自動巡航地標)", en: "Three workspace modes: Split (map + panels), Cinema (full map), and Kiosk (auto-tour)" },
      { tc: "遙測 HUD 預設關閉以免遮擋左下「圖層」面板，需要時可按 HUD 或快捷鍵 H 開啟", en: "Telemetry HUD starts OFF to keep the bottom-left Layers panel clear; toggle anytime via HUD or key H" },
      { tc: "右側面板標題可拖曳排序、按 × 隱藏並隨時一鍵還原", en: "Drag panel headers to reorder, hide panels with ×, and restore them with one click" },
    ],
    icon: "⏱️",
    accent: "#fbbf24",
    action: { id: "tryHud", label: { tc: "切換 HUD 儀表框", en: "Toggle HUD Overlay" } },
  },
  {
    id: "shortcuts",
    kicker: { tc: "08 / 08 · 快捷鍵與進階說明", en: "08 / 08 · SHORTCUTS & DOCS" },
    title: { tc: "鍵盤快捷鍵一覽 · 開始探索香港", en: "Keyboard Shortcuts & Ready to Explore" },
    summary: {
      tc: "熟練運用快捷鍵可像專業指揮中心一樣高速切換視角、圖層與分析簡報。點擊下方「開始使用」即可返回即時監察畫面。",
      en: "Master these single-key shortcuts for rapid control-room navigation across views, overlays, and briefings.",
    },
    bullets: [
      { tc: "3：切換 2.5D / 3D 實景　｜　O：3D 自動環繞運鏡　｜　[ / ]：切換分割／沉浸／輪播", en: "3: Toggle 2.5D / 3D Twin  |  O: 3D Auto-Orbit  |  [ / ]: Cycle Split / Cinema / Kiosk" },
      { tc: "B：開關城市智腦　｜　H：開關遙測 HUD　｜　C：雲圖／雷達　｜　G：全球態勢", en: "B: City Brain  |  H: Telemetry HUD  |  C: Clouds/Radar  |  G: Global Live Feeds" },
      { tc: "⌘K / Ctrl+K：全港地址・鏡頭・面板搜尋　｜　?：重開此導覽簡報　｜　Esc：關閉視窗", en: "⌘K / Ctrl+K: Global Search  |  ?: Reopen this Walkthrough  |  Esc: Close modal" },
    ],
    icon: "⌨️",
    accent: "#22d3ee",
  },
];

export interface WalkthroughDeps {
  onAction(actionId: WalkthroughAction["id"]): void;
}

export interface WalkthroughHandle {
  open(startSlide?: number): void;
  close(): void;
  isOpen(): boolean;
  currentSlide(): number;
}

export function createWalkthrough(deps: WalkthroughDeps): WalkthroughHandle {
  const backdrop = h("div", {
    id: "v2Walkthrough",
    class: "wt-backdrop",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "wtTitle",
    hidden: "",
  });
  document.body.append(backdrop);

  let isOpenState = false;
  let slideIdx = 0;
  let prevFocus: HTMLElement | null = null;

  const close = () => {
    if (!isOpenState) return;
    isOpenState = false;
    backdrop.hidden = true;
    clear(backdrop);
    if (prevFocus && prevFocus.isConnected) {
      prevFocus.focus();
    }
    prevFocus = null;
  };

  const go = (next: number) => {
    slideIdx = Math.max(0, Math.min(WALKTHROUGH_SLIDES.length - 1, next));
    render();
  };

  const render = () => {
    clear(backdrop);
    backdrop.hidden = !isOpenState;
    if (!isOpenState) return;
    const tc = lang() === "tc";
    const s = WALKTHROUGH_SLIDES[slideIdx]!;
    const isFirst = slideIdx === 0;
    const isLast = slideIdx === WALKTHROUGH_SLIDES.length - 1;
    const pct = Math.round(((slideIdx + 1) / WALKTHROUGH_SLIDES.length) * 100);

    const closeBtn = h(
      "button",
      {
        class: "wt-close",
        type: "button",
        "aria-label": tc ? "關閉導覽" : "Close walkthrough",
        onclick: close,
      },
      "×",
    ) as HTMLButtonElement;

    const modal = h(
      "div",
      { class: "wt-modal", style: `--wt-accent:${s.accent}` },
      h(
        "div",
        { class: "wt-progress" },
        h("div", { class: "wt-progress-bar", style: `width:${pct}%` }),
      ),
      h(
        "div",
        { class: "wt-head" },
        h(
          "div",
          { class: "wt-head-meta" },
          h("span", { class: "wt-kicker" }, tc ? s.kicker.tc : s.kicker.en),
          h("h2", { id: "wtTitle", class: "wt-title" }, `${s.icon} ${tc ? s.title.tc : s.title.en}`),
        ),
        closeBtn,
      ),
      h(
        "div",
        { class: "wt-body" },
        h("p", { class: "wt-summary" }, tc ? s.summary.tc : s.summary.en),
        h(
          "ul",
          { class: "wt-bullets" },
          ...s.bullets.map((b) => h("li", {}, tc ? b.tc : b.en)),
        ),
        ...(s.action
          ? [
              h(
                "div",
                { class: "wt-try-row" },
                h(
                  "button",
                  {
                    class: "v2-pill v2-pill-accent",
                    type: "button",
                    onclick: () => {
                      const act = s.action!.id;
                      close();
                      deps.onAction(act);
                    },
                  },
                  `▶ ${tc ? s.action.label.tc : s.action.label.en}`,
                ),
              ),
            ]
          : []),
      ),
      h(
        "div",
        { class: "wt-foot" },
        h(
          "div",
          { class: "wt-dots", role: "tablist", "aria-label": tc ? "導覽頁碼" : "Walkthrough slides" },
          ...WALKTHROUGH_SLIDES.map((sl, i) =>
            h("button", {
              class: `wt-dot${i === slideIdx ? " is-active" : ""}`,
              type: "button",
              "aria-label": `${i + 1}. ${tc ? sl.title.tc : sl.title.en}`,
              "aria-current": i === slideIdx ? "step" : "false",
              onclick: () => go(i),
            }),
          ),
        ),
        h(
          "div",
          { class: "wt-nav" },
          h(
            "a",
            {
              class: "wt-link",
              href: "/guide.html",
              target: "_blank",
              rel: "noopener noreferrer",
            },
            tc ? "完整文件 ↗" : "Full Guide ↗",
          ),
          h(
            "button",
            {
              class: "v2-pill",
              type: "button",
              disabled: isFirst ? "" : undefined,
              onclick: () => go(slideIdx - 1),
            },
            tc ? "← 上一頁" : "← Prev",
          ),
          h(
            "button",
            {
              class: "v2-pill v2-pill-accent",
              type: "button",
              onclick: () => (isLast ? close() : go(slideIdx + 1)),
            },
            isLast ? (tc ? "開始使用 ✓" : "Get Started ✓") : tc ? "下一頁 →" : "Next →",
          ),
        ),
      ),
    );

    backdrop.append(modal);
    closeBtn.focus();
  };

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  document.addEventListener("keydown", (e) => {
    if (!isOpenState) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowRight" || e.key === "PageDown") {
      e.preventDefault();
      if (slideIdx < WALKTHROUGH_SLIDES.length - 1) go(slideIdx + 1);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      if (slideIdx > 0) go(slideIdx - 1);
    }
  });

  onLangChange(() => {
    if (isOpenState) render();
  });

  return {
    open(startSlide = 0) {
      if (!isOpenState && document.activeElement instanceof HTMLElement) {
        prevFocus = document.activeElement;
      }
      slideIdx = Math.max(0, Math.min(WALKTHROUGH_SLIDES.length - 1, startSlide));
      isOpenState = true;
      render();
    },
    close,
    isOpen: () => isOpenState,
    currentSlide: () => slideIdx,
  };
}

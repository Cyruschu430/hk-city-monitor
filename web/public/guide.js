// guide.js — External CSP-compliant interactive deck controller for /guide.html.
// Uses pure DOM APIs (no inline script, no inline onclick, no innerHTML) so strict
// Cloudflare Pages CSP (`script-src 'self' ...`) allows full interactivity.

const SLIDES = [
  {
    k: ["01 / 08 · 總覽與核心理念", "01 / 08 · OVERVIEW"],
    t: ["🏙️ 香港實時城市監察儀表板", "🏙️ Hong Kong Real-Time Digital Twin"],
    p: [
      "HK City Monitor 聚合香港特區政府及公營機構官方開放數據（天文台、運輸署、地政總署、醫管局、水務署、入境處、渠務署、海事處等），無模擬數據，每個指標皆可一鍵溯源。",
      "HK City Monitor aggregates official HKSAR open data feeds (HKO, TD, LandsD, HA, WSD, ImmD, DSD, MD) with zero mock data and one-click source provenance on every panel.",
    ],
    cards: [
      ["10 種情景模式", "颱風、口岸、停水、天氣、交通、無人機、貨運、醫療、民生、直擊，每個模式聚焦一條市民問題。", "10 Scenario Modes", "Typhoon, Border, Water Cut, Weather, Traffic, Drone, Freight, Health, Civic, and Live — each answering one concrete question."],
      ["一鍵來源溯源抽屜", "點擊任何面板頁腳的數據來源即可開啟溯源抽屜，檢視發布機構、端點、授權、新鮮度與公開目錄連結。", "One-Click Provenance", "Click any panel footer source label to inspect publisher, upstream endpoint, licence, freshness, and catalogue anchor."],
      ["誠實推算圖層", "水浸風險、道路工程事件鏈與颱風情景均明確標註「推算 / Estimated」並列出原始輸入時間戳。", "Honest Derived Layers", "Flood risk, road event chains, and typhoon assembly panels clearly carry Estimated badges with publisher timestamps."],
    ],
  },
  {
    k: ["02 / 08 · 3D 實景與 F1/F2 雙層變焦", "02 / 08 · 3D TWIN & F1/F2 LOD"],
    t: ["🌐 高清實景山海 · F1 高透視 / F2 近距精細", "🌐 Photorealistic Terrain · Auto F1 / F2 Zoom LOD"],
    p: [
      "3D 數碼分身預設採用高清實景衛星與地形，清楚展現香港山脈與維港海面。遠景以 F1 高透明玻璃建築快速渲染，拉近至 900 米內自動切換 F2 精細細節。",
      "The 3D Twin renders crisp photorealistic mountains and Victoria Harbour. Overview uses fast, high-transparency F1 glass buildings; zooming closer (<900 m) automatically switches to F2 detail.",
    ],
    cards: [
      ["F1 高透視概覽", "高透明度青色玻璃建築輪廓，兼具賽博視覺感與極速流暢度，山海道路清晰可見。", "F1 High-Transparency Overview", "Translucent glass building massing keeps underlying terrain and coastlines crystal clear."],
      ["F2 近距精細切換", "拉近視角自動提升細節（自架 Worker 可注入免費地政總署 API Key 載入 F2 紋理模型）。", "F2 Close-Zoom Detail", "Automatically upgrades close-range building detail (supports optional LandsD F2 textured mesh via Worker secret)."],
      ["一鍵經典地標", "維港、中環、青馬大橋、香港機場、亞太球體等預設視角平滑飛越。", "One-Click Viewpoints", "Fly smoothly to Victoria Harbour, Central, Tsing Ma, HKIA, or APAC Globe."],
    ],
  },
  {
    k: ["03 / 08 · 立體海陸空交通", "03 / 08 · MULTI-MODAL FLEET"],
    t: ["🚌 拓高 2D 巴士／港鐵監察牌 · 寫實 3D 航機與渡輪", "🚌 Elevated 2D Bus/MTR Pins · Photorealistic Air & Ferry"],
    p: [
      "九巴、城巴與港鐵採用 2D 實時監察牌並配以垂直引線拓高（如 3D 鏡頭），避免被大廈遮擋；高空 ADS-B 航機與維港天星小輪則使用高精度 PBR 3D 寫實模型。",
      "KMB/CTB buses and MTR trains display as crisp 2D monitor badges elevated on vertical stems (never clipping into buildings), while aircraft and Star Ferries render as photorealistic PBR 3D models.",
    ],
    cards: [
      ["2D 拓高監察牌", "清楚顯示營辦商配色與路線號（如 KMB 1A、MTR TWL），附垂直引線標定地面位置。", "Elevated 2D Monitor Pins", "Operator colours & route codes float cleanly above street level on vertical leader stems."],
      ["高精度 PBR 航機與小輪", "流線型廣體客機（連渦扇葉片與客艙窗）及雙頭天星小輪（柚木甲板與綠白船身）。", "Photorealistic PBR Models", "Sculpted widebody airliner (with fan blades & cabin windows) and heritage teak-deck Star Ferry."],
      ["3D 跟拍鎖定", "點擊任何航機、渡輪、港鐵或巴士即可切換 3D 環繞、尾隨或俯瞰視角。", "3-Angle Chase Cam", "Click any vehicle to lock Orbit, Tail Chase, or Top-Down camera tracking."],
    ],
  },
  {
    k: ["04 / 08 · 實時事件聯動", "04 / 08 · CLICKABLE INCIDENTS"],
    t: ["🚨 發光閃爍事件點 · 點擊同步定位右側面板", "🚨 Glowing Live Incidents Synced to Info Panels"],
    p: [
      "特別交通消息、路網擠塞熱點、急症室高負荷、現正停水與天文台警告均於地圖發光閃爍。點擊事件點會同時打開城市智腦分析並自動捲動高亮右側對應的原始數據面板。",
      "Special Traffic News, congestion clusters, A&E surges, water cuts, and HKO warnings glow and pulse. Clicking any point opens City Brain analysis and auto-highlights & scrolls to its matching info panel.",
    ],
    cards: [
      ["2D 與 3D 雙向可點", "無論在 2.5D 或 3D 模式，點擊任何發光事件點皆即時聯動右側面板。", "Clickable in 2D & 3D", "Click any glowing beacon in MapLibre or CesiumJS to jump straight to its source panel."],
      ["城市智腦右側停靠", "多源空間推理固定停靠於右側資訊欄，絕不覆蓋 3D 地圖主畫面。", "Docked City Brain", "Lives in the side panel column so it never obscures the 3D viewport."],
      ["一鍵驗證現場鏡頭", "每個事件自動配對 1.2 公里內最近實時交通鏡頭，點擊即可查證。", "Nearest CCTV Verification", "Auto-pairs the closest live TD cameras within 1.2 km for instant visual confirmation."],
    ],
  },
  {
    k: ["05 / 08 · 500 米社區簡報與 360°", "05 / 08 · 500M DOSSIER & 360°"],
    t: ["📍 500 米社區簡報 · 直達地政總署 360° 街景與室內圖", "📍 500m Neighbourhood Dossier & LandsD 360° / Indoor"],
    p: [
      "在地圖任意點按右鍵或點擊「附近 500m」，即時匯總最近 3 個鏡頭、港鐵站、公眾 AED、EV 充電站、停車場與停水通知，並可直達地政總署 3D 街景與室內地圖。",
      "Right-click anywhere on the map or tap 'Near 500m' for nearest cameras, MTR, Public AEDs, EV chargers, carparks, water cuts, and a direct jump to LandsD 360° Streetscape & Indoor Maps.",
    ],
    cards: [
      ["4 鏡頭 PiP 畫中畫牆", "在簡報中釘選最多 4 個常用鏡頭，隨時實時監看關鍵路段或天氣。", "4-Cam Live PiP Wall", "Pin up to 4 live CCTV feeds to a floating Picture-in-Picture strip."],
      ["0.5km 通勤走廊", "一鍵設定起點至中環通勤走廊，沿途實時監察車速與突發事故。", "0.5km Commute Corridor", "Define a personal corridor to highlight relevant live conditions."],
      ["地政總署 3D 進階服務", "支援一鍵前往地政總署 360° 街景、3D 室內大廈／港鐵站及步行路線搜尋。", "LandsD 3D Ecosystem", "Quick jump to Streetscape 360, 3D Indoor Building/MTR, and Pedestrian Route portal."],
    ],
  },
  {
    k: ["06 / 08 · 鏡頭牆與全球氣象", "06 / 08 · CCTV & GLOBAL WEATHER"],
    t: ["🛰️ 3D 鏡頭牆 · 衛星颱風雲圖與全球災害態勢", "🛰️ 3D CCTV Wall · Typhoon IR Clouds & Global Live"],
    p: [
      "結合全港過千部運輸署與天文台鏡頭、NASA Himawari-9 紅外線衛星雲圖、RainViewer 降雨雷達及 Esri Living Atlas 全球地震、山火與熱帶氣旋。",
      "Combine 1,000+ live HK cameras with NASA Himawari-9 IR satellite clouds, RainViewer rain radar, and Esri Living Atlas global earthquakes, wildfires, and tropical cyclones.",
    ],
    cards: [
      ["3D 實時鏡頭看板", "於 3D 模式開啟「3D 鏡頭」可自動避讓重疊並點擊放大現場畫面。", "Decluttered 3D Cameras", "Toggle '3D Cams' for non-overlapping elevated CCTV billboards in 3D space."],
      ["雲圖與降雨雷達", "按 C 鍵疊加衛星雲圖與實時雨帶，配合水浸風險推算掌握暴雨走勢。", "IR Clouds & Rain Radar", "Press C to overlay live satellite IR clouds and precipitation radar alongside flood risk."],
      ["亞太全球態勢", "按 G 鍵並切換至「亞太球體」，一覽西太平洋地震與氣旋路徑。", "APAC Global Overview", "Press G and pick APAC Globe for regional seismic and cyclone tracking."],
    ],
  },
  {
    k: ["07 / 08 · 時光機與清淨版面", "07 / 08 · TIME-MACHINE & LAYOUT"],
    t: ["⏱️ 24 小時時光機 · 預設隱藏 HUD · 分享截圖", "⏱️ 24h Time-Machine · Clean Default HUD · Share Cards"],
    p: [
      "底部時間軸支援回顧過去 24 小時快照及推算未來 +2 小時日照；遙測 HUD 預設關閉以免與左下「圖層」重疊；隨時一鍵匯出 16:9 或 9:16 截圖分享。",
      "Scrub -24h snapshots to +2h nowcast; Telemetry HUD starts OFF so it never overlaps the bottom-left Layers panel; export crisp 16:9 or 9:16 PNG share cards.",
    ],
    cards: [
      ["HUD 預設關閉", "左下「圖層」列表保持完整清爽，需要航向與車隊鎖定列時按 H 或 HUD 即可顯示。", "HUD OFF by Default", "Keeps bottom-left Layers completely unobstructed; toggle HUD anytime with key H."],
      ["三種工作版面", "分割（地圖+面板）、沉浸（全螢幕地圖）、輪播（12 秒自動切換地標）。", "Tri-Layout Workspace", "Switch seamlessly between Split, Cinema, and Kiosk auto-tour modes."],
      ["一鍵分享圖與深層連結", "分享鍵同時複製帶視角坐標的網址並下載附時間戳的 16:9 / 9:16 圖片。", "Deep Links & PNG Cards", "Copy exact camera deep-link URLs and export timestamped 16:9 or 9:16 PNGs."],
    ],
  },
  {
    k: ["08 / 08 · 立即開始", "08 / 08 · READY TO EXPLORE"],
    t: ["⌨️ 開始使用 HK City Monitor", "⌨️ Ready to Explore Hong Kong Live"],
    p: [
      "所有功能皆可直接於瀏覽器免費使用，並以 AGPL-3.0 開源。在儀表板隨時按頂部「📖 導覽」或鍵盤「?」鍵即可重開互動式簡報。",
      "Everything runs free in your browser under AGPL-3.0. Click '📖 Guide' in the toolbar or press '?' anytime inside the dashboard to reopen the interactive walkthrough.",
    ],
    cards: [
      ["⌘K 快捷搜尋", "按 ⌘K / Ctrl+K 即時搜尋香港地址（地政總署 ALS）、交通鏡頭、情景模式與面板。", "⌘K Command Palette", "Press ⌘K / Ctrl+K to jump to any Hong Kong address, camera, mode, or panel."],
      ["拖曳自訂面板", "拖動右側任何面板標題即可自由排序，按 × 隱藏並可隨時一鍵還原。", "Custom Panel Order", "Drag panel headers to reorder, hide with ×, and restore anytime."],
      ["自架與開放協議", "提供 Cloudflare Worker 代理與 MCP 介面，可選配免費地政總署 API Key 解鎖 F1/F2。", "Self-Host & Open Source", "Optional Worker proxy & MCP endpoint; add a free LandsD API key for native F1/F2 tilesets."],
    ],
  },
];

let isEn = false;
let idx = 0;

const slideBox = document.getElementById("slideBox");
const dotsEl = document.getElementById("dots");
const barFill = document.getElementById("barFill");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const langBtn = document.getElementById("langBtn");

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined) node.append(child);
  }
  return node;
}

function go(n) {
  idx = Math.max(0, Math.min(SLIDES.length - 1, n));
  render();
}

function render() {
  if (!slideBox || !dotsEl || !barFill || !prevBtn || !nextBtn) return;
  const s = SLIDES[idx];
  const l = isEn ? 1 : 0;
  barFill.style.width = `${((idx + 1) / SLIDES.length) * 100}%`;

  slideBox.replaceChildren(
    el(
      "div",
      null,
      el("div", { class: "kicker" }, s.k[l]),
      el("h1", null, s.t[l]),
      el("p", { class: "lead" }, s.p[l]),
      el(
        "div",
        { class: "grid" },
        ...s.cards.map((c) =>
          el("div", { class: "tile" }, el("b", null, isEn ? c[2] : c[0]), el("span", null, isEn ? c[3] : c[1])),
        ),
      ),
    ),
  );

  dotsEl.replaceChildren(
    ...SLIDES.map((_, i) =>
      el("button", {
        class: `dot${i === idx ? " on" : ""}`,
        type: "button",
        "aria-label": `Slide ${i + 1}`,
        "aria-current": i === idx ? "step" : "false",
        onclick: () => go(i),
      }),
    ),
  );

  prevBtn.disabled = idx === 0;
  prevBtn.textContent = isEn ? "← Prev" : "← 上一頁";
  nextBtn.textContent =
    idx === SLIDES.length - 1 ? (isEn ? "Open Dashboard →" : "進入儀表板 →") : isEn ? "Next →" : "下一頁 →";

  document.querySelectorAll("[data-tc]").forEach((node) => {
    node.textContent = isEn ? node.getAttribute("data-en") : node.getAttribute("data-tc");
  });
}

if (prevBtn) prevBtn.addEventListener("click", () => go(idx - 1));
if (nextBtn) {
  nextBtn.addEventListener("click", () => {
    if (idx === SLIDES.length - 1) location.href = "/dashboard";
    else go(idx + 1);
  });
}
if (langBtn) {
  langBtn.addEventListener("click", () => {
    isEn = !isEn;
    render();
  });
}
document.addEventListener("keydown", (e) => {
  if (e.key === "ArrowRight") go(idx + 1);
  if (e.key === "ArrowLeft") go(idx - 1);
});

render();

// presets.ts — Iconic 3D viewpoint pills, Tri-Layout switcher, Mesh switcher,
// live road-speed pill, Near Me GPS button & 16:9 / 9:16 Viral Share Card exporter.
import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { VIEWPOINTS, type Viewpoint } from "../data/viewpoints.ts";
import { encodeTwinUrl, type LayoutMode, type MeshMode, type TwinStore } from "../core/twinStore.ts";

export interface PresetsBarDeps {
  root: HTMLElement;
  store: TwinStore;
  onViewpoint(vp: Viewpoint): void;
  onToggleEngine(next: "maplibre" | "cesium"): void;
  onLayout(layout: LayoutMode): void;
  onMesh(mode: MeshMode): void;
  getActiveLodTier(): "f1" | "f2";
  onOpenGuide(): void;
  onToggleHud(): void;
  isHudOn(): boolean;
  onToggleBrain(): void;
  getBrainCount(): number;
  isBrainOpen(): boolean;
  onToggle3dCams(): void;
  is3dCamsOn(): boolean;
  onToggleOrbit(): void;
  isOrbitOn(): boolean;
  onToggleClouds(): void;
  isCloudsOn(): boolean;
  onToggleGlobal(): void;
  isGlobalOn(): boolean;
  onToggleFlow(): void;
  isFlowOn(): boolean;
  onNearMe(): void;
  getCanvas(): HTMLCanvasElement | null;
}

/** Export a watermarked PNG snapshot (16:9 landscape or 9:16 vertical for Threads/Reels/Stories). */
function exportSnapshotPng(canvas: HTMLCanvasElement | null, label: string, portrait = false): boolean {
  if (!canvas) return false;
  try {
    const srcW = Math.max(1, canvas.width);
    const srcH = Math.max(1, canvas.height);
    const out = document.createElement("canvas");
    if (portrait) {
      out.width = 1080;
      out.height = 1920;
    } else {
      out.width = srcW;
      out.height = srcH;
    }
    const ctx = out.getContext("2d");
    if (!ctx) return false;

    ctx.fillStyle = "#05070d";
    ctx.fillRect(0, 0, out.width, out.height);

    if (portrait) {
      // Center-crop canvas into a crisp 9:16 frame
      const scale = Math.max(out.width / srcW, out.height / srcH);
      const dw = srcW * scale;
      const dh = srcH * scale;
      ctx.drawImage(canvas, (out.width - dw) / 2, (out.height - dh) / 2, dw, dh);
    } else {
      ctx.drawImage(canvas, 0, 0);
    }

    const barH = Math.max(54, Math.round(out.height * (portrait ? 0.08 : 0.06)));
    ctx.fillStyle = "rgba(5, 7, 13, 0.86)";
    ctx.fillRect(0, out.height - barH, out.width, barH);
    ctx.fillStyle = "#e9f2ff";
    ctx.font = `700 ${Math.max(15, Math.round(barH * 0.34))}px sans-serif`;
    ctx.fillText(`HK City Monitor 2.0 · ${label}`, 20, out.height - Math.round(barH * 0.52));
    ctx.fillStyle = "#8ea6c4";
    ctx.font = `${Math.max(11, Math.round(barH * 0.22))}px monospace`;
    const ts = new Date().toLocaleString("zh-HK", { timeZone: "Asia/Hong_Kong", hour12: false });
    ctx.fillText(`HKT ${ts} · HKSAR Open Data / LandsD / Esri (AGPL-3.0)`, 20, out.height - Math.round(barH * 0.18));

    const a = document.createElement("a");
    a.download = `hk-city-monitor-${portrait ? "9x16" : "16x9"}-${Date.now()}.png`;
    a.href = out.toDataURL("image/png");
    a.click();
    return true;
  } catch {
    return false;
  }
}

export function createPresetsBar(deps: PresetsBarDeps): { sync(): void } {
  const { root, store } = deps;
  const render = () => {
    const st = store.get();
    const tc = lang() === "tc";
    clear(root);

    const engineBtn = h(
      "button",
      {
        class: `v2-pill v2-pill-accent${st.engine === "cesium" ? " is-on" : ""}`,
        type: "button",
        "aria-pressed": String(st.engine === "cesium"),
        title: tc ? "切換 2.5D 建築底圖 ／ CesiumJS 3D 數碼分身（快捷鍵 3）" : "Switch 2.5D / CesiumJS 3D Digital Twin (Shortcut: 3)",
        onclick: () => deps.onToggleEngine(st.engine === "cesium" ? "maplibre" : "cesium"),
      },
      st.engine === "cesium" ? (tc ? "3D 實景 · 開" : "3D Twin ON") : tc ? "3D 實景" : "3D Twin",
    );

    const LOD_CYCLE: MeshMode[] = ["auto", "f1", "f2"];
    const activeTier = deps.getActiveLodTier();
    const lodLabel =
      st.meshMode === "auto"
        ? activeTier === "f2"
          ? tc
            ? "自動 · F2 精細"
            : "Auto · F2 Detail"
          : tc
            ? "自動 · F1 透視"
            : "Auto · F1 Glass"
        : st.meshMode === "f1"
          ? tc
            ? "F1 高透視"
            : "F1 Holo Glass"
          : tc
            ? "F2 近距精細"
            : "F2 Close Detail";
    const nextLod = LOD_CYCLE[(LOD_CYCLE.indexOf(st.meshMode) + 1) % LOD_CYCLE.length]!;
    const meshBtn =
      st.engine === "cesium"
        ? h(
            "button",
            {
              class: `v2-pill${activeTier === "f1" ? " is-hud-on" : " is-on"}`,
              type: "button",
              title: tc
                ? "遠景以 F1 高透明玻璃加速渲染；拉近（<900m）自動切換 F2 精細 3D 環境。點擊可手動切換：自動 → F1 高透視 → F2 近距精細"
                : "Overview uses fast high-transparency F1 glass; close zoom (<900m) switches to F2 detail. Click to cycle: Auto → F1 → F2",
              onclick: () => deps.onMesh(nextLod),
            },
            lodLabel,
          )
        : null;

    const cam3dBtn =
      st.engine === "cesium"
        ? h(
            "button",
            {
              class: `v2-pill${deps.is3dCamsOn() ? " is-hud-on" : ""}`,
              type: "button",
              title: tc ? "在 3D 實景投射附近運輸署實時鏡頭畫面" : "Project live 3D CCTV billboards in view",
              onclick: () => {
                deps.onToggle3dCams();
                render();
              },
            },
            tc ? "3D 鏡頭" : "3D Cams",
          )
        : null;

    const orbitBtn =
      st.engine === "cesium"
        ? h(
            "button",
            {
              class: `v2-pill${deps.isOrbitOn() ? " is-hud-on" : ""}`,
              type: "button",
              title: tc ? "自動 3D 環繞運鏡（快捷鍵 O）" : "Cinematic 3D auto-orbit (Shortcut: O)",
              onclick: () => {
                deps.onToggleOrbit();
                render();
              },
            },
            tc ? "環繞" : "Orbit",
          )
        : null;

    const flowBtn =
      st.engine === "cesium"
        ? h(
            "button",
            {
              class: `v2-pill${deps.isFlowOn() ? " is-hud-on" : ""}`,
              type: "button",
              title: tc ? "開關 3D 實時路網長曝光車流光軌" : "Toggle 3D live speed-driven traffic light trails",
              onclick: () => {
                deps.onToggleFlow();
                render();
              },
            },
            tc ? "光軌" : "Flow",
          )
        : null;

    const cloudsBtn = h(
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
    );

    const globalBtn = h(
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
    );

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

    const hudBtn = h(
      "button",
      {
        class: `v2-pill${deps.isHudOn() ? " is-hud-on" : ""}`,
        type: "button",
        "aria-pressed": String(deps.isHudOn()),
        title: tc ? "開關 God's Eye 遙測儀表框（快捷鍵 H）" : "Toggle GEV Telemetry HUD (Shortcut: H)",
        onclick: () => {
          deps.onToggleHud();
          render();
        },
      },
      "HUD",
    );

    const layoutWrap = h(
      "div",
      { class: "v2-seg", role: "group", "aria-label": tc ? "版面模式" : "Workspace layout" },
      ...(
        [
          ["split", tc ? "分割" : "Split"],
          ["cinema", tc ? "沉浸" : "Cinema"],
          ["kiosk", tc ? "輪播" : "Kiosk"],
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

    const speedChip = st.atmosphere.roadSpeed
      ? h(
          "span",
          {
            class: "v2-pill v2-speed-chip",
            title: tc
              ? `運輸署實時路網車速（${st.atmosphere.roadSpeed.validSegments} 路段）：${st.atmosphere.roadSpeed.slow} 緩慢 / ${st.atmosphere.roadSpeed.busy} 繁忙 / ${st.atmosphere.roadSpeed.smooth} 暢順`
              : `TD road speed (${st.atmosphere.roadSpeed.validSegments} segments): ${st.atmosphere.roadSpeed.slow} slow / ${st.atmosphere.roadSpeed.busy} busy / ${st.atmosphere.roadSpeed.smooth} smooth`,
          },
          `${st.atmosphere.roadSpeed.avgKmh} km/h`,
        )
      : null;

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

    const share16 = h(
      "button",
      {
        class: "v2-pill",
        type: "button",
        title: tc ? "複製連結並匯出 16:9 截圖" : "Copy deep-link URL & export 16:9 PNG",
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(encodeTwinUrl(store.get()));
          } catch {
            /* optional */
          }
          const ok = exportSnapshotPng(deps.getCanvas(), tc ? "香港城市數碼分身" : "Hong Kong Digital Twin", false);
          share16.textContent = ok ? (tc ? "已匯出 16:9" : "Saved 16:9") : tc ? "已複製連結" : "Copied";
          window.setTimeout(() => (share16.textContent = tc ? "分享" : "Share"), 2000);
        },
      },
      tc ? "分享" : "Share",
    );

    const share916 = h(
      "button",
      {
        class: "v2-pill",
        type: "button",
        title: tc ? "匯出 9:16 直度分享圖（Threads / Reels）" : "Export 9:16 vertical PNG (Threads / Reels)",
        onclick: () => {
          const ok = exportSnapshotPng(deps.getCanvas(), tc ? "香港城市數碼分身" : "Hong Kong Digital Twin", true);
          share916.textContent = ok ? "✓ 9:16" : "9:16";
          window.setTimeout(() => (share916.textContent = "9:16"), 1800);
        },
      },
      "9:16",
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

    root.append(engineBtn);
    if (meshBtn) root.append(meshBtn);
    if (flowBtn) root.append(flowBtn);
    if (cam3dBtn) root.append(cam3dBtn);
    if (orbitBtn) root.append(orbitBtn);
    root.append(cloudsBtn, globalBtn, layoutWrap, brainBtn, hudBtn, nearBtn, guideBtn);
    if (speedChip) root.append(speedChip);
    root.append(vps, share16, share916);
  };

  render();
  onLangChange(render);
  return { sync: render };
}

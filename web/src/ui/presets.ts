// presets.ts — Iconic 3D viewpoint pills, Split/Cinema switcher, F1/F2 Mesh switcher,
// Near Me GPS button & 9:16 Vertical Share Card exporter.
import { clear, h } from "../lib/dom.ts";
import { lang, onLangChange } from "../lib/i18n.ts";
import { VIEWPOINTS, type Viewpoint } from "../data/viewpoints.ts";
import type { LayoutMode, MeshMode, TwinStore } from "../core/twinStore.ts";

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
  onToggleOrbit(): void;
  isOrbitOn(): boolean;
  onToggleClouds(): void;
  isCloudsOn(): boolean;
  onToggleGlobal(): void;
  isGlobalOn(): boolean;
  onNearMe(): void;
  getCanvas(): HTMLCanvasElement | null;
}

/** Export a watermarked 9:16 vertical PNG snapshot (Threads / Reels / Stories). */
function exportPortraitSnapshotPng(canvas: HTMLCanvasElement | null, label: string): boolean {
  if (!canvas) return false;
  try {
    const srcW = Math.max(1, canvas.width);
    const srcH = Math.max(1, canvas.height);
    const out = document.createElement("canvas");
    out.width = 1080;
    out.height = 1920;
    const ctx = out.getContext("2d");
    if (!ctx) return false;

    ctx.fillStyle = "#05070d";
    ctx.fillRect(0, 0, out.width, out.height);

    // Center-crop canvas into a crisp 9:16 frame
    const scale = Math.max(out.width / srcW, out.height / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    ctx.drawImage(canvas, (out.width - dw) / 2, (out.height - dh) / 2, dw, dh);

    const barH = Math.max(54, Math.round(out.height * 0.08));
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
    a.download = `hk-city-monitor-9x16-${Date.now()}.png`;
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

    const LOD_CYCLE: MeshMode[] = ["auto", "f1", "f2"];
    const activeTier = deps.getActiveLodTier();
    const lodLabel =
      st.meshMode === "auto"
        ? activeTier === "f2"
          ? tc
            ? "自動 · F2 實景"
            : "Auto · F2 Mesh"
          : tc
            ? "自動 · F1 建築"
            : "Auto · F1 Overview"
        : st.meshMode === "f1"
          ? tc
            ? "F1 遠景建築"
            : "F1 Overview"
          : tc
            ? "F2 實景模型"
            : "F2 Textured Mesh";
    const nextLod = LOD_CYCLE[(LOD_CYCLE.indexOf(st.meshMode) + 1) % LOD_CYCLE.length]!;
    const meshBtn = is3d
      ? h(
          "button",
          {
            class: `v2-pill${activeTier === "f1" ? " is-hud-on" : " is-on"}`,
            type: "button",
            title: tc
              ? "遠景載入地政總署 F1 建築模型；拉近（<900m）自動切換 F2 實景紋理模型。點擊可切換：自動 → F1 → F2"
              : "Overview uses LandsD F1 massing; close zoom (<900m) switches to F2 textured mesh. Click to cycle: Auto → F1 → F2",
            onclick: () => deps.onMesh(nextLod),
          },
          lodLabel,
        )
      : null;

    const orbitBtn = is3d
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

    const share916 = h(
      "button",
      {
        class: "v2-pill",
        type: "button",
        title: tc ? "匯出 9:16 直度分享圖（Threads / Reels）" : "Export 9:16 vertical PNG (Threads / Reels)",
        onclick: () => {
          const ok = exportPortraitSnapshotPng(deps.getCanvas(), tc ? "香港城市數碼分身" : "Hong Kong Digital Twin");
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
    if (orbitBtn) root.append(orbitBtn);
    if (cloudsBtn) root.append(cloudsBtn);
    if (globalBtn) root.append(globalBtn);
    root.append(layoutWrap, brainBtn, hudBtn, nearBtn, guideBtn, vps, share916);
  };

  render();
  onLangChange(render);
  return { sync: render };
}

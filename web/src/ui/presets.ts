// presets.ts — Iconic 3D viewpoint pills, Tri-Layout switcher, Mesh switcher & Viral Share Card.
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
  getCanvas(): HTMLCanvasElement | null;
}

/** Export a watermarked PNG snapshot carrying mandatory LandsD & open-data attribution. */
function exportSnapshotPng(canvas: HTMLCanvasElement | null, label: string): boolean {
  if (!canvas) return false;
  try {
    const out = document.createElement("canvas");
    out.width = Math.max(1, canvas.width);
    out.height = Math.max(1, canvas.height);
    const ctx = out.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(canvas, 0, 0);
    // Clean bottom attribution strip so shared images stay strictly honest & credited.
    const barH = Math.max(40, Math.round(out.height * 0.055));
    ctx.fillStyle = "rgba(5, 7, 13, 0.84)";
    ctx.fillRect(0, out.height - barH, out.width, barH);
    ctx.fillStyle = "#e9f2ff";
    ctx.font = `600 ${Math.max(13, Math.round(barH * 0.36))}px sans-serif`;
    ctx.fillText(`HK City Monitor 2.0 · ${label}`, 16, out.height - Math.round(barH * 0.48));
    ctx.fillStyle = "#8ea6c4";
    ctx.font = `${Math.max(11, Math.round(barH * 0.25))}px monospace`;
    const ts = new Date().toLocaleString("zh-HK", { timeZone: "Asia/Hong_Kong", hour12: false });
    ctx.fillText(`HKT ${ts} · Data: HKSAR Open Data / LandsD / Esri (AGPL-3.0)`, 16, out.height - Math.round(barH * 0.16));

    const a = document.createElement("a");
    a.download = `hk-city-monitor-${Date.now()}.png`;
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

    // 3D Engine Toggle
    const engineBtn = h(
      "button",
      {
        class: `v2-pill v2-pill-accent${st.engine === "cesium" ? " is-on" : ""}`,
        type: "button",
        "aria-pressed": String(st.engine === "cesium"),
        onclick: () => deps.onToggleEngine(st.engine === "cesium" ? "maplibre" : "cesium"),
      },
      st.engine === "cesium" ? (tc ? "3D 實景中" : "3D Twin ON") : tc ? "3D 實景模式" : "3D Twin",
    );

    // Mesh mode switch (visible only in 3D Cesium Twin)
    const meshBtn =
      st.engine === "cesium"
        ? h(
            "button",
            {
              class: "v2-pill",
              type: "button",
              title: tc ? "切換實景方格模型／建築白模" : "Switch photorealistic mesh / architectural massing",
              onclick: () => deps.onMesh(st.meshMode === "tilemodel" ? "building" : "tilemodel"),
            },
            st.meshMode === "tilemodel" ? (tc ? "實景網格" : "Mesh") : tc ? "建築白模" : "Massing",
          )
        : null;

    // Tri-Layout switcher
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

    // Iconic HK Viewpoints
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

    // Share Snapshot + Deep-Link
    const shareBtn = h(
      "button",
      {
        class: "v2-pill",
        type: "button",
        title: tc ? "複製 3D 連結並匯出標註截圖" : "Copy deep-link URL & export attributed PNG",
        onclick: async () => {
          const link = encodeTwinUrl(store.get());
          try {
            await navigator.clipboard.writeText(link);
          } catch {
            /* clipboard optional */
          }
          const ok = exportSnapshotPng(deps.getCanvas(), tc ? "香港城市數碼分身" : "Hong Kong Digital Twin");
          shareBtn.textContent = ok
            ? tc
              ? "已複製及匯出"
              : "Copied + PNG"
            : tc
              ? "已複製連結"
              : "Link Copied";
          window.setTimeout(() => (shareBtn.textContent = tc ? "分享視角" : "Share"), 2200);
        },
      },
      tc ? "分享視角" : "Share",
    );

    root.append(engineBtn);
    if (meshBtn) root.append(meshBtn);
    root.append(layoutWrap, vps, shareBtn);
  };

  render();
  onLangChange(render);
  return { sync: render };
}

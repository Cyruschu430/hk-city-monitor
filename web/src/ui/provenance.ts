// provenance.ts — One-click Panel Provenance Drawer ("where does this number come from").
// Every panel's footer source badge opens this accessible bilingual modal showing:
//   - Publisher & source id (direct anchor to /sources/#<id>)
//   - Honest live / stale / error / loading status with exact lag or last-known timestamp
//   - Payload observation time (HKT) & declared update cadence
//   - Original upstream endpoint URL(s), access route (browser vs Worker proxy), licence, notes
//   - Explicit derived-layer notice when inspecting a computed panel (D1/D3/D4)

import { clear, h } from "../lib/dom.ts";
import { ageText, stamp, staleText } from "../lib/format.ts";
import type { Honesty } from "../lib/honesty.ts";
import { lang, onLangChange, t, type L10n } from "../lib/i18n.ts";
import type { PanelDefRaw, SourceDef } from "../lib/sources.ts";

export interface ProvenanceInput {
  panel: Pick<PanelDefRaw, "id" | "title" | "source" | "cadence_note">;
  source: SourceDef | undefined;
  honesty: Honesty;
  onRetry?: () => void;
}

export interface ProvenanceModel {
  panelId: string;
  panelTitle: L10n;
  sourceId: string;
  publisher: L10n;
  statusTone: "live" | "stale" | "error" | "loading";
  statusLabel: L10n;
  errorDetail: string | null;
  observedStamp: string;
  observedAge: string | null;
  cadence: string;
  fetchMode: L10n;
  endpointUrl: string | null;
  endpointUrlEn: string | null;
  catalogueHref: string;
  license: string | null;
  notes: string | null;
  isDerived: boolean;
}

const DERIVED_PANELS = new Set(["flood_risk_list", "road_events_list", "typhoon_scenario"]);

/** Pure provenance projection (zero DOM — testable under TZ=UTC Node ESM). */
export function buildProvenanceModel(input: ProvenanceInput, now = new Date()): ProvenanceModel {
  const { panel, source, honesty } = input;
  const sourceId = source?.id ?? panel.source;
  const publisher: L10n = {
    tc: source?.name ?? sourceId,
    en: source?.name_en ?? source?.name ?? sourceId,
  };

  let statusTone: ProvenanceModel["statusTone"];
  let statusLabel: L10n;
  let errorDetail: string | null = null;

  if (honesty.state === "live") {
    statusTone = "live";
    statusLabel = { tc: "實時正常", en: "Live · Healthy" };
  } else if (honesty.state === "stale") {
    statusTone = "stale";
    const lag = honesty.updatedAt ? staleText(honesty.updatedAt, now) : "";
    statusLabel = {
      tc: lag ? `數據過期（${lag}）` : "數據過期",
      en: lag ? `Stale (${lag})` : "Stale",
    };
  } else if (honesty.state === "error") {
    statusTone = "error";
    statusLabel = { tc: "來源未能回應", en: "Source unreachable" };
    errorDetail = honesty.note ?? null;
  } else {
    statusTone = "loading";
    statusLabel =
      honesty.state === "pending"
        ? { tc: "待捲動載入", en: "Deferred until visible" }
        : { tc: "載入中", en: "Loading" };
  }

  const fetchKey = source?.fetch ?? "n/a";
  const fetchMode: L10n =
    fetchKey === "browser"
      ? { tc: "瀏覽器直連官方端點", en: "Direct from browser (CORS-open)" }
      : fetchKey === "proxy"
        ? { tc: "經 Worker 代理（白名單緩存）", en: "Via Worker proxy (whitelisted cache)" }
        : { tc: "預建靜態快照／內部資料", en: "Prebuilt snapshot / static dataset" };

  return {
    panelId: panel.id,
    panelTitle: panel.title,
    sourceId,
    publisher,
    statusTone,
    statusLabel,
    errorDetail,
    observedStamp: honesty.updatedAt ? stamp(honesty.updatedAt) : "—",
    observedAge: honesty.updatedAt ? ageText(honesty.updatedAt, now) : null,
    cadence: source?.cadence ?? panel.cadence_note.en,
    fetchMode,
    endpointUrl: source?.url ?? null,
    endpointUrlEn: source?.url_en ?? null,
    catalogueHref: `/sources/#${encodeURIComponent(sourceId)}`,
    license: source?.license ?? null,
    notes: source?.notes ?? null,
    isDerived: DERIVED_PANELS.has(panel.id),
  };
}

let activeBackdrop: HTMLElement | null = null;
let activeInput: ProvenanceInput | null = null;
let prevFocus: HTMLElement | null = null;
let langBound = false;

function closeProvenanceDrawer(): void {
  if (!activeBackdrop) return;
  activeBackdrop.hidden = true;
  clear(activeBackdrop);
  activeInput = null;
  if (prevFocus && prevFocus.isConnected) prevFocus.focus();
  prevFocus = null;
}

function renderProvenance(): void {
  if (!activeBackdrop || !activeInput) return;
  const m = buildProvenanceModel(activeInput);
  const tc = lang() === "tc";
  clear(activeBackdrop);
  activeBackdrop.hidden = false;

  const closeBtn = h(
    "button",
    {
      class: "wt-close",
      type: "button",
      "aria-label": tc ? "關閉溯源視窗" : "Close provenance drawer",
      onclick: closeProvenanceDrawer,
    },
    "×",
  ) as HTMLButtonElement;

  const row = (labelTc: string, labelEn: string, value: HTMLElement | string) =>
    h(
      "div",
      { class: "prov-row" },
      h("dt", { class: "prov-k" }, tc ? labelTc : labelEn),
      h("dd", { class: "prov-v" }, value),
    );

  const primaryUrl = !tc && m.endpointUrlEn ? m.endpointUrlEn : m.endpointUrl;
  const urlNode: HTMLElement | string = primaryUrl
    ? h(
        "div",
        { class: "prov-url-wrap" },
        h(
          "a",
          {
            class: "prov-url",
            href: primaryUrl,
            target: "_blank",
            rel: "noopener noreferrer",
          },
          primaryUrl,
        ),
        h(
          "button",
          {
            class: "prov-copy",
            type: "button",
            onclick: (e: Event) => {
              const btn = e.currentTarget as HTMLButtonElement;
              navigator.clipboard?.writeText(primaryUrl).then(() => {
                btn.textContent = tc ? "已複製" : "Copied";
                window.setTimeout(() => (btn.textContent = tc ? "複製" : "Copy"), 1500);
              }).catch(() => {});
            },
          },
          tc ? "複製" : "Copy",
        ),
      )
    : "—";

  const statusBadge = h(
    "span",
    { class: `prov-status is-${m.statusTone}` },
    tc ? m.statusLabel.tc : m.statusLabel.en,
  );

  const timeText =
    m.observedStamp === "—"
      ? tc
        ? "尚未取得有效時間戳"
        : "No payload timestamp yet"
      : m.observedAge
        ? `${m.observedStamp} HKT (${m.observedAge})`
        : `${m.observedStamp} HKT`;

  const modal = h(
    "div",
    { class: "prov-modal" },
    h(
      "div",
      { class: "prov-head" },
      h(
        "div",
        { class: "prov-head-meta" },
        h("span", { class: "prov-kicker" }, tc ? "數據來源溯源 · PROVENANCE" : "SOURCE PROVENANCE"),
        h("h2", { id: "provTitle", class: "prov-title" }, t(m.panelTitle)),
      ),
      closeBtn,
    ),
    h(
      "div",
      { class: "prov-body" },
      m.isDerived
        ? h(
            "p",
            { class: "prov-derived" },
            tc
              ? "推算／組合面板：本面板由確定性規則綜合多個官方實時數據計算而成，不含 runtime LLM 推論，所有數值皆保留原發布機構時間戳。"
              : "Derived / Assembly Panel: Computed deterministically from multiple official feeds (zero runtime LLM); every figure preserves its publisher timestamp.",
          )
        : null,
      h(
        "dl",
        { class: "prov-dl" },
        row("實時狀態", "Status", statusBadge),
        m.errorDetail ? row("錯誤詳情", "Last Error", h("code", { class: "prov-err" }, m.errorDetail)) : null,
        row("數據發布來源", "Publisher / Feed", tc ? m.publisher.tc : m.publisher.en),
        row("來源編號", "Registry ID", h("code", { class: "prov-code" }, m.sourceId)),
        row("最近觀測時間", "Payload Timestamp", h("span", { class: "prov-mono" }, timeText)),
        row("更新頻率", "Update Cadence", `${t(activeInput.panel.cadence_note)} (${m.cadence})`),
        row("擷取路徑", "Fetch Path", tc ? m.fetchMode.tc : m.fetchMode.en),
        row("原始官方端點", "Upstream Endpoint", urlNode),
        m.license ? row("數據授權", "Licence", m.license) : null,
        m.notes ? row("技術備註", "Notes", h("span", { class: "prov-notes" }, m.notes)) : null,
      ),
    ),
    h(
      "div",
      { class: "prov-foot" },
      h(
        "a",
        {
          class: "v2-pill",
          href: m.catalogueHref,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        tc ? "於公開數據目錄檢視 ↗" : "View in Source Catalogue ↗",
      ),
      activeInput.onRetry
        ? h(
            "button",
            {
              class: "v2-pill v2-pill-accent",
              type: "button",
              onclick: () => {
                const retry = activeInput?.onRetry;
                closeProvenanceDrawer();
                retry?.();
              },
            },
            tc ? "↻ 立即重新整理" : "↻ Refresh Now",
          )
        : null,
    ),
  );

  activeBackdrop.append(modal);
  closeBtn.focus();
}

function ensureBackdrop(): HTMLElement {
  if (activeBackdrop) return activeBackdrop;
  activeBackdrop = h("div", {
    id: "provenanceDrawer",
    class: "prov-backdrop",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "provTitle",
    hidden: "",
  });
  document.body.append(activeBackdrop);
  activeBackdrop.addEventListener("click", (e) => {
    if (e.target === activeBackdrop) closeProvenanceDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && activeInput) {
      e.preventDefault();
      closeProvenanceDrawer();
    }
  });
  if (!langBound) {
    langBound = true;
    onLangChange(() => {
      if (activeInput) renderProvenance();
    });
  }
  return activeBackdrop;
}

export function openProvenanceDrawer(input: ProvenanceInput): void {
  ensureBackdrop();
  if (!activeInput && document.activeElement instanceof HTMLElement) {
    prevFocus = document.activeElement;
  }
  activeInput = input;
  renderProvenance();
}

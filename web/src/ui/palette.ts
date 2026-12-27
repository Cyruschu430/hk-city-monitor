// palette.ts — ⌘K/Ctrl-K command palette, World Monitor's "jump to any layer,
// panel or country without learning the UI first".
//
// Search space = everything the user might want: the modes (verticals), every
// panel in the registry, and every camera (name/district). Substring match on
// the current language. Keyboard: Ctrl/Cmd+K open, ↑/↓ move, Enter run, Esc
// close. No dependencies.

import { clear, h } from "../lib/dom.ts";
import { lang } from "../lib/i18n.ts";
import type { Camera } from "../map/cameras.ts";
import type { Registry } from "../lib/sources.ts";

interface Entry {
  kind: "mode" | "panel" | "camera" | "place";
  label: string;
  hint: string;
  modeId?: string;
  panelId?: string;
  cam?: Camera;
  place?: { name: string; district?: string; lat: number; lon: number };
}

export interface PaletteDeps {
  registry: Registry;
  cameras: { td: Camera[]; hko: Camera[] };
  onMode(id: string): void;
  onCamera(cam: Camera): void;
  onPlace?(place: { name: string; district?: string; lat: number; lon: number }): void;
  currentMode(): string;
}

export function createPalette(deps: PaletteDeps): void {
  let open = false;
  let index: Entry[] = [];
  let sel = 0;

  const root = h("div", { class: "palette", hidden: "", role: "dialog", "aria-label": "command palette" });
  const input = h("input", { class: "palette-input", type: "text", placeholder: lang() === "tc" ? "搜尋模式、面板、相機…" : "Search modes, panels, cameras…" }) as HTMLInputElement;
  const list = h("ul", { class: "palette-list" });
  root.append(input, list);
  document.body.append(root);

  function buildIndex(): void {
    const L = lang();
    index = [];
    index.push({ kind: "mode", label: L === "tc" ? "總覽" : "Overview", hint: L === "tc" ? "全部重要面板" : "all key panels", modeId: "overview" });
    for (const v of deps.registry.verticals) {
      index.push({ kind: "mode", label: L === "tc" ? v.name.tc : v.name.en, hint: L === "tc" ? v.question.tc : v.question.en, modeId: v.id });
    }
    for (const p of deps.registry.panels) {
      const tn = L === "tc" ? p.title.tc : p.title.en;
      index.push({ kind: "panel", label: tn, hint: p.id, panelId: p.id, modeId: modeOfPanel(p.id) });
    }
    for (const c of [...deps.cameras.td, ...deps.cameras.hko]) {
      index.push({ kind: "camera", label: c.name, hint: c.district || (c.kind === "hko" ? "天氣攝影機" : "交通快拍"), cam: c });
    }
  }

  /** Which mode shows a given panel? (overview-only panels point back to overview.) */
  function modeOfPanel(panelId: string): string | undefined {
    const v = deps.registry.verticals.find((x) => x.panels.includes(panelId));
    return v ? v.id : "overview";
  }

  function filter(q: string): Entry[] {
    const qq = q.trim().toLowerCase();
    return index.filter((e) => !qq || e.label.toLowerCase().includes(qq) || e.hint.toLowerCase().includes(qq));
  }

  function paint(results: Entry[]): void {
    clear(list);
    sel = Math.min(sel, Math.max(0, results.length - 1));
    results.forEach((e, i) => {
      const tag =
        e.kind === "mode"
          ? lang() === "tc" ? "模式" : "Mode"
          : e.kind === "panel"
            ? lang() === "tc" ? "面板" : "Panel"
            : e.kind === "place"
              ? lang() === "tc" ? "地點" : "Place"
              : lang() === "tc" ? "鏡頭" : "Cam";
      const li = h(
        "li",
        { class: "palette-item", role: "option", onclick: () => run(e) },
        h("span", { class: `palette-kind k-${e.kind}` }, tag),
        h("span", { class: "palette-label" }, e.label),
        h("span", { class: "palette-hint" }, e.hint),
      );
      if (i === sel) li.setAttribute("data-sel", "true");
      list.append(li);
    });
  }

  function run(e: Entry): void {
    close();
    if (e.kind === "mode" && e.modeId) deps.onMode(e.modeId);
    else if (e.kind === "camera" && e.cam) deps.onCamera(e.cam);
    else if (e.kind === "place" && e.place && deps.onPlace) deps.onPlace(e.place);
    else if (e.kind === "panel" && e.panelId && e.modeId) {
      if (deps.currentMode() !== e.modeId) deps.onMode(e.modeId);
      // The panel mounts after its mode's setPanels; give it a beat, then
      // scroll it into view and flash it so the jump is visible.
      setTimeout(() => {
        const el = document.querySelector(`[data-panel="${e.panelId}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
        el?.classList.add("flash");
        setTimeout(() => el?.classList.remove("flash"), 1400);
      }, 500);
    }
  }

  function openIt(): void {
    open = true;
    lastAlsResults = [];
    buildIndex();
    root.hidden = false;
    input.value = "";
    paint(index);
    input.focus();
  }
  function close(): void {
    open = false;
    root.hidden = true;
  }

  let alsTimer: number | null = null;
  let lastAlsResults: Entry[] = [];
  const searchAls = (q: string) => {
    if (alsTimer !== null) window.clearTimeout(alsTimer);
    if (q.trim().length < 2) {
      lastAlsResults = [];
      return;
    }
    alsTimer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `https://www.als.gov.hk/lookup?q=${encodeURIComponent(q.trim())}`,
          { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(4000) },
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          SuggestedAddress?: {
            Address?: {
              PremisesAddress?: {
                ChiPremisesAddress?: { BuildingName?: string; ChiDistrict?: { DcDistrict?: string } };
                EngPremisesAddress?: { BuildingName?: string; EngDistrict?: { DcDistrict?: string } };
              };
            };
            GeospatialInformation?: { Latitude?: string; Longitude?: string }[];
          }[];
        };
        const items: Entry[] = [];
        for (const s of (data.SuggestedAddress ?? []).slice(0, 5)) {
          const geo = s.GeospatialInformation?.[0];
          const lat = Number(geo?.Latitude);
          const lon = Number(geo?.Longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const pa = s.Address?.PremisesAddress;
          const tcName = pa?.ChiPremisesAddress?.BuildingName;
          const enName = pa?.EngPremisesAddress?.BuildingName;
          const name = (lang() === "tc" ? tcName || enName : enName || tcName) || q.trim();
          const district = lang() === "tc" ? pa?.ChiPremisesAddress?.ChiDistrict?.DcDistrict : pa?.EngPremisesAddress?.EngDistrict?.DcDistrict;
          items.push({ kind: "place", label: name, hint: district ?? "LandsD ALS", place: { name, district, lat, lon } });
        }
        lastAlsResults = items;
        if (open && input.value.trim() === q.trim()) {
          paint([...items, ...filter(input.value)]);
        }
      } catch {
        /* ALS optional; local palette index still responds immediately */
      }
    }, 280);
  };

  input.addEventListener("input", () => {
    paint(filter(input.value));
    searchAls(input.value);
  });
  input.addEventListener("keydown", (e) => {
    const shown = [...lastAlsResults, ...filter(input.value)];
    if (e.key === "ArrowDown") { e.preventDefault(); sel++; paint(shown); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel--; paint(shown); }
    else if (e.key === "Enter") { const r = shown[sel]; if (r) run(r); }
    else if (e.key === "Escape") close();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      open ? close() : openIt();
    }
  });
  // Click-outside closes.
  root.addEventListener("mousedown", (e) => {
    if (e.target === root) close();
  });
}
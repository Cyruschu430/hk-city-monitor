// pipwall.ts — Pinnable Multi-Cam PiP Wall (up to 4 live cameras floating over the 2D/3D canvas).
import { clear, h } from "../lib/dom.ts";
import { lang } from "../lib/i18n.ts";
import type { PinnedCamera, TwinStore } from "../core/twinStore.ts";

export interface PipWallDeps {
  root: HTMLElement;
  store: TwinStore;
  onExpand(cam: PinnedCamera): void;
}

export function createPipWall(deps: PipWallDeps): void {
  const { root, store } = deps;
  const render = () => {
    const cams = store.get().pinnedCameras;
    clear(root);
    root.hidden = cams.length === 0;
    if (cams.length === 0) return;

    const tc = lang() === "tc";
    for (const c of cams) {
      const img = h("img", { src: `${c.src}${c.src.includes("?") ? "&" : "?"}t=${Math.floor(Date.now() / 60_000)}`, alt: c.name });
      img.addEventListener("error", () => img.classList.add("is-dead"));
      root.append(
        h(
          "div",
          { class: "pip-card" },
          h(
            "div",
            { class: "pip-head" },
            h("span", { class: "pip-title", title: c.name }, c.name),
            h(
              "button",
              { class: "pip-act", type: "button", title: tc ? "放大" : "Expand", onclick: () => deps.onExpand(c) },
              "⤢",
            ),
            h(
              "button",
              { class: "pip-act", type: "button", title: tc ? "取消釘選" : "Unpin", onclick: () => store.unpinCamera(c.id) },
              "×",
            ),
          ),
          img,
        ),
      );
    }
  };
  store.subscribe(render);
  render();
}

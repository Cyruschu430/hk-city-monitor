/* sw.js — HK City Monitor service worker (v2 — SPA-fallback safe).
 *
 * Deliberately small and honest:
 *  - /assets/* are content-hashed by Vite → cache-first forever, ONLY when
 *    res.ok AND Content-Type is NOT text/html (guards against caching an SPA
 *    index.html fallback during Cloudflare Pages edge rollout!).
 *  - /data/*.json & /cesium/* → network / browser HTTP cache directly.
 *  - navigation & manifest → network-first with shell fallback offline.
 */
const SHELL_CACHE = "hkcm-shell-v3";
const ASSET_CACHE = "hkcm-assets-v3";
const SHELL = ["/", "/dashboard", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

function isHtmlResponse(res) {
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  return ct.includes("text/html");
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== ASSET_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  // Live snapshots and Cesium workers/wasm must never be intercepted by SW cache.
  if (path.startsWith("/data/") || path.startsWith("/cesium/")) return;

  // Hashed build assets are immutable — cache-first, strictly rejecting SPA HTML fallbacks.
  if (path.startsWith("/assets/")) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit && hit.ok && !isHtmlResponse(hit)) return hit;
        if (hit) await cache.delete(event.request);
        const res = await fetch(event.request);
        if (res.ok && !isHtmlResponse(res)) {
          await cache.put(event.request, res.clone());
        }
        return res;
      }),
    );
    return;
  }

  // Navigation and config: fresh first, cached shell as fallback.
  if (event.request.mode === "navigate" || path === "/manifest.webmanifest") {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(event.request, copy));
          }
          return res;
        })
        .catch(() =>
          caches
            .match(event.request)
            .then((hit) => hit || (path.startsWith("/dashboard") ? caches.match("/dashboard") : null) || caches.match("/")),
        ),
    );
  }
});

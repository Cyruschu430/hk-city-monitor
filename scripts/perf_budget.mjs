#!/usr/bin/env node
/**
 * perf_budget.mjs — Bundle-size and cold-boot performance budget checker for web/dist.
 *
 * Measures the built production bundle in `web/dist` (and, when a headless Chromium
 * browser + playwright-core are available locally, cold boot time against an ephemeral
 * static server serving `web/dist`). Prints every metric against its documented budget
 * and exits non-zero if any budget is exceeded.
 *
 * Budgets (grounded in measured baselines on 2026-12-31, with ~15–20% headroom so
 * accidental hoisting of Cesium/3D or large dependencies fails loudly):
 *   - Critical-path dashboard JS (gzip):  <= 500 KiB  (baseline ~416 KiB; MapLibre + app)
 *   - Critical-path dashboard JS (raw):   <= 1700 KiB (baseline ~1421 KiB)
 *   - Critical-path dashboard CSS (gzip): <= 35 KiB   (baseline ~22 KiB)
 *   - Lazy 3D twin JS (gzip):             <= 1400 KiB (baseline ~1131 KiB; CesiumJS)
 *   - Landing page HTML (gzip):           <= 20 KiB   (baseline ~6.3 KiB)
 *   - Critical-path 3D hoist check:       0 lazy 3D chunks in dashboard.html preload graph
 *   - Cold boot (domcontentloaded->ready): <= 15000 ms (when headless browser is available)
 *
 * Usage:
 *   node scripts/perf_budget.mjs              # bundle + headless boot (if browser available)
 *   node scripts/perf_budget.mjs --no-browser # bundle size budgets only
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = resolve(ROOT, "web", "dist");
const KIB = 1024;

export const BUDGETS = {
  criticalJsGzipBytes: 500 * KIB,
  criticalJsRawBytes: 1700 * KIB,
  criticalCssGzipBytes: 35 * KIB,
  lazy3dJsGzipBytes: 1400 * KIB,
  landingHtmlGzipBytes: 20 * KIB,
  bootReadyMs: 15_000,
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function fmtKiB(bytes) {
  return `${(bytes / KIB).toFixed(1)} KiB`;
}

function measureFile(filePath) {
  const buf = readFileSync(filePath);
  const gz = gzipSync(buf, { level: 9 });
  return { raw: buf.length, gzip: gz.length };
}

function extractDashboardAssets(html) {
  const js = new Set();
  const css = new Set();
  for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/gi)) {
    js.add(m[1].replace(/^\.?\//, ""));
  }
  for (const m of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/gi)) {
    js.add(m[1].replace(/^\.?\//, ""));
  }
  for (const m of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gi)) {
    css.add(m[1].replace(/^\.?\//, ""));
  }
  return { js: [...js], css: [...css] };
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.HKCM_CHROME,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return null;
}

function startStaticServer(rootDir) {
  return new Promise((resolveServer, rejectServer) => {
    const server = createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      let filePath = join(rootDir, urlPath === "/" ? "index.html" : urlPath);
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        filePath = join(filePath, "index.html");
      }
      if (!existsSync(filePath) && urlPath === "/dashboard") {
        filePath = join(rootDir, "dashboard.html");
      }
      if (!existsSync(filePath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      res.end(readFileSync(filePath));
    });
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function measureHeadlessBoot() {
  const pwPath = resolve(ROOT, "web", "node_modules", "playwright-core", "index.mjs");
  if (!existsSync(pwPath)) {
    return { skipped: true, reason: "playwright-core not installed in web/node_modules" };
  }
  const exe = findBrowserExecutable();
  if (!exe) {
    return { skipped: true, reason: "no headless Chromium/Chrome binary found" };
  }

  const { chromium } = await import(pathToFileURL(pwPath).href);
  const { server, url } = await startStaticServer(DIST);
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: exe,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, locale: "zh-HK" });
    let bootMs = null;
    let hoisted = [];

    for (let attempt = 1; attempt <= 2 && bootMs === null; attempt++) {
      const loadedScripts = [];
      const onResp = (r) => {
        if (r.request().resourceType() === "script") loadedScripts.push(r.url().split("/").pop() || "");
      };
      page.on("response", onResp);
      const t0 = Date.now();
      await page.goto(`${url}/dashboard`, { waitUntil: "domcontentloaded" });
      try {
        await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 30_000 });
        bootMs = Date.now() - t0;
        hoisted = loadedScripts.filter((n) => /cesiumTwin|vis-3d|tiles-3d/i.test(n));
      } catch {
        /* retry once on cold-start miss */
      }
      page.off("response", onResp);
    }

    if (bootMs === null) {
      return { skipped: false, error: "app never reached document.body.dataset.ready === '1' within 30s" };
    }
    return { skipped: false, bootMs, hoisted, browserExe: exe };
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

async function main() {
  const noBrowser = process.argv.includes("--no-browser");
  const dashHtmlPath = join(DIST, "dashboard.html");
  const landingHtmlPath = join(DIST, "index.html");
  const assetsDir = join(DIST, "assets");

  if (!existsSync(dashHtmlPath) || !existsSync(assetsDir)) {
    console.error("ERROR: web/dist not built. Run `npm run build` in web/ first.");
    process.exit(1);
  }

  const dashHtml = readFileSync(dashHtmlPath, "utf8");
  const { js: critJsFiles, css: critCssFiles } = extractDashboardAssets(dashHtml);

  let critJsRaw = 0;
  let critJsGzip = 0;
  for (const rel of critJsFiles) {
    const p = join(DIST, rel);
    if (!existsSync(p)) continue;
    const m = measureFile(p);
    critJsRaw += m.raw;
    critJsGzip += m.gzip;
  }

  let critCssGzip = 0;
  for (const rel of critCssFiles) {
    const p = join(DIST, rel);
    if (!existsSync(p)) continue;
    critCssGzip += measureFile(p).gzip;
  }

  const allAssets = readdirSync(assetsDir);
  let lazy3dGzip = 0;
  for (const name of allAssets) {
    if (/cesiumTwin.*\.js$/i.test(name)) {
      lazy3dGzip += measureFile(join(assetsDir, name)).gzip;
    }
  }

  const landingHtml = existsSync(landingHtmlPath) ? measureFile(landingHtmlPath) : { raw: 0, gzip: 0 };
  const hoistedInHtml = critJsFiles.filter((f) => /cesiumTwin|vis-3d|tiles-3d/i.test(f));

  const checks = [
    {
      name: "Critical-path dashboard JS (gzip)",
      measured: fmtKiB(critJsGzip),
      budget: `<= ${fmtKiB(BUDGETS.criticalJsGzipBytes)}`,
      pass: critJsGzip <= BUDGETS.criticalJsGzipBytes,
    },
    {
      name: "Critical-path dashboard JS (raw)",
      measured: fmtKiB(critJsRaw),
      budget: `<= ${fmtKiB(BUDGETS.criticalJsRawBytes)}`,
      pass: critJsRaw <= BUDGETS.criticalJsRawBytes,
    },
    {
      name: "Critical-path dashboard CSS (gzip)",
      measured: fmtKiB(critCssGzip),
      budget: `<= ${fmtKiB(BUDGETS.criticalCssGzipBytes)}`,
      pass: critCssGzip <= BUDGETS.criticalCssGzipBytes,
    },
    {
      name: "Lazy 3D twin JS chunk (gzip)",
      measured: fmtKiB(lazy3dGzip),
      budget: `<= ${fmtKiB(BUDGETS.lazy3dJsGzipBytes)}`,
      pass: lazy3dGzip <= BUDGETS.lazy3dJsGzipBytes,
    },
    {
      name: "Landing page index.html (gzip)",
      measured: fmtKiB(landingHtml.gzip),
      budget: `<= ${fmtKiB(BUDGETS.landingHtmlGzipBytes)}`,
      pass: landingHtml.gzip <= BUDGETS.landingHtmlGzipBytes,
    },
    {
      name: "No 3D chunk hoisted in dashboard.html",
      measured: hoistedInHtml.length === 0 ? "0 chunks" : hoistedInHtml.join(", "),
      budget: "0 chunks",
      pass: hoistedInHtml.length === 0,
    },
  ];

  if (!noBrowser) {
    const boot = await measureHeadlessBoot();
    if (boot.skipped) {
      checks.push({
        name: "Headless boot (domcontentloaded->ready)",
        measured: `SKIP (${boot.reason})`,
        budget: `<= ${BUDGETS.bootReadyMs} ms`,
        pass: true,
        skipped: true,
      });
    } else if (boot.error) {
      checks.push({
        name: "Headless boot (domcontentloaded->ready)",
        measured: `ERR (${boot.error})`,
        budget: `<= ${BUDGETS.bootReadyMs} ms`,
        pass: false,
      });
    } else {
      checks.push({
        name: "Headless boot (domcontentloaded->ready)",
        measured: `${boot.bootMs} ms`,
        budget: `<= ${BUDGETS.bootReadyMs} ms`,
        pass: boot.bootMs <= BUDGETS.bootReadyMs,
      });
      checks.push({
        name: "No 3D chunk fetched on cold boot",
        measured: boot.hoisted.length === 0 ? "0 chunks" : boot.hoisted.join(", "),
        budget: "0 chunks",
        pass: boot.hoisted.length === 0,
      });
    }
  }

  console.log("HK City Monitor — Performance Budget Report (web/dist)\n");
  for (const c of checks) {
    const tag = c.skipped ? "SKIP" : c.pass ? "PASS" : "FAIL";
    console.log(`  [${tag}] ${c.name.padEnd(42)} ${c.measured.padStart(16)}  (budget ${c.budget})`);
  }

  const failed = checks.filter((c) => !c.pass);
  if (failed.length > 0) {
    console.error(`\nPERF BUDGET FAILED (${failed.length} check(s) over budget)`);
    process.exit(1);
  }
  console.log("\nPERF BUDGET OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

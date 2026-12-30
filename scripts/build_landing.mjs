#!/usr/bin/env node
/**
 * build_landing.mjs — Generate the public web presence from the canonical registries:
 *   - web/index.html                 (root static landing page)
 *   - web/public/modes/<id>/index.html (10 scenario-mode pages from data/verticals.json)
 *   - web/public/sources/index.html  (source catalogue grouped by publisher from sources.json)
 *   - web/public/about/index.html    (about, principles, attribution & licence)
 *   - web/public/llms.txt            (LLM-readable plain-text overview)
 *   - web/public/index.md            (Markdown version of the landing page)
 *   - web/public/sitemap.xml         (XML sitemap)
 *   - web/public/robots.txt          (robots.txt with Sitemap directive)
 *
 * Every count is computed from sources.json, data/verticals.json, data/panels.json,
 * data/layers.json, and data/sources_report.json. No invented numbers or hand-kept copies.
 *
 * Run: node scripts/build_landing.mjs
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const WEB = join(ROOT, "web");
const PUBLIC = join(WEB, "public");

const SITE_ORIGIN = "https://hkcm.cyruschu.com";
const REPO_URL = "https://github.com/Cyruschu430/hk-city-monitor";
const LICENSE_URL = `${REPO_URL}/blob/master/LICENSE`;
const ATTRIBUTION_URL = `${REPO_URL}/blob/master/ATTRIBUTION.md`;
const OG_IMAGE = `${SITE_ORIGIN}/og-image.png`;

const FAVICON_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%2305070d'/%3E%3Ccircle cx='16' cy='16' r='7' fill='none' stroke='%2322d3ee' stroke-width='2'/%3E%3Ccircle cx='16' cy='16' r='2.5' fill='%2322d3ee'/%3E%3C/svg%3E";

/** Tiny inline script on `/` that forwards legacy `/#…` and app-query deep links to `/dashboard`. */
export const REDIRECT_INLINE_JS =
  'if(location.hash&&location.hash.length>1){location.replace("/dashboard"+location.search+location.hash);}else if(/(?:^|[?&])(view|layout|mesh|lat|lon|z|layers|tab|district|scope|mode)=/.test(location.search)){location.replace("/dashboard"+location.search);}';

/** Formal written Traditional Chinese (繁體書面語) mode questions for public web pages. */
const FORMAL_TC_QUESTIONS = {
  typhoon: "會否發出八號烈風或暴風信號？明日航班能否如期起飛？",
  border: "各出入境管制站現時輪候時間為多久？",
  water_supply: "所屬地區是否正在停水？預計何時恢復供水？",
  weather: "今日會否降雨？外出是否需要攜帶雨具？",
  traffic: "現時哪些道路擠塞？下一班列車何時到達？",
  drone: "現時是否適合放飛無人機？哪些地區風勢較強或屬禁飛區？",
  freight: "本港貨運及物流運作現時是否順暢？",
  health: "各公立醫院急症室輪候時間為多久？最近的公眾心臟去顫器（AED）位於何處？",
  civic: "所屬地區是否有停水通知、車位空缺或空氣質素轉差？",
  live: "香港此刻正在發生甚麼情況？",
};

const GEOM_LABELS = {
  point: { en: "Point markers", tc: "點位標記" },
  polygon: { en: "Area polygons", tc: "範圍多邊形" },
  line: { en: "Line network", tc: "線形網絡" },
  raster: { en: "Gridded raster", tc: "格網影像" },
  poi: { en: "Control-point POIs", tc: "管制站地點" },
  none: { en: "Overlay / telemetry", tc: "疊加／遙測層" },
};

function loadJson(relPath) {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formalTcText(str) {
  return String(str ?? "")
    .replace(/唔係即時/g, "非即時")
    .replace(/有更新即出/g, "按發佈更新");
}

function bi(enText, tcText, cls = "") {
  const c = cls ? ` ${cls}` : "";
  return `<span class="t-en${c}">${esc(enText)}</span><span class="t-tc${c}">${esc(tcText)}</span>`;
}

function biBlock(enText, tcText) {
  return `<span class="t-en">${esc(enText)}</span><span class="t-tc t-tc-block">${esc(tcText)}</span>`;
}

/** Derive publisher { key, en, tc } deterministically from source id, URL host, and names. */
function inferPublisher(src) {
  const id = String(src.id || "");
  const name = String(src.name || "");
  const nameEn = String(src.name_en || "");
  let host = "";
  try {
    if (String(src.url || "").startsWith("http")) {
      host = new URL(src.url).hostname.toLowerCase();
    }
  } catch {
    host = "";
  }

  const pick = (key, en, tc) => ({ key, en, tc });

  if (host === "data.weather.gov.hk" || host === "www.hko.gov.hk" || host === "www.weather.gov.hk" || id.startsWith("hko_")) {
    return pick("hko", "Hong Kong Observatory", "香港天文台");
  }
  if (
    host === "tdcctv.data.one.gov.hk" ||
    host === "www.td.gov.hk" ||
    host === "td2132022opendata.td.gov.hk" ||
    host === "www.hkemobility.gov.hk" ||
    host === "data.etagmb.gov.hk" ||
    host === "data.nmospiot.gov.hk" ||
    id.startsWith("td_") ||
    id.startsWith("ck_hk_td_") ||
    id === "gmb_eta" ||
    id === "hkemobility_control_point" ||
    name.startsWith("運輸署")
  ) {
    return pick("td", "Transport Department", "運輸署");
  }
  if (host === "portal.csdi.gov.hk" || id.startsWith("csdi_") || name.startsWith("CSDI")) {
    return pick("csdi", "CSDI (HKSAR Spatial Data)", "空間數據共享平台（CSDI）");
  }
  if (
    host === "data.map.gov.hk" ||
    host === "mapapi.geodata.gov.hk" ||
    host === "www.map.gov.hk" ||
    id.startsWith("landsd_") ||
    id.startsWith("open3dhk_") ||
    id === "location_search" ||
    name.startsWith("地政總署")
  ) {
    return pick("landsd", "Lands Department", "地政總署");
  }
  if (host === "www.als.gov.hk" || id === "als_address_lookup") {
    return pick("dpo", "Digital Policy Office (data.gov.hk / ALS)", "數字政策辦公室（data.gov.hk／ALS）");
  }
  if (host === "www.immd.gov.hk" || id.startsWith("immd_") || id.startsWith("ck_hk_immd_") || name.startsWith("入境處")) {
    return pick("immd", "Immigration Department", "入境事務處");
  }
  if (host === "www.sb.gov.hk" || id.startsWith("sb_")) {
    return pick("sb", "Security Bureau", "保安局");
  }
  if (host === "www.ha.org.hk" || id.startsWith("ha_")) {
    return pick("ha", "Hospital Authority", "醫院管理局");
  }
  if (host === "www.esd.wsd.gov.hk" || id.startsWith("wsd_")) {
    return pick("wsd", "Water Supplies Department", "水務署");
  }
  if (
    host === "www.aqhi.gov.hk" ||
    host === "cd.epic.epd.gov.hk" ||
    id.startsWith("epd_") ||
    id.startsWith("aqhi_") ||
    name.startsWith("環保署") ||
    nameEn.startsWith("EPD")
  ) {
    return pick("epd", "Environmental Protection Department", "環境保護署");
  }
  if (
    host === "www.lcsd.gov.hk" ||
    host === "data.smartplay.lcsd.gov.hk" ||
    host === "sls.hkpl.gov.hk" ||
    id.startsWith("lcsd_") ||
    id.startsWith("ck_hk_lcsd_") ||
    id.startsWith("urbtix_")
  ) {
    return pick("lcsd", "Leisure and Cultural Services Department", "康樂及文化事務署");
  }
  if (host === "www.mardep.gov.hk" || host === "tide1.hydro.gov.hk" || id.startsWith("mardep_") || id.startsWith("ck_hk_md_")) {
    return pick("mardep", "Marine Department", "海事處");
  }
  if (host === "www.hkfsd.gov.hk" || id.startsWith("fsd_") || id === "aed_locations" || id === "fsd_aed") {
    return pick("fsd", "Fire Services Department", "消防處");
  }
  if (host === "www.hongkongairport.com" || id.startsWith("hkia_")) {
    return pick("hkia", "Airport Authority Hong Kong", "香港機場管理局");
  }
  if (host === "www.news.gov.hk" || host === "www.info.gov.hk" || id.startsWith("gov_")) {
    return pick("isd", "Information Services Department", "政府新聞處");
  }
  if (host === "rthk.hk" || id.startsWith("rthk_")) {
    return pick("rthk", "RTHK", "香港電台（RTHK）");
  }
  if (host === "www.censtatd.gov.hk" || id.startsWith("censtatd_")) {
    return pick("censtatd", "Census and Statistics Department", "政府統計處");
  }
  if (host === "redtide.afcd.gov.hk" || id.startsWith("afcd_") || name.startsWith("漁護署")) {
    return pick("afcd", "Agriculture, Fisheries and Conservation Department", "漁農自然護理署");
  }
  if (host === "opendata.mtr.com.hk" || id.startsWith("mtr_")) {
    return pick("mtr", "MTR Corporation", "香港鐵路有限公司");
  }
  if (host === "data.etabus.gov.hk" || id.startsWith("kmb_") || id.startsWith("lwb_")) {
    return pick("kmb", "KMB / Long Win Bus", "九龍巴士／龍運巴士");
  }
  if (id.includes("citybus") || id.startsWith("ctb_") || id === "bus_eta") {
    return pick("bus", "Hong Kong Franchised Bus Operators", "香港專營巴士營辦商");
  }
  if (
    host === "www.sunferry.com.hk" ||
    host === "www.hkkfeta.com" ||
    host === "www.starferry.com.hk" ||
    host === "www.fortuneferry.com.hk" ||
    id.includes("ferry")
  ) {
    return pick("ferry", "Hong Kong Ferry Operators", "香港渡輪營辦商");
  }
  if (host.endsWith("consumer.org.hk") || id.startsWith("cc_")) {
    return pick("cc", "Consumer Council", "消費者委員會");
  }
  if (host === "opendata.hkstp.org" || id.startsWith("ck_hkstp_")) {
    return pick("hkstp", "Hong Kong Science and Technology Parks", "香港科技園公司");
  }
  if (host === "openapi.westkowloon.hk" || id.includes("wkcda")) {
    return pick("wkcda", "West Kowloon Cultural District Authority", "西九文化區管理局");
  }
  if (host === "www.rvd.gov.hk" || id.startsWith("rvd_")) {
    return pick("rvd", "Rating and Valuation Department", "差餉物業估價署");
  }
  if (host === "www.landreg.gov.hk" || id.startsWith("landreg_")) {
    return pick("landreg", "Land Registry", "土地註冊處");
  }
  if (host === "www.1823.gov.hk" || id === "hk_public_holidays") {
    return pick("1823", "1823 / Efficiency Office", "1823／效率促進辦公室");
  }
  if (host === "www.ceo.gov.hk" || id.includes("_ceo_")) {
    return pick("ceo", "Chief Executive's Office", "行政長官辦公室");
  }
  if (host.endsWith("arcgis.com") || host.endsWith("arcgisonline.com") || id.startsWith("esri_")) {
    return pick("esri", "Esri ArcGIS Online", "Esri ArcGIS Online");
  }
  if (id.includes("adsb") || id === "aircraft" || host.includes("adsb")) {
    return pick("adsb", "Community ADS-B", "社群 ADS-B");
  }
  if (id.includes("vessel") || id.includes("ais")) {
    return pick("ais", "VesselAPI / AIS Snapshot", "VesselAPI／AIS 快照");
  }
  if (host === "api.open-meteo.com" || id.startsWith("open_meteo")) {
    return pick("openmeteo", "Open-Meteo", "Open-Meteo");
  }
  if (host === "earthquake.usgs.gov" || id.startsWith("usgs_")) {
    return pick("usgs", "U.S. Geological Survey (USGS)", "美國地質調查局（USGS）");
  }
  if (host === "eonet.gsfc.nasa.gov" || id.startsWith("nasa_")) {
    return pick("nasa", "NASA EONET", "NASA EONET");
  }
  if (host === "query1.finance.yahoo.com" || id.startsWith("yahoo_")) {
    return pick("yahoo", "Yahoo Finance", "Yahoo Finance");
  }
  if (host === "basemaps.cartocdn.com" || id.startsWith("carto_")) {
    return pick("carto", "CARTO / OpenStreetMap", "CARTO／OpenStreetMap");
  }
  if (host === "tiles.openfreemap.org" || id.startsWith("openfreemap_")) {
    return pick("openfreemap", "OpenFreeMap / OpenStreetMap", "OpenFreeMap／OpenStreetMap");
  }
  if (id === "terrarium_dem_tiles") {
    return pick("mapzen", "Mapzen Terrarium (AWS Open Data)", "Mapzen Terrarium（AWS 開放數據）");
  }
  if (id === "ai_brief") {
    return pick("hkcm_brief", "HK City Monitor (Scheduled Brief)", "香港城市監察（定時簡報）");
  }
  if (id === "live_community") {
    return pick("community_live", "Third-party Public Broadcasts", "第三方公開直播頻道");
  }
  if (id === "drone_rfz" || name.includes("民航處")) {
    return pick("cad", "Civil Aviation Department", "民航處");
  }
  if (id.includes("facility") || name.includes("屋宇署")) {
    return pick("bd_cad_md", "Buildings / Marine / Civil Aviation Dept.", "屋宇署／海事處／民航處");
  }
  if (host === "hk.centanet.com" || id.startsWith("centaline_")) {
    return pick("centaline", "Centaline Property", "中原地產");
  }
  if (
    host === "api.data.gov.hk" ||
    host === "static.data.gov.hk" ||
    host === "resource.data.one.gov.hk" ||
    host === "rt.data.gov.hk" ||
    host === "data.gov.hk" ||
    host === "dashboard.data.gov.hk" ||
    id.startsWith("ogcio_") ||
    id.startsWith("ck_hk_dpo_")
  ) {
    return pick("dpo", "Digital Policy Office (data.gov.hk)", "數字政策辦公室（data.gov.hk）");
  }
  if (id.includes("smart_lamppost")) {
    return pick("dpo", "Digital Policy Office (data.gov.hk)", "數字政策辦公室（data.gov.hk）");
  }
  if (id.includes("hiking")) {
    return pick("afcd", "Agriculture, Fisheries and Conservation Department", "漁農自然護理署");
  }
  if (id.includes("carpark") || id.includes("parking") || id.includes("speed_panel") || id.includes("journey_time") || id.includes("ai_cctv")) {
    return pick("td", "Transport Department", "運輸署");
  }
  if (id.includes("beach") || id.includes("ev_charger")) {
    return pick("epd", "Environmental Protection Department", "環境保護署");
  }
  if (id.includes("berth")) {
    return pick("mardep", "Marine Department", "海事處");
  }
  return pick("other", "Hong Kong Open Data / Community", "香港開放數據／社群來源");
}

function renderHead({ title, description, canonical, extraHead = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${esc(canonical)}" />
<link rel="icon" href="${FAVICON_SVG}" />
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="#05070d" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="HK City Monitor" />
<meta property="og:url" content="${esc(canonical)}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:image" content="${OG_IMAGE}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:locale" content="en_HK" />
<meta property="og:locale:alternate" content="zh_HK" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${OG_IMAGE}" />
<link rel="stylesheet" href="/landing.css" />
${extraHead}</head>
<body>`;
}

function renderHeader(activePath = "/") {
  const curr = (p) => (activePath === p ? ' aria-current="page"' : "");
  return `<header class="topbar">
  <a class="brand-link" href="/">
    <img class="brand-icon" src="/icon-192.png" alt="" width="24" height="24" />
    <span class="brand-name">HK CITY MONITOR</span>
    <span class="brand-sub">香港城市監察</span>
  </a>
  <nav class="topnav" aria-label="Primary">
    <a class="nav-link" href="/sources/"${curr("/sources/")}>${bi("Sources", "數據來源")}</a>
    <a class="nav-link" href="/about/"${curr("/about/")}>${bi("About", "關於")}</a>
    <div class="lang-switch" role="group" aria-label="Language">
      <button type="button" data-set-lang="en" aria-pressed="true">EN</button>
      <button type="button" data-set-lang="tc" aria-pressed="false">繁中</button>
    </div>
    <a class="nav-cta" href="/dashboard">${bi("Live Map", "即時地圖")}</a>
  </nav>
</header>`;
}

function renderFooter() {
  return `<footer class="site-foot">
  <div class="wrap">
    <div class="foot-grid">
      <div>
        <h3>${bi("HK City Monitor", "香港城市監察")}</h3>
        <p>${biBlock(
          "An independent open-source situational-awareness dashboard for Hong Kong, licensed under AGPL-3.0-only.",
          "獨立開源香港實時情況儀表板，原始碼採用 AGPL-3.0-only 授權條款。"
        )}</p>
        <p>${biBlock(
          "Not affiliated with, endorsed by, or part of the Government of the Hong Kong Special Administrative Region.",
          "本項目並非官方系統，與香港特別行政區政府並無任何從屬、合作或認可關係。"
        )}</p>
      </div>
      <div>
        <h3>${bi("Explore", "瀏覽")}</h3>
        <ul class="foot-links">
          <li><a href="/dashboard">${bi("Open the live map (/dashboard)", "開啟即時地圖（/dashboard）")}</a></li>
          <li><a href="/sources/">${bi("Source catalogue (/sources/)", "公開數據來源目錄（/sources/）")}</a></li>
          <li><a href="/about/">${bi("About &amp; principles (/about/)", "關於與工程原則（/about/）")}</a></li>
          <li><a href="/guide.html">${bi("User guide", "使用指南")}</a></li>
        </ul>
      </div>
      <div>
        <h3>${bi("Licensing &amp; Attribution", "授權與鳴謝")}</h3>
        <ul class="foot-links">
          <li><a href="${LICENSE_URL}" rel="noopener">AGPL-3.0-only (LICENSE)</a></li>
          <li><a href="${ATTRIBUTION_URL}" rel="noopener">${bi("Publisher attribution (ATTRIBUTION.md)", "發佈機構鳴謝清單（ATTRIBUTION.md）")}</a></li>
          <li><a href="${REPO_URL}" rel="noopener">GitHub · Cyruschu430/hk-city-monitor</a></li>
          <li><a href="/llms.txt">llms.txt</a> · <a href="/index.md">index.md</a> · <a href="/sitemap.xml">sitemap.xml</a></li>
        </ul>
      </div>
    </div>
    <div class="foot-meta">
      <span>AGPL-3.0-only</span>
      <span>Powered by Esri (World Basemap &amp; Imagery)</span>
      <span>${bi("Map &amp; 3D data from Lands Department (LandsD)", "地圖及三維數據由地政總署提供")}</span>
      <span>${bi("Not affiliated with the HKSAR Government", "非香港特別行政區政府系統")}</span>
    </div>
  </div>
</footer>
<script src="/landing.js" defer></script>
</body>
</html>
`;
}

function deriveCadenceRange(sources) {
  const cadences = new Set(sources.map((s) => String(s.cadence || "").toLowerCase()));
  const hasMin = [...cadences].some((c) => c.includes("1 minute") || c.includes("real-time") || c.includes("continuous"));
  const hasDaily = [...cadences].some((c) => c.includes("daily"));
  return {
    en: hasMin && hasDaily ? "1 min – daily" : "Live – scheduled",
    tc: hasMin && hasDaily ? "1 分鐘至每日" : "即時至定時更新",
  };
}

function buildLandingPage({ sources, verticals, panels, layers, cadenceRange }) {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "HK City Monitor",
    alternateName: "香港城市監察",
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Web",
    url: `${SITE_ORIGIN}/`,
    installUrl: `${SITE_ORIGIN}/dashboard`,
    description:
      "Hong Kong situational-awareness dashboard consolidating live weather, traffic, border crossings, health, aviation, marine and civic open data on one map, with every figure traceable to its official publisher.",
    license: "https://www.gnu.org/licenses/agpl-3.0.html",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "HKD" },
    author: { "@type": "Person", name: "Cyrus Chu" },
    codeRepository: REPO_URL,
    screenshot: `${SITE_ORIGIN}/brand/dashboard-preview.jpg`,
    image: OG_IMAGE,
  };

  const extraHead = `<script>${REDIRECT_INLINE_JS}</script>
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
`;

  const modeCards = verticals
    .map((v) => {
      const qEn = v.question.en;
      const qTc = FORMAL_TC_QUESTIONS[v.id] || v.question.tc;
      return `      <article class="mode-card">
        <div>
          <h3 class="mode-title">${bi(v.name.en, v.name.tc)}</h3>
          <p class="mode-q">${biBlock(qEn, qTc)}</p>
        </div>
        <div class="mode-links">
          <a href="/modes/${esc(v.id)}/">${bi("Mode details", "查看模式詳情")}</a>
          <a class="open-map" href="/dashboard#${esc(v.id)}">${bi("Open in map →", "於地圖開啟 →")}</a>
        </div>
      </article>`;
    })
    .join("\n");

  const html = `${renderHead({
    title: "HK City Monitor · 香港城市監察 — Hong Kong Situational-Awareness Dashboard",
    description: `Hong Kong situational-awareness dashboard consolidating ${sources.length} public data sources across ${verticals.length} scenario modes and ${panels.length} panels on one live map. Open source (AGPL-3.0-only); every figure traceable to its publisher.`,
    canonical: `${SITE_ORIGIN}/`,
    extraHead,
  })}
${renderHeader("/")}
<main>
  <!-- 1. H1 + one-sentence definition -->
  <div class="wrap hero">
    <p class="eyebrow">HK CITY MONITOR · 香港城市監察</p>
    <h1>${biBlock(
      "Hong Kong situational-awareness dashboard on one live map",
      "香港實時情況儀表板——匯聚全港開放數據於單一地圖"
    )}</h1>
    <p class="lede">${biBlock(
      "HK City Monitor is an open-source Hong Kong situational-awareness dashboard bringing live weather, traffic, border crossings, health, aviation, marine and civic data onto one map, with every figure traceable to its official publisher.",
      "HK City Monitor（香港城市監察）是一個開源香港實時情況儀表板，於單一地圖整合實時天氣、交通、出入境口岸、醫療、航空、海事及民生開放數據，每個數字均可溯源至原始發佈機構。"
    )}</p>
    <div class="actions">
      <a class="btn btn-primary" href="/dashboard">${bi("Open the live map", "開啟即時地圖")}</a>
      <a class="btn btn-ghost" href="/sources/">${bi("Browse source catalogue", "瀏覽數據來源目錄")}</a>
    </div>
  </div>

  <!-- 2. Registry-counted numbers -->
  <div class="wrap">
    <div class="stats" role="list" aria-label="Registry totals">
      <div class="stat" role="listitem"><span class="n mono">${sources.length}</span><span class="l">data sources</span><span class="l t-tc">公開資料源</span></div>
      <div class="stat" role="listitem"><span class="n mono">${verticals.length}</span><span class="l">modes</span><span class="l t-tc">情境模式</span></div>
      <div class="stat" role="listitem"><span class="n mono">${panels.length}</span><span class="l">panels</span><span class="l t-tc">資訊面板</span></div>
      <div class="stat" role="listitem"><span class="n mono">${layers.length}</span><span class="l">map layers</span><span class="l t-tc">地圖圖層</span></div>
      <div class="stat" role="listitem"><span class="n n-sm mono">${bi(cadenceRange.en, cadenceRange.tc)}</span><span class="l">${bi("refresh cadence", "更新頻率")}</span></div>
    </div>
  </div>

  <!-- 3. Ten scenario-mode cards -->
  <div class="wrap">
    <section aria-labelledby="modes-heading">
      <p class="sec-label">${bi("Scenario Modes", "情境模式")}</p>
      <h2 id="modes-heading">${biBlock(
        `${verticals.length} modes, each answering one concrete question`,
        `${verticals.length} 個情境模式，各自解答一項具體問題`
      )}</h2>
      <p>${biBlock(
        `The same map and the same ${sources.length} sources, organised into focused views so the dashboard answers a specific question instead of showing everything at once.`,
        `以同一地圖與同一套 ${sources.length} 個公開資料源，按實際需要重新編排面板與圖層，直接回應特定情境問題。`
      )}</p>
      <div class="mode-grid">
${modeCards}
      </div>
    </section>

    <!-- 4. One real screenshot of the live v2 dashboard -->
    <section aria-labelledby="preview-heading">
      <p class="sec-label">${bi("Live Dashboard Preview", "實時儀表板畫面")}</p>
      <h2 id="preview-heading">${biBlock(
        "Real observations on one map — no mockups, no synthetic readings",
        "單一地圖呈現真實觀測數據——絕無模擬畫面或虛構讀數"
      )}</h2>
      <figure class="preview-fig">
        <img
          src="/brand/dashboard-preview.jpg"
          width="1920"
          height="1080"
          alt="Screenshot of the live HK City Monitor v2 dashboard showing Victoria Harbour 3D vector buildings, live Transport Department road speeds, aircraft and vessel counts, city brief and public camera panels with publisher timestamps."
        />
        <figcaption>${biBlock(
          "Captured directly from the live HK City Monitor v2 build: 3D vector skyline over Victoria Harbour, live Transport Department road speeds, ADS-B aircraft and AIS vessel readouts, and publisher-timestamped open-data panels. Basemap: Powered by Esri; Map & 3D data from Lands Department (LandsD).",
          "直接擷取自 HK City Monitor v2 實時建置版本：維多利亞港三維向量建築底圖、運輸署實時道路車速、ADS-B 航機與 AIS 船隻讀數，以及附有發佈時間戳的開放數據面板。底圖：Powered by Esri；地圖及三維數據由地政總署提供。"
        )}</figcaption>
      </figure>
    </section>

    <!-- 5. How honesty works -->
    <section aria-labelledby="honesty-heading">
      <p class="sec-label">${bi("How Honesty Works", "數據誠信原則")}</p>
      <h2 id="honesty-heading">${biBlock(
        "Traceable observations, explicit staleness, zero runtime AI",
        "每項數據均可溯源、如實標示逾期、執行路徑不設人工智能"
      )}</h2>
      <div class="rules-grid">
        <div class="rule-card">
          <h3>${bi("Publisher &amp; timestamp on every figure", "每項數字均標示來源與時間")}</h3>
          <p>${biBlock(
            "Every panel displays its publisher name, source link and the publisher's own observation timestamp in Hong Kong Time.",
            "每個面板均列明資料發佈機構、原始來源連結及發佈者提供的香港時間觀測時間戳。"
          )}</p>
        </div>
        <div class="rule-card">
          <h3>${bi("Stale and failing sources stay visible", "逾期或失效來源如實顯示")}</h3>
          <p>${biBlock(
            "When a feed stops answering or falls past its freshness window, the panel marks it as stale or failing instead of hiding it or faking live data.",
            "當數據源停止回應或超出更新容忍時限，面板會清楚標示為逾期或未能更新，絕不隱藏或偽裝為即時。"
          )}</p>
        </div>
        <div class="rule-card">
          <h3>${bi("No LLM in the runtime path", "即時執行路徑不設大型語言模型")}</h3>
          <p>${biBlock(
            "The browser makes zero AI calls. Alert thresholds and mode triggers run on deterministic rules; the twice-daily city brief is pre-generated offline as a static JSON file.",
            "瀏覽器端不會呼叫任何語言模型。警示門檻及模式觸發均採用決定性規則引擎；每日兩次的城市簡報則以離線排程預先生成靜態 JSON 檔案。"
          )}</p>
        </div>
        <div class="rule-card">
          <h3>${bi("Independent &amp; non-governmental", "獨立開源、非政府系統")}</h3>
          <p>${biBlock(
            "HK City Monitor is an independent open-source project under AGPL-3.0-only, with no user accounts, no cookies and no affiliation with the HKSAR Government.",
            "HK City Monitor 為採用 AGPL-3.0-only 授權的獨立開源項目，無須帳戶、不設追蹤 Cookie，與香港特別行政區政府並無任何關係。"
          )}</p>
        </div>
      </div>
    </section>

    <!-- 6. CTA -->
    <section aria-labelledby="cta-heading">
      <div class="cta-band">
        <p class="sec-label">${bi("Get Started", "立即使用")}</p>
        <h2 id="cta-heading">${biBlock(
          "Open the live Hong Kong map",
          "立即開啟香港實時地圖"
        )}</h2>
        <p>${biBlock(
          `Free to use, no sign-up, no tracking. Inspect all ${sources.length} public sources or self-host from GitHub.`,
          `免費使用、無須註冊、不設追蹤。歡迎查閱全部 ${sources.length} 個公開資料源，或於 GitHub 自行架設。`
        )}</p>
        <div class="actions">
          <a class="btn btn-primary" href="/dashboard">${bi("Open the live map", "開啟即時地圖")}</a>
          <a class="btn btn-ghost" href="/sources/">${bi("Source catalogue", "數據來源目錄")}</a>
          <a class="btn btn-ghost" href="${REPO_URL}" rel="noopener">${bi("GitHub repository", "GitHub 原始碼")}</a>
        </div>
        <p class="cta-note">${bi("Free · No sign-up · Works in any modern browser", "免費使用 · 無須註冊 · 適用於現代瀏覽器")}</p>
      </div>
    </section>
  </div>
</main>
${renderFooter()}`;

  return html;
}

function buildModePage(v, { verticals, panelMap, layerMap, sourceMap }) {
  const qEn = v.question.en;
  const qTc = FORMAL_TC_QUESTIONS[v.id] || v.question.tc;

  const panelList = (v.order || v.panels || [])
    .map((pid) => panelMap.get(pid))
    .filter(Boolean);

  const layerList = (v.layers || [])
    .map((lid) => layerMap.get(lid))
    .filter(Boolean);

  // Collect all unique sources feeding this mode (from panels, layers, and triggers)
  const sourceIds = new Set();
  for (const p of panelList) {
    if (p.source) sourceIds.add(p.source);
    if (p.params?.fallback_source) sourceIds.add(p.params.fallback_source);
    if (p.params?.list_source) sourceIds.add(p.params.list_source);
    if (p.params?.expand) sourceIds.add(p.params.expand);
  }
  for (const l of layerList) {
    if (l.source) sourceIds.add(l.source);
  }
  if (v.trigger) {
    for (const key of ["any", "all"]) {
      for (const cond of v.trigger[key] || []) {
        if (cond.source) sourceIds.add(cond.source);
      }
    }
  }

  const feedingSources = [...sourceIds]
    .map((sid) => sourceMap.get(sid))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));

  const panelsHtml = panelList
    .map((p) => {
      const cadenceEn = p.cadence_note?.en || "";
      const cadenceTc = formalTcText(p.cadence_note?.tc || "");
      return `        <li>
          <span class="item-main">${bi(p.title.en, p.title.tc)}</span>
          <span class="item-meta">${bi(cadenceEn, cadenceTc)} · <a href="/sources/#${esc(p.source)}">${esc(p.source)}</a></span>
        </li>`;
    })
    .join("\n");

  const layersHtml = layerList
    .map((l) => {
      const geom = GEOM_LABELS[l.geom] || { en: l.geom, tc: l.geom };
      return `        <li>
          <span class="item-main">${bi(l.title.en, l.title.tc)}</span>
          <span class="item-meta">${bi(geom.en, geom.tc)} · <a href="/sources/#${esc(l.source)}">${esc(l.source)}</a></span>
        </li>`;
    })
    .join("\n");

  const sourcesHtml = feedingSources
    .map((s) => {
      const pub = inferPublisher(s);
      return `        <li>
          <div>
            <a class="src-id" href="/sources/#${esc(s.id)}">${esc(s.id)}</a>
            <div class="item-main">${bi(s.name_en || s.name, s.name)}</div>
          </div>
          <span class="item-meta">${bi(pub.en, pub.tc)} · ${esc(s.cadence || "—")}</span>
        </li>`;
    })
    .join("\n");

  const otherModesHtml = verticals
    .map((other) => {
      const curr = other.id === v.id ? ' aria-current="page"' : "";
      return `        <a class="pill-link" href="/modes/${esc(other.id)}/"${curr}>${bi(other.name.en, other.name.tc)}</a>`;
    })
    .join("\n");

  const canonical = `${SITE_ORIGIN}/modes/${v.id}/`;
  const title = `${v.name.en} (${v.name.tc}) — HK City Monitor`;
  const description = `${qEn} Live Hong Kong ${v.name.en.toLowerCase()} view combining official open-data panels and map layers on HK City Monitor.`;

  return `${renderHead({ title, description, canonical })}
${renderHeader(`/modes/${v.id}/`)}
<main>
  <div class="wrap hero">
    <p class="crumb"><a href="/">${bi("Home", "首頁")}</a> / <span>${bi("Modes", "情境模式")}</span> / <span>${bi(v.name.en, v.name.tc)}</span></p>
    <p class="eyebrow">${bi(v.name.en, v.name.tc)}</p>
    <h1>${biBlock(qEn, qTc)}</h1>
    <p class="lede">${biBlock(
      `${v.name.en} arranges the Hong Kong live map around the specific panels, map layers and official feeds needed to answer this question.`,
      `「${v.name.tc}」圍繞上述問題，於香港實時地圖預先編排所需的資訊面板、地圖圖層與官方開放數據來源。`
    )}</p>
    <div class="actions">
      <a class="btn btn-primary" href="/dashboard#${esc(v.id)}">${bi("Open this mode live", "即時開啟此模式")}</a>
      <a class="btn btn-ghost" href="/sources/">${bi("Full source catalogue", "完整數據來源目錄")}</a>
    </div>
  </div>

  <div class="wrap">
    <section aria-labelledby="panels-heading">
      <p class="sec-label">${bi("Included Panels", "包含面板")}</p>
      <h2 id="panels-heading">${bi(`Panels shown in ${v.name.en} (${panelList.length})`, `${v.name.tc}顯示的面板（共 ${panelList.length} 項）`)}</h2>
      <ul class="item-list">
${panelsHtml}
      </ul>
    </section>

    <section aria-labelledby="layers-heading">
      <p class="sec-label">${bi("Map Layers", "地圖圖層")}</p>
      <h2 id="layers-heading">${bi(`Map layers shown in ${v.name.en} (${layerList.length})`, `${v.name.tc}顯示的地圖圖層（共 ${layerList.length} 項）`)}</h2>
      <ul class="item-list">
${layersHtml}
      </ul>
    </section>

    <section aria-labelledby="sources-heading">
      <p class="sec-label">${bi("Data Sources", "數據來源")}</p>
      <h2 id="sources-heading">${bi(`Data sources feeding ${v.name.en} (${feedingSources.length})`, `驅動${v.name.tc}的數據來源（共 ${feedingSources.length} 項）`)}</h2>
      <p>${biBlock(
        "Every reading in this mode traces back to one of the public sources below. Select any source id to inspect its full licence, cadence and endpoint in the source catalogue.",
        "此模式內的每項讀數均可溯源至下列公開資料源。點擊任何資料源編號，即可於數據來源目錄查閱其授權條款、更新頻率及端點。"
      )}</p>
      <ul class="item-list">
${sourcesHtml}
      </ul>
    </section>

    <section aria-labelledby="other-modes-heading">
      <p class="sec-label">${bi("All Scenario Modes", "全部情境模式")}</p>
      <h2 id="other-modes-heading">${bi("Explore other modes", "瀏覽其他情境模式")}</h2>
      <nav class="pill-nav" aria-label="Scenario modes">
${otherModesHtml}
      </nav>
    </section>
  </div>
</main>
${renderFooter()}`;
}

function formatProbeBadge(probe) {
  if (!probe) return `<span class="badge badge-dim">—</span>`;
  const st = String(probe.status || "");
  if (st === "ok") {
    const code = probe.http_status ? ` · HTTP ${probe.http_status}` : "";
    return `<span class="badge badge-ok">ok${esc(code)}</span>`;
  }
  if (st === "fail") {
    const code = probe.http_status ? ` · HTTP ${probe.http_status}` : "";
    return `<span class="badge badge-bad">fail${esc(code)}</span>`;
  }
  if (st === "needs-params") {
    return `<span class="badge badge-warn">needs-params</span>`;
  }
  return `<span class="badge badge-dim">${esc(st || "—")}</span>`;
}

function buildSourcesPage({ sources, probeMap, probedAt }) {
  const byPub = new Map();
  for (const s of sources) {
    const pub = inferPublisher(s);
    if (!byPub.has(pub.key)) byPub.set(pub.key, { pub, items: [] });
    byPub.get(pub.key).items.push(s);
  }

  const groups = [...byPub.values()].sort(
    (a, b) => b.items.length - a.items.length || a.pub.en.localeCompare(b.pub.en)
  );

  let okCount = 0;
  let probedCount = 0;
  for (const s of sources) {
    const p = probeMap.get(s.id);
    if (p) {
      probedCount++;
      if (p.status === "ok") okCount++;
    }
  }

  const pubOptions = groups
    .map(
      ({ pub, items }) =>
        `        <option value="${esc(pub.key)}">${esc(pub.en)} / ${esc(pub.tc)} (${items.length})</option>`
    )
    .join("\n");

  const groupsHtml = groups
    .map(({ pub, items }) => {
      const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
      const rows = sorted
        .map((s) => {
          const probe = probeMap.get(s.id);
          const lic = s.license || "Unverified — see ATTRIBUTION.md";
          const endpoint = s.url || "—";
          return `          <tr id="${esc(s.id)}">
            <td><a class="src-id" href="#${esc(s.id)}">${esc(s.id)}</a></td>
            <td><strong>${bi(s.name_en || s.name, s.name)}</strong></td>
            <td>${bi(pub.en, pub.tc)}</td>
            <td class="mono">${esc(s.cadence || "—")}</td>
            <td>${esc(lic)}</td>
            <td><code class="src-url">${esc(endpoint)}</code></td>
            <td>${formatProbeBadge(probe)}</td>
          </tr>`;
        })
        .join("\n");

      return `    <section class="pub-group" data-publisher="${esc(pub.key)}">
      <div class="pub-head">
        <h2>${bi(pub.en, pub.tc)}</h2>
        <span class="pub-count">${items.length}</span>
      </div>
      <div class="table-wrap">
        <table class="src-table">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">${bi("Name", "名稱")}</th>
              <th scope="col">${bi("Publisher", "發佈機構")}</th>
              <th scope="col">${bi("Cadence", "更新頻率")}</th>
              <th scope="col">${bi("Licence", "授權條款")}</th>
              <th scope="col">${bi("Endpoint", "端點")}</th>
              <th scope="col">${bi("Probe", "探測狀態")}</th>
            </tr>
          </thead>
          <tbody>
${rows}
          </tbody>
        </table>
      </div>
    </section>`;
    })
    .join("\n");

  const probedNoteEn = probedAt
    ? `Latest probe run: ${probedAt} (${okCount} of ${probedCount} probed returned HTTP 200).`
    : "Probe status reflects the latest recorded probe run.";
  const probedNoteTc = probedAt
    ? `最近一次實測探測時間：${probedAt}（已探測 ${probedCount} 項中，${okCount} 項正常回應 HTTP 200）。`
    : "探測狀態反映最近一次實測探測記錄。";

  return `${renderHead({
    title: "Data Source Catalogue · 公開數據來源目錄 — HK City Monitor",
    description: `Complete registry of ${sources.length} public data sources used by HK City Monitor, grouped by publisher with update cadence, licence, endpoint and live probe status.`,
    canonical: `${SITE_ORIGIN}/sources/`,
  })}
${renderHeader("/sources/")}
<main>
  <div class="wrap hero">
    <p class="crumb"><a href="/">${bi("Home", "首頁")}</a> / <span>${bi("Sources", "數據來源")}</span></p>
    <p class="eyebrow">${bi("Source Registry", "數據來源登記冊")}</p>
    <h1>${biBlock("Public Data Source Catalogue", "公開數據來源目錄")}</h1>
    <p class="lede">${biBlock(
      `Generated directly from sources.json. Every one of the ${sources.length} data sources carries its publisher, update cadence, licence and endpoint URL.`,
      `由 sources.json 自動生成。全部 ${sources.length} 個公開資料源均列出發佈機構、更新頻率、授權條款及端點網址。`
    )}</p>
    <div class="stats" role="list">
      <div class="stat" role="listitem"><span class="n mono">${sources.length}</span><span class="l">data sources</span><span class="l t-tc">公開資料源</span></div>
      <div class="stat" role="listitem"><span class="n mono">${groups.length}</span><span class="l">${bi("publishers", "發佈機構")}</span></div>
      <div class="stat" role="listitem"><span class="n mono">${okCount}</span><span class="l">${bi("probed ok", "實測正常")}</span></div>
    </div>
    <p class="cta-note">${biBlock(probedNoteEn, probedNoteTc)}</p>
  </div>

  <div class="wrap">
    <div class="filter-bar" role="search">
      <input id="srcSearch" type="search" placeholder="Filter by id, name, licence or URL / 搜尋編號、名稱或網址…" aria-label="Filter sources" />
      <select id="pubFilter" aria-label="Filter by publisher">
        <option value="">All publishers / 全部發佈機構 (${groups.length})</option>
${pubOptions}
      </select>
      <span class="filter-count"><span id="srcVisibleCount">${sources.length}</span> / ${sources.length}</span>
    </div>

${groupsHtml}
  </div>
</main>
${renderFooter()}`;
}

function buildAboutPage({ sources, verticals, panels, layers }) {
  return `${renderHead({
    title: "About · 關於 — HK City Monitor",
    description:
      "About HK City Monitor: open-source Hong Kong situational-awareness dashboard, engineering honesty rules, licensing (AGPL-3.0-only) and publisher attribution.",
    canonical: `${SITE_ORIGIN}/about/`,
  })}
${renderHeader("/about/")}
<main>
  <div class="wrap hero">
    <p class="crumb"><a href="/">${bi("Home", "首頁")}</a> / <span>${bi("About", "關於")}</span></p>
    <p class="eyebrow">${bi("About the Project", "項目簡介")}</p>
    <h1>${biBlock("About HK City Monitor", "關於 HK City Monitor 香港城市監察")}</h1>
    <p class="lede">${biBlock(
      "HK City Monitor is an open-source, browser-based situational-awareness dashboard built by Cyrus Chu to consolidate Hong Kong's public open data onto one verifiable map.",
      "HK City Monitor（香港城市監察）是由 Cyrus Chu 建立的開源瀏覽器實時情況儀表板，旨在將香港的公開開放數據匯聚於單一可查證的地圖上。"
    )}</p>
  </div>

  <div class="wrap">
    <section>
      <h2>${bi("Scope and registries", "項目範圍與登記冊")}</h2>
      <p>${biBlock(
        `The current build tracks ${sources.length} data sources, ${panels.length} panels, ${layers.length} map layers and ${verticals.length} modes. Every panel, layer and scenario mode is declared in machine-checked JSON registries rather than hard-coded in prose.`,
        `現有版本涵蓋 ${sources.length} 個公開資料源、${panels.length} 個資訊面板、${layers.length} 個地圖圖層及 ${verticals.length} 個情境模式。所有面板、圖層及情境模式均由程式驗證的 JSON 登記冊驅動。`
      )}</p>
      <p>${biBlock(
        "The application ships as static files with no database, no user account, no analytics cookies and no personal-data collection. Sources without permissive CORS headers pass through a single whitelist-limited edge proxy.",
        "應用程式以純靜態檔案發佈，不設資料庫、無須用戶帳戶、不使用追蹤 Cookie，亦不收集任何個人資料。未提供跨域標頭（CORS）的數據源，則經由設有白名單限制的邊緣代理讀取。"
      )}</p>
    </section>

    <section>
      <h2>${bi("Non-affiliation and legal boundaries", "非官方聲明與法律界線")}</h2>
      <p>${biBlock(
        "HK City Monitor is NOT affiliated with, endorsed by, or part of the Government of the Hong Kong Special Administrative Region. It does not use the official programme name 「AI城市大腦」.",
        "HK City Monitor 並非政府系統，與香港特別行政區政府並無任何從屬、合作或認可關係，亦不會以官方計劃名稱「AI城市大腦」自稱。"
      )}</p>
      <p>${biBlock(
        "Source code is licensed under AGPL-3.0-only. All displayed data remains the property of its respective publishers, including HKSAR Government departments (data.gov.hk, CSDI), the Lands Department (map and 3D data), and Esri (Powered by Esri world basemap and imagery).",
        "本項目原始碼採用 AGPL-3.0-only 授權。所有展示數據之版權均歸原發佈機構所有，包括香港特別行政區政府部門（data.gov.hk、CSDI）、地政總署（地圖及三維數據）以及 Esri（Powered by Esri 底圖及影像）。"
      )}</p>
    </section>

    <section>
      <h2>${bi("Links", "相關連結")}</h2>
      <div class="actions">
        <a class="btn btn-primary" href="/dashboard">${bi("Open the live map", "開啟即時地圖")}</a>
        <a class="btn btn-ghost" href="/sources/">${bi("Source catalogue", "數據來源目錄")}</a>
        <a class="btn btn-ghost" href="${ATTRIBUTION_URL}" rel="noopener">ATTRIBUTION.md</a>
        <a class="btn btn-ghost" href="${REPO_URL}" rel="noopener">GitHub</a>
      </div>
    </section>
  </div>
</main>
${renderFooter()}`;
}

function buildLlmsTxt({ sources, verticals, panels, layers }) {
  const modeLines = verticals
    .map(
      (v) =>
        `- [${v.name.en} (${v.name.tc})](${SITE_ORIGIN}/modes/${v.id}/): ${v.question.en} (Live map: ${SITE_ORIGIN}/dashboard#${v.id})`
    )
    .join("\n");

  return `# HK City Monitor

> Open-source Hong Kong situational-awareness dashboard consolidating live weather, traffic, border crossings, health, aviation, marine and civic open data on one map, with every figure traceable to its official publisher.

## Key Facts

- Live dashboard: ${SITE_ORIGIN}/dashboard
- Source catalogue: ${SITE_ORIGIN}/sources/
- About & attribution: ${SITE_ORIGIN}/about/
- Repository: ${REPO_URL}
- Licence: AGPL-3.0-only
- Registry totals: ${sources.length} data sources, ${verticals.length} modes, ${panels.length} panels, ${layers.length} map layers
- Affiliation: Independent open-source project; not affiliated with the HKSAR Government

## How Honesty Works

- Every figure carries its publisher name and publisher timestamp (HKT).
- Sources that stop answering or fall past their freshness window are shown as stale or failing, never hidden or fabricated.
- No LLM in the runtime path. Alert thresholds and mode triggers are deterministic; the twice-daily city brief is pre-generated offline as a static JSON file.
- No user accounts, no tracking cookies, no personal-data collection.

## Scenario Modes

${modeLines}

## Machine-Readable Pages

- [Landing page (Markdown)](${SITE_ORIGIN}/index.md)
- [XML Sitemap](${SITE_ORIGIN}/sitemap.xml)
- [Source catalogue](${SITE_ORIGIN}/sources/)
`;
}

function buildIndexMd({ sources, verticals, panels, layers, cadenceRange }) {
  const rows = verticals
    .map(
      (v) =>
        `| [${v.name.en}](${SITE_ORIGIN}/modes/${v.id}/) (${v.name.tc}) | ${v.question.en} | [Open in map](${SITE_ORIGIN}/dashboard#${v.id}) |`
    )
    .join("\n");

  return `# HK City Monitor (香港城市監察)

Hong Kong situational-awareness dashboard — live weather, traffic, border crossings, health, aviation, marine and civic open data on one map, with every figure traceable to its official publisher.

- **Open the live map:** ${SITE_ORIGIN}/dashboard
- **Source catalogue:** ${SITE_ORIGIN}/sources/
- **About & attribution:** ${SITE_ORIGIN}/about/
- **Repository:** ${REPO_URL}

## Registry Totals

- **${sources.length} data sources**
- **${verticals.length} modes**
- **${panels.length} panels**
- **${layers.length} map layers**
- **Refresh cadence:** ${cadenceRange.en}

## Scenario Modes

| Mode | Question answered | Live view |
| --- | --- | --- |
${rows}

## How Honesty Works

1. Every figure carries its publisher name and publisher timestamp.
2. Sources that stop answering or fall past their freshness window are visibly marked as stale or failing, never hidden.
3. No LLM runs in the browser runtime path; alert thresholds and triggers are deterministic, and the twice-daily city brief is shipped as a static JSON file generated offline.
4. Independent open-source project under **AGPL-3.0-only** — not affiliated with the HKSAR Government.

## Attribution

- Map and 3D data: Lands Department (LandsD)
- World basemap and imagery: Powered by Esri
- Full source licence register: ${ATTRIBUTION_URL}
`;
}

function buildSitemapXml({ verticals }) {
  const urls = [
    `${SITE_ORIGIN}/`,
    `${SITE_ORIGIN}/dashboard`,
    `${SITE_ORIGIN}/sources/`,
    `${SITE_ORIGIN}/about/`,
    ...verticals.map((v) => `${SITE_ORIGIN}/modes/${v.id}/`),
  ];
  const entries = urls.map((u) => `  <url>\n    <loc>${esc(u)}</loc>\n  </url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

function buildRobotsTxt() {
  return `User-agent: *
Allow: /

Sitemap: ${SITE_ORIGIN}/sitemap.xml
`;
}

export function buildAll() {
  const sourcesJson = loadJson("sources.json");
  const verticalsJson = loadJson("data/verticals.json");
  const panelsJson = loadJson("data/panels.json");
  const layersJson = loadJson("data/layers.json");
  const reportPath = join(ROOT, "data/sources_report.json");
  const reportJson = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : { results: [] };

  const sources = sourcesJson.sources || [];
  const verticals = verticalsJson.verticals || [];
  const panels = panelsJson.panels || [];
  const layers = layersJson.layers || [];

  const panelMap = new Map(panels.map((p) => [p.id, p]));
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const probeMap = new Map((reportJson.results || []).map((r) => [r.id, r]));
  const cadenceRange = deriveCadenceRange(sources);

  // 1. Root landing page -> web/index.html
  const landingHtml = buildLandingPage({ sources, verticals, panels, layers, cadenceRange });
  writeFileSync(join(WEB, "index.html"), landingHtml, "utf8");

  // 2. Mode pages -> web/public/modes/<id>/index.html
  const modesRoot = join(PUBLIC, "modes");
  rmSync(modesRoot, { recursive: true, force: true });
  for (const v of verticals) {
    const dir = join(modesRoot, v.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), buildModePage(v, { verticals, panelMap, layerMap, sourceMap }), "utf8");
  }

  // 3. Source catalogue -> web/public/sources/index.html
  const sourcesDir = join(PUBLIC, "sources");
  mkdirSync(sourcesDir, { recursive: true });
  writeFileSync(
    join(sourcesDir, "index.html"),
    buildSourcesPage({ sources, probeMap, probedAt: reportJson.probed_at || "" }),
    "utf8"
  );

  // 4. About page -> web/public/about/index.html
  const aboutDir = join(PUBLIC, "about");
  mkdirSync(aboutDir, { recursive: true });
  writeFileSync(join(aboutDir, "index.html"), buildAboutPage({ sources, verticals, panels, layers }), "utf8");

  // 5. Crawler / LLM files -> web/public/
  writeFileSync(join(PUBLIC, "llms.txt"), buildLlmsTxt({ sources, verticals, panels, layers }), "utf8");
  writeFileSync(join(PUBLIC, "index.md"), buildIndexMd({ sources, verticals, panels, layers, cadenceRange }), "utf8");
  writeFileSync(join(PUBLIC, "sitemap.xml"), buildSitemapXml({ verticals }), "utf8");
  writeFileSync(join(PUBLIC, "robots.txt"), buildRobotsTxt(), "utf8");

  const redirectSha256 = createHash("sha256").update(REDIRECT_INLINE_JS, "utf8").digest("base64");
  console.log(
    `build_landing: generated landing, ${verticals.length} mode pages, /sources/ (${sources.length} sources), /about/, llms.txt, index.md, sitemap.xml, robots.txt`
  );
  console.log(`build_landing: redirect inline script hash = 'sha256-${redirectSha256}'`);
  return { redirectSha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAll();
}

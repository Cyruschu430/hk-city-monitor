# HK City Monitor — public landing page + crawlable web presence

Repo: `Cyruschu430/hk-city-monitor` (public, AGPL-3.0-only). This is a product requirements document for the public web presence.
Read `README.md`, `TECH_SPEC.md` and `docs/SCRIPTS.md` first. Related: `docs/ENHANCEMENTS.md` (the wider P0–P2 roadmap). Match the existing stack: Vite 7 + TypeScript front end in `web/`,
static data in `data/`, scripts in `scripts/`, Cloudflare Pages hosting. **No new npm dependencies** unless the PR explains why.

## Why

Two gaps today:

1. `hkcm.cyruschu.com` serves the SPA straight at the root. The rendered dashboard is invisible to search engines and
   LLMs, and a first-time visitor gets a wall of panels with no explanation of what the product is.
2. The 10 scenario modes (`data/verticals.json`) are real, question-led content — but they exist only as in-app hash
   routes, so nothing is indexable. This is also what a data.gov.hk "Open Data Applications" submission needs:
   one clear description page, the datasets used, and a link.

## What to build (in scope)

### 1. Root landing page — static HTML, no framework

- `https://hkcm.cyruschu.com/` serves a static landing page.
- The app moves to `https://hkcm.cyruschu.com/dashboard`.
- Old deep links keep working: a tiny inline script on the landing page forwards `/#…` to `/dashboard/#…`
  (`location.replace('/dashboard' + location.hash)`).
- Update the PWA manifest `start_url`, service worker scope/cache list and any hard-coded `/` links for the app
  (`web/public/manifest.webmanifest`, `web/public/sw.js`, `web/public/sw-register.js`, `web/src/main.ts` as needed).

Landing sections, in this order:

1. **H1 + one-sentence definition** of what HK City Monitor is (Hong Kong situational-awareness dashboard; live
   weather, traffic, border, health, aviation, marine and civic data on one map; every figure traceable to its source).
2. **Numbers that are counted, not written by hand** — sources count, scenario modes count, panels count,
   refresh cadence — generated from the registries (`sources.json`, `data/verticals.json`, `data/panels.json`)
   and checked by `scripts/check_doc_counts.py`.
3. **Ten scenario-mode cards** — each card carries the question the mode answers (same wording as README),
   a link to `/modes/<id>/`, and an "Open in map" link to `/dashboard` on that mode.
4. **One real screenshot** of the live v2 dashboard (captured by you from the built app — no mockup, no invented
   data) with alt text.
5. **How honesty works** — short block: every figure carries its publisher + publisher timestamp; sources that stop
   answering are shown as stale, not hidden; no LLM in the runtime path; not affiliated with the HKSAR Government.
6. **CTA** — "Open the live map" → `/dashboard` (free, no sign-up). Secondary: source catalogue `/sources/`, GitHub repo.
7. **Footer** — AGPL-3.0-only, attribution link (`ATTRIBUTION.md`), "Powered by Esri" where Esri imagery/elevation
   is shown, not affiliated statement, link to `/about/`.

Bilingual: formal written Chinese (繁體) and English. Follow the app's existing language mechanism if one exists;
if the landing is standalone, a simple EN / 中文 switch with both texts in the HTML is fine.

### 2. One static page per mode — `/modes/<id>/index.html`

Generated from `data/verticals.json` by a script (`scripts/build_landing.py` or `.mjs` — pick what fits the repo),
run automatically in the build so it cannot drift from the registry. Each page contains:

- the mode question as `<h1>` and the mode name;
- what the mode shows (its panels and layers, names taken from `data/panels.json` / `data/layers.json`);
- which data sources feed it (ids + publishers from `sources.json`), each linked to `/sources/#<id>`;
- an "Open this mode live" link to `/dashboard` (URL parameter or hash the app already supports — inspect
  `web/src/ui/v2mount.ts`; do not invent a new parameter if one exists);
- `canonical`, description, OG tags.

If `verticals.json` lists modes that are not part of the public 10, skip them; do not invent modes.

### 3. Source catalogue page — `/sources/`

Generated from `sources.json` (same generator script). One row per source: id/anchor, name, publisher,
update cadence, licence, endpoint (link may be shown as text; do not leak keys — there are none), status where a
real probe result exists. Group or filter by publisher. Counts must match `check_doc_counts.py`.

### 4. Crawler / LLM surface

- `web/public/llms.txt` and `web/public/index.md` — plain-text versions of the landing description, the 10 modes
  and links (same facts as the page; no marketing claims beyond what the repo can back).
- `web/public/sitemap.xml` (root, `/sources/`, 10 mode pages) and `robots.txt` allowing crawl + sitemap line.
- JSON-LD `SoftwareApplication` on the landing; `canonical`; Open Graph + Twitter tags with a real 1200×630
  image built from the screenshot/brand assets.
- Move `docs/index.html` out of the way: either delete it or make it a redirect/stub pointing at the live landing
  (it is currently an undeployed duplicate of the product description and has no OG tags). Record the reason in the
  PR body.

## Out of scope

- No blog, no news posts, no use-case essays, no per-district SEO pages, no pricing page, no auth/sign-up.
- No new data sources, no derived layers, no map/runtime feature changes beyond routing (`/` → `/dashboard`) and
  manifest/service-worker updates.
- No framework, CSS library, analytics script or font download. Inline CSS/fonts already in the repo only.
- Do not change `.github/workflows/*` unless a workflow literally cannot build the new pages without it (say so in
  the PR body if it does).

## Hard rules

- Public repo: product only. No internal names, hosts, process notes or secrets in code, comments, commits or PR text.
- **No invented numbers or invented data.** Every count is computed from a registry and passes `check_doc_counts.py`.
  No placeholder lorem ipsum, no fake readings in any screenshot, no hard-coded "210 sources" style literals.
- All user-facing copy: formal written Chinese (繁體) for the Chinese version, plain professional English for the
  English version. No colloquial Cantonese in product text.
- Do not hand-edit generated files (`ATTRIBUTION.md`, `SOURCES.md`).
- Keep the landing accessible: one `<h1>`, real `<a href>` links (not JS-only navigation), alt text on images,
  readable contrast, works with JS disabled for the core content.
- Keep the app itself unchanged apart from routing/manifest/service-worker so existing deep links, PWA installs
  and the 3D twin behave as before.

## Verification (paste the real output in the PR)

    cd web
    npm run typecheck
    set TZ=UTC&& npm test
    npm run check:static
    npm run build
    cd ..
    python scripts/validate_config.py
    python scripts/check_doc_counts.py
    python scripts/test_build_ai_summary.py

Plus real verification:

1. `curl -s https://<preview>/` (or the built `dist/index.html`) shows the H1, the 10 mode cards and the CTA
   **in the raw HTML** — no JS needed to read them.
2. Headless or real Chrome at 1920×1080 and at 390 px: landing has no horizontal scroll, no console errors,
   screenshot looks consistent with the app's visual language; mode page and `/sources/` render.
3. `/dashboard` loads the app, a mode deep link opens, `/#health` style old link lands on `/dashboard/#…`.
4. `sitemap.xml`, `robots.txt`, `llms.txt`, `index.md` are present in the built `dist/` and served with 200.
5. `grep` that no count literal in the new pages contradicts the registries.

## Acceptance

- Landing at `/`, app at `/dashboard`, all 10 mode pages and `/sources/` generated at build time from the
  registries, crawler files present, OG image real, docs deduplicated, gates green with pasted output, draft PR
  with before/after screenshots at desktop and 390 px and a list of files changed.

# HK City Monitor — product enhancements beyond data integration

Scope: everything that is not a new data source and not a derived/computed layer (derived layers are specified
separately). Written as product requirements; each item is independent and can ship as its own PR.

Existing and not to be rebuilt: deep links, ⌘K command search, 10 scenario modes, 42 panels, PWA, twice-daily
city brief, `/pulse.json` + MCP worker, lazy Cesium 3D twin, honesty/staleness states, runnable gates
(`docs/SCRIPTS.md`).

## P0 — product, not demo

1. **Rule-based watchlist + notifications.** User picks conditions (signal 8, water suspension in my district,
   A&E wait over N minutes, a bus route arriving, rain nowcast over a threshold). Evaluation is a deterministic
   rule engine — no LLM in the path. Delivery via browser notification and a scheduled Worker/mail path.
   Accept: rules evaluable from existing payloads; a rule fires once per state change; no LLM call.
2. **Provenance drawer ("where does this number come from").** Every panel one click from: publisher, original
   endpoint, dataset page, payload timestamp, last probe time; a dead source shows last-known plus stale age.
   Accept: every panel links to its `sources.json` entry; no unsourced figure.
3. **Public API + MCP documentation.** Versioned `/api/v1/*` (OpenAPI), MCP tool list, rate limits, examples —
   on top of the existing `/pulse.json` and worker MCP. Accept: documented endpoints answer from the live Worker.
4. **Embed mode.** `?embed=<mode>` or iframe with the map and panels only, no chrome. Accept: embed loads a
   mode with zero console errors at 800×600.
5. **data.gov.hk Open Data Applications pack + SEO/GEO landing.** Auto-generated "datasets used" list from
   `sources.json`, description, icon, screenshots, links; plus sitemap, schema.org, OG image, one static page
   per mode. **The landing half of this item is specified in `docs/PUBLIC_WEB_PRESENCE.md`.**

## P1 — quality, scale, sustainability

6. **Timeline playback / event replay.** Daily snapshots persisted (R2/Pages), replayed through the 4D timeline
   (e.g. a typhoon or black-rain day); plus compare-today-vs-last-week. Needs a storage + retention decision.
7. **Performance budget in CI.** Bundle-size budget, boot-time ceiling, failing gate; Cesium lazy-load failure
   must show a fallback panel instead of a blank screen.
8. **Real-browser E2E in CI.** Playwright: boot → switch mode → open 3D → panel has data. Also fix the two
   existing gate reds (`check-layout` assertion, `check_snapshot_age` false green).
9. **Accessibility pass (WCAG AA).** Focus order, `aria-live` for alerts, reduced motion, screen-reader labels;
   keep the existing contrast gate.
10. **Mobile / tablet layout.** Bottom-sheet panels, touch targets, portrait map; verify with `measure-mobile`.
11. **Complete i18n.** All panels in zh-Hant and EN, localized date/number formats, missing-string check.
12. **Security hardening.** Tighten `unsafe-eval` in CSP (needed by Cesium — needs an alternative), `npm audit`,
    CSP report-only collection, header hardening.
13. **Lightweight observability.** Privacy-friendly Cloudflare Web Analytics (which modes are used), Worker error
    logging, uptime probe.

## P2 — differentiation

14. **My District** personal home: remembered district, favourite layers, custom mode combinations (localStorage).
15. **Compare / split view**: two timestamps or two districts side by side.
16. **3D twin polish**: time-of-day lighting, post-processing, label LOD, terrain tile cache, faster first 3D open.
17. **Guided tour / story mode**: 30-second first-run tour; or a "ten questions" story carousel.
18. **Community**: CONTRIBUTING, source-request issue template, good-first-issues.
19. **Offline snapshot** (README roadmap v1.0): PWA offline last-known plus a downloadable snapshot pack.
20. **City brief archive**: a page listing past briefs with their sources and timestamps.

## From user feedback (2026-12-30)

- **Breaking / incident news.** The ticker already carries official incident headlines (verified live: the RTHK local feed
  showed the Kowloon Tong station suspicious-item item, but it sat sixth in the strip with no emphasis and no map
  link). Elevate the newest headline from the publisher's own incident sections (RTHK local, police press releases —
  HTML only, needs a parser) to a breaking slot; classify by the publisher's section, never by an invented keyword
  classifier; link the headline to the map when the text names a district or place.
  **Impact, not just the headline:** an incident entry should also show what it touches — nearby road closures and
  special traffic news, transport changes (MTR exits, bus diversions, ferry), the affected area on the map, and a
  plain "affected area / take care" note. Each impact line keeps its own publisher timestamp; where the link is an
  inference (incident → nearby roads), label it as estimated, never present it as the publisher's statement.
- **Mobile app (after the current backlog is done).** A phone-first surface — PWA first (installable, push for
  watchlist/breaking alerts, offline last-known), native shell only if the PWA cannot do the job. Needs the mobile
  layout item above and a notification permission design.
- **Social media monitoring (Threads, X, ...).** Research spike first: X's free API tier cannot search, so budget or
  drop it; Threads/Instagram APIs are largely own-account only; public web scraping breaks their terms and the
  project's honest-source rule. Ship only sources with a legitimate, documented read path.
- **Cloudflare Workers AI as a runtime LLM/agent.** Research spike on the free daily allocation (neurons) and whether a
  scheduled agent is worth it — the runtime-path rule (no LLM for numbers, no invented data) still applies; any brief
  text an LLM writes must cite publisher timestamps and be labelled as generated.

## Suggested order

Watchlist notifications → provenance drawer → API/MCP + embed → data.gov.hk submission pack/landing
(`docs/PUBLIC_WEB_PRESENCE.md`). P1 follows, tied to the derived-layer work when that lands.

## Constraints that apply to every item

- No LLM in the runtime path; no invented numbers or fake data; every figure traceable to a publisher timestamp.
- No new npm dependency without a stated reason; public repo carries product content only.
- Every new panel/layer/mode ships through the registries (`data/panels.json`, `data/layers.json`,
  `data/verticals.json`) so `scripts/check_doc_counts.py` stays green.
- New non-trivial logic ships with a test; tests pass under `TZ=UTC`.

# HK City Monitor 2.0 — Launch Kit (HK / TW / EN)

## Tagline
- **TC (HK/TW):** 香港首個零金鑰、開源、可溯源的 4D 城市數碼分身 — *一個地圖，看盡真實的香港。*
- **EN:** *The zero-key, open-source, evidence-first 4D Hong Kong Digital Twin — real-time public data over LandsD's official 3D Hong Kong.*

## Headline Highlights for Threads / LIHKG / PTT / X / Hacker News
1. **Hybrid 2D + Photorealistic 3D Engine (Zero API Key):** Opens in `<1s` on MapLibre GL v5 (2.5D Victoria Harbour, live aircraft, MTR & harbour ferries), with 1-click lazy **CesiumJS 3D Digital Twin** (`3` shortcut) rendering LandsD's **Open3D HK Photorealistic Textured 3D Mesh (`wgs84.f2`)** over Esri terrain, satellite imagery, and dynamic-wave Hong Kong waters.
2. **Authoritative Civic Realism:** Real HKT astronomical sun/sky lighting, live HKO visibility fog, precipitation streaks, per-region cloud-to-ground lightning rings, and **honest 3D camera viewing cones** (rendered ONLY where orientation is verified — PTZ cameras draw 360° rings).
3. **Two-Tier Honest 60fps Kinetics:** Dead-reckoned GPS aircraft with 3D altitude drop-curtains (auto-freezing past `60s` staleness), plus polyline-snapped `[推算]` Victoria Harbour & Outlying Island ferries and MTR trains.
4. **4D Time-Machine Scrubber (`-24h ↔ LIVE ↔ +2h`):** Replay rolling R2 snapshots and scrub forward across official HKO forecasts.
5. **500m Neighbourhood Dossier & Universal `⌘K`:** Search any HK building/address via LandsD ALS, right-click anywhere on the map, or tap **附近簡報 (Near Me)** for nearest 3 live cameras (pinnable up to 4 floating PiPs!), MTR station, public AED access status, carpark, EV charger, and active WSD water cuts.
6. **Evidence-First Correlation + Open Civic API / MCP:** Zero runtime LLM calls. Deterministic spatial alerts cite every raw source & timestamp. Open `pulse.json` schema + stateless `/mcp` endpoint (complementary to a separate CSDI catalogue project).
7. **Built to Survive Typhoon Days (\$0/mo):** Consolidated 1-min `pulse.json` in Cloudflare R2 CDN eliminates the cold-load Worker request ceiling, scaling smoothly to 1M+ visits/day.

## Keyboard Shortcuts
- `⌘K` / `Ctrl-K` — Universal search (modes, panels, cameras, LandsD addresses)
- `3` — Toggle MapLibre 2.5D ↔ CesiumJS Photorealistic 3D Twin
- `[` / `]` — Toggle workspace layouts (`Split` ↔ `Cinema`)
- `Right-click` anywhere on map — Open **500m Neighbourhood Dossier**
- `Esc` — Close drawer / dossier / palette

## Sample MCP Client Config (`mcp/hkcm-mcp.mjs`)
```json
{
  "mcpServers": {
    "hk-city-monitor": {
      "command": "node",
      "args": ["/path/to/hk-city-monitor/mcp/hkcm-mcp.mjs"]
    }
  }
}
```

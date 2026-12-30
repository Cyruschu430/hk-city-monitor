# HK City Monitor 2.0 — Open Civic API & MCP Spec

HK City Monitor 2.0 publishes a zero-key, CORS-open consolidated snapshot (**`pulse.json`**) and a stateless **Model Context Protocol (`/mcp`)** endpoint. Every reading preserves its publisher's own observation timestamp and canonical URL.

Static CSDI catalogue layers are outside the scope of this API; the snapshot below covers the live feeds only.

Embed the map without the dashboard chrome with `/dashboard?embed=1` (header, ticker and side panels hidden; layers still selectable by URL, e.g. `&layers=flood_risk`).

## 1. Endpoints

| Endpoint | Description | Cache / Cost |
| --- | --- | --- |
| `GET /pulse.json` | Consolidated snapshot (`v: 2`) of 12 core HKSAR live feeds | R2 CDN edge-cached (60s) |
| `GET /history/index.json` | Available `-24h` 15-minute snapshot keys for 4D replay | R2 CDN |
| `GET /history/YYYY-MM-DD/HHmm.json` | Historical snapshot from the rolling 24h ring buffer | R2 CDN (immutable) |
| `POST /mcp` | Stateless JSON-RPC 2.0 MCP server (`initialize`, `tools/list`, `tools/call`) | Zero API key required |
| `GET /config/3d` | Public LandsD 3D Tiles endpoints (`3dtiles/f2` + `3dsd`) | Edge-cached |
| `GET /proxy?url=...` | Whitelist-limited HTTPS GET CORS proxy (for uncached drilldowns) | Rate-limited |

## 2. `pulse.json` Schema (`v: 2`)

```json
{
  "v": 2,
  "generatedAt": "2026-12-27T12:00:00.000Z",
  "okCount": 12,
  "totalCount": 12,
  "feeds": {
    "hko_warnsum": {
      "group": "weather",
      "publisher": { "tc": "香港天文台", "en": "Hong Kong Observatory" },
      "url": "https://data.weather.gov.hk/...",
      "observedAt": "2026-12-27T19:50:00+08:00",
      "format": "json",
      "data": {}
    }
  },
  "errors": {},
  "attribution": "Hong Kong public open data (HKO, TD, HA, ImmD, EPD) · Not affiliated with the HKSAR Government."
}
```

## 3. MCP Tools (`/mcp` & Local CLI `mcp/hkcm-mcp.mjs`)

- `hkcm_city_pulse` — Live territory summary + atmosphere + 3D Twin link
- `hkcm_border_wait` — Land boundary control point arrival/departure queues
- `hkcm_ae_waiting` — Hospital Authority A&E wait times across all 18 hospitals
- `hkcm_weather_warnings` — Active HKO warnings, tips, visibility, lightning, rainfall
- `hkcm_traffic_incidents` — TD special traffic news & incident list
- `hkcm_twin_link` — Build a clickable 2D/3D deep link for any HK coordinate or mode

### Local stdio MCP Configuration

```json
{
  "mcpServers": {
    "hk-city-monitor": {
      "command": "node",
      "args": ["C:/work/hk-city-monitor/mcp/hkcm-mcp.mjs"]
    }
  }
}
```

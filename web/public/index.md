# HK City Monitor (香港城市監察)

Hong Kong situational-awareness dashboard — live weather, traffic, border crossings, health, aviation, marine and civic open data on one map, with every figure traceable to its official publisher.

- **Open the live map:** https://hkcm.cyruschu.com/dashboard
- **Source catalogue:** https://hkcm.cyruschu.com/sources/
- **About & attribution:** https://hkcm.cyruschu.com/about/
- **Repository:** https://github.com/Cyruschu430/hk-city-monitor

## Registry Totals

- **217 data sources**
- **10 modes**
- **48 panels**
- **33 map layers**
- **Refresh cadence:** 1 min – daily

## Scenario Modes

| Mode | Question answered | Live view |
| --- | --- | --- |
| [Typhoon Mode](https://hkcm.cyruschu.com/modes/typhoon/) (颱風模式) | Will signal 8 be hoisted, and will my flight leave tomorrow? | [Open in map](https://hkcm.cyruschu.com/dashboard#typhoon) |
| [Border Crossing Mode](https://hkcm.cyruschu.com/modes/border/) (口岸模式) | How long is the queue at the control point right now? | [Open in map](https://hkcm.cyruschu.com/dashboard#border) |
| [Water Suspension Mode](https://hkcm.cyruschu.com/modes/water_supply/) (停水模式) | Is my district under a water suspension, and when does it end? | [Open in map](https://hkcm.cyruschu.com/dashboard#water_supply) |
| [Weather Mode](https://hkcm.cyruschu.com/modes/weather/) (天氣模式) | Will it rain today, and do I need an umbrella? | [Open in map](https://hkcm.cyruschu.com/dashboard#weather) |
| [Traffic Mode](https://hkcm.cyruschu.com/modes/traffic/) (交通模式) | Which road is jammed, and when is the next train? | [Open in map](https://hkcm.cyruschu.com/dashboard#traffic) |
| [Drone Mode](https://hkcm.cyruschu.com/modes/drone/) (無人機模式) | Can I fly now, where is it windy, and where is it banned? | [Open in map](https://hkcm.cyruschu.com/dashboard#drone) |
| [Freight Mode](https://hkcm.cyruschu.com/modes/freight/) (貨運模式) | Is freight and logistics moving right now? | [Open in map](https://hkcm.cyruschu.com/dashboard#freight) |
| [Health Mode](https://hkcm.cyruschu.com/modes/health/) (醫療模式) | How long is the A&E wait, and where is the nearest AED? | [Open in map](https://hkcm.cyruschu.com/dashboard#health) |
| [Civic Mode](https://hkcm.cyruschu.com/modes/civic/) (民生模式) | Any water suspension, parking or bad air in my district? | [Open in map](https://hkcm.cyruschu.com/dashboard#civic) |
| [Live Mode](https://hkcm.cyruschu.com/modes/live/) (直擊模式) | What is happening in Hong Kong right now? | [Open in map](https://hkcm.cyruschu.com/dashboard#live) |

## How Honesty Works

1. Every figure carries its publisher name and publisher timestamp.
2. Sources that stop answering or fall past their freshness window are visibly marked as stale or failing, never hidden.
3. No LLM runs in the browser runtime path; alert thresholds and triggers are deterministic, and the twice-daily city brief is shipped as a static JSON file generated offline.
4. Independent open-source project under **AGPL-3.0-only** — not affiliated with the HKSAR Government.

## Attribution

- Map and 3D data: Lands Department (LandsD)
- World basemap and imagery: Powered by Esri
- Full source licence register: https://github.com/Cyruschu430/hk-city-monitor/blob/master/ATTRIBUTION.md

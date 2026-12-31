# Derived layers — specification

Rule for every derived layer: the output is labelled **推算 / Estimated** and carries the inputs it was
computed from (id, timestamp, method). It may never be presented as an official forecast or reading.
Deterministic only — no LLM in the computation path.

## D1. Flood risk — rain nowcast × DSD blackspots / low-lying areas — **implemented (PR #12)**

Inputs
- HKO `hko_rain_nowcast` — `https://data.weather.gov.hk/weatherAPI/hko_data/F3/Gridded_rainfall_nowcast.csv` (every 12 min, already in registry)
- HKO `hko_rhrread` rainfall per district (already), `hko_warnsum` (already)
- DSD Flooding Blackspots — CSDI `dsd_rcd_1728891975004_392` (4 points; `FLOODING_BLACKSPOT_SCALE`, `CAUSE_OF_FLOODING_EN/TC`) — NEW
- DSD Coastal Low-lying / Windy Residential Areas — CSDI `dsd_rcd_1728893209259_45363` (26 points) — NEW

Method
- At each point take the nowcast cell (and a 500 m buffer mean) for +0…+2 h; normalise 0–1 against a
  declared threshold (document the number used); level = low / medium / high.
- Output `data/derived_flood_risk.geojson`:
  `{ blackspot_id, name_en, name_tc, level, rain_2h_mm, scale, cause, computed_at, inputs:[...], estimated:true, method_url }`
- Refresh with the nowcast cadence (12 min) in the Worker pulse (`buildPulse`), not in the browser.

Acceptance
- Synthetic nowcast with 0 mm → every point `low`; with > threshold → `high`; test both.
- UI shows "推算" badge and the input timestamps; no wording implying an official DSD forecast.

## D2. Rain-on-slope / landslide hint — **implemented**

Shipped: `scripts/build_slope_grid.py` (500 m grid of 10,854 CEDD landslide incidents), `web/src/lib/slopeRisk.ts` + `worker/src/slopeRisk.js`, `/derived/slope_risk.geojson`, layer `slope_risk` (off by default), panel `slope_risk_list`. Zero rain emits zero features.

Inputs
- CEDD Location of Landslide Incidents — CSDI `cedd_rcd_1640249280153_17521` (10,854 records; `FAILDATE`, `SCALE`, `LOCATION`) — NEW
- CEDD Registered Man-made Slopes — `hk-cedd-csu-cedd-man-made-slopes` (monthly) — NEW (optional)
- HKO rainfall (rhrread / AWS 1-hour) — already

Method
- 500 m grid over HK: historical incident count + most recent year + rolling 24 h rainfall.
- Output cells `{ cell_id, incidents_total, last_year, rain_24h_mm, level, estimated:true }`.
- Wording: "歷史紀錄 + 今日雨量", never "預測會塌".

## D3. Road incident chain — **implemented (PR #9)**

Shipped: `web/src/lib/roadEvents.ts` + `worker/src/roadEvents.js`, layer `road_events` (off by default), panel, Worker pulse `derived.road_events`. Roadworks dataset is published *as and when necessary*; when TD publishes no rows the chain correctly returns zero events.

Inputs
- TD Roadworks — `https://resource.data.one.gov.hk/td/roadworks-location/get_all_the_roadworks.geojson` — NEW (probe weekday; today empty)
- TD speed 4,512 segments (`td_detector_avg_speed`, `td_traffic_speed_city`) — already
- TD Special Traffic News (`td_specialtrafficnews`) — already
- TD Journey Time (`td_journey_time_v2`) — already

Method
- Link roadworks within 300 m of a speed segment that dropped below its 7-day median for that hour;
  attach the matching special traffic news item when its text names the road.
- Output events `{ id, kind:"roadworks", road_name, segment_ids, speed_before, speed_now, news_ids, sources:[...], computed_at }`.

Acceptance
- With a synthetic roadworks feature and a synthetic speed drop the event is produced; with no
  roadworks nothing is produced (no false "closure").

## D4. Typhoon scenario panel — assembly, no new feed — **implemented (PR #13)**

Inputs: `hko_warnsum`, `hko_swt`, DSD coastal low-lying (D1), MD Typhoon Shelters (`hk-md-hydro-typhoon-shelters`, static), `sunferry_eta` / `hkkf_eta`, `hkia_flights`, `ha_ae_waiting`.
Output: one "颱風" mode section that lists, by district: warnings, low-lying spots at risk, nearest
shelter, ferry status, flight disruptions. All cards keep their own source timestamps.

## D5. Parking & EV finder — **implemented**

Shipped: `sources.json` entry `devb_ke_carparks`, `web/src/lib/parkingFinder.ts` + test, panel `parking_finder` in `traffic` and `civic` verticals. Unknown vacancy stays `null` / "未知" (never 0); each park keeps its own publisher timestamp.

Inputs: `td_carpark_vacancy`, `ogcio_carpark_vacancy`, DEVB Kowloon East `https://sps-opendata.pilotsmartke.gov.hk/rest/getCarparkInfos` (LIVE, 25 carparks — NEW), `epd_ev_chargers` (static).
Method: nearest-with-vacancy within N metres of the map centre; vacancy = live counts or `unknown`
(never 0). Output ranked list with `distance_m`, `vacancy_known:true|false`, `source`.

## D6. Microclimate hotspots — **implemented**

Shipped: `scripts/build_hko_stations.py`, `web/src/lib/microclimate.ts` + `worker/src/microclimate.js`, `/derived/microclimate.geojson`, layer `microclimate_hotspots` (off by default, with colour legend), panel `microclimate_hotspots` showing 推算 label and station count.

Inputs: HKO 1-minute temperature (~39 stations, `hko_1min_temperature` / `ck_hk_hko_rss_latest_one_minute_mean_air_temp`), HKO Heat Index (`hko_heat_index`), optionally EPD lamppost AQ (only if a collector can reach its host — currently unreachable from the probe vantage points).
Method: IDW interpolation onto a coarse grid, `estimated:true`, station count shown.

## Status

- D1 shipped (PR #12), D3 shipped (PR #9), D4 shipped (PR #13); D2, D5, D6 implemented in backlog batch 1.
- Every new source must also be added to `sources.json` (licence, cadence, attribution) and `ATTRIBUTION.md` must be regenerated with `scripts/apply_licenses.py` and `scripts/build_attribution.py`.
- After any change to `sources.json`, `data/panels.json` or `data/layers.json`, run `node scripts/build_landing.mjs` and commit the regenerated public pages so `scripts/check_doc_counts.py` stays green.

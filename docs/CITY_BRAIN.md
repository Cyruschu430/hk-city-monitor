# The civic City Brain

Hong Kong City Monitor's City Brain is the **civilian, public-data counterpart** of a city brain: it does not
manage the city, it lets residents read it. Every signal comes from a published government or public feed, every
conclusion is deterministic and cites its inputs, and the code is open source.

## What it is

A four-step pipeline over public data, running in the browser and on a Cloudflare Worker:

1. **Signals** — official feeds (traffic speed and special traffic news, MTR, buses and ferries, weather, A&E waits,
   flooding blackspots, air quality, press feeds and the rest of the source registry).
2. **Fusion** — incidents are geocoded and compared against the road-segment network and nearby layers within a fixed
   radius (e.g. 1.2 km). The engines are deterministic functions in `web/src/lib/spatialBrain.ts` and the derived
   layer modules.
3. **Derived layers** — risk and impact computed from those signals, always labelled 推算 / Estimated, with the
   inputs and the method written next to the number (`docs/DERIVED_LAYERS.md`).
4. **Brief** — a plain-language summary of what is happening, each sentence traceable to a publisher timestamp.

## What it deliberately does not do

- No LLM in the runtime path: numbers and conclusions are computed, not generated.
- No personal data, no face recognition, no tracking of individuals, no movement history of people.
- No predictive policing or individual risk scoring.
- No opinions presented as facts: a judgement made by the software carries the "estimated" label and shows its
  inputs.
- No anonymous sources: every panel names the publisher and the time the data was observed.

## Transparency commitments

- **Traceable** — every figure links back to the source entry in `sources.json` and its publisher timestamp.
- **Checkable** — the method text is on the screen next to the derived value; the code is AGPL-3.0.
- **Honest about failure** — a missing or stale feed is shown as missing or stale, never as calm or as zero.
- **Public API and MCP** — the same data can be read programmatically (see `docs/API.md`).
- **Open catalogue** — every source's licence and refresh cadence is published (`SOURCES.md`, `ATTRIBUTION.md`).

## How the concept reaches residents

- A public `/brain/` page (in the landing site) explains the pipeline, the commitments above, and the limits, in
  plain language, with a live example of one insight and its evidence chain.
- The in-app City Brain drawer keeps the evidence chips (source, timestamp, distance/radius) on every recommendation
  and links to that page.
- Each incident entry in the breaking-news strip shows what it affects (nearby closures, transport changes, affected
  area), with inferred links labelled as estimated (see `docs/ENHANCEMENTS.md`).

## Status

The deterministic engine (`spatialBrain.ts`, `cityBrain.ts`) is in the app. The `/brain/` page and the drawer's
evidence link are not built yet; the breaking-news impact view and the mobile surface are on the roadmap.

## AI elements — candidates and the rule that keeps them honest

One rule governs all of them: **the model never produces a number.** An AI component may translate language,
classify, cluster or rank, but every figure on screen is computed by the deterministic engines from a source with
a publisher timestamp, and anything the model wrote is labelled as generated.

| | idea | what the AI does | what stays deterministic | cost / risk |
|---|---|---|---|---|
| 1 | **Ask the map** | a small model turns a natural-language question ("九龍塘而家咩事？", "邊個急症室最快？") into a structured query (layer, place, time window) | the engine runs the query and writes the answer card from real data, with sources | 🟢 free Workers AI quota; a bad parse falls back to suggestion chips |
| 2 | **Event clustering** | embeddings group headlines from RTHK, police releases and other feeds into one incident card | the card links to each publisher's own headline and timestamp; no paraphrase of facts | 🟢 embeddings are cheap; needs an embedding store |
| 3 | **Anomaly detection** | statistical baseline (same hour, last 7 days) flags unusual road-speed drops, A&E waits, rain cells | z-score and thresholds are code, shown with the baseline and the observation | 🟢 no model at all; needs history depth |
| 4 | **Camera triage** | a vision model looks at a TD camera frame and flags flooding / congestion / incident | the frame and camera name are shown, the flag is labelled estimated with a confidence, never a count | 🟡 cost per frame; false positives; run only near a rain or incident trigger |
| 5 | **Grounded explanation** | an LLM turns a watchlist trigger or a City Brain insight into two sentences of plain language | the facts handed to it are the computed fields; the answer must cite them; label says AI-written | 🟢 cheap; prompt-injection surface kept out of the runtime path |
| 6 | **Catalogue Q&A** | retrieval over `SOURCES.md`, `ATTRIBUTION.md` and the API docs answers "where can I get live parking data?" | the answer cites the catalogue entry and licence | 🟢 low risk; good for the openness story |
| 7 | **Cantonese voice brief** | text-to-speech reads the deterministic brief as a 60-second audio summary | the text is the brief; no new claims | 🟢 small cost; TTS vendor already in the stack |

**Camera AI, measured (2026-12-30):** 1,013 TD traffic cameras + 34 HKO cameras, JPEG 320x240, ~2-minute refresh.
`yolo11n` at imgsz 640 on the RTX 3050 laptop: 17–22 ms per frame. On six sample cameras at night, vehicle
detections were 4 / 0 / 1 / 1 / 0 / 0; on the annotated frame the boxes sat on a real bus and cars, but a bright-headlight
truck and distant cars were missed. So a single frame gives a **coarse density hint at night, not a count** —
TD's own segment speed stays the authoritative congestion signal. A full sweep of every camera every two minutes
is ~30,000 frames an hour and is not the design; trigger on slow segments or rain, sample a subset, and report
"vehicles visible in this camera frame" as estimated with the frame time. No plate or face recognition; frames are
not stored. Before it becomes a layer, validate the counts against TD segment speeds on a pilot set.

Not in the runtime path: predictive policing, individual risk scores, and any generated number.

Suggested first two: **1 (Ask the map)** and **2 (Event clustering)** — both turn the existing data into something a
resident can use, both keep numbers in code, and both fit the Cloudflare free allocation.

### Hourly camera sweep — the free-tier arithmetic

One sweep of every TD camera (1,013 frames) at `yolo11n` imgsz 640: **91 s CPU** on the 2-core Codespace (90 ms/frame),
**~2 min** with ONNX on the 2-vCPU VPS (~120 ms/frame). Hourly, that is 36 min of CPU a day — about 18 CPU-hours a
month, 36 core-hours as Codespaces bills it, against the free allowance of 120 core-hours. Even every 20 minutes
fits. So the cadence that costs nothing is not the constraint; the constraint is that Codespaces auto-stops after
4 idle hours and its terms exclude continuous production jobs — the hourly job belongs on the VPS (or the PC when
awake), and Codespaces is kept for burst pilots.

What to store per camera per sweep: vehicle count by class, frame time (the camera overlay), model + imgsz + conf,
and the HTTP status. 1,013 rows × 24 = ~24k rows a day, a few MB — a day of counts gives a diurnal curve per
camera ("this junction shows 8–12 vehicles at 08:00") and a baseline for anomaly flags. No images stored.

**Decision (deferred, 2026-12-30):** when this is built, the hourly sweep runs on the Oracle A1 VM (Always Free, 2 OCPU /
12GB, already hosting several small services) with `nice -n 19`, one thread, and the frames spread across the hour
(one camera every ~3.5 s) so it is a steady ~7% of one core instead of a burst; Cloudflare keeps the cron trigger,
storage (R2/KV) and public read path. Cloudflare Workers AI has no YOLO/DETR model and a 10ms CPU limit on the free
plan, so the inference cannot live there.

## More AI candidates (fun to build, useful to residents)

- **Data-quality agent** — a scheduled agent watches the source registry, notices a feed that died or changed
  shape, and writes a short report with the diff. Proactive maintenance, no user-facing numbers.
- **What-if scenario simulator** — deterministic rules for signal 8 / black rain (which roads flood, which ferries
  and flights stop, which A&E surge) narrated in plain language; a demo that stays honest because the rules are
  code.
- **Radar nowcast by optical flow** — extrapolate the 6-minute radar frames 30–60 minutes ahead (phase correlation,
  no training) and compare with HKO's official nowcast; feeds the flood-risk layer.
- **ETA reliability score** — from stored ETA history, "this route's ETA is usually 4 minutes late at 8am";
  pure statistics, shown with the sample size.
- **Satellite change detection** — Sentinel-2/Landsat indices (NDVI/NDWI) before and after heavy rain or a year:
  new landslide scars, new construction, coastline change; segmentation model optional, labels estimated.
- **Cantonese voice input** — speech-to-text for the ask-the-map box; the query still goes through the deterministic
  engine.
- **Weekly city digest** — diff two weeks of feeds and have an LLM narrate what changed, citing the snapshots.
- **Incident severity from text** — classify special traffic news / press releases into severity and an impact
  radius, label estimated, and keep the publisher's own wording as the headline.

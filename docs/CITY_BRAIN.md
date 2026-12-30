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

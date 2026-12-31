// transitIcons.test.ts — Offline unit tests for 2D bus/MTR monitor icon metadata,
// glowing/flashing incident pulse kinematics, and photorealistic 3D default state.
import assert from "node:assert/strict";
import {
  busOperatorStyle,
  incidentPulseState,
  mtrLineColor,
  parseBusTitle,
  parseMtrLineCode,
} from "./transitIcons.ts";
import { encodeTwinUrl, readInitialTwinState, resolve3dLodTier } from "../core/twinStore.ts";
import { targetPanelIdsForInsight } from "../lib/spatialBrain.ts";

// 1) Bus operator livery & title parsing (KMB / CTB / LWB)
assert.equal(busOperatorStyle("KMB").bg, "#dc2626");
assert.equal(busOperatorStyle("CTB").bg, "#1d4ed8");
assert.equal(busOperatorStyle("lwb").bg, "#ea580c");
assert.equal(busOperatorStyle("UNKNOWN").code, "KMB");
assert.deepEqual(parseBusTitle("KMB 1A"), { operator: "KMB", route: "1A" });
assert.deepEqual(parseBusTitle("CTB 969", "CTB", "969"), { operator: "CTB", route: "969" });

// 2) MTR official line colours & code parsing
assert.equal(mtrLineColor("ISL"), "#0071ce");
assert.equal(mtrLineColor("TWL"), "#e2231a");
assert.equal(mtrLineColor("KTL"), "#00ab4e");
assert.equal(parseMtrLineCode("TWL 往荃灣"), "TWL");
assert.equal(parseMtrLineCode("東涌綫", "TCL"), "TCL");

// 3) Glowing & flashing incident pulse kinematics oscillate smoothly within bounds
const s0 = incidentPulseState(0, 0, false);
const sQuarter = incidentPulseState(185, 0, false);
const sFocused = incidentPulseState(185, 0, true);
assert.ok(s0.haloAlpha >= 0.48 && s0.haloAlpha <= 1.0);
assert.ok(sQuarter.wave > s0.wave, "pulse wave should rise on quarter cycle");
assert.ok(sQuarter.corePixelSize > s0.corePixelSize, "core point should flash larger at peak");
assert.ok(sFocused.haloScale > sQuarter.haloScale, "focused incident should glow larger");
assert.ok(s0.rippleRadiusRatio >= 0.25 && s0.rippleRadiusRatio <= 1.1);

// 4) 3D Twin defaults to auto (F1 overview -> F2 detail on close zoom)
const defState = readInitialTwinState("?view=3d");
assert.equal(defState.engine, "cesium");
assert.equal(defState.meshMode, "auto", "3D environment must default to auto F1/F2 LOD");
assert.ok(!encodeTwinUrl(defState, "https://example.com/").includes("mesh="));

const f2State = readInitialTwinState("?view=3d&mesh=f2");
assert.equal(f2State.meshMode, "f2");
assert.ok(encodeTwinUrl(f2State, "https://example.com/").includes("mesh=f2"));

const f1State = readInitialTwinState("?view=3d&mesh=f1");
assert.equal(f1State.meshMode, "f1");
assert.ok(encodeTwinUrl(f1State, "https://example.com/").includes("mesh=f1"));

// LOD hysteresis: enter F2 at <900m, exit F2 at >1150m
assert.equal(resolve3dLodTier("auto", 2000, "f1"), "f1");
assert.equal(resolve3dLodTier("auto", 800, "f1"), "f2");
assert.equal(resolve3dLodTier("auto", 1000, "f2"), "f2", "hysteresis should keep f2 between 900m and 1150m");
assert.equal(resolve3dLodTier("auto", 1200, "f2"), "f1");
assert.equal(resolve3dLodTier("f1", 200, "f2"), "f1", "explicit f1 mode stays locked");
assert.equal(resolve3dLodTier("f2", 5000, "f1"), "f2", "explicit f2 mode stays locked");

// 5) City Brain insight -> info panel sync targets (including derived layers D1/D3/D4)
assert.ok(targetPanelIdsForInsight("traffic").includes("special_traffic_list"));
assert.ok(targetPanelIdsForInsight("traffic").includes("road_events_list"));
assert.ok(targetPanelIdsForInsight("congestion").includes("road_events_list"));
assert.ok(targetPanelIdsForInsight("health").includes("ae_waiting_grid"));
assert.ok(targetPanelIdsForInsight("water").includes("water_suspension_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("warnings_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("flood_risk_list"));
assert.ok(targetPanelIdsForInsight("weather").includes("typhoon_scenario"));
assert.ok(targetPanelIdsForInsight("border").includes("tp_queue_grid"));

console.log("transitIcons.test.ts: ALL PASS");

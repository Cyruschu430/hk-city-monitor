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
import { encodeTwinUrl, readInitialTwinState } from "../core/twinStore.ts";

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

// 4) 3D Twin defaults to photorealistic basemap (tilemodel), with Cyberpunk (building) opt-in
const defState = readInitialTwinState("?view=3d");
assert.equal(defState.engine, "cesium");
assert.equal(defState.meshMode, "tilemodel", "3D environment must default to photorealistic basemap");
assert.ok(!encodeTwinUrl(defState, "https://example.com/").includes("mesh="));

const cyberState = readInitialTwinState("?view=3d&mesh=building");
assert.equal(cyberState.meshMode, "building", "Cyberpunk filter must still be opt-in via ?mesh=building");
assert.ok(encodeTwinUrl(cyberState, "https://example.com/").includes("mesh=building"));

console.log("transitIcons.test.ts: ALL PASS");

#!/usr/bin/env node
// hkcm-mcp.mjs — Zero-dependency local stdio MCP CLI for HK City Monitor 2.0.
// Reads the public CORS-open pulse.json endpoint (or HKCM_PULSE_URL override).
// Complementary to https://github.com/Cyruschu430/hk-spatial-mcp (1,154 CSDI datasets).
//
// Configure in Claude Desktop / Cursor / Antigravity:
//   { "command": "node", "args": ["/path/to/hk-city-monitor/mcp/hkcm-mcp.mjs"] }

import readline from "node:readline";
import { handleMcpRequest } from "../worker/src/mcp.js";
import { buildPulse } from "../worker/src/pulse.js";

const PULSE_URL = process.env.HKCM_PULSE_URL || "https://hk-city-monitor.cyrus738.workers.dev/pulse.json";

let cachedPulse = null;
let cachedAt = 0;

async function getPulse() {
  if (cachedPulse && Date.now() - cachedAt < 30_000) return cachedPulse;
  try {
    const res = await fetch(PULSE_URL, { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      cachedPulse = await res.json();
      cachedAt = Date.now();
      return cachedPulse;
    }
  } catch {
    // Fall back to direct upstream aggregation if pulse CDN is unreachable.
  }
  cachedPulse = await buildPulse();
  cachedAt = Date.now();
  return cachedPulse;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = new Request("http://local/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: trimmed,
    });
    const res = await handleMcpRequest(req, getPulse, (h) => h);
    process.stdout.write((await res.text()) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: String(err) } }) + "\n",
    );
  }
});

#!/usr/bin/env node
/**
 * validate_openapi.mjs — Zero-dependency validator for docs/openapi.yaml.
 *
 * Checks:
 *   1. Strict indentation-aware YAML parsing (no syntax errors, no duplicate keys, no tabs)
 *   2. OpenAPI 3.1 required root structure (`openapi`, `info`, `paths`, `components.schemas`)
 *   3. Every `$ref` resolves to a declared schema in `components.schemas`
 *   4. Every `{param}` placeholder in a path is declared in `parameters` with `in: path`
 *   5. Every HTTP route handled in `worker/src/index.js` is documented in `docs/openapi.yaml`,
 *      and every documented path exists in `worker/src/index.js` (no spec/code drift)
 *
 * Run: node scripts/validate_openapi.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_PATH = resolve(ROOT, "docs/openapi.yaml");
const WORKER_PATH = resolve(ROOT, "worker/src/index.js");

function parseScalar(raw) {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/** Minimal strict parser for block-style YAML used in OpenAPI specs (maps, sequences, folded scalars). */
function parseYaml(src) {
  const rawLines = src.split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (/\t/.test(raw)) {
      throw new Error(`YAML line ${i + 1}: tab character is forbidden in YAML indentation`);
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    lines.push({ lineNo: i + 1, indent, text: trimmed });
  }

  let idx = 0;

  function parseBlock(expectedIndent) {
    if (idx >= lines.length) return {};
    if (lines[idx].text.startsWith("- ") || lines[idx].text === "-") {
      return parseSeq(expectedIndent);
    }
    return parseMap(expectedIndent);
  }

  function parseSeq(seqIndent) {
    const arr = [];
    while (idx < lines.length && lines[idx].indent === seqIndent && (lines[idx].text.startsWith("- ") || lines[idx].text === "-")) {
      const { lineNo, text } = lines[idx];
      const rest = text === "-" ? "" : text.slice(2).trim();
      idx++;
      if (!rest) {
        if (idx < lines.length && lines[idx].indent > seqIndent) {
          arr.push(parseBlock(lines[idx].indent));
        } else {
          arr.push(null);
        }
        continue;
      }
      const colonIdx = findKeyColon(rest);
      if (colonIdx !== -1) {
        // Inline mapping starting on the `- key: val` line
        const obj = {};
        const key = unquoteKey(rest.slice(0, colonIdx));
        const valRaw = rest.slice(colonIdx + 1).trim();
        const itemIndent = seqIndent + 2;
        obj[key] = resolveValue(valRaw, itemIndent, lineNo);
        while (idx < lines.length && lines[idx].indent >= itemIndent) {
          if (lines[idx].indent !== itemIndent) {
            throw new Error(`YAML line ${lines[idx].lineNo}: unexpected indentation ${lines[idx].indent} (expected ${itemIndent})`);
          }
          readMapEntry(obj, itemIndent);
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  }

  function findKeyColon(text) {
    let inQuote = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuote) {
        if (ch === inQuote && text[i - 1] !== "\\") inQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        continue;
      }
      if (ch === ":" && (i + 1 === text.length || text[i + 1] === " ")) {
        return i;
      }
    }
    return -1;
  }

  function unquoteKey(raw) {
    const k = raw.trim();
    if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) {
      return k.slice(1, -1);
    }
    return k;
  }

  function resolveValue(valRaw, parentIndent, lineNo) {
    if (valRaw === ">" || valRaw === "|") {
      const chunks = [];
      let blockIndent = null;
      while (idx < lines.length && lines[idx].indent > parentIndent) {
        if (blockIndent === null) blockIndent = lines[idx].indent;
        chunks.push(lines[idx].text);
        idx++;
      }
      return chunks.join(valRaw === ">" ? " " : "\n");
    }
    if (valRaw === "") {
      if (idx < lines.length && lines[idx].indent > parentIndent) {
        return parseBlock(lines[idx].indent);
      }
      return {};
    }
    if (valRaw === "{}") return {};
    if (valRaw === "[]") return [];
    return parseScalar(valRaw);
  }

  function readMapEntry(obj, mapIndent) {
    const { lineNo, text } = lines[idx];
    const colonIdx = findKeyColon(text);
    if (colonIdx === -1) {
      throw new Error(`YAML line ${lineNo}: expected 'key: value', got '${text}'`);
    }
    const key = unquoteKey(text.slice(0, colonIdx));
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new Error(`YAML line ${lineNo}: duplicate key '${key}'`);
    }
    const valRaw = text.slice(colonIdx + 1).trim();
    idx++;
    obj[key] = resolveValue(valRaw, mapIndent, lineNo);
  }

  function parseMap(mapIndent) {
    const obj = {};
    while (idx < lines.length && lines[idx].indent === mapIndent) {
      if (lines[idx].text.startsWith("- ")) break;
      readMapEntry(obj, mapIndent);
    }
    return obj;
  }

  const root = parseBlock(0);
  if (idx !== lines.length) {
    throw new Error(`YAML line ${lines[idx].lineNo}: trailing unparsed line '${lines[idx].text}'`);
  }
  return root;
}

function collectRefs(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "$ref" && typeof v === "string") out.push(v);
    else collectRefs(v, out);
  }
  return out;
}

function main() {
  const rawYaml = readFileSync(SPEC_PATH, "utf8");
  const spec = parseYaml(rawYaml);

  // 1) Root OpenAPI 3.1 contract
  assert.match(String(spec.openapi), /^3\.1\.\d+$/, "openapi must be 3.1.x");
  assert.ok(spec.info?.title && spec.info?.version, "info.title and info.version required");
  assert.ok(spec.paths && typeof spec.paths === "object", "paths object required");
  const schemas = spec.components?.schemas ?? {};
  assert.ok(Object.keys(schemas).length >= 5, "components.schemas must define shared schemas");

  // 2) Every $ref resolves cleanly
  const refs = collectRefs(spec);
  assert.ok(refs.length > 0, "expected $ref pointers in OpenAPI spec");
  for (const ref of refs) {
    assert.ok(ref.startsWith("#/components/schemas/"), `unsupported $ref target: ${ref}`);
    const name = ref.slice("#/components/schemas/".length);
    assert.ok(Object.prototype.hasOwnProperty.call(schemas, name), `dangling $ref: ${ref}`);
  }

  // 3) Every operation has operationId, responses, and matching path params
  const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head"]);
  const opIds = new Set();
  for (const [pathKey, pathItem] of Object.entries(spec.paths)) {
    assert.ok(pathKey.startsWith("/"), `path must start with /: ${pathKey}`);
    const placeholders = [...pathKey.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    const methods = Object.keys(pathItem).filter((k) => HTTP_METHODS.has(k));
    assert.ok(methods.length > 0, `path ${pathKey} must declare at least one HTTP method`);
    for (const m of methods) {
      const op = pathItem[m];
      assert.ok(op.operationId, `${m.toUpperCase()} ${pathKey}: missing operationId`);
      assert.ok(!opIds.has(op.operationId), `duplicate operationId: ${op.operationId}`);
      opIds.add(op.operationId);
      assert.ok(op.responses && Object.keys(op.responses).length > 0, `${m.toUpperCase()} ${pathKey}: missing responses`);
      const declaredPathParams = (op.parameters || [])
        .filter((p) => p.in === "path")
        .map((p) => p.name);
      for (const ph of placeholders) {
        assert.ok(declaredPathParams.includes(ph), `${m.toUpperCase()} ${pathKey}: path param {${ph}} not declared`);
      }
    }
  }

  // 4) Cross-check against worker/src/index.js routes
  const workerSrc = readFileSync(WORKER_PATH, "utf8");
  const expectedRoutes = new Set();
  for (const m of workerSrc.matchAll(/case\s+"(\/[^"]+)"\s*:/g)) {
    expectedRoutes.add(m[1]);
  }
  if (workerSrc.includes('url.pathname === "/mcp"')) expectedRoutes.add("/mcp");
  if (workerSrc.includes('key === "history/index.json"')) expectedRoutes.add("/history/index.json");
  if (workerSrc.includes("history\\/\\d{4}-\\d{2}-\\d{2}\\/\\d{4}\\.json")) {
    expectedRoutes.add("/history/{date}/{hhmm}.json");
  }

  const specPaths = new Set(Object.keys(spec.paths));
  for (const route of expectedRoutes) {
    assert.ok(specPaths.has(route), `Worker route '${route}' is missing from docs/openapi.yaml`);
  }
  for (const route of specPaths) {
    assert.ok(expectedRoutes.has(route), `OpenAPI path '${route}' is not implemented in worker/src/index.js`);
  }

  // Verify HTTP methods match Worker (POST /mcp, GET everything else)
  assert.ok(spec.paths["/mcp"].post, "POST /mcp must be documented");
  assert.ok(!spec.paths["/mcp"].get, "GET /mcp should not be documented (Worker returns 405)");
  for (const route of specPaths) {
    if (route !== "/mcp") assert.ok(spec.paths[route].get, `GET ${route} must be documented`);
  }

  console.log(
    `openapi OK: OpenAPI ${spec.openapi} · ${specPaths.size} paths · ${opIds.size} operations · ${Object.keys(schemas).length} schemas · ${refs.length} $refs (100% matched against worker/src/index.js)`,
  );
}

main();

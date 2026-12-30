// mcp.js — Zero-key stateless JSON-RPC 2.0 MCP endpoint (/mcp) for HK City Monitor 2.0.
//
// Lets any MCP-capable AI agent query Hong Kong's live city pulse with strict source
// attribution and clickable 3D Digital Twin deep links — complementary to
// Cyruschu430/hk-spatial-mcp (which covers 1,154 static CSDI spatial datasets).

import { extractAtmosphere } from "./pulse.js";

const SITE_URL = "https://hk-city-monitor.pages.dev";

const TOOLS = [
  {
    name: "hkcm_city_pulse",
    description:
      "Get a real-time attributed summary of Hong Kong right now (weather warnings, temperature, visibility, lightning, rainfall, A&E wait times, border queues, AQHI, and traffic alerts) with a 3D Twin link.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hkcm_border_wait",
    description:
      "Get current Immigration Department land boundary control point queue times (arrival & departure) for Hong Kong crossings.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hkcm_ae_waiting",
    description:
      "Get current Hospital Authority Accident & Emergency (A&E) waiting times across all 18 public hospitals in Hong Kong.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hkcm_weather_warnings",
    description:
      "Get active Hong Kong Observatory weather warnings, special weather tips, temperature, visibility, lightning, and rainfall summary.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hkcm_traffic_incidents",
    description:
      "Get active Transport Department special traffic news messages and strategic road network speed summary.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "hkcm_twin_link",
    description:
      "Build a clickable HK City Monitor 2.0 3D Digital Twin deep link for a Hong Kong coordinate or scenario mode.",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number", description: "WGS84 latitude (22.15 to 22.58)" },
        lon: { type: "number", description: "WGS84 longitude (113.80 to 114.45)" },
        mode: { type: "string", description: "Scenario mode id (overview, typhoon, border, weather, traffic, drone, freight, health, civic, live)" },
        view: { type: "string", enum: ["2d", "3d"], description: "2D MapLibre or 3D Cesium Twin" },
      },
    },
  },
];

function cpName(code) {
  const m = {
    HYW: "Heung Yuen Wai (香園圍)",
    HZM: "HK-Zhuhai-Macao Bridge (港珠澳大橋)",
    LMC: "Lok Ma Chau (落馬洲)",
    LSC: "Lok Ma Chau Spur Line (落馬洲支線)",
    LWS: "Lo Wu (羅湖)",
    MKT: "Man Kam To (文錦渡)",
    SBC: "Shenzhen Bay (深圳灣)",
    STK: "Sha Tau Kok (沙頭角)",
  };
  return m[code] || code;
}

function callTool(name, args, pulse) {
  const feeds = pulse?.feeds || {};
  const atmo = extractAtmosphere(pulse);

  switch (name) {
    case "hkcm_city_pulse": {
      const warns = feeds.hko_warnsum?.data || {};
      const ae = feeds.ha_ae_waiting?.data?.waitTime || [];
      const cp = feeds.immd_cp_queue?.data || {};
      const aqhi = Array.isArray(feeds.aqhi_city_dashboard?.data) ? feeds.aqhi_city_dashboard.data : [];
      const topAqhi = aqhi.reduce((best, r) => ((+r.aqhi || 0) > (+best?.aqhi || 0) ? r : best), null);
      const tdn = typeof feeds.td_specialtrafficnews?.data === "string"
        ? (feeds.td_specialtrafficnews.data.match(/<message>/g) || []).length
        : 0;
      return {
        generatedAt: pulse.generatedAt,
        atmosphere: atmo,
        activeWarnings: Object.keys(warns),
        aeHospitalsReporting: ae.length,
        controlPointsReporting: Object.keys(cp).length,
        maxAqhi: topAqhi ? { station: topAqhi.station, aqhi: topAqhi.aqhi, risk: topAqhi.health_risk } : null,
        specialTrafficMessages: tdn,
        twinUrl: `${SITE_URL}/?view=3d`,
        attribution: pulse.attribution,
        spatialCatalogComplement: "https://github.com/Cyruschu430/hk-spatial-mcp",
      };
    }
    case "hkcm_border_wait": {
      const cp = feeds.immd_cp_queue?.data || {};
      return {
        observedAt: feeds.immd_cp_queue?.observedAt || pulse.generatedAt,
        sourceUrl: feeds.immd_cp_queue?.url,
        controlPoints: Object.entries(cp).map(([code, v]) => ({
          code,
          name: cpName(code),
          arrQueue: v.arrQueue,
          depQueue: v.depQueue,
        })),
        twinUrl: `${SITE_URL}/?mode=border&view=3d`,
      };
    }
    case "hkcm_ae_waiting": {
      const ae = feeds.ha_ae_waiting?.data;
      return {
        observedAt: ae?.updateTime || pulse.generatedAt,
        sourceUrl: feeds.ha_ae_waiting?.url,
        hospitals: ae?.waitTime || [],
        twinUrl: `${SITE_URL}/?mode=health`,
      };
    }
    case "hkcm_weather_warnings": {
      return {
        generatedAt: pulse.generatedAt,
        atmosphere: atmo,
        warnings: feeds.hko_warnsum?.data || {},
        specialTips: feeds.hko_swt?.data || {},
        floodRisk: pulse?.derived?.flood_risk || null,
        sourceUrl: feeds.hko_warnsum?.url,
        twinUrl: `${SITE_URL}/?mode=weather&view=3d`,
      };
    }
    case "hkcm_traffic_incidents": {
      const xml = typeof feeds.td_specialtrafficnews?.data === "string" ? feeds.td_specialtrafficnews.data : "";
      const msgs = [...xml.matchAll(/<message>([\s\S]*?)<\/message>/g)].slice(0, 20).map((m) => {
        const body = m[1];
        const ch = /<ChinText>([\s\S]*?)<\/ChinText>/.exec(body)?.[1]?.trim() || "";
        const ref = /<ReferenceDate>([\s\S]*?)<\/ReferenceDate>/.exec(body)?.[1]?.trim() || "";
        return { text: ch, time: ref };
      });
      return {
        generatedAt: pulse.generatedAt,
        sourceUrl: feeds.td_specialtrafficnews?.url,
        count: msgs.length,
        messages: msgs,
        roadEventChain: pulse?.derived?.road_events || null,
        twinUrl: `${SITE_URL}/?mode=traffic&view=3d`,
      };
    }
    case "hkcm_twin_link": {
      const params = new URLSearchParams();
      if (args?.view === "3d" || args?.view === "2d") params.set("view", args.view);
      if (typeof args?.mode === "string" && args.mode) params.set("mode", args.mode);
      if (Number.isFinite(args?.lat) && Number.isFinite(args?.lon)) {
        params.set("lat", Number(args.lat).toFixed(5));
        params.set("lon", Number(args.lon).toFixed(5));
      }
      const q = params.toString();
      return { url: `${SITE_URL}/${q ? `?${q}` : ""}` };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleMcpRequest(request, getPulse, corsHeaders) {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }),
      { status: 400, headers: corsHeaders({ "Content-Type": "application/json; charset=utf-8" }) },
    );
  }

  const { id = null, method, params } = body || {};
  const reply = (result) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
      status: 200,
      headers: corsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
    });

  if (method === "initialize") {
    return reply({
      protocolVersion: "2024-11-05",
      serverInfo: { name: "hk-city-monitor", version: "2.0.0" },
      capabilities: { tools: {} },
    });
  }
  if (method === "tools/list") {
    return reply({ tools: TOOLS });
  }
  if (method === "tools/call") {
    try {
      const pulse = await getPulse();
      const data = callTool(params?.name, params?.arguments || {}, pulse);
      return reply({
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      });
    } catch (err) {
      return reply({
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      });
    }
  }
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } }),
    { status: 404, headers: corsHeaders({ "Content-Type": "application/json; charset=utf-8" }) },
  );
}

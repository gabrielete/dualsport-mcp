import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { geocode } from "./geocode.ts";
import { route } from "./brouter.ts";

const server = new McpServer({
  name: "dualsport",
  version: "0.1.0",
});

server.tool(
  "routeOffroad",
  "Calculate a dual sport motorcycle route between two places, preferring dirt tracks and rural paths over paved roads. Returns distance, time, offroad %, surface breakdown and a GPX file.",
  {
    from: z.string().describe('Origin: place name ("Seville") or "lat,lon"'),
    to: z.string().describe('Destination: place name ("Ayamonte") or "lat,lon"'),
    via: z.array(z.string()).optional().describe('Intermediate waypoints as "lat,lon" to bypass detected detours'),
    profile: z.enum(["dualsport", "car-eco"]).optional().describe("Routing profile (default: dualsport)"),
  },
  async ({ from, to, via = [], profile = "dualsport" }) => {
    const [fromPt, toPt] = await Promise.all([geocode(from), geocode(to)]);
    const viaPts = via.map(v => { const [lat, lon] = v.split(",").map(Number); return { lat, lon }; });
    const result = await route(fromPt.lon, fromPt.lat, toPt.lon, toPt.lat, profile, viaPts);

    const top = Object.entries(result.surfaceBreakdown)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 8)
      .map(([k, v]) => `${k}: ${v.toFixed(1)}km (${Math.round((v / result.distanceKm) * 100)}%)`)
      .join("\n");

    return {
      content: [
        {
          type: "text",
          text: [
            `${fromPt.label} → ${toPt.label}`,
            `Distance: ${result.distanceKm} km | Est. time: ${result.timeMin} min | Ascent: +${result.ascentM}m`,
            `Offroad: ${result.offRoadPct}%`,
            ``,
            `Surface:`,
            top,
            ``,
            `GPX: ${result.gpxUrl}`,
            `Map: ${result.mapsUrl}`,
            ...(result.detours.length > 0 ? [
              ``,
              `⚠️ Detours detected (retry with via to bypass them):`,
              ...result.detours.map(d => `  - ${d.lat.toFixed(5)},${d.lon.toFixed(5)} · ${d.routeKm}km to advance ${d.straightKm}km`),
            ] : []),
          ].join("\n"),
        },
      ],
    };
  }
);

server.tool(
  "downloadSegments",
  "Download OSM routing data for an area. Useful before planning a route in a new region.",
  {
    location: z.string().describe('Central location of the area, e.g. "Córdoba, Spain"'),
  },
  async ({ location }) => {
    const { geocode: gc } = await import("./geocode.ts");
    const pt = await gc(location);
    const { ensureSegment } = await import("./brouter.ts");
    await ensureSegment(pt.lat, pt.lon);
    return {
      content: [{ type: "text", text: `Segment downloaded for ${pt.label} (${pt.lat.toFixed(2)}, ${pt.lon.toFixed(2)})` }],
    };
  }
);

await server.connect(new StdioServerTransport());
process.stderr.write("dualsport MCP server ready\n");

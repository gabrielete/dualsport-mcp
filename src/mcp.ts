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
  "Calcula una ruta dual sport entre dos lugares con preferencia por pistas de tierra y caminos rurales. Devuelve distancia, tiempo, % offroad, desglose de superficie y la ruta en GPX.",
  {
    from: z.string().describe('Origen: nombre de lugar ("Castilleja de Guzmán") o "lat,lon"'),
    to: z.string().describe('Destino: nombre de lugar ("Ayamonte") o "lat,lon"'),
    via: z.array(z.string()).optional().describe('Waypoints intermedios como "lat,lon" para evitar desvíos detectados'),
    profile: z.enum(["dualsport", "car-eco"]).optional().describe("Perfil de ruta (default: dualsport)"),
  },
  async ({ from, to, via = [], profile = "dualsport" }) => {
    const [fromPt, toPt] = await Promise.all([geocode(from), geocode(to)]);
    const viaPts = via.map(v => { const [lat, lon] = v.split(",").map(Number); return { lat, lon }; });
    const result = await route(fromPt.lon, fromPt.lat, toPt.lon, toPt.lat, profile, viaPts);

    // Top 5 tipos de superficie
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
            `Distancia: ${result.distanceKm} km | Tiempo est: ${result.timeMin} min | Desnivel: +${result.ascentM}m`,
            `Offroad: ${result.offRoadPct}%`,
            ``,
            `Superficie:`,
            top,
            ``,
            `GPX: ${result.gpxUrl}`,
            `Mapa: ${result.mapsUrl}`,
            ...(result.detours.length > 0 ? [
              ``,
              `⚠️ Desvíos detectados (recalcula con via para evitarlos):`,
              ...result.detours.map(d => `  - ${d.lat.toFixed(5)},${d.lon.toFixed(5)} · ${d.routeKm}km para avanzar ${d.straightKm}km`),
            ] : []),
          ].join("\n"),
        },
      ],
    };
  }
);

server.tool(
  "downloadSegments",
  "Descarga los datos OSM necesarios para enrutar en una zona. Útil antes de planificar una ruta en un área nueva.",
  {
    location: z.string().describe('Lugar central de la zona, p.ej. "Córdoba, España"'),
  },
  async ({ location }) => {
    const { geocode: gc } = await import("./geocode.ts");
    const pt = await gc(location);
    const { ensureSegment } = await import("./brouter.ts");
    await ensureSegment(pt.lat, pt.lon);
    return {
      content: [{ type: "text", text: `Segmento descargado para ${pt.label} (${pt.lat.toFixed(2)}, ${pt.lon.toFixed(2)})` }],
    };
  }
);

await server.connect(new StdioServerTransport());
process.stderr.write("dualsport MCP server listo\n");

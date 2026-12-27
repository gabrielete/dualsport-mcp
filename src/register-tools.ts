import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { geocode } from "./geocode.ts";
import { route } from "./brouter.ts";
import { cropGpxFile, joinGpxFiles, gpxUrl } from "./gpx.ts";

export const INSTRUCTIONS = `\
You are a dual-sport motorcycle routing assistant. You have four tools:

• routeOffroad — calculates an OSM-based offroad route. Returns a GPX path and a list of detours.
  A detour is a spot where the route travels many km to advance few km (OSM dead-end).

• routeRoad — calculates a road-friendly bypass for a detoured section using real roads.

• cropGpx — cuts a GPX file to keep only the track between two coordinates (nearest-point match).

• joinGpx — concatenates multiple GPX files into one final track.

When routeOffroad reports detours, fix them proactively WITHOUT asking the user:
  1. For each detour, call routeRoad between the stretch just before and just after the dead-end.
     Use the detour midpoint coordinates as a guide; pick reasonable start/end points.
  2. cropGpx the main track into the section BEFORE the detour and the section AFTER.
  3. joinGpx the pieces in order: [clean_before, road_bypass, clean_after, ...].
  4. Present the final joined GPX to the user.

If routeRoad also returns a poor result, skip that fix and present the original route with a
note to edit it in gpx.studio.

Always return the GPX URL and Map link in your final answer.`;

export function registerTools(server: McpServer): void {
  server.tool(
    "routeOffroad",
    "Calculate a dual-sport motorcycle route between two places, preferring dirt tracks and rural paths over paved roads. Returns distance, time, offroad %, surface breakdown, a GPX file path and a list of detours. If detours are present, use routeRoad + cropGpx + joinGpx to fix them before presenting the result.",
    {
      from: z.string().describe('Origin: place name ("Seville") or "lat,lon"'),
      to: z.string().describe('Destination: place name ("Ayamonte") or "lat,lon"'),
      name: z.string().optional().describe('Descriptive name for the GPX file and track, e.g. "Castilleja-Nerva-offroad"'),
    },
    async ({ from, to, name = "" }) => {
      const [fromPt, toPt] = await Promise.all([geocode(from), geocode(to)]);
      const result = await route(fromPt.lon, fromPt.lat, toPt.lon, toPt.lat, "dualsport", name);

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
              `GPX path: ${result.gpxPath}`,
              `GPX URL: ${result.gpxUrl}`,
              `Map: ${result.mapsUrl}`,
              ...(result.detours.length > 0
                ? [
                    ``,
                    `Detours detected (fix with routeRoad + cropGpx + joinGpx):`,
                    ...result.detours.map(
                      d => `  - mid: ${d.lat.toFixed(5)},${d.lon.toFixed(5)} · ${d.routeKm}km to advance ${d.straightKm}km`
                    ),
                  ]
                : []),
            ].join("\n"),
          },
        ],
      };
    }
  );

  server.tool(
    "routeRoad",
    "Calculate a road-friendly route between two coordinates using normal road weights (paved roads allowed). Use this to generate a bypass for a detoured section found by routeOffroad. Returns a GPX file path.",
    {
      from: z.string().describe('"lat,lon" of bypass start'),
      to: z.string().describe('"lat,lon" of bypass end'),
      name: z.string().optional().describe('Descriptive name for the bypass GPX, e.g. "bypass-cañada-real"'),
    },
    async ({ from, to, name = "" }) => {
      const [fromPt, toPt] = await Promise.all([geocode(from), geocode(to)]);
      const result = await route(fromPt.lon, fromPt.lat, toPt.lon, toPt.lat, "car-eco", name);

      return {
        content: [
          {
            type: "text",
            text: [
              `Road bypass: ${fromPt.label} → ${toPt.label}`,
              `Distance: ${result.distanceKm} km | Est. time: ${result.timeMin} min`,
              `GPX path: ${result.gpxPath}`,
              `GPX URL: ${result.gpxUrl}`,
            ].join("\n"),
          },
        ],
      };
    }
  );

  server.tool(
    "cropGpx",
    "Extract the portion of a GPX track between two coordinates (nearest-point match). Use to split the main offroad track around a detoured section so it can be replaced with a road bypass.",
    {
      gpxPath: z.string().describe("Local file path to the GPX file (from gpxPath field in a previous tool result)"),
      from: z.string().describe('"lat,lon" of the start of the section to keep'),
      to: z.string().describe('"lat,lon" of the end of the section to keep'),
      name: z.string().optional().describe('Descriptive name for the cropped GPX, e.g. "castilleja-coria-tramo1"'),
    },
    async ({ gpxPath, from, to, name = "" }) => {
      const parseCoord = (s: string) => {
        const [lat, lon] = s.split(",").map(Number);
        return { lat, lon };
      };
      const outPath = await cropGpxFile(gpxPath, parseCoord(from), parseCoord(to), name);
      return {
        content: [
          {
            type: "text",
            text: `Cropped GPX saved.\nGPX path: ${outPath}\nGPX URL: ${gpxUrl(outPath)}`,
          },
        ],
      };
    }
  );

  server.tool(
    "joinGpx",
    "Concatenate multiple GPX files into one track. Use to merge offroad sections with a road bypass after using cropGpx. Pass paths in the order they should appear in the final track.",
    {
      gpxPaths: z.array(z.string()).describe("Ordered list of local GPX file paths to join"),
      name: z.string().optional().describe('Descriptive name for the final GPX, e.g. "castilleja-sanlucar-via-coria"'),
    },
    async ({ gpxPaths, name = "" }) => {
      const outPath = await joinGpxFiles(gpxPaths, name);
      return {
        content: [
          {
            type: "text",
            text: `Joined ${gpxPaths.length} tracks.\nGPX path: ${outPath}\nGPX URL: ${gpxUrl(outPath)}`,
          },
        ],
      };
    }
  );

  server.tool(
    "downloadSegments",
    "Pre-download OSM routing data for an area. Run this before planning a route in a new region to avoid delays.",
    {
      location: z.string().describe('Central location, e.g. "Córdoba, Spain"'),
    },
    async ({ location }) => {
      const pt = await geocode(location);
      const { ensureSegment } = await import("./brouter.ts");
      await ensureSegment(pt.lat, pt.lon);
      return {
        content: [
          {
            type: "text",
            text: `Segment downloaded for ${pt.label} (${pt.lat.toFixed(2)}, ${pt.lon.toFixed(2)})`,
          },
        ],
      };
    }
  );
}

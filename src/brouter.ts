import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const BROUTER_DIR = `${process.env.HOME}/.brouter/brouter-1.7.11`;
const SEGMENTS_DIR = `${process.env.HOME}/.brouter/segments4`;
const JAVA = process.platform === "darwin"
  ? "/opt/homebrew/opt/openjdk@21/bin/java"
  : "/usr/bin/java";
const PORT = 17778;

let serverProcess: ChildProcess | null = null;

export async function ensureServer(): Promise<void> {
  // Check if already up
  try {
    const r = await fetch(`http://localhost:${PORT}/brouter?lonlats=0,0|0,0&profile=dualsport&alternativeidx=0&format=geojson`);
    if (r.status < 500) return;
  } catch {}

  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }

  serverProcess = spawn(
    JAVA,
    [
      "-cp", `${BROUTER_DIR}/brouter-1.7.11-all.jar`,
      "btools.server.RouteServer",
      SEGMENTS_DIR,
      `${BROUTER_DIR}/profiles2`,
      `${BROUTER_DIR}/profiles2`,
      String(PORT),
      "2",
      "127.0.0.1",
    ],
    { detached: false }
  );
  serverProcess.stderr?.on("data", () => {}); // silenciar logs

  // Esperar hasta que responda
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      await fetch(`http://localhost:${PORT}/`);
      return;
    } catch {}
  }
  throw new Error("BRouter no arrancó en 10 segundos");
}

/** Descarga el tile .rd5 que cubre unas coordenadas si no existe. */
export async function ensureSegment(lat: number, lon: number): Promise<void> {
  await mkdir(SEGMENTS_DIR, { recursive: true });
  // BRouter tiles: SW corner, 5°×5°. Nombre: W{lon}_N{lat} o E{lon}_N{lat}
  const tileLon = Math.floor(lon / 5) * 5;
  const tileLat = Math.floor(lat / 5) * 5;
  const lonPart = tileLon < 0 ? `W${Math.abs(tileLon)}` : `E${tileLon}`;
  const latPart = tileLat < 0 ? `S${Math.abs(tileLat)}` : `N${tileLat}`;
  const filename = `${lonPart}_${latPart}.rd5`;
  const filepath = path.join(SEGMENTS_DIR, filename);
  if (existsSync(filepath)) return;

  process.stderr.write(`Descargando segmento ${filename}...\n`);
  const url = `https://brouter.de/brouter/segments4/${filename}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar ${filename}: ${res.status}`);
  const buf = await res.arrayBuffer();
  await writeFile(filepath, Buffer.from(buf));
  process.stderr.write(`Segmento ${filename} descargado (${(buf.byteLength / 1e6).toFixed(1)} MB)\n`);
}

export interface Detour {
  lat: number;
  lon: number;
  routeKm: number;
  straightKm: number;
}

export interface RouteResult {
  distanceKm: number;
  timeMin: number;
  ascentM: number;
  surfaceBreakdown: Record<string, number>; // tipo → km
  offRoadPct: number;
  gpxPath: string;
  gpxUrl: string;
  mapsUrl: string;
  detours: Detour[];
}

function haversineKm([lon1, lat1]: number[], [lon2, lat2]: number[]): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

async function nearestRoad(lat: number, lon: number, radiusM = 2000): Promise<{ lat: number; lon: number } | null> {
  const query = `[out:json][timeout:10];(way["highway"~"^(secondary|tertiary|unclassified|primary)$"](around:${radiusM},${lat},${lon}););out center 1;`;
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, { method: "POST", body: `data=${encodeURIComponent(query)}` });
      if (!res.ok) continue;
      const data = await res.json() as { elements: Array<{ center?: { lat: number; lon: number }; lat?: number; lon?: number }> };
      if (!data.elements?.length) return null;
      const el = data.elements[0];
      return { lat: el.center?.lat ?? el.lat ?? lat, lon: el.center?.lon ?? el.lon ?? lon };
    } catch { continue; }
  }
  return null;
}

function detectDetours(coords: number[][], windowKm = 5, ratio = 3): Detour[] {
  const cumDist = [0];
  for (let i = 1; i < coords.length; i++) {
    cumDist.push(cumDist[i - 1] + haversineKm(coords[i - 1], coords[i]));
  }

  const detours: Detour[] = [];
  let i = 0;
  while (i < coords.length) {
    let j = i + 1;
    while (j < coords.length && cumDist[j] - cumDist[i] < windowKm) j++;
    if (j >= coords.length) break;

    const routeKm = cumDist[j] - cumDist[i];
    const straightKm = haversineKm(coords[i], coords[j]);

    if (straightKm > 0.1 && routeKm / straightKm > ratio) {
      const midCum = cumDist[i] + routeKm / 2;
      const midIdx = cumDist.findIndex(d => d >= midCum);
      detours.push({
        lat: coords[midIdx][1],
        lon: coords[midIdx][0],
        routeKm: Math.round(routeKm * 10) / 10,
        straightKm: Math.round(straightKm * 10) / 10,
      });
      i = j;
    } else {
      const nextCum = cumDist[i] + 1;
      while (i < coords.length && cumDist[i] < nextCum) i++;
    }
  }
  return detours;
}

export async function route(
  fromLon: number, fromLat: number,
  toLon: number, toLat: number,
  profile = "dualsport",
  via: Array<{ lat: number; lon: number }> = []
): Promise<RouteResult> {
  await ensureSegment(fromLat, fromLon);
  await ensureSegment(toLat, toLon);
  for (const v of via) await ensureSegment(v.lat, v.lon);
  await ensureServer();

  const viaStr = via.map(v => `|${v.lon},${v.lat}`).join("");
  const params = new URLSearchParams({
    lonlats: `${fromLon},${fromLat}${viaStr}|${toLon},${toLat}`,
    profile,
    alternativeidx: "0",
    format: "geojson",
  });
  const res = await fetch(`http://localhost:${PORT}/brouter?${params}`);
  if (!res.ok) throw new Error(`BRouter error ${res.status}: ${await res.text()}`);
  const geojson = await res.json() as { features: Array<{ properties: Record<string, unknown> }> };

  const props = geojson.features[0].properties;
  const distanceKm = Math.round(Number(props["track-length"]) / 100) / 10;
  const timeMin = Math.round(Number(props["total-time"]) / 60);
  const ascentM = Number(props["filtered ascend"] ?? props["plain-ascend"] ?? 0);

  // Desglose de superficie
  const msgs = props["messages"] as string[][] | undefined;
  const surfaceKm: Record<string, number> = {};
  let totalM = 0;
  if (msgs && msgs.length > 1) {
    const headers = msgs[0];
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
    for (const m of msgs.slice(1)) {
      const tagsStr = idx["WayTags"] !== undefined ? m[idx["WayTags"]] : "";
      const dist = idx["Distance"] !== undefined ? parseFloat(m[idx["Distance"]]) : 0;
      const tags = Object.fromEntries(
        tagsStr.split(" ").filter((t) => t.includes("=")).map((t) => t.split("=", 2) as [string, string])
      );
      const hw = tags["highway"] ?? "?";
      const sf = tags["surface"] ?? tags["tracktype"] ?? "";
      const key = sf ? `${hw}/${sf}` : hw;
      surfaceKm[key] = (surfaceKm[key] ?? 0) + dist / 1000;
      totalM += dist;
    }
  }

  // % offroad = todo lo que sea track o path
  const offroadM = Object.entries(surfaceKm)
    .filter(([k]) => k.startsWith("track") || k.startsWith("path"))
    .reduce((sum, [, v]) => sum + v, 0);
  const offRoadPct = totalM > 0 ? Math.round((offroadM / (totalM / 1000)) * 100) : 0;

  // Guardar GPX
  const gpxParams = new URLSearchParams({ ...Object.fromEntries(params), format: "gpx" });
  const gpxRes = await fetch(`http://localhost:${PORT}/brouter?${gpxParams}`);
  const gpxDir = process.platform === "darwin"
    ? `${process.env.HOME}/Desktop`
    : `${process.env.HOME}/gpx`;
  const gpxFilename = `dualsport_route_${Date.now()}.gpx`;
  const gpxPath = `${gpxDir}/${gpxFilename}`;
  await writeFile(gpxPath, await gpxRes.text());
  setTimeout(() => import("node:fs/promises").then(fs => fs.unlink(gpxPath).catch(() => {})), 30 * 60 * 1000);

  // Google Maps overview (simplificado)
  const coords = (geojson.features[0] as unknown as { geometry: { coordinates: number[][] } }).geometry.coordinates;
  const step = Math.max(1, Math.floor(coords.length / 8));
  const sampled = coords.filter((_, i) => i % step === 0 || i === coords.length - 1);
  const origin = `${fromLat},${fromLon}`;
  const dest = `${toLat},${toLon}`;
  const waypoints = sampled.slice(1, -1).map(([lon, lat]) => `${lat},${lon}`).join("|");
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&waypoints=${waypoints}&travelmode=driving`;

  const gpxUrl = process.platform === "darwin"
    ? `file://${gpxPath}`
    : `${process.env.GPX_BASE_URL ?? "http://localhost:3456/gpx"}/${gpxFilename}`;

  let detours = detectDetours(coords);

  // Auto-reintento: si hay desvíos y no venimos ya de un reintento, busca carretera cercana y recalcula
  if (detours.length > 0 && via.length === 0) {
    const bypasses: Array<{ lat: number; lon: number }> = [];
    for (const d of detours) {
      const road = await nearestRoad(d.lat, d.lon);
      if (road) bypasses.push(road);
    }
    if (bypasses.length > 0) {
      return route(fromLon, fromLat, toLon, toLat, profile, bypasses);
    }
  }

  return { distanceKm, timeMin, ascentM, surfaceBreakdown: surfaceKm, offRoadPct, gpxPath, gpxUrl, mapsUrl, detours };
}

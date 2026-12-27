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

function slugify(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

let serverProcess: ChildProcess | null = null;

export async function ensureServer(): Promise<void> {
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
  serverProcess.stderr?.on("data", () => {});

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try { await fetch(`http://localhost:${PORT}/`); return; } catch {}
  }
  throw new Error("BRouter did not start in 10 seconds");
}

export async function ensureSegment(lat: number, lon: number): Promise<void> {
  await mkdir(SEGMENTS_DIR, { recursive: true });
  const tileLon = Math.floor(lon / 5) * 5;
  const tileLat = Math.floor(lat / 5) * 5;
  const lonPart = tileLon < 0 ? `W${Math.abs(tileLon)}` : `E${tileLon}`;
  const latPart = tileLat < 0 ? `S${Math.abs(tileLat)}` : `N${tileLat}`;
  const filename = `${lonPart}_${latPart}.rd5`;
  const filepath = path.join(SEGMENTS_DIR, filename);
  if (existsSync(filepath)) return;

  process.stderr.write(`Downloading segment ${filename}...\n`);
  const res = await fetch(`https://brouter.de/brouter/segments4/${filename}`);
  if (!res.ok) throw new Error(`Could not download ${filename}: ${res.status}`);
  const buf = await res.arrayBuffer();
  await writeFile(filepath, Buffer.from(buf));
  process.stderr.write(`Segment ${filename} downloaded (${(buf.byteLength / 1e6).toFixed(1)} MB)\n`);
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
  surfaceBreakdown: Record<string, number>;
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

function detectDetours(coords: number[][], windowKm = 5, ratio = 3): Detour[] {
  const cumDist = [0];
  for (let i = 1; i < coords.length; i++) cumDist.push(cumDist[i - 1] + haversineKm(coords[i - 1], coords[i]));

  const detours: Detour[] = [];
  let i = 0;
  while (i < coords.length) {
    let j = i + 1;
    while (j < coords.length && cumDist[j] - cumDist[i] < windowKm) j++;
    if (j >= coords.length) break;
    const routeKm = cumDist[j] - cumDist[i];
    const straightKm = haversineKm(coords[i], coords[j]);
    if (straightKm > 0.1 && routeKm / straightKm > ratio) {
      const midIdx = cumDist.findIndex(d => d >= cumDist[i] + routeKm / 2);
      detours.push({ lat: coords[midIdx][1], lon: coords[midIdx][0], routeKm: Math.round(routeKm * 10) / 10, straightKm: Math.round(straightKm * 10) / 10 });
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
  name = ""
): Promise<RouteResult> {
  await ensureSegment(fromLat, fromLon);
  await ensureSegment(toLat, toLon);
  await ensureServer();

  const params = new URLSearchParams({
    lonlats: `${fromLon},${fromLat}|${toLon},${toLat}`,
    profile,
    alternativeidx: "0",
    format: "geojson",
  });
  const res = await fetch(`http://localhost:${PORT}/brouter?${params}`);
  if (!res.ok) throw new Error(`BRouter error ${res.status}: ${await res.text()}`);
  const geojson = await res.json() as { features: Array<{ properties: Record<string, unknown>; geometry: { coordinates: number[][] } }> };

  const props = geojson.features[0].properties;
  const distanceKm = Math.round(Number(props["track-length"]) / 100) / 10;
  const timeMin = Math.round(Number(props["total-time"]) / 60);
  const ascentM = Number(props["filtered ascend"] ?? props["plain-ascend"] ?? 0);

  const msgs = props["messages"] as string[][] | undefined;
  const surfaceKm: Record<string, number> = {};
  let totalM = 0;
  if (msgs && msgs.length > 1) {
    const headers = msgs[0];
    const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
    for (const m of msgs.slice(1)) {
      const tagsStr = idx["WayTags"] !== undefined ? m[idx["WayTags"]] : "";
      const dist = idx["Distance"] !== undefined ? parseFloat(m[idx["Distance"]]) : 0;
      const tags = Object.fromEntries(tagsStr.split(" ").filter(t => t.includes("=")).map(t => t.split("=", 2) as [string, string]));
      const hw = tags["highway"] ?? "?";
      const sf = tags["surface"] ?? tags["tracktype"] ?? "";
      const key = sf ? `${hw}/${sf}` : hw;
      surfaceKm[key] = (surfaceKm[key] ?? 0) + dist / 1000;
      totalM += dist;
    }
  }

  const offroadM = Object.entries(surfaceKm)
    .filter(([k]) => k.startsWith("track") || k.startsWith("path"))
    .reduce((sum, [, v]) => sum + v, 0);
  const offRoadPct = totalM > 0 ? Math.round((offroadM / (totalM / 1000)) * 100) : 0;

  const coords = geojson.features[0].geometry.coordinates;

  // Save GPX
  const gpxParams = new URLSearchParams({ ...Object.fromEntries(params), format: "gpx" });
  const gpxRes = await fetch(`http://localhost:${PORT}/brouter?${gpxParams}`);
  const gpxDir = process.platform === "darwin" ? `${process.env.HOME}/Desktop` : `${process.env.HOME}/gpx`;
  const slug = name ? slugify(name) + "_" : "";
  const gpxFilename = `${slug}${Date.now()}.gpx`;
  const gpxPath = `${gpxDir}/${gpxFilename}`;
  let gpxText = await gpxRes.text();
  if (name) gpxText = gpxText.replace(/<name>[^<]*<\/name>/, `<name>${name}</name>`);
  await writeFile(gpxPath, gpxText);
  setTimeout(() => import("node:fs/promises").then(fs => fs.unlink(gpxPath).catch(() => {})), 30 * 60 * 1000);

  const gpxUrl = process.env.GPX_BASE_URL ? `${process.env.GPX_BASE_URL}/${gpxFilename}` : gpxPath;

  // Google Maps overview
  const step = Math.max(1, Math.floor(coords.length / 8));
  const sampled = coords.filter((_, i) => i % step === 0 || i === coords.length - 1);
  const waypoints = sampled.slice(1, -1).map(([lon, lat]) => `${lat},${lon}`).join("|");
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${fromLat},${fromLon}&destination=${toLat},${toLon}&waypoints=${waypoints}&travelmode=driving`;

  const detours = detectDetours(coords);

  return { distanceKm, timeMin, ascentM, surfaceBreakdown: surfaceKm, offRoadPct, gpxPath, gpxUrl, mapsUrl, detours };
}

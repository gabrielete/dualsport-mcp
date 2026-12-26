import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface TrackPoint {
  lat: number;
  lon: number;
  ele?: number;
}

export function parseTrackPoints(gpxText: string): TrackPoint[] {
  const points: TrackPoint[] = [];
  // Match trkpt in both attribute orders
  const trkptRe = /<trkpt\b[^>]*lat="([^"]+)"[^>]*lon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/g;
  let m;
  while ((m = trkptRe.exec(gpxText)) !== null) {
    const eleM = /<ele>([^<]+)<\/ele>/.exec(m[3]);
    points.push({
      lat: parseFloat(m[1]),
      lon: parseFloat(m[2]),
      ele: eleM ? parseFloat(eleM[1]) : undefined,
    });
  }
  return points;
}

export function buildGpx(points: TrackPoint[], name = "dualsport"): string {
  const trkpts = points
    .map(p => {
      const ele = p.ele !== undefined ? `<ele>${p.ele.toFixed(1)}</ele>` : "";
      return `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${ele}</trkpt>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="dualsport-mcp" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${name}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
}

function haversineKm(a: TrackPoint, b: TrackPoint): number {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const sinA = Math.sin(dLat / 2);
  const sinB = Math.sin(dLon / 2);
  const h = sinA * sinA + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sinB * sinB;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function nearestIdx(points: TrackPoint[], target: TrackPoint, start = 0): number {
  let best = start;
  let bestDist = Infinity;
  for (let i = start; i < points.length; i++) {
    const d = haversineKm(points[i], target);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return best;
}

export function gpxOutputDir(): string {
  return process.platform === "darwin"
    ? `${process.env.HOME}/Desktop`
    : `${process.env.HOME}/gpx`;
}

export function newGpxPath(tag = "route"): string {
  return path.join(gpxOutputDir(), `dualsport_${tag}_${Date.now()}.gpx`);
}

export function gpxUrl(filePath: string): string {
  const filename = path.basename(filePath);
  return process.env.GPX_BASE_URL ? `${process.env.GPX_BASE_URL}/${filename}` : filePath;
}

export function scheduleDelete(filePath: string): void {
  setTimeout(
    () => import("node:fs/promises").then(fs => fs.unlink(filePath).catch(() => {})),
    30 * 60 * 1000
  );
}

export async function cropGpxFile(
  gpxPath: string,
  from: TrackPoint,
  to: TrackPoint
): Promise<string> {
  const text = await readFile(gpxPath, "utf8");
  const pts = parseTrackPoints(text);
  const fromIdx = nearestIdx(pts, from);
  const toIdx = nearestIdx(pts, to, fromIdx);
  const outPath = newGpxPath("crop");
  await writeFile(outPath, buildGpx(pts.slice(fromIdx, toIdx + 1)));
  scheduleDelete(outPath);
  return outPath;
}

export async function joinGpxFiles(gpxPaths: string[]): Promise<string> {
  const all: TrackPoint[] = [];
  for (const p of gpxPaths) {
    all.push(...parseTrackPoints(await readFile(p, "utf8")));
  }
  const outPath = newGpxPath("joined");
  await writeFile(outPath, buildGpx(all));
  scheduleDelete(outPath);
  return outPath;
}

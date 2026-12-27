import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface TrackPoint {
  lat: number;
  lon: number;
  ele?: number;
}

export function parseTrackPoints(gpxText: string): TrackPoint[] {
  const points: TrackPoint[] = [];
  // Capture the full attribute string and inner content separately,
  // then extract lat/lon regardless of attribute order.
  const trkptRe = /<trkpt\b([^>]*?)>([\s\S]*?)<\/trkpt>/g;
  let m;
  while ((m = trkptRe.exec(gpxText)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const latM = /\blat="([^"]+)"/.exec(attrs);
    const lonM = /\blon="([^"]+)"/.exec(attrs);
    if (!latM || !lonM) continue;
    const eleM = /<ele>([^<]+)<\/ele>/.exec(inner);
    points.push({
      lat: parseFloat(latM[1]),
      lon: parseFloat(lonM[1]),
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

function slugify(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function newGpxPath(name = ""): string {
  const slug = name ? slugify(name) + "_" : "";
  return path.join(gpxOutputDir(), `${slug}${Date.now()}.gpx`);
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
  to: TrackPoint,
  name = ""
): Promise<string> {
  const text = await readFile(gpxPath, "utf8");
  const pts = parseTrackPoints(text);
  if (pts.length === 0) throw new Error(`cropGpx: no track points found in ${gpxPath}`);
  const fromIdx = nearestIdx(pts, from);
  const toIdx = nearestIdx(pts, to, fromIdx);
  const cropped = pts.slice(fromIdx, toIdx + 1);
  process.stderr.write(`cropGpx: ${pts.length} pts → kept ${cropped.length} (idx ${fromIdx}–${toIdx})\n`);
  const outPath = newGpxPath(name);
  await writeFile(outPath, buildGpx(cropped, name || "dualsport"));
  scheduleDelete(outPath);
  return outPath;
}

export async function joinGpxFiles(gpxPaths: string[], name = ""): Promise<string> {
  const all: TrackPoint[] = [];
  for (const p of gpxPaths) {
    const pts = parseTrackPoints(await readFile(p, "utf8"));
    if (pts.length === 0) throw new Error(`joinGpx: no track points found in ${p}`);
    process.stderr.write(`joinGpx: ${p} → ${pts.length} pts\n`);
    all.push(...pts);
  }
  const outPath = newGpxPath(name);
  await writeFile(outPath, buildGpx(all, name || "dualsport"));
  scheduleDelete(outPath);
  process.stderr.write(`joinGpx: wrote ${all.length} total pts to ${outPath}\n`);
  return outPath;
}

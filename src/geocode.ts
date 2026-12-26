interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
}

export interface GeoPoint {
  lat: number;
  lon: number;
  label: string;
}

/** Resuelve "Ayamonte" o "37.4,-6.1" a coordenadas. */
export async function geocode(input: string): Promise<GeoPoint> {
  // Si ya es "lat,lon"
  const match = input.match(/^(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)$/);
  if (match) {
    return { lat: parseFloat(match[1]), lon: parseFloat(match[2]), label: input };
  }

  const cc = process.env.NOMINATIM_COUNTRYCODES ? `&countrycodes=${process.env.NOMINATIM_COUNTRYCODES}` : "";
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(input)}&format=json&limit=1${cc}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "dualsport-mcp/0.1" },
  });
  if (!res.ok) throw new Error(`Nominatim error ${res.status}`);
  const results = await res.json() as NominatimResult[];
  if (!results.length) throw new Error(`No se encontró: ${input}`);

  return {
    lat: parseFloat(results[0].lat),
    lon: parseFloat(results[0].lon),
    label: results[0].display_name.split(",").slice(0, 2).join(",").trim(),
  };
}

# dualsport-mcp

MCP server that calculates offroad motorcycle routes using real OpenStreetMap data. Prefers dirt tracks over gravel over paved roads. When dead-end detours are detected, Claude uses the GPX manipulation tools to splice in a road bypass automatically.

Works with Claude Code (local) and Claude.ai (remote via HTTP).

---

## How it works

- **BRouter** does the actual routing using OSM data with a custom `dualsport.brf` cost profile
- **Nominatim** geocodes place names to coordinates
- The MCP exposes five tools and injects server-level instructions so Claude knows how to combine them
- Routes are returned as GPX + a summary with distance, time, ascent, surface breakdown and offroad %

### Detour handling

OSM sometimes has dead-ends that force a route to travel many km to advance a short distance. When `routeOffroad` reports detours, Claude automatically:

1. Calls `routeRoad` to get a road-friendly bypass for the dead-end section
2. Calls `cropGpx` twice to split the main track before and after the detour
3. Calls `joinGpx` to merge the pieces into a clean final track

---

## Requirements

- Node.js 22+
- Java 21+
- BRouter 1.7.11

---

## Installation

### 1. Clone this repo

```bash
git clone https://github.com/gabrielete/dualsport-mcp
cd dualsport-mcp
npm install
```

### 2. Install BRouter

```bash
mkdir -p ~/.brouter
cd ~/.brouter
curl -L https://brouter.de/brouter_bin/brouter-1.7.11.zip -o brouter.zip
unzip brouter.zip
```

### 3. Copy the routing profile

```bash
cp /path/to/dualsport-mcp/profiles/dualsport.brf ~/.brouter/brouter-1.7.11/profiles2/
```

> The profile prefers `highway=track` (cost 1.0) over secondary roads (4.0), penalizes sand/mud, blocks motorways and cycling infrastructure.

### 4. Download OSM segments for your area

BRouter uses 5°×5° tiles. Download the ones you need:

```bash
mkdir -p ~/.brouter/segments4
# Example: Spain/Portugal tile
curl https://brouter.de/brouter/segments4/W10_N35.rd5 -o ~/.brouter/segments4/W10_N35.rd5
```

Or let the MCP download them automatically on first use with the `downloadSegments` tool.

---

## Configuration

Copy `.env.example` to `.env` and edit as needed:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `GPX_BASE_URL` | _(local path)_ | Public URL where GPX files are served |
| `MCP_API_KEY` | _(none)_ | Bearer token to protect the HTTP endpoint |
| `NOMINATIM_COUNTRYCODES` | _(worldwide)_ | Restrict geocoding, e.g. `es,pt` |

---

## Usage

### Local (Claude Code)

Register the MCP in Claude Code:

```bash
claude mcp add dualsport -- /path/to/node /path/to/dualsport-mcp/src/mcp.ts
```

Then just ask Claude:

> "Plan a dual sport route from Seville to Ayamonte"

### Remote (Claude.ai)

Run the HTTP server:

```bash
MCP_API_KEY=yourkey GPX_BASE_URL=https://yourdomain.com/gpx node src/mcp-http.ts
```

Or as a systemd service (see below), then add it in Claude.ai → Settings → Integrations:

- **URL**: `https://yourdomain.com/mcp`
- **Header**: `Authorization: Bearer yourkey`

#### Systemd service

```ini
[Unit]
Description=Dualsport MCP HTTP Server
After=network.target

[Service]
Type=simple
User=youruser
WorkingDirectory=/home/youruser/dualsport-mcp
ExecStart=/usr/bin/node src/mcp-http.ts
Restart=on-failure
Environment=MCP_API_KEY=yourkey
Environment=GPX_BASE_URL=https://yourdomain.com/gpx

[Install]
WantedBy=multi-user.target
```

#### Caddy reverse proxy

```
yourdomain.com {
    handle /gpx/* {
        root * /home/youruser
        file_server
    }
    reverse_proxy /mcp localhost:3456
}
```

---

## Tools

### `routeOffroad`

Calculates a dual sport route between two points.

| Parameter | Type | Description |
|---|---|---|
| `from` | string | Origin: place name or `"lat,lon"` |
| `to` | string | Destination: place name or `"lat,lon"` |

Returns distance, estimated time, ascent, surface breakdown, offroad %, GPX path and Google Maps overview link. Also returns a list of detours for Claude to fix with the tools below.

### `routeRoad`

Calculates a road-friendly bypass between two coordinates (uses `car-eco` profile).

| Parameter | Type | Description |
|---|---|---|
| `from` | string | `"lat,lon"` of bypass start |
| `to` | string | `"lat,lon"` of bypass end |

### `cropGpx`

Extracts the portion of a GPX track between two coordinates (nearest-point match).

| Parameter | Type | Description |
|---|---|---|
| `gpxPath` | string | Local path to the GPX file |
| `from` | string | `"lat,lon"` of section start |
| `to` | string | `"lat,lon"` of section end |

### `joinGpx`

Concatenates multiple GPX files into one track.

| Parameter | Type | Description |
|---|---|---|
| `gpxPaths` | string[] | Ordered list of GPX file paths |

### `downloadSegments`

Pre-downloads the OSM tile for a given location.

| Parameter | Type | Description |
|---|---|---|
| `location` | string | Place name or coordinates |

---

## Example session

> **User:** Plan an offroad route from Castilleja de Guzmán to the Puente de los Alemanes near Nerva — the old railway bridge by the dam.

**Claude** calls `routeOffroad("Castilleja de Guzmán", "37.70645,-6.47910")` and gets:

```
Castilleja de Guzmán → 37.70645,-6.47910
Distance: 79.2 km | Est. time: 97 min | Ascent: +1084m
Offroad: 93%

Surface:
track/grade2: 32.1km (41%)
track/grade3: 18.4km (23%)
path: 10.9km (14%)
unclassified: 5.0km (6%)
...

GPX path: /home/gabrielete/gpx/dualsport_route_1751234567890.gpx
GPX URL: https://dual-sport.gabrielete.com/gpx/dualsport_route_1751234567890.gpx
Map: https://www.google.com/maps/dir/...

Detours detected (fix with routeRoad + cropGpx + joinGpx):
  - mid: 37.69441,-6.49832 · 4.5km to advance 1.6km
```

A detour of 4.5 km to advance 1.6 km near the end of the route — a classic OSM dead-end on the old mine railway. Claude fixes it automatically:

1. `routeRoad("37.68950,-6.50100", "37.70100,-6.48300")` → road bypass GPX (3.1 km via A-476)
2. `cropGpx(mainGpx, "Castilleja de Guzmán", "37.68950,-6.50100")` → offroad section before detour
3. `cropGpx(mainGpx, "37.70100,-6.48300", "37.70645,-6.47910")` → final approach on the old railway track
4. `joinGpx([before, bypass, final])` → clean combined route

**Claude replies:**

> Route ready: 76.5 km, 93% offroad, +999m ascent.
>
> The last few kilometres follow the old Peña del Hierro–Castillo mine railway from the east, arriving at the bridge on foot. Leave the bike at **37.70645, −6.47910** — the east end of the Puente de los Alemanes. The bridge is ~140 m long, stone arches, no railings; cross on foot.
>
> **GPX:** https://dual-sport.gabrielete.com/gpx/dualsport_joined_1751234599123.gpx
> **Map:** https://www.google.com/maps/dir/...

---

## Routing profile

The `dualsport.brf` profile costs:

| Highway type | Cost | Notes |
|---|---|---|
| `track` | 1.0 | Preferred |
| `unclassified` | 2.5 | |
| `residential` | 6.0 | Penalized to avoid urban streets |
| `tertiary` | 3.0 | |
| `secondary` | 4.0 | |
| `primary` | 8.0 | Last resort |
| `cycleway` / `footway` | ∞ | Blocked |
| `motorway` | ∞ | Blocked |

Surface penalties apply on top: sand/mud ×2.0, grass ×1.3, grade4 ×1.4, grade5 ×2.0.

---

## Notes

- GPX files are deleted automatically after 30 minutes
- OSM track topology gaps cause occasional detours that cannot be fixed algorithmically — Claude will attempt to splice in a road bypass; if that also fails, edit the GPX in [gpx.studio](https://gpx.studio)
- Geocoding can be restricted to specific countries via `NOMINATIM_COUNTRYCODES`

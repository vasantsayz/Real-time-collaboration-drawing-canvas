# Drafting Room — Real-Time Collaborative Drawing Canvas

A multi-user drawing canvas where everyone in a room sees each other's
strokes and cursors live, as if sketching on the same sheet of paper.

**Stack:** Python (FastAPI + native WebSockets) for the real-time server,
and vanilla HTML5 Canvas + JavaScript for the frontend — no build step,
no framework, the whole app is one FastAPI service.

## Features

- **Live collaborative drawing** — every stroke streams point-by-point over
  a WebSocket to all other clients in the room, in near real time.
- **Room-based sessions** — create a new sheet (random 5-character code) or
  join an existing one; shareable invite link (`?room=CODE`).
- **Late-join replay** — joining an in-progress room sends the full stroke
  history so your canvas matches everyone else's exactly.
- **Live cursors** — see collaborators' pen tips move across the sheet in
  their assigned marker color, labeled with their name.
- **Presence bar** — avatar chips for everyone currently in the room.
- **Tools** — 6-color marker palette, adjustable brush size, eraser, undo
  (removes your own last stroke for everyone), and clear sheet.
- **Resilient** — normalized (0–1) coordinates keep drawings aligned across
  different screen sizes; auto-reconnect on dropped connections.

## Architecture

```
main.py            FastAPI app: WebSocket room manager + static file server
static/index.html  Landing screen + studio shell
static/styles.css  Design system ("drafting table at night")
static/app.js       Canvas rendering, pointer input, WebSocket client
```

Each room is held in memory on the server as a list of strokes and a map of
connected clients. Draw events are broadcast to everyone else in the room;
the sender already rendered its own stroke optimistically, so there's no
round-trip latency for your own drawing.

### WebSocket protocol (`/ws/{room_id}`)

| Message         | Direction       | Payload                                             |
|-----------------|-----------------|------------------------------------------------------|
| `init`          | server → client | your identity, current users, full stroke history    |
| `user_join` / `user_leave` | server → client | presence changes                           |
| `stroke_start`  | both            | new stroke id, color, size, tool, first point         |
| `stroke_point`  | both            | append a point to a stroke                            |
| `stroke_end`    | both            | stroke finished                                       |
| `cursor`        | both            | live pointer position                                 |
| `clear`         | both            | wipe the sheet for everyone                           |
| `undo`          | client → server | remove your own most recent stroke                    |

## Run locally

```bash
pip install -r requirements.txt
uvicorn main:app --reload
```

Open `http://localhost:8000`. Open a second browser tab/window to test
collaboration with yourself, or share your local network IP with someone
else on the same network.

## Deploy

This is a single Python service (no separate frontend build/deploy needed).

### Render (recommended — `render.yaml` included)

1. Push this repo to GitHub.
2. On [render.com](https://render.com), **New → Blueprint**, point it at the repo.
   It will read `render.yaml` and configure the service automatically.
3. Deploy. Render gives you a public `https://your-app.onrender.com` URL —
   WebSockets work out of the box over `wss://`.

### Railway / Fly.io / Heroku-style platforms

A `Procfile` is included:
```
web: uvicorn main:app --host 0.0.0.0 --port $PORT
```
Push the repo and connect it in the platform's dashboard — no extra config
needed beyond installing `requirements.txt`.

### Any VM / VPS

```bash
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 80
```
Put it behind Nginx/Caddy with TLS if exposing publicly, so the frontend
can use `wss://`.

## Notes / possible extensions

- Room state is in-memory only (resets on server restart / when the last
  person leaves a room). Swapping in Redis would make it durable and let
  you run multiple server instances behind a load balancer.
- Undo currently only removes your own last stroke; a full undo/redo stack
  per user would be a natural next step.
- Export-to-PNG is easy to add client-side via `canvas.toBlob()`.

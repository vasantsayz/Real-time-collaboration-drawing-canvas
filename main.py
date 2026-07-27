"""
Real-Time Collaborative Drawing Canvas — backend
FastAPI + WebSockets. Each "room" holds an in-memory list of strokes and a
set of connected clients. New joiners receive the full history so the
canvas replays exactly as it stands. All draw/cursor/clear/undo events are
fanned out to every other client in the room in real time.
"""

import json
import random
import string
import uuid
from typing import Dict, List

try:
    from fastapi import FastAPI, WebSocket, WebSocketDisconnect
except Exception:  # pragma: no cover - fallback for editor/linter environments
    # Provide lightweight stubs so linters/type-checkers don't error when
    # FastAPI isn't installed in the environment. These stubs are only used
    # when the real package is unavailable and should not be relied on at
    # runtime for a production server.
    from typing import Any

    class FastAPI:  # type: ignore
        def __init__(self, *args, **kwargs):
            pass

        def websocket(self, path: str):  # pragma: no cover
            def decorator(func):
                return func
            return decorator

        def get(self, path: str):  # pragma: no cover
            def decorator(func):
                return func
            return decorator

        def mount(self, *args, **kwargs):
            return None

    class WebSocket:  # type: ignore
        async def accept(self):
            return None

        async def receive_text(self) -> str:
            return ""

        async def send_text(self, data: str):
            return None

    class WebSocketDisconnect(Exception):
        pass
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

app = FastAPI(title="Collaborative Drawing Canvas")

# Marker palette — also doubles as the auto-assigned identity color for
# each collaborator (see design rationale in static/styles.css).
PALETTE = ["#00B4D8", "#E63988", "#FFB627", "#A8D14A", "#8B7FD4", "#FF6B4A"]


class Room:
    def __init__(self, room_id: str):
        self.room_id = room_id
        self.strokes: List[dict] = []          # persisted drawing history
        self.clients: Dict[str, WebSocket] = {}  # user_id -> socket
        self.users: Dict[str, dict] = {}        # user_id -> {name, color}

    def next_color(self) -> str:
        used = {u["color"] for u in self.users.values()}
        for c in PALETTE:
            if c not in used:
                return c
        return random.choice(PALETTE)

    async def broadcast(self, message: dict, exclude: str = None):
        dead = []
        payload = json.dumps(message)
        for uid, ws in self.clients.items():
            if uid == exclude:
                continue
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(uid)
        for uid in dead:
            self.clients.pop(uid, None)
            self.users.pop(uid, None)


rooms: Dict[str, Room] = {}


def get_room(room_id: str) -> Room:
    if room_id not in rooms:
        rooms[room_id] = Room(room_id)
    return rooms[room_id]


@app.websocket("/ws/{room_id}")
async def websocket_endpoint(websocket: WebSocket, room_id: str):
    await websocket.accept()
    room = get_room(room_id)

    user_id = str(uuid.uuid4())[:8]

    try:
        first = await websocket.receive_text()
        join = json.loads(first)
        name = (join.get("name") or "Guest").strip()[:24] or "Guest"
    except Exception:
        name = "Guest"

    color = room.next_color()
    room.clients[user_id] = websocket
    room.users[user_id] = {"name": name, "color": color}

    # Send the new client its identity plus full room state.
    await websocket.send_text(json.dumps({
        "type": "init",
        "you": {"id": user_id, "name": name, "color": color},
        "users": [{"id": uid, **u} for uid, u in room.users.items()],
        "strokes": room.strokes,
    }))

    await room.broadcast({
        "type": "user_join",
        "user": {"id": user_id, "name": name, "color": color},
    }, exclude=user_id)

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            mtype = msg.get("type")

            if mtype == "stroke_start":
                stroke = {
                    "id": msg["strokeId"],
                    "userId": user_id,
                    "color": msg.get("color", "#2B2A28"),
                    "size": msg.get("size", 4),
                    "tool": msg.get("tool", "pen"),
                    "points": [msg["point"]],
                }
                room.strokes.append(stroke)
                await room.broadcast({**msg, "userId": user_id}, exclude=user_id)

            elif mtype == "stroke_point":
                for s in reversed(room.strokes):
                    if s["id"] == msg["strokeId"]:
                        s["points"].append(msg["point"])
                        break
                await room.broadcast({**msg, "userId": user_id}, exclude=user_id)

            elif mtype == "stroke_end":
                await room.broadcast({**msg, "userId": user_id}, exclude=user_id)

            elif mtype == "cursor":
                await room.broadcast({
                    "type": "cursor", "userId": user_id,
                    "x": msg.get("x"), "y": msg.get("y"),
                }, exclude=user_id)

            elif mtype == "clear":
                room.strokes = []
                await room.broadcast({"type": "clear"}, exclude=user_id)

            elif mtype == "undo":
                # Remove this user's most recent stroke.
                for i in range(len(room.strokes) - 1, -1, -1):
                    if room.strokes[i]["userId"] == user_id:
                        removed_id = room.strokes[i]["id"]
                        del room.strokes[i]
                        await room.broadcast({
                            "type": "undo", "strokeId": removed_id,
                        }, exclude=user_id)
                        break

    except WebSocketDisconnect:
        pass
    finally:
        room.clients.pop(user_id, None)
        room.users.pop(user_id, None)
        await room.broadcast({"type": "user_leave", "id": user_id})
        if not room.clients:
            rooms.pop(room_id, None)


@app.get("/api/new-room")
async def new_room():
    code = "".join(random.choices(string.ascii_uppercase + string.digits, k=5))
    while code in rooms:
        code = "".join(random.choices(string.ascii_uppercase + string.digits, k=5))
    return {"room": code}


# --- Static frontend -------------------------------------------------------
app.mount("/static", StaticFiles(directory="static"), name="static")


@app.get("/")
async def index():
    return FileResponse("static/index.html")

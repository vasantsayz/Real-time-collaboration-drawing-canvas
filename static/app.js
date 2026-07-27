// ===========================================================
// Drafting Room — client
// Draws locally first (optimistic), then streams normalized
// [0..1] points over a WebSocket so every collaborator's sheet
// stays pixel-identical regardless of their screen size.
// ===========================================================

const PALETTE = ["#00B4D8", "#E63988", "#FFB627", "#A8D14A", "#8B7FD4", "#FF6B4A"];

const landing = document.getElementById("landing");
const studio = document.getElementById("studio");
const nameInput = document.getElementById("nameInput");
const codeInput = document.getElementById("codeInput");
const createBtn = document.getElementById("createBtn");
const joinBtn = document.getElementById("joinBtn");
const landingError = document.getElementById("landingError");

const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const cursorLayer = document.getElementById("cursorLayer");
const roomCodeEl = document.getElementById("roomCode");
const copyLinkBtn = document.getElementById("copyLink");
const colorGroup = document.getElementById("colorGroup");
const sizeRange = document.getElementById("sizeRange");
const penBtn = document.getElementById("penBtn");
const eraserBtn = document.getElementById("eraserBtn");
const undoBtn = document.getElementById("undoBtn");
const clearBtn = document.getElementById("clearBtn");
const presenceEl = document.getElementById("presence");
const connStatus = document.getElementById("connStatus");

let ws = null;
let me = null;               // {id, name, color}
let users = {};               // id -> {name, color}
let strokes = [];             // full local stroke history (for redraw on resize)
let activeStroke = null;      // stroke currently being drawn by me
let currentTool = "pen";
let currentColor = PALETTE[2];
let currentSize = 5;
let remoteCursors = {};       // id -> DOM element

// ---------- landing ----------

function showLandingError(msg) {
  landingError.textContent = msg;
  landingError.hidden = false;
}

createBtn.addEventListener("click", async () => {
  const name = nameInput.value.trim();
  if (!name) return showLandingError("Enter a name first.");
  createBtn.disabled = true;
  try {
    const res = await fetch("/api/new-room");
    const data = await res.json();
    enterRoom(data.room, name);
  } catch (e) {
    showLandingError("Couldn't reach the server. Try again.");
    createBtn.disabled = false;
  }
});

joinBtn.addEventListener("click", () => {
  const name = nameInput.value.trim();
  const code = codeInput.value.trim().toUpperCase();
  if (!name) return showLandingError("Enter a name first.");
  if (!code) return showLandingError("Enter a room code.");
  enterRoom(code, name);
});

// Support ?room=XXXXX in the URL for shared invite links.
const urlParams = new URLSearchParams(location.search);
const prefillRoom = urlParams.get("room");
if (prefillRoom) codeInput.value = prefillRoom.toUpperCase();

function enterRoom(roomId, name) {
  landing.hidden = true;
  studio.hidden = false;
  roomCodeEl.textContent = roomId;
  history.replaceState(null, "", `?room=${roomId}`);
  connect(roomId, name);
  resizeCanvas();
}

// ---------- websocket ----------

function connect(roomId, name) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws/${roomId}`);

  ws.addEventListener("open", () => {
    ws.send(JSON.stringify({ name }));
    connStatus.textContent = "connected";
    connStatus.classList.add("ok");
  });

  ws.addEventListener("close", () => {
    connStatus.textContent = "disconnected — trying to reconnect…";
    connStatus.classList.remove("ok");
    setTimeout(() => connect(roomId, name), 1500);
  });

  ws.addEventListener("message", (evt) => handleMessage(JSON.parse(evt.data)));
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function handleMessage(msg) {
  switch (msg.type) {
    case "init":
      me = msg.you;
      users = {};
      msg.users.forEach(u => users[u.id] = u);
      strokes = msg.strokes;
      currentColor = me.color;
      buildColorSwatches();
      renderAll();
      renderPresence();
      break;

    case "user_join":
      users[msg.user.id] = { name: msg.user.name, color: msg.user.color };
      renderPresence();
      break;

    case "user_leave":
      delete users[msg.id];
      renderPresence();
      removeCursor(msg.id);
      break;

    case "stroke_start": {
      const s = { id: msg.strokeId, userId: msg.userId, color: msg.color, size: msg.size, tool: msg.tool, points: [msg.point] };
      strokes.push(s);
      drawSegment(s, s.points[0], s.points[0]);
      break;
    }
    case "stroke_point": {
      const s = strokes.find(s => s.id === msg.strokeId);
      if (!s) break;
      const prev = s.points[s.points.length - 1];
      s.points.push(msg.point);
      drawSegment(s, prev, msg.point);
      break;
    }
    case "stroke_end":
      break;

    case "cursor":
      showRemoteCursor(msg.userId, msg.x, msg.y);
      break;

    case "clear":
      strokes = [];
      clearCanvas();
      break;

    case "undo":
      strokes = strokes.filter(s => s.id !== msg.strokeId);
      renderAll();
      break;
  }
}

// ---------- canvas ----------

function resizeCanvas() {
  const wrap = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.min(wrap.clientWidth - 48, 1100);
  const h = Math.min(wrap.clientHeight - 48, 720);
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderAll();
}
window.addEventListener("resize", resizeCanvas);

function cssSize() {
  return { w: canvas.clientWidth, h: canvas.clientHeight };
}

function toPixel(pt) {
  const { w, h } = cssSize();
  return { x: pt.x * w, y: pt.y * h };
}

function clearCanvas() {
  const { w, h } = cssSize();
  ctx.clearRect(0, 0, w, h);
}

function renderAll() {
  clearCanvas();
  for (const s of strokes) drawFullStroke(s);
}

function drawFullStroke(s) {
  if (s.points.length === 1) {
    drawSegment(s, s.points[0], s.points[0]);
    return;
  }
  for (let i = 1; i < s.points.length; i++) {
    drawSegment(s, s.points[i - 1], s.points[i]);
  }
}

function drawSegment(stroke, from, to) {
  const a = toPixel(from);
  const b = toPixel(to);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.size;
  if (stroke.tool === "eraser") {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "rgba(0,0,0,1)";
  } else {
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = stroke.color;
  }
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  if (from.x === to.x && from.y === to.y) {
    ctx.beginPath();
    ctx.arc(a.x, a.y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fillStyle = stroke.tool === "eraser" ? "rgba(0,0,0,1)" : stroke.color;
    ctx.fill();
  }
}

function normPoint(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
  };
}

// ---------- pointer input ----------

let drawing = false;

canvas.addEventListener("pointerdown", (e) => {
  drawing = true;
  canvas.setPointerCapture(e.pointerId);
  const pt = normPoint(e.clientX, e.clientY);
  const strokeId = crypto.randomUUID();
  activeStroke = { id: strokeId, userId: me.id, color: currentColor, size: currentSize, tool: currentTool, points: [pt] };
  strokes.push(activeStroke);
  drawSegment(activeStroke, pt, pt);
  send({ type: "stroke_start", strokeId, color: currentColor, size: currentSize, tool: currentTool, point: pt });
});

canvas.addEventListener("pointermove", (e) => {
  const pt = normPoint(e.clientX, e.clientY);
  send({ type: "cursor", x: pt.x, y: pt.y });
  if (!drawing || !activeStroke) return;
  const prev = activeStroke.points[activeStroke.points.length - 1];
  activeStroke.points.push(pt);
  drawSegment(activeStroke, prev, pt);
  send({ type: "stroke_point", strokeId: activeStroke.id, point: pt });
});

function endStroke(e) {
  if (!drawing) return;
  drawing = false;
  if (activeStroke) send({ type: "stroke_end", strokeId: activeStroke.id });
  activeStroke = null;
}
canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);
canvas.addEventListener("pointerleave", endStroke);

// ---------- toolbar ----------

function buildColorSwatches() {
  colorGroup.innerHTML = "";
  PALETTE.forEach((c) => {
    const b = document.createElement("button");
    b.className = "swatch" + (c === currentColor ? " active" : "");
    b.style.background = c;
    b.addEventListener("click", () => {
      currentColor = c;
      currentTool = "pen";
      [...colorGroup.children].forEach(ch => ch.classList.remove("active"));
      b.classList.add("active");
      penBtn.classList.add("active");
      eraserBtn.classList.remove("active");
    });
    colorGroup.appendChild(b);
  });
}

sizeRange.addEventListener("input", () => currentSize = Number(sizeRange.value));

penBtn.addEventListener("click", () => {
  currentTool = "pen";
  penBtn.classList.add("active");
  eraserBtn.classList.remove("active");
});
eraserBtn.addEventListener("click", () => {
  currentTool = "eraser";
  eraserBtn.classList.add("active");
  penBtn.classList.remove("active");
});

undoBtn.addEventListener("click", () => send({ type: "undo" }));
clearBtn.addEventListener("click", () => {
  if (confirm("Clear the whole sheet for everyone?")) send({ type: "clear" });
});

copyLinkBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(location.href);
  copyLinkBtn.textContent = "copied!";
  setTimeout(() => copyLinkBtn.textContent = "copy link", 1200);
});

// ---------- presence & remote cursors ----------

function initials(name) {
  return name.trim().split(/\s+/).map(p => p[0]).slice(0, 2).join("").toUpperCase();
}

function renderPresence() {
  presenceEl.innerHTML = "";
  Object.entries(users).forEach(([id, u]) => {
    const chip = document.createElement("div");
    chip.className = "presence-chip";
    chip.style.background = u.color;
    chip.title = u.name + (id === me?.id ? " (you)" : "");
    chip.textContent = initials(u.name);
    presenceEl.appendChild(chip);
  });
}

function showRemoteCursor(userId, x, y) {
  const u = users[userId];
  if (!u) return;
  let el = remoteCursors[userId];
  if (!el) {
    el = document.createElement("div");
    el.className = "remote-cursor";
    el.innerHTML = `<div class="remote-cursor-dot" style="background:${u.color}"></div>
                     <div class="remote-cursor-tag" style="background:${u.color}">${u.name}</div>`;
    cursorLayer.appendChild(el);
    remoteCursors[userId] = el;
  }
  const { w, h } = cssSize();
  el.style.left = (x * w) + "px";
  el.style.top = (y * h) + "px";
}

function removeCursor(userId) {
  const el = remoteCursors[userId];
  if (el) { el.remove(); delete remoteCursors[userId]; }
}

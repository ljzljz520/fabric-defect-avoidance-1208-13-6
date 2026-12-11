'use strict';

// UI: draw the fabric roll and pattern pieces, let the user drag pieces, and on
// every move re-run the WASM core to find which spots truly land inside each
// piece. Spots inside a piece are highlighted inside the piece; holes and the
// selvage are respected by the engine, not by the renderer.

const M = window.FabModel;
const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const stage = document.getElementById('stage');

let engine = null;
let sample = null;
let placements = {};      // pieceId -> {x,y,rotation}
let view = { scale: 0.62, ox: 0, oy: 0 };
let active = null;        // active piece id
let drag = null;          // {id, offX, offY}
let lastResult = null;    // {pieceId -> {area, spots:[{id,area}]}}
let hitBySpot = new Map();// spotId -> total area across pieces (for colouring)

function toScreen(x, y) {
  return [view.ox + x * view.scale, view.oy + y * view.scale];
}
function toWorld(sx, sy) {
  return [(sx - view.ox) / view.scale, (sy - view.oy) / view.scale];
}

function resize() {
  const r = stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.floor(r.width * dpr);
  cv.height = Math.floor(r.height * dpr);
  cv.style.width = r.width + 'px';
  cv.style.height = r.height + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  layoutView(r.width, r.height);
  draw();
}

function layoutView(w, h) {
  const pad = 40;
  const sx = (w - pad * 2) / sample.roll.width;
  const sy = (h - pad * 2) / sample.roll.height;
  view.scale = Math.min(sx, sy);
  view.ox = (w - sample.roll.width * view.scale) / 2;
  view.oy = (h - sample.roll.height * view.scale) / 2;
}

function pathRing(ring, close = true) {
  ctx.beginPath();
  const [sx, sy] = toScreen(ring[0], ring[1]);
  ctx.moveTo(sx, sy);
  for (let i = 2; i < ring.length; i += 2) {
    const [x, y] = toScreen(ring[i], ring[i + 1]);
    ctx.lineTo(x, y);
  }
  if (close) ctx.closePath();
}

function geometryFor(pieceId) {
  const piece = sample.pieces.find((p) => p.id === pieceId);
  const pl = placements[pieceId];
  return M.placedGeometry(piece, pl);
}

function draw() {
  const w = cv.width / (window.devicePixelRatio || 1);
  const h = cv.height / (window.devicePixelRatio || 1);
  ctx.clearRect(0, 0, w, h);

  // Roll.
  const [rx, ry] = toScreen(0, 0);
  const rw = sample.roll.width * view.scale;
  const rh = sample.roll.height * view.scale;
  ctx.fillStyle = '#2b3138';
  ctx.fillRect(rx, ry, rw, rh);
  ctx.strokeStyle = '#4a525c';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(rx, ry, rw, rh);

  // Spots on the cloth.
  const spotById = new Map(sample.spots.map((s) => [s.id, s]));
  for (const s of sample.spots) {
    const [sx, sy] = toScreen(s.x, s.y);
    const rr = Math.max(1.5, s.radius * view.scale);
    const onCloth = s.x >= 0 && s.y >= 0 && s.x <= sample.roll.width && s.y <= sample.roll.height;
    ctx.beginPath();
    ctx.arc(sx, sy, rr, 0, Math.PI * 2);
    if (!onCloth) {
      ctx.fillStyle = 'rgba(120,120,130,0.35)';
    } else {
      ctx.fillStyle = 'rgba(210,120,120,0.55)';
    }
    ctx.fill();
  }

  // Pieces.
  for (const piece of sample.pieces) {
    const geo = geometryFor(piece.id);
    // Outer fill.
    pathRing(geo.outer);
    ctx.fillStyle = piece.id === active ? 'rgba(77,163,255,0.13)' : 'rgba(160,175,195,0.09)';
    ctx.fill('evenodd');
    // Stroke outer.
    pathRing(geo.outer);
    ctx.strokeStyle = piece.id === active ? '#4da3ff' : '#8a94a3';
    ctx.lineWidth = piece.id === active ? 2.5 : 1.5;
    ctx.stroke();
    // Holes: fill with stage colour to punch them visually.
    for (const hole of geo.holes) {
      pathRing(hole);
      ctx.fillStyle = '#14161a';
      ctx.fill();
      pathRing(hole);
      ctx.strokeStyle = piece.id === active ? '#2f6da8' : '#5b6472';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  // Contamination: shade the part of each caught spot that lies in a piece.
  // The engine gives exact area; for the visual we clip a disk to the piece
  // path (outer minus holes) and fill it, which is faithful to the geometry.
  if (lastResult) {
    ctx.save();
    for (const piece of sample.pieces) {
      const res = lastResult[piece.id];
      if (!res || res.spots.length === 0) continue;
      const geo = geometryFor(piece.id);
      for (const hit of res.spots) {
        const s = spotById.get(hit.id);
        if (!s) continue;
        ctx.save();
        // Build a clipping path of the piece (outer + holes, evenodd).
        ctx.beginPath();
        addRingPath(geo.outer);
        for (const hole of geo.holes) addRingPath(hole);
        ctx.clip('evenodd');
        // Fill the disk in warning colour.
        const [cx, cy] = toScreen(s.x, s.y);
        ctx.beginPath();
        ctx.arc(cx, cy, s.radius * view.scale, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,80,80,0.7)';
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // Labels.
  ctx.font = '12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  for (const piece of sample.pieces) {
    const geo = geometryFor(piece.id);
    let cx = 0, cy = 0;
    for (let i = 0; i < geo.outer.length; i += 2) { cx += geo.outer[i]; cy += geo.outer[i + 1]; }
    const n = geo.outer.length / 2;
    const [sx, sy] = toScreen(cx / n, cy / n);
    ctx.fillStyle = piece.id === active ? '#cfe3ff' : '#9aa0a8';
    ctx.fillText(piece.label, sx, sy);
  }
}

function addRingPath(ring) {
  const [sx, sy] = toScreen(ring[0], ring[1]);
  ctx.moveTo(sx, sy);
  for (let i = 2; i < ring.length; i += 2) {
    const [x, y] = toScreen(ring[i], ring[i + 1]);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// Run the engine over the current placements and update UI.
function recompute() {
  engine.reset();
  const indexOf = new Map();
  for (const piece of sample.pieces) {
    const geo = geometryFor(piece.id);
    indexOf.set(piece.id, engine.addPiece(geo));
  }
  engine.addSpots(sample.spots);
  const out = engine.sweep();

  // Group caught pairs by piece.
  const byPiece = {};
  for (const piece of sample.pieces) byPiece[piece.id] = { area: 0, spots: [] };
  for (let i = 0; i < out.pairCount; ++i) {
    const spotId = out.caughtSpot[i];
    const pieceIndex = out.caughtPiece[i];
    // Map engine piece index back to piece id (same order as insertion).
    const piece = sample.pieces[pieceIndex];
    if (!piece) continue;
    byPiece[piece.id].spots.push({ id: spotId });
  }
  // Areas come straight from the engine, keyed by insertion index.
  for (let i = 0; i < out.pieces.length; ++i) {
    const piece = sample.pieces[i];
    byPiece[piece.id].area = out.pieces[i].area;
  }
  lastResult = byPiece;
  hitBySpot = new Map();
  let totalArea = 0;
  let totalHits = 0;
  for (const piece of sample.pieces) {
    const r = byPiece[piece.id];
    totalArea += r.area;
    totalHits += r.spots.length;
  }
  updateSidebar(totalArea, totalHits);
}

function updateSidebar(totalArea, totalHits) {
  if (totalArea === undefined) {
    totalArea = 0;
    totalHits = 0;
    for (const piece of sample.pieces) {
      totalArea += lastResult[piece.id].area;
      totalHits += lastResult[piece.id].spots.length;
    }
  }
  document.getElementById('m-area').textContent = totalArea.toFixed(1) + ' mm²';
  document.getElementById('m-hits').textContent = totalHits + ' / 80';

  // Active piece detail.
  const activePiece = active || sample.pieces[0].id;
  const res = lastResult[activePiece];
  const tbody = document.querySelector('#audit tbody');
  tbody.innerHTML = '';
  // Areas per spot: query the engine for each caught spot's exact area.
  const activeIdx = sample.pieces.findIndex((p) => p.id === activePiece);
  const spotById = new Map(sample.spots.map((s) => [s.id, s]));
  const rows = [];
  for (const hit of res.spots) {
    const s = spotById.get(hit.id);
    const a = engine.pieceDiskArea(activeIdx, s.x, s.y, s.radius);
    rows.push({ id: hit.id, area: a });
  }
  rows.sort((x, y) => y.area - x.area);
  for (const r of rows) {
    const tr = document.createElement('tr');
    const pieceLabel = sample.pieces.find((p) => p.id === activePiece).label;
    tr.innerHTML = `<td>${sample.spots.findIndex((s) => s.id === r.id) + 1}</td>` +
      `<td>#${r.id}</td><td>${pieceLabel}</td>` +
      `<td class="r">${r.area.toFixed(3)}</td>`;
    tbody.appendChild(tr);
  }

  document.querySelectorAll('.piece-row').forEach((row) => {
    row.classList.toggle('active', row.dataset.id === activePiece);
    const r = lastResult[row.dataset.id];
    row.querySelector('.num').innerHTML =
      `<span class="hot">${r.area.toFixed(1)}</span> mm² · ${r.spots.length} 点`;
  });
}

function buildPieceList() {
  const list = document.getElementById('piece-list');
  list.innerHTML = '';
  for (const piece of sample.pieces) {
    const row = document.createElement('div');
    row.className = 'piece-row';
    row.dataset.id = piece.id;
    row.innerHTML = `<span class="name">${piece.label}</span><span class="num">—</span>`;
    row.addEventListener('click', () => {
      active = piece.id;
      draw();
      updateSidebar();
    });
    list.appendChild(row);
  }
}

// Hit-test: is a world point inside a piece (outer minus holes)?
function pieceAt(wx, wy) {
  // Topmost (last drawn) first.
  for (let i = sample.pieces.length - 1; i >= 0; --i) {
    const piece = sample.pieces[i];
    const geo = geometryFor(piece.id);
    if (M.pointInPiece(geo, wx, wy)) return piece.id;
  }
  return null;
}

function hitAnyRing(wx, wy, pad) {
  for (let i = sample.pieces.length - 1; i >= 0; --i) {
    const piece = sample.pieces[i];
    const geo = geometryFor(piece.id);
    if (M.pointInPiece(geo, wx, wy)) return piece.id;
    // Also allow grabbing just outside (holes return false above).
    if (M.ringContains(geo.outer, wx, wy)) return piece.id;
  }
  return null;
}

let rafPending = false;
function scheduleRecompute() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    recompute();
    draw();
  });
}

stage.addEventListener('pointerdown', (e) => {
  const rect = canvasPos(e);
  const [wx, wy] = toWorld(rect.x, rect.y);
  const id = hitAnyRing(wx, wy, 6);
  if (!id) return;
  active = id;
  const pl = placements[id];
  drag = { id, dx: wx - pl.x, dy: wy - pl.y };
  stage.classList.add('dragging');
  stage.setPointerCapture(e.pointerId);
  draw();
  updateSidebar();
});

stage.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const rect = canvasPos(e);
  const [wx, wy] = toWorld(rect.x, rect.y);
  const pl = placements[drag.id];
  let nx = wx - drag.dx;
  let ny = wy - drag.dy;
  // Keep the piece's outer bounding box inside the roll so contamination stays
  // on cloth (the model assumes pieces lie on the fabric).
  const piece = sample.pieces.find((p) => p.id === drag.id);
  const geo = M.placedGeometry(piece, { x: nx, y: ny, rotation: pl.rotation });
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < geo.outer.length; i += 2) {
    minX = Math.min(minX, geo.outer[i]); maxX = Math.max(maxX, geo.outer[i]);
    minY = Math.min(minY, geo.outer[i + 1]); maxY = Math.max(maxY, geo.outer[i + 1]);
  }
  if (minX < 0) nx += -minX;
  if (minY < 0) ny += -minY;
  if (maxX > sample.roll.width) nx -= maxX - sample.roll.width;
  if (maxY > sample.roll.height) ny -= maxY - sample.roll.height;
  pl.x = nx; pl.y = ny;
  scheduleRecompute();
});

function endDrag(e) {
  if (!drag) return;
  drag = null;
  stage.classList.remove('dragging');
  try { stage.releasePointerCapture(e.pointerId); } catch (_) {}
}
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

function canvasPos(e) {
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

document.getElementById('reset').addEventListener('click', () => {
  for (const piece of sample.pieces) {
    placements[piece.id] = { x: piece.x, y: piece.y, rotation: piece.rotation };
  }
  scheduleRecompute();
});

window.addEventListener('resize', resize);

async function boot() {
  const t0 = performance.now();
  engine = await FabEngine.create('./fabcore.wasm');
  sample = M.buildSampleRoll();
  for (const piece of sample.pieces) {
    placements[piece.id] = { x: piece.x, y: piece.y, rotation: piece.rotation };
  }
  active = sample.pieces[0].id;
  buildPieceList();
  resize();
  recompute();
  draw();
  const t1 = performance.now();
  document.getElementById('status').innerHTML =
    `原生引擎就绪 · 全卷 <b>${sample.spots.length}</b> 斑点 · 载入+首绘 <b>${(t1 - t0).toFixed(0)}</b> ms`;
  // Expose a hook for automated tests.
  window.__fabReady = true;
  window.__fab = {
    engine, sample, placements,
    getResult: () => lastResult,
    setPlacement: (id, x, y, rot) => {
      placements[id] = { x, y, rotation: rot !== undefined ? rot : placements[id].rotation };
      recompute(); draw();
    },
    recompute: () => { recompute(); },
  };
}

boot().catch((err) => {
  document.getElementById('status').textContent = '引擎加载失败：' + err.message;
  console.error(err);
});

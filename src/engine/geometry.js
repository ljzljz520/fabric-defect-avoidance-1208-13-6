'use strict';

// Pure-JS geometry helpers shared by the reference implementation and the
// browser-side fallback engine. Every number is a plain double; units are
// millimetres throughout.

function pointInPolygon(x, y, ring) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2], yi = ring[i * 2 + 1];
    const xj = ring[j * 2], yj = ring[j * 2 + 1];
    if ((yi > y) !== (yj > y)) {
      const xiAt = xi + ((y - yi) * (xj - xi)) / (yj - yi);
      if (xiAt > x) inside = !inside;
    }
  }
  return inside;
}

function ringSignedArea(ring) {
  let a = 0;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
  }
  return a * 0.5;
}

function pointInPiece(x, y, piece) {
  if (!pointInPolygon(x, y, piece.outer)) return false;
  for (const hole of piece.holes) {
    if (pointInPolygon(x, y, hole)) return false;
  }
  return true;
}

// Point-to-segment distance, used only for hit-testing and for the reference
// raster's conservative inside test.
function distToSegment2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const qx = ax + t * dx, qy = ay + t * dy;
  return (px - qx) * (px - qx) + (py - qy) * (py - qy);
}

function ringBounds(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i], y = ring[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function computePieceBounds(piece) {
  const b = ringBounds(piece.outer);
  piece.bounds = b;
  piece.area = Math.abs(ringSignedArea(piece.outer)) -
    piece.holes.reduce((s, h) => s + Math.abs(ringSignedArea(h)), 0);
  return b;
}

module.exports = {
  pointInPolygon,
  pointInPiece,
  ringSignedArea,
  ringBounds,
  computePieceBounds,
  distToSegment2,
};

'use strict';

// Polygon geometry for the per-piece settlement layer.
//
// Rings are flat interleaved arrays [x0, y0, x1, y1, ...] in millimetres.
// A deficiency spot is a circle; the polygon pipeline tessellates it into a
// convex regular polygon and clips piece contours (outer minus holes) against
// that window with Sutherland-Hodgman. The independent audit reference lives in
// reference/clip-reference.js and shares no implementation with this module.

const CLIP_EPS = 1e-10;
const DEFAULT_SEGMENTS = 128;

function signedArea(ring) {
  const n = ring.length >> 1;
  let a = 0;
  for (let i = 0; i < n; ++i) {
    const j = (i + 1) % n;
    a += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return a * 0.5;
}

function ringArea(ring) {
  return Math.abs(signedArea(ring));
}

function reverseRing(ring) {
  const out = new Array(ring.length);
  for (let i = ring.length - 2, k = 0; i >= 0; i -= 2, k += 2) {
    out[k] = ring[i];
    out[k + 1] = ring[i + 1];
  }
  return out;
}

// Return a CCW copy of the ring (positive shoelace area in standard x-right,
// y-up coordinates). The clipping window below relies on CCW edge sides.
function ensureCCW(ring) {
  return signedArea(ring) < 0 ? reverseRing(ring) : ring.slice();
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

// Regular convex polygon approximating a disk. CCW, first vertex at angle 0.
function tessellateDisk(cx, cy, r, segments = DEFAULT_SEGMENTS) {
  const n = Math.max(16, Math.min(256, segments | 0 || DEFAULT_SEGMENTS));
  const out = new Array(n * 2);
  for (let i = 0; i < n; ++i) {
    const th = (2 * Math.PI * i) / n;
    out[i * 2] = cx + r * Math.cos(th);
    out[i * 2 + 1] = cy + r * Math.sin(th);
  }
  return out;
}

function pointInRing(ring, x, y) {
  let inside = false;
  const n = ring.length >> 1;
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

function diskTouchesRingBox(ring, x, y, r) {
  const b = ringBounds(ring);
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dy = y < b.minY ? b.minY - y : y > b.maxY ? y - b.maxY : 0;
  return dx * dx + dy * dy <= r * r + 1e-12;
}

// Sutherland-Hodgman: clip a subject ring (any orientation, may be concave)
// against a convex CCW clip ring. Returns a flat ring of the clipped region
// (the signed shoelace area stays correct even when the intersection has
// several lobes, because bridge paths cancel in the area sum).
function clipRingByConvex(subject, clip) {
  let list = [];
  const n = subject.length >> 1;
  for (let i = 0; i < n; ++i) list.push([subject[i * 2], subject[i * 2 + 1]]);
  const m = clip.length >> 1;

  for (let ce = 0; ce < m && list.length; ++ce) {
    const ax = clip[ce * 2], ay = clip[ce * 2 + 1];
    const bx = clip[((ce + 1) % m) * 2], by = clip[((ce + 1) % m) * 2 + 1];
    const inside = (p) => (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) >= -CLIP_EPS;
    const intersect = (s, e) => {
      const dx = e[0] - s[0], dy = e[1] - s[1];
      const ex = bx - ax, ey = by - ay;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-18) return [e[0], e[1]];
      const t = ((ax - s[0]) * ey - (ay - s[1]) * ex) / den;
      return [s[0] + t * dx, s[1] + t * dy];
    };
    const next = [];
    let s = list[list.length - 1];
    let sIn = inside(s);
    for (const e of list) {
      const eIn = inside(e);
      if (eIn) {
        if (!sIn) next.push(intersect(s, e));
        next.push(e);
      } else if (sIn) {
        next.push(intersect(s, e));
      }
      s = e;
      sIn = eIn;
    }
    list = next;
  }

  const out = new Array(list.length * 2);
  for (let i = 0; i < list.length; ++i) {
    out[i * 2] = list[i][0];
    out[i * 2 + 1] = list[i][1];
  }
  return out;
}

// Adjudicate one spot against one placed piece (outer minus holes).
// Returns the contaminated share plus the intermediate clipped rings so audit
// callers can inspect every sub-region.
function spotPieceClip(spot, piece, segments = DEFAULT_SEGMENTS) {
  const r = spot.radius !== undefined ? spot.radius : spot.r;
  if (!(r > 0) || !piece.outer) {
    return { area: 0, outerArea: 0, holeArea: 0, outerRing: [], holeParts: [], spotPoly: [] };
  }
  const cx = spot.x, cy = spot.y;
  const spotPoly = tessellateDisk(cx, cy, r, segments);

  if (!diskTouchesRingBox(piece.outer, cx, cy, r)) {
    return { area: 0, outerArea: 0, holeArea: 0, outerRing: [], holeParts: [], spotPoly };
  }

  const outerRing = clipRingByConvex(piece.outer, spotPoly);
  const outerArea = ringArea(outerRing);
  const holeParts = [];
  let holeArea = 0;
  for (const hole of piece.holes || []) {
    const ring = clipRingByConvex(hole, spotPoly);
    const area = ringArea(ring);
    holeParts.push({ ring, area });
    holeArea += area;
  }
  let area = outerArea - holeArea;
  if (area < 0 && area > -1e-7) area = 0;
  return {
    area: area > 1e-10 ? area : 0,
    outerArea,
    holeArea,
    outerRing,
    holeParts,
    spotPoly,
  };
}

// Area of a circle-polygon approximation vs the analytic disk (diagnostic).
function diskPolygonArea(cx, cy, r, segments) {
  return ringArea(tessellateDisk(cx, cy, r, segments));
}

module.exports = {
  CLIP_EPS,
  DEFAULT_SEGMENTS,
  signedArea,
  ringArea,
  reverseRing,
  ensureCCW,
  ringBounds,
  tessellateDisk,
  pointInRing,
  diskTouchesRingBox,
  clipRingByConvex,
  spotPieceClip,
  diskPolygonArea,
};

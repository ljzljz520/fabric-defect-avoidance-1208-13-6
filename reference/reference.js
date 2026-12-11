'use strict';

// Reference implementation. Deliberately independent of the native engine:
//   * it sweeps ALL spots on the roll (never skips any),
//   * it computes disk∩piece area by polar ray-casting from the disk centre in
//     world coordinates — a method that shares no code with the sector-fan
//     integral in the native core, so agreement is meaningful.
//
// Accuracy: the angular midpoint rule is second-order; with the resolution
// below the per-pair error is ~1e-4 mm^2, far under the 0.5 mm^2 acceptance
// band for a whole piece.
//
// The reference is ground truth for:
//   * the set of spot ids the dragged piece catches (must match exactly),
//   * total effective contaminated area (must match to within 0.5 mm^2).

const { buildSampleRoll, placedGeometry, pointInPiece, ringContains } = require('../src/engine/model');

const ANGULAR_SAMPLES = 48000;

// Exact half-open even-odd point-in-polygon on an interleaved ring.
function inRing(ring, x, y) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1];
    const xj = ring[j], yj = ring[j + 1];
    if ((yi > y) !== (yj > y)) {
      const xiAt = xi + ((y - yi) * (xj - xi)) / (yj - yi);
      if (xiAt > x) inside = !inside;
    }
  }
  return inside;
}

// Accumulate the angular sectors (r0,r1) of rays from the centre that pass
// through the ring, as a list of [tEnter,tExit] radial intervals per angle.
// We instead integrate directly: for each angle, find sorted ray/edge
// intersections and toggle inside/outside by even-odd, exactly like point
// classification but along the ray.
function ringRayIntervals(ring, cx, cy, dx, dy, out) {
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const x1 = ring[i] - cx, y1 = ring[i + 1] - cy;
    const x2 = ring[j] - cx, y2 = ring[j + 1] - cy;
    const vx = x2 - x1, vy = y2 - y1;
    const den = dx * vy - dy * vx;
    if (Math.abs(den) < 1e-15) continue;
    const tt = (x1 * vy - y1 * vx) / den;   // distance along ray
    const ss = (x1 * dy - y1 * dx) / den;   // position along edge
    if (ss >= -1e-12 && ss <= 1 + 1e-12 && tt > 0) out.push(tt);
  }
  return out;
}

// Contaminated area of one disk against one placed piece, exact up to the
// angular quadrature. Along each ray we find all crossings of outer+holes,
// then walk the crossings toggling inside/outside starting from the centre's
// even-odd state (outer minus holes).
function diskPieceAreaRef(spot, geometry) {
  const { x: cx, y: cy, radius: R } = spot;
  if (R <= 0) return 0;
  const rings = [geometry.outer, ...geometry.holes];
  const inside0 = pointInPiece(geometry, cx, cy);
  let area = 0;
  const dth = (2 * Math.PI) / ANGULAR_SAMPLES;
  const hits = [];
  for (let k = 0; k < ANGULAR_SAMPLES; ++k) {
    const th = (k + 0.5) * dth;
    const dx = Math.cos(th), dy = Math.sin(th);
    hits.length = 0;
    for (const ring of rings) ringRayIntervals(ring, cx, cy, dx, dy, hits);
    if (hits.length === 0) {
      if (inside0) area += 0.5 * R * R;
      continue;
    }
    hits.sort((a, b) => a - b);
    let state = inside0;
    let prev = 0;
    for (const t of hits) {
      if (t >= R) break;
      if (state) area += 0.5 * (t * t - prev * prev);
      prev = t;
      state = !state;
    }
    if (state) area += 0.5 * (R * R - prev * prev);
  }
  return area * dth;
}

// Full sweep: every placement, every piece, every spot on the roll.
function referenceSweep(placements, sample) {
  const { pieces, spots } = sample || buildSampleRoll();
  const results = {};
  for (const piece of pieces) {
    const placement = placements[piece.id] || piece;
    const geometry = placedGeometry(piece, placement);
    let total = 0;
    const caught = [];
    for (const spot of spots) {
      const area = diskPieceAreaRef(spot, geometry);
      if (area > 1e-9) {
        total += area;
        caught.push(spot.id);
      }
    }
    results[piece.id] = { contaminatedArea: total, caughtIds: caught };
  }
  return results;
}

// Per-spot classification for audit output.
function classifyAllSpots(sample) {
  const { roll, pieces, spots } = sample || buildSampleRoll();
  return spots.map((spot) => {
    let category = 'cloth';
    if (spot.x < 0 || spot.y < 0 || spot.x > roll.width || spot.y > roll.height) {
      category = 'outside-roll';
    } else {
      const gs = pieces.map((p) => placedGeometry(p, p));
      if (gs.some((g) => pointInPiece(g, spot.x, spot.y))) category = 'inside-piece';
      else if (gs.some((g) => g.holes.some((h) => inRing(h, spot.x, spot.y)))) category = 'in-hole';
      else if (gs.some((g) => spotOverlapsPiece(spot, g))) category = 'edge';
    }
    return { id: spot.id, category };
  });
}

function spotOverlapsPiece(spot, geometry) {
  for (let k = 0; k < 48; ++k) {
    const a = (2 * Math.PI * k) / 48;
    for (const rr of [0.3, 0.7, 1.0]) {
      const px = spot.x + Math.cos(a) * spot.radius * rr;
      const py = spot.y + Math.sin(a) * spot.radius * rr;
      if (pointInPiece(geometry, px, py)) return true;
    }
  }
  return false;
}

module.exports = { referenceSweep, classifyAllSpots, diskPieceAreaRef, ANGULAR_SAMPLES };

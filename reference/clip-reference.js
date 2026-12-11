'use strict';

// Independent audit reference for the settlement clipping adjudication.
//
// This is the deliberately plain "piece by piece, spot by spot" geometric
// clipper: for every clipping record it tessellates the spot circle into a
// polygon and runs textbook Sutherland-Hodgman clipping of the piece outer
// ring against that convex window, then clips and subtracts every hole.
//
// It shares no code with src/settlement/polygon.js or the native C++ kernel;
// only the mathematical convention (flat mm rings, CCW spot polygon) is fixed.
// The settlement acceptance compares every record / sub-region against the
// native batch kernel to within 0.1 mm^2 and times this version as the slow
// baseline the native algorithm must beat by at least 4x.

const REF_SEGMENTS = 128;

function shoelaceAbs(ring) {
  if (!ring || ring.length < 6) return 0;
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const x1 = ring[2 * i], y1 = ring[2 * i + 1];
    const x2 = ring[2 * ((i + 1) % n)], y2 = ring[2 * ((i + 1) % n) + 1];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function circlePolygon(cx, cy, radius, segments) {
  const n = segments;
  const pts = new Array(2 * n);
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n;
    pts[2 * i] = cx + radius * Math.cos(a);
    pts[2 * i + 1] = cy + radius * Math.sin(a);
  }
  return pts;
}

// Textbook Sutherland-Hodgman. `window` must be a convex CCW flat ring.
function clipToWindow(subject, windowRing) {
  let pts = [];
  for (let i = 0; i < subject.length; i += 2) pts.push({ x: subject[i], y: subject[i + 1] });

  const m = windowRing.length / 2;
  for (let e = 0; e < m; e++) {
    const ax = windowRing[2 * e], ay = windowRing[2 * e + 1];
    const bx = windowRing[2 * ((e + 1) % m)], by = windowRing[2 * ((e + 1) % m) + 1];
    const side = (p) => (bx - ax) * (p.y - ay) - (by - ay) * (p.x - ax);
    const crossing = (p, q) => {
      const dx = q.x - p.x, dy = q.y - p.y;
      const ex = bx - ax, ey = by - ay;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-15) return { x: q.x, y: q.y };
      const t = ((ax - p.x) * ey - (ay - p.y) * ex) / den;
      return { x: p.x + t * dx, y: p.y + t * dy };
    };

    const out = [];
    if (pts.length === 0) break;
    let prev = pts[pts.length - 1];
    let prevIn = side(prev) >= -1e-10;
    for (const cur of pts) {
      const curIn = side(cur) >= -1e-10;
      if (curIn) {
        if (!prevIn) out.push(crossing(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(crossing(prev, cur));
      }
      prev = cur;
      prevIn = curIn;
    }
    pts = out;
  }

  const flat = new Array(pts.length * 2);
  pts.forEach((p, i) => { flat[2 * i] = p.x; flat[2 * i + 1] = p.y; });
  return flat;
}

function ringBox(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    minX = Math.min(minX, ring[i]);
    maxX = Math.max(maxX, ring[i]);
    minY = Math.min(minY, ring[i + 1]);
    maxY = Math.max(maxY, ring[i + 1]);
  }
  return { minX, minY, maxX, maxY };
}

// One record: { id, outer, holes, x, y, r, segments? }.
function clipRecordRef(record, defaultSegments = REF_SEGMENTS) {
  const segments = record.segments || defaultSegments;
  const empty = {
    recordId: record.id, area: 0, outerArea: 0, holeArea: 0,
    holeAreas: [], subRegions: [],
  };
  if (!(record.r > 0) || !record.outer || record.outer.length < 6) return empty;

  const box = ringBox(record.outer);
  const dx = record.x < box.minX ? box.minX - record.x : record.x > box.maxX ? record.x - box.maxX : 0;
  const dy = record.y < box.minY ? box.minY - record.y : record.y > box.maxY ? record.y - box.maxY : 0;
  if (dx * dx + dy * dy > record.r * record.r + 1e-12) return empty;

  const win = circlePolygon(record.x, record.y, record.r, segments);
  const outerClipped = clipToWindow(record.outer, win);
  const outerArea = shoelaceAbs(outerClipped);

  const holeAreas = [];
  let holeArea = 0;
  for (const hole of record.holes || []) {
    const clippedHole = clipToWindow(hole, win);
    const a = shoelaceAbs(clippedHole);
    holeAreas.push(a);
    holeArea += a;
  }

  let area = outerArea - holeArea;
  if (area < 0) area = area > -1e-7 ? 0 : area;
  area = area > 1e-10 ? area : 0;

  // Sub-regions: the outer intersection patch plus each hole-exclusion patch.
  // The final share is the adjudicated contamination sub-region for this
  // piece x spot pair; callers compare these per record.
  const subRegions = [{ kind: 'share', area }];
  if (outerArea > 1e-10) subRegions.push({ kind: 'outer-intersection', area: outerArea });
  holeAreas.forEach((a, i) => { if (a > 1e-10) subRegions.push({ kind: `hole-${i}`, area: a }); });

  return { recordId: record.id, area, outerArea, holeArea, holeAreas, subRegions };
}

// Naive whole-batch reference sweep: every record, no threading, no packing.
function referenceClipBatch(records, options = {}) {
  const seg = options.segments || REF_SEGMENTS;
  const results = new Array(records.length);
  for (let i = 0; i < records.length; ++i) {
    results[i] = clipRecordRef(records[i], seg);
  }
  return results;
}

const clipReferenceApi = {
  REF_SEGMENTS,
  shoelaceAbs,
  circlePolygon,
  clipToWindow,
  clipRecordRef,
  referenceClipBatch,
};

// CommonJS for the Node audit/tests; browser <script> gets window.ClipReference
// so the inspector workbench adjudicates with the same independent clipper.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = clipReferenceApi;
} else if (typeof window !== 'undefined') {
  window.ClipReference = clipReferenceApi;
}

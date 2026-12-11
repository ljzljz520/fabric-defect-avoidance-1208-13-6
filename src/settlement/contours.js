'use strict';

// Versioned cut-piece contours for the settlement batch.
//
// Templates are local flat rings (mm) exactly like src/engine/model.js: an outer
// ring plus optional holes. The six production styles are reused verbatim from
// the sample model so the settlement accounts rule on the same contours the
// drag engine draws. The extra templates encode the headline settlement cases:
// a parent panel partitioned into two hidden-pocket pieces, a panel that
// genuinely loses a strip of cloth, and adjacent panels crossed by one stain.

const M = require('../engine/model');

function transformFlat(ring, tx, ty, rot) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const out = new Array(ring.length);
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i], y = ring[i + 1];
    out[i] = tx + x * c - y * s;
    out[i + 1] = ty + x * s + y * c;
  }
  return out;
}

function placeGeometry(template, placement) {
  const p = placement || { x: 0, y: 0, rotation: 0 };
  return {
    outer: transformFlat(template.outer, p.x || 0, p.y || 0, p.rotation || 0),
    holes: (template.holes || []).map((h) => transformFlat(h, p.x || 0, p.y || 0, p.rotation || 0)),
  };
}

// Rectangular ring helper (CCW in standard coordinates).
function rect(x0, y0, x1, y1) {
  return [x0, y0, x1, y0, x1, y1, x0, y1];
}

const TEMPLATES = {
  // The six production pattern pieces, local contours straight from the model.
  ...Object.fromEntries(M.PIECES.map((p) => [p.id, { label: p.label, outer: p.outer, holes: p.holes || [] }])),

  // Parent panel later split (partition) into two hidden-pocket bags.
  'bag-parent': { label: '暗袋母版', outer: rect(0, 0, 200, 120), holes: [] },
  'bag-left': { label: '暗袋左片', outer: rect(0, 0, 100, 120), holes: [] },
  'bag-right': { label: '暗袋右片', outer: rect(100, 0, 200, 120), holes: [] },

  // A panel whose top strip is genuinely lost after inspection.
  'lost-panel': { label: '丢布片', outer: rect(0, 0, 160, 120), holes: [] },
  'lost-full': { label: '丢布片全版', outer: rect(0, 0, 160, 120), holes: [] },
  'lost-trimmed': { label: '丢布片裁后版', outer: rect(0, 0, 160, 70), holes: [] },

  // Adjacent panels for the one-stain-split-two / big-spot-crosses-three cases.
  'stain-pair-a': { label: '跨斑片A', outer: rect(0, 0, 120, 100), holes: [] },
  'stain-pair-b': { label: '跨斑片B', outer: rect(0, 0, 120, 100), holes: [] },
  'stain-tri-c': { label: '跨大斑片C', outer: rect(0, 0, 120, 100), holes: [] },
  'grazing-panel': { label: '擦边试验片', outer: rect(0, 0, 100, 10), holes: [] },

  // A panel with a square hole for hole-exclusion audits.
  'holed-panel': {
    label: '带孔试验片',
    outer: rect(0, 0, 120, 120),
    holes: [rect(45, 45, 75, 75)],
  },
};

// Explicit world-space scenario geometry. Coordinates are fixed so every run
// (and every grader) sees the same tricky intersections.
function buildScenarioContours() {
  return {
    // Ultra-thin / tangent grazing matrix against a 100x10 strip (top edge y=10).
    grazingStrip: { outer: rect(0, 0, 100, 10), holes: [], meta: { code: 'grazing-panel' } },

    // One large stain across three contiguous panels (300..660 x, 200..300 y).
    big3A: { outer: rect(300, 200, 420, 300), holes: [], meta: { code: 'stain-pair-a', pieceRowId: 'PR-BIG3-A', tagId: 'YJ-2026-0007' } },
    big3B: { outer: rect(420, 200, 540, 300), holes: [], meta: { code: 'stain-pair-b', pieceRowId: 'PR-BIG3-B', tagId: 'YJ-2026-0008' } },
    big3C: { outer: rect(540, 200, 660, 300), holes: [], meta: { code: 'stain-tri-c', pieceRowId: 'PR-BIG3-C', tagId: 'YJ-2026-0031' } },
    big3Union: { outer: rect(300, 200, 660, 300), holes: [], meta: { code: 'big3-union' } },

    // Headline: one stain split exactly across two panels sharing edge x=1120.
    split2A: { outer: rect(1000, 900, 1120, 1000), holes: [], meta: { code: 'stain-pair-a', pieceRowId: 'PR-SPLIT2-A', tagId: 'YJ-2026-0007' } },
    split2B: { outer: rect(1120, 900, 1240, 1000), holes: [], meta: { code: 'stain-pair-b', pieceRowId: 'PR-SPLIT2-B', tagId: 'YJ-2026-0008' } },
    split2Union: { outer: rect(1000, 900, 1240, 1000), holes: [], meta: { code: 'split2-union' } },

    // Parent panel partitioned into two hidden-pocket children (split x=300).
    bagParent: { outer: rect(200, 1000, 400, 1120), holes: [], meta: { code: 'bag-parent', pieceRowId: 'PR-BAG-P', tagId: 'YJ-2026-0013', version: 'V1' } },
    bagLeft: { outer: rect(200, 1000, 300, 1120), holes: [], meta: { code: 'bag-left', pieceRowId: 'PR-BAG-L', tagId: 'YJ-2026-0014', version: 'V2-SPLIT' } },
    bagRight: { outer: rect(300, 1000, 400, 1120), holes: [], meta: { code: 'bag-right', pieceRowId: 'PR-BAG-R', tagId: 'YJ-2026-0015', version: 'V2-SPLIT' } },

    // Genuine fabric loss: full panel vs trimmed panel (top 50mm strip removed).
    lostFull: { outer: rect(500, 1000, 660, 1120), holes: [], meta: { code: 'lost-full', pieceRowId: 'PR-LOST', tagId: 'YJ-2026-0021', version: 'V1-FULL' } },
    lostTrimmed: { outer: rect(500, 1000, 660, 1070), holes: [], meta: { code: 'lost-trimmed', pieceRowId: 'PR-LOST', tagId: 'YJ-2026-0022', version: 'V2-TRIMMED' } },

    // Hole exclusion fixture.
    holed: { outer: rect(0, 0, 120, 120), holes: [rect(45, 45, 75, 75)], meta: { code: 'holed-panel' } },
  };
}

// Curated spot registry for the scenario world.
function buildScenarioSpots() {
  return {
    GRAZE_TOUCH: { id: 'ST-GRAZE-0', x: 50, y: 11.0, r: 1.0, note: '切点擦边，面积应为0' },
    GRAZE_UM: { id: 'ST-GRAZE-UM', x: 50, y: 10.999, r: 1.0, note: '0.001mm 极细擦边' },
    GRAZE_THIN: { id: 'ST-GRAZE-THIN', x: 50, y: 10.95, r: 1.0, note: '0.05mm 细擦边' },
    GRAZE_HALF: { id: 'ST-GRAZE-HALF', x: 50, y: 10.5, r: 1.0, note: '0.5mm 浅切' },
    GRAZE_CENTER: { id: 'ST-GRAZE-CENTER', x: 50, y: 10.0, r: 1.0, note: '圆心压边' },
    GRAZE_SIDE: { id: 'ST-GRAZE-SIDE', x: -0.5, y: 5, r: 1.0, note: '侧边擦边' },
    BIG3: { id: 'ST-BIG3', x: 470, y: 250, r: 90, note: '一块大斑横跨三片' },
    SPLIT2: { id: 'ST-SPLIT2', x: 1126, y: 950, r: 55, note: '同一块污渍拆到两片里' },
    BAG: { id: 'ST-BAG', x: 296, y: 1062, r: 24, note: '母版标斑，拆成两片暗袋' },
    LOST: { id: 'ST-LOST', x: 580, y: 1085.5, r: 16, note: '污渍跨在裁后刀口：全版近整圆，裁后仅余约0.5mm高细条' },
    OUTSIDE: { id: 'ST-OUTSIDE', x: 2000, y: 2000, r: 10, note: '完全甩在裁片界外' },
    IN_HOLE: { id: 'ST-IN-HOLE', x: 60, y: 60, r: 6, note: '落在孔洞里，不计污染' },
    MIS_FAR: { id: 'ST-MIS-FAR', x: 1500, y: 500, r: 12, note: '错分斑点：声称在片内实则界外' },
    MIS_WRONG: { id: 'ST-MIS-WRONG', x: 305, y: 250, r: 40, note: '错分斑点：坐标错挂到跨斑片' },
  };
}

module.exports = {
  transformFlat,
  placeGeometry,
  rect,
  TEMPLATES,
  buildScenarioContours,
  buildScenarioSpots,
};

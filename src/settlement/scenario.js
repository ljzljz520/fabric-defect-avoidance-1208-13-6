'use strict';

// Builds the deterministic audit world for the settlement feature:
//   * the same 60 negotiation tags (passed in from tags.js),
//   * two inspector callbacks (验布回传) carrying misclassified spots,
//   * the one-stain-split-two / big-spot-crosses-three geometry fixtures,
//   * the parent-into-two-hidden-pockets split and the genuine fabric-loss
//     contour replacement,
//   * the curated differential geometry case matrix.
//
// Everything is plain data; scripts/settlement-acceptance.js and
// test/settlement.test.js drive it through the ledger and both clippers.

const { mulberry32, transformPoint, round3 } = require('../engine/model');
const { TEMPLATES, placeGeometry, buildScenarioContours, buildScenarioSpots } = require('./contours');
const { ANCHOR_TAGS } = require('./tags');

const AUDIT_BATCH = 'BATCH-60-TAGS';

function buildGeometryCases(C, S) {
  const cases = [];
  const push = (name, group, contour, spot, segments = 256, extra = {}) => {
    cases.push({
      id: `GC-${String(cases.length + 1).padStart(3, '0')}`,
      name,
      group,
      outer: contour.outer,
      holes: contour.holes || [],
      x: spot.x, y: spot.y, r: spot.radius || spot.r,
      segments,
      ...extra,
    });
  };

  // Thin grazing / tangency matrix on the 100x10 strip.
  push('切点完全擦边(面积0)', 'grazing', C.grazingStrip, S.GRAZE_TOUCH);
  push('0.001mm 极细擦边', 'grazing', C.grazingStrip, S.GRAZE_UM);
  push('0.05mm 细擦边', 'grazing', C.grazingStrip, S.GRAZE_THIN);
  push('0.5mm 浅切', 'grazing', C.grazingStrip, S.GRAZE_HALF);
  push('圆心压在边上', 'grazing', C.grazingStrip, S.GRAZE_CENTER);
  push('侧边擦边', 'grazing', C.grazingStrip, S.GRAZE_SIDE);

  // One big stain across three panels + the exact union contour.
  push('大斑跨片A(左缘)', 'big3', C.big3A, S.BIG3, 256, { partition: 'big3', role: 'part', partIndex: 0 });
  push('大斑跨片B(整片)', 'big3', C.big3B, S.BIG3, 256, { partition: 'big3', role: 'part', partIndex: 1 });
  push('大斑跨片C(右缘)', 'big3', C.big3C, S.BIG3, 256, { partition: 'big3', role: 'part', partIndex: 2 });
  push('大斑-三片并集同版轮廓', 'big3-union', C.big3Union, S.BIG3, 256, { partition: 'big3', role: 'whole' });

  // Headline stain split across two panels + union.
  push('一斑拆两片-A', 'split2', C.split2A, S.SPLIT2, 256, { partition: 'split2', role: 'part', partIndex: 0 });
  push('一斑拆两片-B', 'split2', C.split2B, S.SPLIT2, 256, { partition: 'split2', role: 'part', partIndex: 1 });
  push('拆两片-并集轮廓', 'split2-union', C.split2Union, S.SPLIT2, 256, { partition: 'split2', role: 'whole' });

  // Parent split into two hidden-pocket children.
  push('暗袋母版受污', 'bag-split', C.bagParent, S.BAG, 256, { partition: 'bag', role: 'whole' });
  push('暗袋左片受污', 'bag-split', C.bagLeft, S.BAG, 256, { partition: 'bag', role: 'part', partIndex: 0 });
  push('暗袋右片受污', 'bag-split', C.bagRight, S.BAG, 256, { partition: 'bag', role: 'part', partIndex: 1 });

  // Genuine fabric loss.
  push('丢布片全版受污', 'loss', C.lostFull, S.LOST);
  push('丢布片裁后版受污', 'loss', C.lostTrimmed, S.LOST);

  // Outside and hole exclusions.
  push('斑点完全在裁片界外', 'zero', C.split2A, S.OUTSIDE);
  push('斑点落在孔洞内', 'hole', C.holed, S.IN_HOLE);

  return cases;
}

// Partition conservation groups: sums of sibling record areas must equal the
// single same-outline union/parent record area within 0.1 mm^2.
const PARTITION_GROUPS = [
  { name: 'big3-partition', partition: 'big3', tol: 0.1 },
  { name: 'split2-partition', partition: 'split2', tol: 0.1 },
  { name: 'bag-split-partition', partition: 'bag', tol: 0.1 },
];

function buildAuditWorld(tags) {
  const contours = buildScenarioContours();
  const spots = buildScenarioSpots();
  const anchorIds = new Set(ANCHOR_TAGS.map((t) => t.tagId));
  const rnd = mulberry32(0xa0d17);

  const r1Items = [];
  let seq = 0;
  const addItem = (item) => {
    r1Items.push({ itemId: `I${String(++seq).padStart(4, '0')}`, ...item });
  };

  // Deterministic generic inspection rows covering all 51 non-anchor tags so the
  // 60-tag re-audit has accounts on every negotiation tag.
  tags.forEach((tag, idx) => {
    if (anchorIds.has(tag.tagId)) return;
    const tpl = TEMPLATES[tag.styleCode] || TEMPLATES.pocket;
    for (let k = 0; k < 2; ++k) {
      const placement = {
        x: 80 + ((idx * 7 + k * 3) % 20) * 240,
        y: 1500 + k * 420 + (idx % 5) * 140,
        rotation: ((idx + k) % 7 - 3) * 0.05,
      };
      const geo = placeGeometry(tpl, placement);
      const nv = tpl.outer.length / 2;
      const itemSpots = [];
      for (let s = 0; s < 4; ++s) {
        const vi = ((idx * 3 + k * 5 + s * 2) % nv) * 2;
        const lx = tpl.outer[vi] + ((idx + s) % 3 - 1) * 3;
        const ly = tpl.outer[vi + 1] + ((k + s) % 3 - 1) * 3;
        const w = transformPoint(lx, ly, placement.rotation, placement.x, placement.y);
        itemSpots.push({
          id: `G${tag.tagId.slice(-4)}-${k}-${s}`,
          x: round3(w[0]), y: round3(w[1]),
          r: round3(2 + ((idx * 13 + s * 7 + k * 11) % 90) / 10),
        });
      }
      const outside = transformPoint(tpl.outer[0] + 600, tpl.outer[1] + 600,
                                    placement.rotation, placement.x, placement.y);
      itemSpots.push({ id: `G${tag.tagId.slice(-4)}-${k}-OUT`, x: round3(outside[0]), y: round3(outside[1]), r: 4 });

      addItem({
        tagId: tag.tagId,
        pieceRowId: `PR-${tag.tagId.slice(-4)}-${k + 1}`,
        pieceCode: tag.styleCode,
        contourVersion: tag.contourVersion,
        outer: geo.outer,
        holes: geo.holes,
        checked: true,
        decision: 'downgrade-pocket',
        spots: itemSpots,
      });
    }
  });

  const C = contours, S = spots;

  // Curated anchor decisions in the first callback.
  addItem({ tagId: 'YJ-2026-0007', pieceRowId: 'PR-SPLIT2-A', pieceCode: 'stain-pair-a', contourVersion: 'V1', outer: C.split2A.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.SPLIT2] });
  addItem({ tagId: 'YJ-2026-0008', pieceRowId: 'PR-SPLIT2-B', pieceCode: 'stain-pair-b', contourVersion: 'V1', outer: C.split2B.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.SPLIT2] });
  addItem({ tagId: 'YJ-2026-0007', pieceRowId: 'PR-BIG3-A', pieceCode: 'stain-pair-a', contourVersion: 'V1', outer: C.big3A.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.BIG3] });
  addItem({ tagId: 'YJ-2026-0008', pieceRowId: 'PR-BIG3-B', pieceCode: 'stain-pair-b', contourVersion: 'V1', outer: C.big3B.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.BIG3] });
  addItem({ tagId: 'YJ-2026-0031', pieceRowId: 'PR-BIG3-C', pieceCode: 'stain-tri-c', contourVersion: 'V1', outer: C.big3C.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.BIG3] });
  addItem({ tagId: 'YJ-2026-0013', pieceRowId: 'PR-BAG-P', pieceCode: 'bag-parent', contourVersion: 'V1', outer: C.bagParent.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.BAG] });
  addItem({ tagId: 'YJ-2026-0021', pieceRowId: 'PR-LOST', pieceCode: 'lost-panel', contourVersion: 'V1-FULL', outer: C.lostFull.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.LOST] });
  addItem({
    tagId: 'YJ-2026-0041', pieceRowId: 'PR-GRAZE', pieceCode: 'grazing-panel', contourVersion: 'V1',
    outer: C.grazingStrip.outer, holes: [], checked: true, decision: 'downgrade-pocket',
    spots: [S.GRAZE_THIN, S.GRAZE_UM, S.GRAZE_TOUCH, S.GRAZE_CENTER, S.OUTSIDE],
  });
  addItem({
    tagId: 'YJ-2026-0001', pieceRowId: 'PR-HOLED', pieceCode: 'holed-panel', contourVersion: 'V1',
    outer: C.holed.outer, holes: C.holed.holes, checked: true, decision: 'downgrade-pocket',
    spots: [S.IN_HOLE, { id: 'ST-HOLE-EDGE', x: 20, y: 20, r: 5 }],
  });

  const report1 = {
    reportId: 'INS-R1-20261211-0900',
    inspector: '李验布',
    submittedAt: '2026-12-11T09:00:00+08:00',
    batchNo: AUDIT_BATCH,
    segments: 256,
    items: r1Items,
  };

  // Second callback from another inspector/device: it re-transmits the same
  // split-stain claims (must merge, never accumulate) and adds misclassified
  // spots that geometry must reject to zero.
  const report2 = {
    reportId: 'INS-R2-20261211-1030',
    inspector: '周验布',
    submittedAt: '2026-12-11T10:30:00+08:00',
    batchNo: AUDIT_BATCH,
    segments: 256,
    items: [
      { itemId: 'I-R2-SA', tagId: 'YJ-2026-0007', pieceRowId: 'PR-SPLIT2-A', pieceCode: 'stain-pair-a', contourVersion: 'V1', outer: C.split2A.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.SPLIT2] },
      { itemId: 'I-R2-SB', tagId: 'YJ-2026-0008', pieceRowId: 'PR-SPLIT2-B', pieceCode: 'stain-pair-b', contourVersion: 'V1', outer: C.split2B.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [S.SPLIT2] },
      { itemId: 'I-R2-M1', tagId: 'YJ-2026-0008', pieceRowId: 'PR-SPLIT2-B', pieceCode: 'stain-pair-b', contourVersion: 'V1', outer: C.split2B.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [{ id: 'ST-R2-MIS1', x: 1300, y: 950, r: 20 }] },
      { itemId: 'I-R2-M2', tagId: 'YJ-2026-0041', pieceRowId: 'PR-GRAZE', pieceCode: 'grazing-panel', contourVersion: 'V1', outer: C.grazingStrip.outer, holes: [], checked: true, decision: 'downgrade-pocket', spots: [{ id: 'ST-R2-MIS2', x: 50, y: 50, r: 5 }] },
      { itemId: 'I-R2-M3', tagId: 'YJ-2026-0001', pieceRowId: 'PR-HOLED', pieceCode: 'holed-panel', contourVersion: 'V1', outer: C.holed.outer, holes: C.holed.holes, checked: true, decision: 'downgrade-pocket', spots: [S.IN_HOLE] },
    ],
  };

  const splitSpec = {
    reportId: 'INS-SPLIT-OP',
    parentPieceRowId: 'PR-BAG-P',
    parentTagId: 'YJ-2026-0013',
    spotIds: ['ST-BAG'],
    segments: 256,
    children: [
      { pieceRowId: 'PR-BAG-L', tagId: 'YJ-2026-0014', pieceCode: 'bag-left', version: 'V2-SPLIT', contour: { outer: C.bagLeft.outer, holes: [] } },
      { pieceRowId: 'PR-BAG-R', tagId: 'YJ-2026-0015', pieceCode: 'bag-right', version: 'V2-SPLIT', contour: { outer: C.bagRight.outer, holes: [] } },
    ],
  };

  const lossSpec = {
    pieceRowId: 'PR-LOST',
    oldTagId: 'YJ-2026-0021',
    newTagId: 'YJ-2026-0022',
    spotIds: ['ST-LOST'],
    segments: 256,
    reason: '验布后裁去丢布条',
    contour: { outer: C.lostTrimmed.outer, holes: [] },
  };

  return {
    batchNo: AUDIT_BATCH,
    contours,
    spots,
    report1,
    report2,
    splitSpec,
    lossSpec,
    geometryCases: buildGeometryCases(C, S),
    partitionGroups: PARTITION_GROUPS,
    rndSeed: 0xa0d17,
  };
}

module.exports = {
  AUDIT_BATCH,
  buildAuditWorld,
  buildGeometryCases,
  PARTITION_GROUPS,
};

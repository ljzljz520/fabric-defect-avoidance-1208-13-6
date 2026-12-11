'use strict';

// Inspector workbench model for the per-piece downgrade settlement.
//
// The fixture coordinates mirror src/settlement/contours.js (the same world the
// Node acceptance audits). Area adjudication always goes through the
// independent plain JS Sutherland-Hodgman reference
// (reference/clip-reference.js) — the browser workbench therefore rules with
// the same baseline the native C++ kernel is cross-checked against. This file
// is UMD so a Node smoke test can require it directly.

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('../reference/clip-reference'));
  } else {
    root.SettlementModel = factory(root.ClipReference);
  }
})(typeof self !== 'undefined' ? self : this, function (ClipRef) {
  const SEGMENTS = 256;
  const TOL = 0.1;

  function rect(x0, y0, x1, y1) {
    return [x0, y0, x1, y0, x1, y1, x0, y1];
  }

  // Fallback negotiated terms for the anchor tags used by the demo queue.
  // The page normally overlays the full shipped data/negotiation-tags.json.
  const ANCHOR_TAGS = {
    'YJ-2026-0001': { supplier: '嘉兴海宁经编有限公司', rate: 0.012217, originalAmount: 1500.9 },
    'YJ-2026-0007': { supplier: '南通恒顺纺织有限公司', rate: 0.0093, originalAmount: 1860 },
    'YJ-2026-0008': { supplier: '南通恒顺纺织有限公司', rate: 0.0093, originalAmount: 1740 },
    'YJ-2026-0013': { supplier: '苏州吴江锦源面料厂', rate: 0.0098, originalAmount: 2680 },
    'YJ-2026-0014': { supplier: '苏州吴江锦源面料厂', rate: 0.0098, originalAmount: 1340 },
    'YJ-2026-0015': { supplier: '苏州吴江锦源面料厂', rate: 0.0098, originalAmount: 1340 },
    'YJ-2026-0021': { supplier: '常州武进红光印染', rate: 0.0091, originalAmount: 2210 },
    'YJ-2026-0022': { supplier: '常州武进红光印染', rate: 0.0091, originalAmount: 1890 },
    'YJ-2026-0031': { supplier: '潍坊昌邑利民织造', rate: 0.0093, originalAmount: 1580 },
    'YJ-2026-0041': { supplier: '绍兴柯桥永盛布行', rate: 0.01, originalAmount: 980 },
  };

  const SPOTS = {
    SPLIT2: { id: 'ST-SPLIT2', x: 1126, y: 950, r: 55, note: '同一块污渍拆到两片里' },
    BIG3: { id: 'ST-BIG3', x: 470, y: 250, r: 90, note: '一块大斑横跨三张裁片' },
    BAG: { id: 'ST-BAG', x: 296, y: 1062, r: 24, note: '母版标斑，拼为两片暗袋' },
    LOST: { id: 'ST-LOST', x: 580, y: 1085.5, r: 16, note: '污渍跨在裁后刀口' },
    OUTSIDE: { id: 'ST-OUTSIDE', x: 2000, y: 2000, r: 10, note: '完全甩在裁片界外' },
    IN_HOLE: { id: 'ST-IN-HOLE', x: 60, y: 60, r: 6, note: '落在孔洞内' },
    GRAZE_TOUCH: { id: 'ST-GRAZE-0', x: 50, y: 11.0, r: 1.0, note: '切点擦边，面积为 0' },
    GRAZE_UM: { id: 'ST-GRAZE-UM', x: 50, y: 10.999, r: 1.0, note: '0.001mm 极细擦边' },
  };

  // The inspector queue. `mode`/`variant` mark rows that are alternative
  // contour versions of the same physical panel (partition / fabric loss).
  function buildRowDefs() {
    return [
      {
        id: 'WB-SPLIT-A', caseId: 'split2', group: '同斑拆两片 · 禁止重复扣',
        label: '跨斑片 A（左半）', tagId: 'YJ-2026-0007', spot: SPOTS.SPLIT2,
        contour: { outer: rect(1000, 900, 1120, 1000), holes: [] },
      },
      {
        id: 'WB-SPLIT-B', caseId: 'split2', group: '同斑拆两片 · 禁止重复扣',
        label: '跨斑片 B（右半）', tagId: 'YJ-2026-0008', spot: SPOTS.SPLIT2,
        contour: { outer: rect(1120, 900, 1240, 1000), holes: [] },
      },
      {
        id: 'WB-BIG3-A', caseId: 'big3', group: '大斑横跨三裁片',
        label: '三连片 A', tagId: 'YJ-2026-0007', spot: SPOTS.BIG3,
        contour: { outer: rect(300, 200, 420, 300), holes: [] },
      },
      {
        id: 'WB-BIG3-B', caseId: 'big3', group: '大斑横跨三裁片',
        label: '三连片 B', tagId: 'YJ-2026-0008', spot: SPOTS.BIG3,
        contour: { outer: rect(420, 200, 540, 300), holes: [] },
      },
      {
        id: 'WB-BIG3-C', caseId: 'big3', group: '大斑横跨三裁片',
        label: '三连片 C', tagId: 'YJ-2026-0031', spot: SPOTS.BIG3,
        contour: { outer: rect(540, 200, 660, 300), holes: [] },
      },
      {
        id: 'WB-GRAZE-TOUCH', caseId: 'graze', group: '极细擦边刁钻交集',
        label: '100×10 擦边条 · 切点', tagId: 'YJ-2026-0041', spot: SPOTS.GRAZE_TOUCH,
        contour: { outer: rect(0, 0, 100, 10), holes: [] },
      },
      {
        id: 'WB-GRAZE-UM', caseId: 'graze', group: '极细擦边刁钻交集',
        label: '100×10 擦边条 · 0.001mm', tagId: 'YJ-2026-0041', spot: SPOTS.GRAZE_UM,
        contour: { outer: rect(0, 0, 100, 10), holes: [] },
      },
      {
        id: 'WB-OUTSIDE', caseId: 'outside', group: '界外 / 孔洞 · 一分不扣',
        label: '普通裁片 · 斑点全在界外', tagId: 'YJ-2026-0001', spot: SPOTS.OUTSIDE,
        contour: { outer: rect(700, 400, 820, 520), holes: [] },
      },
      {
        id: 'WB-HOLE', caseId: 'hole', group: '界外 / 孔洞 · 一分不扣',
        label: '带 30×30 方孔裁片 · 斑在孔内', tagId: 'YJ-2026-0001', spot: SPOTS.IN_HOLE,
        contour: { outer: rect(0, 0, 120, 120), holes: [rect(45, 45, 75, 75)] },
      },
      {
        id: 'WB-BAG-PARENT', caseId: 'bag', mode: 'bag', variant: 'parent',
        group: '标斑面积不变 · 母版拼两片暗袋',
        label: '暗袋母版（V1 一整片）', tagId: 'YJ-2026-0013', spot: SPOTS.BAG,
        contour: { outer: rect(200, 1000, 400, 1120), holes: [] },
      },
      {
        id: 'WB-BAG-L', caseId: 'bag', mode: 'bag', variant: 'split',
        group: '标斑面积不变 · 母版拼两片暗袋',
        label: '暗袋左片（V2-SPLIT）', tagId: 'YJ-2026-0014', spot: SPOTS.BAG,
        contour: { outer: rect(200, 1000, 300, 1120), holes: [] },
      },
      {
        id: 'WB-BAG-R', caseId: 'bag', mode: 'bag', variant: 'split',
        group: '标斑面积不变 · 母版拼两片暗袋',
        label: '暗袋右片（V2-SPLIT）', tagId: 'YJ-2026-0015', spot: SPOTS.BAG,
        contour: { outer: rect(300, 1000, 400, 1120), holes: [] },
      },
      {
        id: 'WB-LOST-FULL', caseId: 'lost', mode: 'lost', variant: 'full',
        group: '真丢布 · 轮廓收缩追差额',
        label: '丢布片全版（V1-FULL）', tagId: 'YJ-2026-0021', spot: SPOTS.LOST,
        contour: { outer: rect(500, 1000, 660, 1120), holes: [] },
      },
      {
        id: 'WB-LOST-TRIM', caseId: 'lost', mode: 'lost', variant: 'trimmed',
        group: '真丢布 · 轮廓收缩追差额',
        label: '丢布片裁后版（V2-TRIMMED）', tagId: 'YJ-2026-0022', spot: SPOTS.LOST,
        contour: { outer: rect(500, 1000, 660, 1070), holes: [] },
      },
    ];
  }

  // Synthetic union / alternative contours used only by the conservation
  // invariants (never shown as queue rows).
  function buildAuditDefs() {
    return [
      { id: 'AUDIT-SPLIT2-UNION', spot: SPOTS.SPLIT2, contour: { outer: rect(1000, 900, 1240, 1000), holes: [] } },
      { id: 'AUDIT-BIG3-UNION', spot: SPOTS.BIG3, contour: { outer: rect(300, 200, 660, 300), holes: [] } },
      { id: 'AUDIT-BAG-PARENT', spot: SPOTS.BAG, contour: { outer: rect(200, 1000, 400, 1120), holes: [] } },
    ];
  }

  function tagFor(tagId, tagMap) {
    if (tagMap && tagMap.has(tagId)) return tagMap.get(tagId);
    return ANCHOR_TAGS[tagId] || null;
  }

  function areaOf(def) {
    const rec = {
      id: def.id, outer: def.contour.outer, holes: def.contour.holes || [],
      x: def.spot.x, y: def.spot.y, r: def.spot.r, segments: SEGMENTS,
    };
    return ClipRef.clipRecordRef(rec, SEGMENTS).area;
  }

  // Geometry + negotiated terms for every row; independent of checkbox state.
  function evaluate(defs, tagMap) {
    const records = defs.map((d) => ({
      id: d.id, outer: d.contour.outer, holes: d.contour.holes || [],
      x: d.spot.x, y: d.spot.y, r: d.spot.r, segments: SEGMENTS,
    }));
    const results = ClipRef.referenceClipBatch(records, { segments: SEGMENTS });
    return defs.map((d, i) => {
      const g = results[i];
      const tag = tagFor(d.tagId, tagMap);
      const win = ClipRef.circlePolygon(d.spot.x, d.spot.y, d.spot.r, SEGMENTS);
      const shareRing = ClipRef.clipToWindow(d.contour.outer, win);
      return {
        ...d,
        area: g.area,
        outerArea: g.outerArea,
        holeArea: g.holeArea,
        shareRing,
        rate: tag ? Number(tag.rate) : 0,
        supplier: tag ? tag.supplier : '',
        originalAmount: tag ? Number(tag.originalAmount) : null,
      };
    });
  }

  function isVisible(row, uiMode) {
    if (!row.mode) return true;
    return uiMode[row.mode] === row.variant;
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  // Apply inspector checkboxes and produce money totals + per-tag reconciliation.
  function summarize(pricedRows, checkedIds, uiMode) {
    const visible = pricedRows.filter((r) => isVisible(r, uiMode || {}));
    const rows = visible.map((r) => {
      const checked = checkedIds.has(r.id);
      const deductionExact = checked && r.area > 1e-10 ? r.area * r.rate : 0;
      return {
        ...r,
        checked,
        deductionExact,
        deductionCny: round2(deductionExact),
        decision: !checked ? '未勾选' : r.area <= 1e-10 ? '核验零扣' : '降等改作暗袋',
      };
    });

    const byTag = new Map();
    for (const r of rows) {
      if (!byTag.has(r.tagId)) {
        byTag.set(r.tagId, {
          tagId: r.tagId, supplier: r.supplier, rate: r.rate,
          originalAmount: r.originalAmount || 0, areaSum: 0, deductionExact: 0, rows: 0,
        });
      }
      const t = byTag.get(r.tagId);
      t.rows += 1;
      t.areaSum += r.area;
      if (r.checked) t.deductionExact += r.deductionExact;
    }
    const tags = [...byTag.values()].map((t) => ({
      ...t,
      areaSum: Number(t.areaSum.toFixed(6)),
      deductionCny: round2(t.deductionExact),
      payableCny: round2(t.originalAmount - t.deductionExact),
    }));

    const deductionExact = rows.reduce((s, r) => s + (r.checked ? r.deductionExact : 0), 0);
    const originalTotal = tags.reduce((s, t) => s + t.originalAmount, 0);
    const positiveChecked = rows.filter((r) => r.checked && r.area > 1e-10).length;
    const zeroRows = rows.filter((r) => r.area <= 1e-10).length;
    return {
      rows, tags,
      deductionCny: round2(deductionExact),
      deductionExact,
      originalTotalCny: round2(originalTotal),
      payableCny: round2(originalTotal - deductionExact),
      positiveChecked, zeroRows,
      visibleCount: rows.length,
    };
  }

  // Live conservation / zero-adjudication checks for the workbench invariant
  // strip. All thresholds mirror the Node acceptance (0.1 mm^2).
  function computeInvariants(pricedAll) {
    const byId = new Map(pricedAll.map((r) => [r.id, r]));
    const audit = evaluate(buildAuditDefs(), null);
    const auditById = new Map(audit.map((r) => [r.id, r]));
    const a = (id) => byId.get(id).area;
    const checks = [];
    const push = (id, name, ok, detail) => checks.push({ id, name, ok: !!ok, detail });

    const splitSum = a('WB-SPLIT-A') + a('WB-SPLIT-B');
    const splitUnion = auditById.get('AUDIT-SPLIT2-UNION').area;
    const splitErr = Math.abs(splitSum - splitUnion);
    push('split2-conservation', '同斑拆两片：A+B 份额 = 同版并集求交（不重复扣）',
      splitErr <= TOL, { partsSumMm2: splitSum, unionMm2: splitUnion, errorMm2: splitErr });

    const bigSum = a('WB-BIG3-A') + a('WB-BIG3-B') + a('WB-BIG3-C');
    const bigUnion = auditById.get('AUDIT-BIG3-UNION').area;
    const bigErr = Math.abs(bigSum - bigUnion);
    push('big3-conservation', '大斑跨三片：三片份额之和 = 整片并集求交',
      bigErr <= TOL, { partsSumMm2: bigSum, unionMm2: bigUnion, errorMm2: bigErr });

    const touch = a('WB-GRAZE-TOUCH');
    const um = a('WB-GRAZE-UM');
    push('graze-touch-zero', '切点极细擦边裁定为 0 面积', touch === 0, { areaMm2: touch });
    push('graze-um-positive', '0.001mm 极细擦边被捕获为微小正面积（< 0.01 mm²）',
      um > 1e-10 && um < 0.01, { areaMm2: um });

    push('outside-zero', '斑点完全在裁片界外 → 扣款面积严格为 0',
      a('WB-OUTSIDE') === 0, { areaMm2: a('WB-OUTSIDE') });
    push('hole-zero', '斑点落在孔洞内 → 污染份额为 0',
      a('WB-HOLE') === 0, { areaMm2: a('WB-HOLE') });

    const bagParent = a('WB-BAG-PARENT');
    const bagSplitSum = a('WB-BAG-L') + a('WB-BAG-R');
    const bagErr = Math.abs(bagParent - bagSplitSum);
    const rateBag = ANCHOR_TAGS['YJ-2026-0013'].rate;
    const moneyDelta = Math.abs(bagParent * rateBag - bagSplitSum * rateBag);
    push('bag-partition-conservation', '母版改拼两片暗袋：标斑面积不变、同原价单价差额≈0',
      bagErr <= TOL && moneyDelta <= TOL * rateBag + 1e-9,
      { parentAreaMm2: bagParent, splitAreaMm2: bagSplitSum, areaErrorMm2: bagErr, moneyDeltaCny: moneyDelta });

    const lostFull = a('WB-LOST-FULL');
    const lostTrim = a('WB-LOST-TRIM');
    const lostRate = ANCHOR_TAGS['YJ-2026-0021'].rate;
    const recovered = (lostFull - lostTrim) * lostRate;
    push('fabric-loss-chase', '真丢布：裁后轮廓面积收缩，按原签单价追回应差 > 0',
      lostTrim > 0 && lostTrim < lostFull && recovered > 0,
      { fullAreaMm2: lostFull, trimmedAreaMm2: lostTrim, recoveredDifferenceCny: round2(recovered) });

    return checks;
  }

  function defaultCheckedIds(pricedAll) {
    return new Set(pricedAll.filter((r) => r.area > 1e-10).map((r) => r.id));
  }

  return {
    SEGMENTS, TOL, ANCHOR_TAGS, SPOTS,
    buildRowDefs, buildAuditDefs,
    evaluate, summarize, computeInvariants, defaultCheckedIds, isVisible, round2,
  };
});

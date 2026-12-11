'use strict';

// The 60 real negotiation tags (议价签) that every settlement account is
// re-checked against. The dataset is deterministic: the same 60 tags are
// produced on every machine and the shipped JSON fixture is generated from this
// builder by scripts/gen-tags.js.
//
// A tag is the signed price agreement between the supplier and the inspection
// house for one style/lot contour version. `rate` is the negotiated deduction
// unit price in CNY per contaminated mm^2 (the original-price basis used when
// split pieces chase a difference). `originalAmount` is the contracted payable
// before defect deductions (原价款).

const { mulberry32 } = require('../engine/model');

const TAG_COUNT = 60;
const TAG_SEED = 0x51a9_2026;

const SUPPLIERS = [
  '南通恒顺纺织有限公司',
  '绍兴柯桥永盛布行',
  '苏州吴江锦源面料厂',
  '佛山顺德联盛纺织',
  '常州武进红光印染',
  '宁波鄞州海纳布艺',
  '潍坊昌邑利民织造',
  '东莞虎门鑫泰布料',
  '嘉兴海宁经编有限公司',
  '无锡锡山华茂纺织',
];

const NEGOTIATORS = ['王议价', '李验布', '陈核价', '赵对账', '周签单'];

// Style codes map to the contour catalog in src/settlement/contours.js.
const STYLE_CATALOG = [
  { code: 'bodice', label: '大身前片', baseRate: 0.0086 },
  { code: 'skirt', label: '裙摆后片', baseRate: 0.0072 },
  { code: 'cuff', label: '袖口片', baseRate: 0.0112 },
  { code: 'sleeve', label: '袖片', baseRate: 0.0081 },
  { code: 'placket', label: '门襟条', baseRate: 0.0124 },
  { code: 'pocket', label: '贴袋', baseRate: 0.0105 },
  { code: 'bag-parent', label: '暗袋母版', baseRate: 0.0098 },
  { code: 'bag-left', label: '暗袋左片', baseRate: 0.0098 },
  { code: 'bag-right', label: '暗袋右片', baseRate: 0.0098 },
  { code: 'lost-panel', label: '丢布片', baseRate: 0.0091 },
  { code: 'stain-pair-a', label: '跨斑片A', baseRate: 0.0093 },
  { code: 'stain-pair-b', label: '跨斑片B', baseRate: 0.0093 },
  { code: 'stain-tri-c', label: '跨大斑片C', baseRate: 0.0093 },
  { code: 'grazing-panel', label: '擦边试验片', baseRate: 0.0100 },
];

// Hand-anchored tags for the headline business scenarios. Their ids are stable
// and the audit suite finds the scenario lines through these tag ids.
const ANCHOR_TAGS = [
  { tagId: 'YJ-2026-0007', supplier: SUPPLIERS[0], styleCode: 'stain-pair-a', contourVersion: 'V1', rate: 0.0093, originalAmount: 1860.0 },
  { tagId: 'YJ-2026-0008', supplier: SUPPLIERS[0], styleCode: 'stain-pair-b', contourVersion: 'V1', rate: 0.0093, originalAmount: 1740.0 },
  { tagId: 'YJ-2026-0013', supplier: SUPPLIERS[2], styleCode: 'bag-parent', contourVersion: 'V1', rate: 0.0098, originalAmount: 2680.0 },
  { tagId: 'YJ-2026-0014', supplier: SUPPLIERS[2], styleCode: 'bag-left', contourVersion: 'V2-SPLIT', rate: 0.0098, originalAmount: 1340.0 },
  { tagId: 'YJ-2026-0015', supplier: SUPPLIERS[2], styleCode: 'bag-right', contourVersion: 'V2-SPLIT', rate: 0.0098, originalAmount: 1340.0 },
  { tagId: 'YJ-2026-0021', supplier: SUPPLIERS[4], styleCode: 'lost-panel', contourVersion: 'V1-FULL', rate: 0.0091, originalAmount: 2210.0 },
  { tagId: 'YJ-2026-0022', supplier: SUPPLIERS[4], styleCode: 'lost-panel', contourVersion: 'V2-TRIMMED', rate: 0.0091, originalAmount: 1890.0 },
  { tagId: 'YJ-2026-0031', supplier: SUPPLIERS[6], styleCode: 'stain-tri-c', contourVersion: 'V1', rate: 0.0093, originalAmount: 1580.0 },
  { tagId: 'YJ-2026-0041', supplier: SUPPLIERS[1], styleCode: 'grazing-panel', contourVersion: 'V1', rate: 0.0100, originalAmount: 980.0 },
];

function round2(v) {
  return Math.round(v * 100) / 100;
}

function buildNegotiationTags(seed = TAG_SEED) {
  const rnd = mulberry32(seed);
  const anchorByNo = new Map(ANCHOR_TAGS.map((t) => [Number(t.tagId.slice(-4)), t]));
  const tags = [];
  for (let i = 1; i <= TAG_COUNT; ++i) {
    const no = String(i).padStart(4, '0');
    const anchor = anchorByNo.get(i);
    if (anchor) {
      tags.push({
        ...anchor,
        batchNo: `PC2026-${String(100 + i)}`,
        signedDate: `2026-${String(11 - (i % 2)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`,
        negotiator: NEGOTIATORS[i % NEGOTIATORS.length],
        currency: 'CNY',
        tagKind: 'negotiation',
      });
      continue;
    }
    const style = STYLE_CATALOG[Math.floor(rnd() * 6)]; // mostly the six production styles
    const supplier = SUPPLIERS[Math.floor(rnd() * SUPPLIERS.length)];
    const rateJitter = 0.82 + rnd() * 0.36;
    const rate = Math.round(style.baseRate * rateJitter * 1e6) / 1e6;
    const pieces = 18 + Math.floor(rnd() * 30);
    const originalAmount = round2(420 + rnd() * 4600);
    const month = 9 + Math.floor(rnd() * 3);
    const day = 1 + Math.floor(rnd() * 27);
    tags.push({
      tagId: `YJ-2026-${no}`,
      supplier,
      batchNo: `PC2026-${100 + i}`,
      styleCode: style.code,
      styleLabel: style.label,
      contourVersion: ['V1', 'V1', 'V1', 'V2'][Math.floor(rnd() * 4)],
      rate,
      originalAmount,
      pieceCount: pieces,
      signedDate: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      negotiator: NEGOTIATORS[Math.floor(rnd() * NEGOTIATORS.length)],
      currency: 'CNY',
      tagKind: 'negotiation',
    });
  }
  return tags;
}

// Tolerate the field names a caller's tag fixture may use.
function tagRate(tag) {
  const r = tag.rate ?? tag.deductionRate ?? tag.unitPrice ?? tag.pricePerMm2;
  const n = Number(r);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`议价签 ${tag.tagId} 缺少有效的核减单价`);
  return n;
}

function tagOriginalAmount(tag) {
  const v = Number(tag.originalAmount ?? tag.originalPayable ?? tag.amount ?? 0);
  if (!Number.isFinite(v) || v < 0) throw new Error(`议价签 ${tag.tagId} 缺少有效的原价款`);
  return v;
}

function validateTags(tags) {
  const errors = [];
  const ids = new Set();
  if (!Array.isArray(tags) || tags.length !== TAG_COUNT) {
    errors.push(`议价签数量必须为 ${TAG_COUNT}，实际 ${Array.isArray(tags) ? tags.length : '非数组'}`);
  }
  for (const t of tags || []) {
    if (!t || typeof t.tagId !== 'string' || !/^YJ-2026-\d{4}$/.test(t.tagId)) {
      errors.push(`议价签编号非法: ${JSON.stringify(t && t.tagId)}`);
    } else if (ids.has(t.tagId)) {
      errors.push(`议价签编号重复: ${t.tagId}`);
    } else {
      ids.add(t.tagId);
    }
    if (t && !t.supplier) errors.push(`${t.tagId}: 缺少供货商`);
    try {
      if (t) tagRate(t);
    } catch (e) {
      errors.push(e.message);
    }
    try {
      if (t) tagOriginalAmount(t);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return errors;
}

module.exports = {
  TAG_COUNT,
  TAG_SEED,
  SUPPLIERS,
  NEGOTIATORS,
  STYLE_CATALOG,
  ANCHOR_TAGS,
  buildNegotiationTags,
  tagRate,
  tagOriginalAmount,
  validateTags,
  round2,
};

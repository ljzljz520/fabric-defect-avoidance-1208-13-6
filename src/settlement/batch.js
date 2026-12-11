'use strict';

// Whole-batch pricing orchestration and the 90,000-record performance corpus.
//
// buildStressRecords() deterministically produces exactly N clipping records
// (default 90,000 = 1,500 piece instances x 60 defect checks) with a controlled
// mix of deep interiors, vertex anchors, ultra-thin grazing, far-outside misses
// and large spanning spots. runBatchPricing() runs the native polygon batch and
// emits one complete adjudication/compensation row per record.

const { performance } = require('perf_hooks');
const { mulberry32 } = require('../engine/model');
const { TEMPLATES, placeGeometry } = require('./contours');
const { tagRate } = require('./tags');
const { nativeClipRecords, packRecords } = require('./native-batch');
const { referenceClipBatch } = require('../../reference/clip-reference');

const STRESS_RECORD_COUNT = 90000;
const STRESS_SEED = 0x9a1_7e;

function localToWorld(lx, ly, placement) {
  const c = Math.cos(placement.rotation), s = Math.sin(placement.rotation);
  return {
    x: placement.x + lx * c - ly * s,
    y: placement.y + lx * s + ly * c,
  };
}

// Deterministic 90k-record corpus. `tags` only supplies tag ids for joining rates;
// geometry generation does not depend on it.
function buildStressRecords(n = STRESS_RECORD_COUNT, tags = null, seed = STRESS_SEED) {
  const rnd = mulberry32(seed);
  const templateKeys = [
    'bodice', 'skirt', 'cuff', 'sleeve', 'placket', 'pocket',
    'grazing-panel', 'holed-panel', 'stain-pair-a', 'bag-parent',
  ];
  const tagIds = tags ? tags.map((t) => t.tagId) : null;
  const records = new Array(n);

  for (let i = 0; i < n; ++i) {
    const tplKey = templateKeys[i % templateKeys.length];
    const tpl = TEMPLATES[tplKey];
    // 60 columns of piece instances; rows march down a large layout canvas.
    const col = i % 60;
    const row = Math.floor(i / 60);
    const placement = {
      x: 120 + col * 280 + (rnd() - 0.5) * 60,
      y: 120 + row * 520 + (rnd() - 0.5) * 80,
      rotation: (rnd() - 0.5) * 0.5,
    };
    const geo = placeGeometry(tpl, placement);

    // Local bbox of the outer ring.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k < tpl.outer.length; k += 2) {
      minX = Math.min(minX, tpl.outer[k]); maxX = Math.max(maxX, tpl.outer[k]);
      minY = Math.min(minY, tpl.outer[k + 1]); maxY = Math.max(maxY, tpl.outer[k + 1]);
    }
    const w = maxX - minX, h = maxY - minY;

    const modeRoll = rnd();
    let lx, ly, r;
    if (modeRoll < 0.42) {
      // Anchor on an outer vertex: always a genuine positive intersection.
      const vi = Math.floor(rnd() * (tpl.outer.length / 2)) * 2;
      lx = tpl.outer[vi] + (rnd() - 0.5) * 10;
      ly = tpl.outer[vi + 1] + (rnd() - 0.5) * 10;
      r = 2 + rnd() * 10;
    } else if (modeRoll < 0.66) {
      // Interior cloud.
      lx = minX + rnd() * w;
      ly = minY + rnd() * h;
      r = 3 + rnd() * 11;
    } else if (modeRoll < 0.82) {
      // Edge grazing: sample an edge and sit just outside/on it.
      const ei = Math.floor(rnd() * (tpl.outer.length / 2));
      const j = (ei + 1) % (tpl.outer.length / 2);
      const ax = tpl.outer[ei * 2], ay = tpl.outer[ei * 2 + 1];
      const bx = tpl.outer[j * 2], by = tpl.outer[j * 2 + 1];
      const ex = bx - ax, ey = by - ay;
      const len = Math.hypot(ex, ey) || 1;
      const nx = -ey / len, ny = ex / len; // edge normal
      const t = rnd();
      const edgeX = ax + ex * t, edgeY = ay + ey * t;
      const gap = -0.05 + rnd() * 2.2;    // negative = slightly inside
      lx = edgeX + nx * gap;
      ly = edgeY + ny * gap;
      r = 1 + rnd() * 7;
    } else if (modeRoll < 0.92) {
      // Far outside: zero adjudication.
      lx = maxX + 200 + rnd() * 800;
      ly = maxY + 200 + rnd() * 800;
      r = 2 + rnd() * 8;
    } else {
      // Large spanning spot around the piece centre.
      lx = (minX + maxX) / 2 + (rnd() - 0.5) * w * 0.4;
      ly = (minY + maxY) / 2 + (rnd() - 0.5) * h * 0.4;
      r = 25 + rnd() * 45;
    }

    const world = localToWorld(lx, ly, placement);
    const tagId = tagIds ? tagIds[i % tagIds.length] : `YJ-2026-${String((i % 60) + 1).padStart(4, '0')}`;
    records[i] = {
      id: `CR${String(i + 1).padStart(6, '0')}`,
      tagId,
      template: tplKey,
      checked: i % 7 === 0,
      outer: geo.outer,
      holes: geo.holes,
      x: world.x,
      y: world.y,
      r,
      segments: 128,
    };
  }
  return records;
}

// Full batch pricing: pack -> native clip -> one detail row per record.
function runBatchPricing(records, tags, options = {}) {
  const engine = options.engine || null;
  const segments = options.segments || 128;
  const tagMap = new Map((tags || []).map((t) => [t.tagId, t]));

  const t0 = performance.now();
  const clipped = nativeClipRecords(records, { engine: engine || undefined, segments });
  const tClipEnd = performance.now();

  const details = new Array(records.length);
  let areaSum = 0;
  let positive = 0;
  let checkedRows = 0;
  let checkedPositive = 0;
  let deductionExact = 0;
  for (let i = 0; i < records.length; ++i) {
    const rec = records[i];
    const area = clipped[i].area;
    if (area > 1e-10) { positive += 1; areaSum += area; }
    const tag = tagMap.get(rec.tagId);
    const rate = tag ? tagRate(tag) : (rec.rate || 0);
    const isChecked = rec.checked === true;
    if (isChecked) checkedRows += 1;
    const amount = isChecked && area > 1e-10 ? area * rate : 0;
    if (amount > 0) { checkedPositive += 1; deductionExact += amount; }
    details[i] = {
      recordId: rec.id,
      tagId: rec.tagId,
      template: rec.template,
      checked: isChecked,
      spotX: round3(rec.x), spotY: round3(rec.y), spotRadius: round3(rec.r),
      contaminatedAreaMm2: round6(area),
      outerAreaMm2: round6(clipped[i].outerArea),
      holeDeductionMm2: round6(clipped[i].holeArea),
      ratePerMm2Cny: rate,
      deductionCny: Math.round(amount * 100) / 100,
      decision: !isChecked ? 'not-checked' : area > 1e-10 ? 'downgrade-pocket' : 'verified-zero',
    };
  }
  const t1 = performance.now();

  return {
    recordCount: records.length,
    threads: clipped.threads,
    nativeHitCount: clipped.hitCount,
    positiveRecords: positive,
    checkedRows,
    checkedPositive,
    areaSumMm2: areaSum,
    deductionExactCny: deductionExact,
    deductionTotalCny: Math.round(deductionExact * 100) / 100,
    msPackAndClip: tClipEnd - t0,
    msDetailBuild: t1 - tClipEnd,
    msTotal: t1 - t0,
    details,
  };
}

function minOf(xs) {
  let m = Infinity;
  for (const x of xs) if (x < m) m = x;
  return m;
}

function medianOf(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Time the native kernel call alone (packing done upfront) and the JS reference
// sweep over the same records. Repeated samples with best/median reporting keep
// the verdict stable on a shared host where a single run can be descheduled.
function benchmarkKernels(records, options = {}) {
  const engine = options.engine;
  const segments = options.segments || 128;
  const nativeRuns = options.nativeRuns || 5;
  const refRuns = options.refRuns || 3;
  const { blob, offsets } = packRecords(records);

  // Warm up OpenMP team / caches.
  engine.clipBatch(blob, offsets, Math.min(256, records.length), segments);

  const nativeSamples = [];
  let nativeOut = null;
  for (let r = 0; r < nativeRuns; ++r) {
    const t0 = performance.now();
    nativeOut = engine.clipBatch(blob, offsets, records.length, segments);
    nativeSamples.push(performance.now() - t0);
  }

  const refSamples = [];
  let refRows = null;
  for (let r = 0; r < refRuns; ++r) {
    const t0 = performance.now();
    refRows = referenceClipBatch(records, { segments });
    refSamples.push(performance.now() - t0);
  }

  const nativeKernelMs = minOf(nativeSamples);
  const referenceMs = minOf(refSamples);
  return {
    nativeKernelMs,
    referenceMs,
    nativeMedianMs: medianOf(nativeSamples),
    referenceMedianMs: medianOf(refSamples),
    nativeSamples,
    refSamples,
    ratio: nativeKernelMs / referenceMs,
    ratioMedian: medianOf(nativeSamples) / medianOf(refSamples),
    threads: nativeOut.threads,
    nativeAreas: nativeOut.areas,
    refRows,
  };
}

// One full 90k-scale native call timed after a small warmup. The audit uses
// this as a cheap host-health probe before committing to a full sampled round:
// a healthy two-thread kernel takes ~0.25-0.35 s here, while a stolen-vCPU
// starvation window pins it near 1 s for every call.
function timeNativeOnce(records, engine, segments = 128) {
  const { blob, offsets } = packRecords(records);
  engine.clipBatch(blob, offsets, Math.min(256, records.length), segments);
  const t0 = performance.now();
  const out = engine.clipBatch(blob, offsets, records.length, segments);
  return { ms: performance.now() - t0, threads: out.threads };
}

// Differential check of every record: native batch vs independent JS clipping.
function differentialAreas(records, nativeAreas, refRows, tol = 0.1) {
  let maxDiff = 0;
  let maxAt = -1;
  let mismatches = 0;
  for (let i = 0; i < records.length; ++i) {
    const d = Math.abs(nativeAreas[i] - refRows[i].area);
    if (d > maxDiff) { maxDiff = d; maxAt = i; }
    if (d > tol) mismatches += 1;
  }
  return { maxDiff, maxAt, mismatches, tol };
}

function round3(v) { return Math.round(v * 1000) / 1000; }
function round6(v) { return Math.round(v * 1e6) / 1e6; }

module.exports = {
  STRESS_RECORD_COUNT,
  STRESS_SEED,
  buildStressRecords,
  runBatchPricing,
  benchmarkKernels,
  timeNativeOnce,
  differentialAreas,
  localToWorld,
};

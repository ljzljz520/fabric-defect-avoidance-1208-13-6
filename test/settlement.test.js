'use strict';

// Node's built-in test suite for the settlement layer. Run with:
//   npm run test:settlement
// The authoritative dual-core timing gate lives in
// scripts/settlement-acceptance.js (which re-execs with OMP_NUM_THREADS=2);
// here we pin the same budget before the native addon is first loaded so the
// in-process performance assertions are deterministic too.

process.env.OMP_NUM_THREADS = process.env.OMP_NUM_THREADS || '2';
// Avoid libgomp active-spin barrier amplification on the shared ARM host
// (see scripts/settlement-acceptance.js). Set before the addon is loaded.
process.env.OMP_WAIT_POLICY = process.env.OMP_WAIT_POLICY || 'PASSIVE';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const { runSettlementAudit, runPerformanceAudit, SUB_REGION_TOL } = require('../src/settlement/audit');
const { nativeClipRecords, loadNativeEngine } = require('../src/settlement/native-batch');
const { referenceClipBatch } = require('../reference/clip-reference');
const { buildNegotiationTags, validateTags } = require('../src/settlement/tags');

test('60 deterministic negotiation tags validate and match the shipped JSON', () => {
  const tags = buildNegotiationTags();
  assert.equal(tags.length, 60);
  assert.deepEqual(validateTags(tags), []);
  const shipped = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'data', 'negotiation-tags.json'), 'utf8'));
  assert.equal(shipped.length, 60);
  for (let i = 0; i < 60; ++i) {
    assert.equal(shipped[i].tagId, tags[i].tagId);
    assert.equal(shipped[i].rate, tags[i].rate);
    assert.equal(shipped[i].originalAmount, tags[i].originalAmount);
  }
});

test('full settlement audit: every named check passes', () => {
  const a = runSettlementAudit();
  if (!a.ok) {
    for (const f of a.failures) {
      console.error(`FAILED CHECK: ${f.name}\n${JSON.stringify(f.detail, null, 2).slice(0, 2000)}`);
    }
  }
  assert.equal(a.ok, true, `${a.failures.length} audit checks failed`);
  assert.ok(a.checks.length >= 60, `expected >=60 checks, got ${a.checks.length}`);

  // Headline invariants.
  assert.ok(a.metrics.worstGeoDiff <= SUB_REGION_TOL);
  assert.equal(a.recon.tagCount, 60);
  assert.deepEqual(a.recon.unknownTagIds, []);
  assert.ok(a.recon.totalPayableCny > 0);
  assert.equal(a.details.detailCount, a.metrics.activeClaims);
  assert.equal(a.details.adjustments.length, 2); // one split delta + one fabric-loss delta
  assert.ok(a.details.rejections.length >= 130);
});

test('two callbacks never double-count the split stain; split/loss chase deltas', () => {
  const a = runSettlementAudit();
  const { ledger, world } = a;

  const split2 = ledger.activeClaims().filter((c) => c.spotId === 'ST-SPLIT2');
  assert.equal(split2.length, 2);
  const keys = new Set(ledger.activeClaims().map((c) => c.key));
  assert.equal(keys.size, ledger.activeClaims().length);

  // Re-delivering report1 a fourth time changes nothing.
  const before = ledger.activeClaims().length;
  const receipt = ledger.ingestReport(world.report1);
  assert.equal(receipt.duplicateDelivery, true);
  assert.equal(ledger.activeClaims().length, before);

  // The split adjustment conserves area and books the rate-basis difference.
  const splitAdj = ledger.adjustments.find((x) => x.kind === 'split');
  assert.ok(splitAdj);
  assert.ok(splitAdj.conservationError <= 0.1);

  const lossAdj = ledger.adjustments.find((x) => x.kind === 'fabric-loss');
  assert.ok(lossAdj);
  assert.ok(lossAdj.deltaArea < 0);
  assert.ok(lossAdj.recoveredDifferenceCny > 0);

  // Every physical stain aggregate stays at or under its disk area (+tol).
  for (const agg of ledger.stainAggregate()) {
    assert.equal(agg.overDisk, false, `spot ${agg.spotId} over-counted`);
  }
});

test('90k records: <=1.6s end-to-end, native < reference/4, differential <=0.1', { timeout: 480000 }, () => {
  const p = runPerformanceAudit();
  if (!p.ok) {
    for (const f of p.failures) {
      console.error(`FAILED PERF CHECK: ${f.name}\n${JSON.stringify(f.detail).slice(0, 1200)}`);
    }
  }
  assert.equal(p.ok, true, `${p.failures.length} performance checks failed`);
  assert.ok(p.batchMsBest <= 1600, `batch best ${p.batchMsBest}ms > 1600`);
  assert.ok(p.bench.ratio < 0.25, `ratio ${p.bench.ratio} >= 0.25`);
  assert.equal(p.differential.mismatches, 0);
  assert.ok(p.differential.maxDiff <= 0.1);
  assert.equal(p.priced.details.length, 90000);
  assert.ok(p.rounds.length >= 1);
});

test('fuzz: 300 random (incl. concave/holed) records native vs JS reference <=0.1 mm2', { timeout: 120000 }, () => {
  const engine = loadNativeEngine();
  let seed = 0xf00d_2026;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  function randomPolygon(cx, cy, radius, n, concave) {
    const ring = [];
    for (let i = 0; i < n; ++i) {
      const a = (i / n) * Math.PI * 2;
      const rr = radius * (concave ? (0.55 + rnd() * 0.75) : (0.8 + rnd() * 0.2));
      ring.push(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    return ring;
  }

  const records = [];
  for (let i = 0; i < 300; ++i) {
    const cx = 200 + rnd() * 400;
    const cy = 200 + rnd() * 400;
    const radius = 40 + rnd() * 120;
    const n = 3 + Math.floor(rnd() * 9);
    const concave = rnd() < 0.4;
    const outer = randomPolygon(cx, cy, radius, n, concave);
    const holes = [];
    if (rnd() < 0.3) {
      holes.push(randomPolygon(cx + (rnd() - 0.5) * radius * 0.4,
        cy + (rnd() - 0.5) * radius * 0.4, radius * (0.15 + rnd() * 0.2), 4 + Math.floor(rnd() * 4), false));
    }
    records.push({
      id: `FUZZ${String(i).padStart(4, '0')}`,
      outer, holes,
      x: cx + (rnd() - 0.5) * radius * 1.6,
      y: cy + (rnd() - 0.5) * radius * 1.6,
      r: 5 + rnd() * radius * 0.9,
      segments: [32, 64, 128, 256][Math.floor(rnd() * 4)],
    });
  }

  // The native ABI takes one segment count per batch, so group records by the
  // same seg and compare against the reference at the identical tessellation.
  const bySeg = new Map();
  for (const rec of records) {
    if (!bySeg.has(rec.segments)) bySeg.set(rec.segments, []);
    bySeg.get(rec.segments).push(rec);
  }
  let matchedMax = 0;
  let worst = { id: null, diff: 0, seg: 0 };
  for (const [seg, group] of bySeg) {
    const n = nativeClipRecords(group, { engine, segments: seg });
    const r = referenceClipBatch(group, { segments: seg });
    for (let i = 0; i < group.length; ++i) {
      const d = Math.abs(n[i].area - r[i].area);
      if (d > matchedMax) matchedMax = d;
      if (d > worst.diff) worst = { id: group[i].id, diff: d, seg };
    }
  }
  assert.ok(matchedMax <= SUB_REGION_TOL,
    `fuzz matched-seg max diff ${matchedMax} at ${JSON.stringify(worst)} > 0.1`);
});

test('scripts/settlement-acceptance.js exits 0 and writes both detail artifacts', { timeout: 600000 }, () => {
  const repoRoot = path.join(__dirname, '..');
  const r = cp.spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'settlement-acceptance.js')], {
    cwd: repoRoot,
    env: { ...process.env, OMP_NUM_THREADS: '2' },
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    console.error(r.stdout.slice(-4000));
    console.error(r.stderr.slice(-4000));
  }
  assert.equal(r.status, 0, 'settlement acceptance script failed');
  const reportPath = path.join(repoRoot, 'build', 'settlement-details.json');
  const batchPath = path.join(repoRoot, 'build', 'settlement-90k-details.json');
  assert.ok(fs.existsSync(reportPath));
  assert.ok(fs.existsSync(batchPath));
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.verdict.allOk, true);
  assert.equal(report.thresholds.stressRecords, 90000);
  assert.equal(report.host.ompNumThreads, '2');
  assert.ok(report.summary.batch90kMsTotal <= 1600);
  assert.ok(report.summary.nativeRatio < 0.25);
  const batch = JSON.parse(fs.readFileSync(batchPath, 'utf8'));
  assert.equal(batch.length, 90000);
});

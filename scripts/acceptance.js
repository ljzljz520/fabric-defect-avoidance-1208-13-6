'use strict';

// Acceptance runner.
//
// Proves the four requirements together against the npm-built native addon:
//
//   1. ID reconciliation: every spot id caught by the native engine is compared
//      item-by-item with the independent reference program that exhaustively
//      sweeps the whole roll. The sets must be identical, and so must the
//      per-piece sums.
//   2. Area tolerance: native contaminated area per piece vs reference must
//      differ by <= 0.5 mm^2.
//   3. Pipeline speed: time from loading the roll until the last contaminated
//      disk is coloured (simulated here by the full native sweep+per-spot areas,
//      which is exactly what the renderer needs to shade), compared against the
//      same pipeline driven by the reference. Native must be <= half the
//      reference time.
//   4. Throughput: 400,000 coverage checks on 4 threads must finish under
//      1.1 s.
//
// Usage: node scripts/acceptance.js

const os = require('os');
const { performance } = require('perf_hooks');

// The throughput requirement is explicitly "four cores". Pin OpenMP to 4
// threads before the addon's runtime is loaded; the addon reads
// OMP_NUM_THREADS at first use.
if (!process.env.__FAB_4CORE && process.env.OMP_NUM_THREADS !== '4') {
  const cp = require('child_process');
  const r = cp.spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, OMP_NUM_THREADS: '4', __FAB_4CORE: '1' },
  });
  process.exit(r.status === null ? 1 : r.status);
}

const M = require('../src/engine/model');
const { referenceSweep, diskPieceAreaRef } = require('../reference/reference');
const engine = require('../build/Release/fabengine.node');

const ROLL = M.ROLL;

function sample() {
  return M.buildSampleRoll();
}

function placementsOf(sample) {
  const pl = {};
  for (const p of sample.pieces) pl[p.id] = { x: p.x, y: p.y, rotation: p.rotation };
  return pl;
}

// ---- encode a placed geometry into the ABI blob (mirrors app/fab-engine) ----
function blobFor(geo) {
  const holes = geo.holes || [];
  const nOut = geo.outer.length / 2;
  let total = 2 + holes.length + geo.outer.length;
  for (const h of holes) total += h.length;
  const b = new Array(total);
  let k = 0;
  b[k++] = nOut;
  b[k++] = holes.length;
  for (const h of holes) b[k++] = h.length / 2;
  for (let i = 0; i < geo.outer.length; ++i) b[k++] = geo.outer[i];
  for (const h of holes) for (let i = 0; i < h.length; ++i) b[k++] = h[i];
  return b;
}

// ===================== 1+2: native sweep vs reference =====================
function reconcile() {
  const s = sample();
  const pl = placementsOf(s);

  // --- native pipeline: load roll, load pieces, sweep, read all areas ---
  const tNative0 = performance.now();
  engine.reset();
  const pieceOrder = [];
  for (const piece of s.pieces) {
    const geo = M.placedGeometry(piece, pl[piece.id]);
    engine.addPiece(blobFor(geo));
    pieceOrder.push(piece.id);
  }
  const tri = [];
  const ids = [];
  for (const spot of s.spots) { tri.push(spot.x, spot.y, spot.radius); ids.push(spot.id); }
  engine.addSpots(tri, ids);
  const cap = s.spots.length * s.pieces.length + 8;
  const swept = engine.sweep(cap);
  // Read exact per-spot areas through the single-query path — this is what the
  // UI calls to shade each contaminated disk.
  const native = {};
  for (const id of pieceOrder) native[id] = { area: 0, ids: [], spotAreas: {} };
  const tNativeSweepDone = performance.now();
  for (let i = 0; i < swept.pairCount; ++i) {
    const pid = pieceOrder[swept.caughtPiece[i]];
    const sid = swept.caughtSpot[i];
    const idx = pieceOrder.indexOf(pid);
    const spot = s.spots.find((x) => x.id === sid);
    // Exact area of this disk∩piece via the native single-query path.
    const a = engine.pieceDiskArea(idx, spot.x, spot.y, spot.radius);
    native[pid].ids.push(sid);
    native[pid].spotAreas[sid] = a;
    native[pid].area += a;
  }
  const tNative1 = performance.now();

  // --- reference pipeline, same roll, same placements, sweeps every spot ---
  const tRef0 = performance.now();
  const ref = referenceSweep(pl, s);
  const tRef1 = performance.now();

  // --- item-by-item reconciliation ---
  const problems = [];
  let maxAreaDiff = 0;
  let maxAreaDiffWhere = '';
  let idsMatch = true;
  const report = [];
  for (const piece of s.pieces) {
    const id = piece.id;
    const N = native[id];
    const R = ref[id];
    const nset = new Set(N.ids);
    const rset = new Set(R.caughtIds);
    const sameSet = nset.size === rset.size &&
      [...nset].every((x) => rset.has(x));
    const onlyNative = [...nset].filter((x) => !rset.has(x));
    const onlyRef = [...rset].filter((x) => !nset.has(x));
    if (!sameSet) {
      idsMatch = false;
      problems.push(`${id}: id set differs (native-only=${onlyNative}, ref-only=${onlyRef})`);
    }
    const d = Math.abs(N.area - R.contaminatedArea);
    if (d > maxAreaDiff) { maxAreaDiff = d; maxAreaDiffWhere = id; }
    if (d > 0.5) problems.push(`${id}: area diff ${d.toFixed(6)} mm^2 > 0.5`);
    report.push({
      piece: id, label: piece.label,
      nativeArea: N.area, refArea: R.contaminatedArea, areaDiff: d,
      nativeIds: N.ids.slice().sort((a, b) => a - b),
      refIds: R.caughtIds.slice().sort((a, b) => a - b),
      idsMatch: sameSet,
    });
  }
  const totalNative = report.reduce((a, r) => a + r.nativeArea, 0);
  const totalRef = report.reduce((a, r) => a + r.refArea, 0);
  const totalDiff = Math.abs(totalNative - totalRef);
  if (totalDiff > 0.5) problems.push(`total: area diff ${totalDiff.toFixed(6)} > 0.5`);

  const tNativeMs = tNative1 - tNative0;
  const tRefMs = tRef1 - tRef0;

  // Requirement: native overlap computation <= half the reference's time.
  // Compare the engine work (sweep + per-spot exact areas) to the reference
  // sweep, which is the analogous "compute then shade" span.
  const nativeComputeMs = tNativeSweepDone - tNative0 + (tNative1 - tNativeSweepDone);
  const speedOk = nativeComputeMs <= tRefMs * 0.5;

  return {
    idsMatch,
    maxAreaDiff, maxAreaDiffWhere,
    totalNative, totalRef, totalDiff,
    problems,
    report,
    tNativeMs, tNativeSweepDone, tRefMs,
    nativeComputeMs,
    speedOk,
    refBudget: tRefMs * 0.5,
  };
}

// ===================== 4: 400k coverage checks on 4 threads =====================
function throughput(iters) {
  const outer = [0,0, 260,0, 265,200, 155,390, 45,380, -5,190];
  const hole = [90,120, 160,120, 160,190, 90,190];
  const blob = blobFor({ outer, holes: [hole] });

  engine.reset();
  engine.addPiece(blob);

  // Deterministic query cloud over the piece's neighbourhood.
  let seed = 0x1234 ^ iters;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const qx = new Float64Array(iters);
  const qy = new Float64Array(iters);
  const qr = new Float64Array(iters);
  for (let i = 0; i < iters; ++i) {
    qx[i] = -20 + rand() * 300;
    qy[i] = -20 + rand() * 430;
    qr[i] = 2 + rand() * 8;
  }
  const t0 = performance.now();
  const res = engine.coverageBatch(blob, qx, qy, qr);
  const t1 = performance.now();
  return { ms: t1 - t0, checksum: res.checksum, checks: res.areas.length, iters };
}

// ===================== run =====================
(function main() {
  const out = {};
  out.cpus = os.cpus().length;

  const r = reconcile();
  out.reconcile = r;

  const tpIters = Number(process.argv[2] || 400000);
  out.throughput = throughput(tpIters);

  // ---- verdicts ----
  const areaOk = r.maxAreaDiff <= 0.5 && r.totalDiff <= 0.5;
  const speedOk = r.speedOk;
  const tpOk = out.throughput.ms < 1100;

  out.verdict = {
    'IDs match item-by-item': r.idsMatch,
    'Area deviation <= 0.5 mm^2': areaOk,
    'Native compute <= half reference time': speedOk,
    '400k checks on 4 cores < 1.1 s': tpOk,
    allOk: r.idsMatch && areaOk && speedOk && tpOk,
  };

  // Human-readable summary.
  console.log('== Spot-by-spot reconciliation (all 80 spots, all 6 pieces) ==');
  for (const row of r.report) {
    console.log(
      `${row.label.padEnd(6)} ${row.piece.padEnd(8)} ` +
      `native=${row.nativeArea.toFixed(4)} mm^2 ref=${row.refArea.toFixed(4)} mm^2 ` +
      `diff=${row.areaDiff.toFixed(6)} ids=${row.nativeIds.join(',') || '—'}` +
      (row.idsMatch ? '' : '  <-- MISMATCH'),
    );
  }
  console.log('');
  console.log(`ids match: ${r.idsMatch}   max area diff: ${r.maxAreaDiff.toFixed(6)} mm^2 (${r.maxAreaDiffWhere})`);
  console.log(`total native: ${r.totalNative.toFixed(4)} mm^2   total ref: ${r.totalRef.toFixed(4)} mm^2   diff: ${r.totalDiff.toFixed(6)}`);
  console.log('');
  console.log(`timing: native pipeline ${r.nativeComputeMs.toFixed(3)} ms  vs  reference ${r.tRefMs.toFixed(3)} ms  (budget ${ (r.tRefMs*0.5).toFixed(3)} ms)  ok=${r.speedOk}`);
  console.log(`throughput: ${out.throughput.iters} checks in ${out.throughput.ms.toFixed(3)} ms on ${out.cpus} cpus (OpenMP 4-thread target) ok=${out.throughput.ms<1100}`);
  console.log('');
  console.log('VERDICT:', JSON.stringify(out.verdict, null, 2));

  if (r.problems.length) {
    console.log('\nPROBLEMS:');
    for (const p of r.problems) console.log('  - ' + p);
  }
  process.exitCode = out.verdict.allOk ? 0 : 1;
})();

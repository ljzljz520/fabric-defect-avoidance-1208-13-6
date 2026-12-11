'use strict';

// JS bridge to the native polygon-clip batch addon
// (build/Release/fabengine.node, same addon as scripts/acceptance.js).
//
// Records are packed into one flat double blob with an Int32 offset table so
// 90k records cross the N-API boundary in a single call. The C++ kernel runs
// the Sutherland-Hodgman polygon intersection across OpenMP threads.

const ADDON_PATH = '../../build/Release/fabengine.node';

function loadNativeEngine() {
  return require(ADDON_PATH);
}

// Pack records into the ABI layout documented in core_abi.h:
//   per record at offsets[i]: [sx, sy, sr, nOut, nHoles, holeCounts...,
//                              outer(2*nOut), holes...]
function packRecords(records) {
  const n = records.length;
  const offsets = new Int32Array(n + 1);
  let total = 0;
  for (let i = 0; i < n; ++i) {
    const rec = records[i];
    const holes = rec.holes || [];
    offsets[i] = total;
    total += 5 + holes.length + rec.outer.length;
    for (const h of holes) total += h.length;
  }
  offsets[n] = total;

  const blob = new Float64Array(total);
  let p = 0;
  for (let i = 0; i < n; ++i) {
    const rec = records[i];
    const holes = rec.holes || [];
    blob[p++] = rec.x;
    blob[p++] = rec.y;
    blob[p++] = rec.r;
    blob[p++] = rec.outer.length / 2;
    blob[p++] = holes.length;
    for (const h of holes) blob[p++] = h.length / 2;
    for (let k = 0; k < rec.outer.length; ++k) blob[p++] = rec.outer[k];
    for (const h of holes) for (let k = 0; k < h.length; ++k) blob[p++] = h[k];
  }
  return { blob, offsets };
}

// Run the native kernel and return aligned result rows.
function nativeClipRecords(records, options = {}) {
  const engine = options.engine || loadNativeEngine();
  const segments = options.segments || 128;
  if (records.length === 0) return [];
  const { blob, offsets } = packRecords(records);
  const out = engine.clipBatch(blob, offsets, records.length, segments);
  const rows = new Array(records.length);
  for (let i = 0; i < records.length; ++i) {
    rows[i] = {
      recordId: records[i].id,
      area: out.areas[i],
      outerArea: out.outerAreas[i],
      holeArea: out.holeAreas[i],
    };
  }
  rows.threads = out.threads;
  rows.hitCount = out.hitCount;
  return rows;
}

// A clipper suitable for injection into SettlementLedger.
function createNativeClipper(options = {}) {
  const engine = options.engine || loadNativeEngine();
  return {
    kind: 'native-polygon-clip',
    threads: typeof engine.clipThreads === 'function' ? engine.clipThreads() : 1,
    clip(records, clipOptions) {
      return nativeClipRecords(records, { engine, ...options, ...(clipOptions || {}) });
    },
  };
}

module.exports = {
  ADDON_PATH,
  loadNativeEngine,
  packRecords,
  nativeClipRecords,
  createNativeClipper,
};

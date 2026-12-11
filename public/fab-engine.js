'use strict';

// Browser binding for the WASM build of the very same C++ core used by the
// native addon. All geometry crosses the boundary as flat typed arrays.
// Usage:  const engine = await FabEngine.create('./fabcore.wasm');

class FabEngine {
  constructor(exports) {
    this.e = exports;
    this._f64 = (ptr, len) => new Float64Array(exports.memory.buffer, ptr, len);
    this._i32 = (ptr, len) => new Int32Array(exports.memory.buffer, ptr, len);
  }

  static async create(url) {
    const resp = await fetch(url);
    const bytes = await resp.arrayBuffer();
    // The core never performs I/O; these shims only satisfy WASI libc's
    // unresolved imports (malloc uses an internal heap).
    const wasi = {
      wasi_snapshot_preview1: {
        fd_close: () => 0,
        fd_seek: () => 0,
        fd_write: () => 0,
      },
    };
    const { instance } = await WebAssembly.instantiate(bytes, wasi);
    if (instance.exports._initialize) instance.exports._initialize();
    return new FabEngine(instance.exports);
  }

  reset() {
    this.e.fab_reset();
  }

  // Encode a piece (outer + holes, already in world coordinates) into the ABI
  // blob and load it. Returns the piece index.
  addPiece(geometry) {
    const outer = geometry.outer;
    const holes = geometry.holes || [];
    const headerLen = 2 + holes.length;
    let total = headerLen + outer.length;
    for (const h of holes) total += h.length;
    const ptr = this.e.fab_malloc(total * 8);
    const dv = this._f64(ptr, total);
    let k = 0;
    dv[k++] = outer.length / 2;
    dv[k++] = holes.length;
    for (const h of holes) dv[k++] = h.length / 2;
    for (let i = 0; i < outer.length; ++i) dv[k++] = outer[i];
    for (const h of holes) for (let i = 0; i < h.length; ++i) dv[k++] = h[i];
    const idx = this.e.fab_add_piece(ptr, total);
    this.e.fab_free(ptr);
    return idx;
  }

  addSpots(spots) {
    const n = spots.length;
    const tptr = this.e.fab_malloc(Math.max(1, n * 3) * 8);
    const iptr = this.e.fab_malloc(Math.max(1, n) * 4);
    const td = this._f64(tptr, n * 3);
    const id = this._i32(iptr, n);
    for (let i = 0; i < n; ++i) {
      td[i * 3] = spots[i].x;
      td[i * 3 + 1] = spots[i].y;
      td[i * 3 + 2] = spots[i].radius;
      id[i] = spots[i].id;
    }
    const r = this.e.fab_add_spots(tptr, iptr, n);
    this.e.fab_free(tptr);
    this.e.fab_free(iptr);
    return r;
  }

  // Run a sweep; returns per-piece results plus the (spotId, pieceIndex) pairs.
  sweep(maxPairs = 100000) {
    const cs = this.e.fab_malloc(maxPairs * 4);
    const cp = this.e.fab_malloc(maxPairs * 4);
    const pairCount = this.e.fab_sweep(cs, cp, maxPairs);
    const written = Math.min(pairCount, maxPairs);
    const caughtSpot = Array.from(this._i32(cs, written));
    const caughtPiece = Array.from(this._i32(cp, written));
    this.e.fab_free(cs);
    this.e.fab_free(cp);
    const count = this.e.fab_piece_count();
    const pieces = [];
    for (let i = 0; i < count; ++i) {
      pieces.push({
        index: i,
        area: this.e.fab_piece_area(i),
        caughtCount: this.e.fab_piece_caught_count(i),
      });
    }
    return { pairCount, caughtSpot, caughtPiece, pieces };
  }

  pieceDiskArea(index, cx, cy, r) {
    return this.e.fab_piece_disk_area(index, cx, cy, r);
  }

  pieceCount() {
    return this.e.fab_piece_count();
  }
}

window.FabEngine = FabEngine;

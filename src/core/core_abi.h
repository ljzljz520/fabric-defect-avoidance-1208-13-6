// C ABI over the portable core. Shared verbatim by the Node N-API addon and
// the browser WebAssembly module. All marshalling is through flat double
// buffers so the same code path runs on both targets.
//
// A single global engine holds the loaded pieces and spots. Callers load data,
// run a sweep, then read results back. Memory for caller-provided buffers is
// allocated by the host (N-API: from typed arrays; WASM: via fab_malloc).

#ifndef FAB_CORE_ABI_H
#define FAB_CORE_ABI_H

#ifdef __wasm__
// For WASM we export symbols explicitly via --export linker flags, so the
// attribute is deliberately empty here.
#define FAB_EXPORT
#else
#define FAB_EXPORT
#endif

extern "C" {

// --- engine lifecycle -------------------------------------------------------
FAB_EXPORT void fab_reset();

// Load a piece. `blob` is: [nOut, nHoles, holeCount0..holeCount_{nHoles-1},
//   outerX0,outerY0, ..., holeX0,holeY0, ...]  (all doubles; counts integral).
// Returns the piece index, or -1 on error. Pieces are visited in load order.
FAB_EXPORT int fab_add_piece(const double* blob, int len);

// Load spots. `triplets` is [x0,y0,r0, x1,y1,r1, ...]; `ids` is the parallel
// integer id array. Returns the number of spots loaded.
FAB_EXPORT int fab_add_spots(const double* triplets, const int* ids, int n);

// Run the sweep. `caughtSpot`/`caughtPiece` receive (spotId, pieceIndex) pairs
// up to `cap`; the total pair count is returned. Per-piece area and caught
// count are read back with the accessors below.
FAB_EXPORT int fab_sweep(int* caughtSpot, int* caughtPiece, int cap);

FAB_EXPORT int fab_piece_count();
FAB_EXPORT double fab_piece_area(int i);
FAB_EXPORT int fab_piece_caught_count(int i);

// --- single query -----------------------------------------------------------
// Area of disk(cx,cy,r) inside the piece at index `i`.
FAB_EXPORT double fab_piece_disk_area(int i, double cx, double cy, double r);

// --- coverage benchmark -----------------------------------------------------
// For n queries [qx,qy,qr] against a single piece described by `blob` (same
// format as fab_add_piece), write each area to out[]. Returns a checksum.
FAB_EXPORT double fab_coverage_batch(const double* blob, int len,
                                     const double* queries, int n, double* out);

// --- settlement polygon clipping batch --------------------------------------
// Stateless batch of (piece contour, spot disk) clipping records. `blob` packs
// records back to back; `offsets` holds n+1 double-indices (offsets[i] starts
// record i). Each record layout:
//   [sx, sy, sr, nOut, nHoles, holeCount..., outer(2*nOut), holes...]
// The spot is tessellated to `seg` convex polygon vertices (clamped 16..1024).
// Writes the final piece-region share (outer minus holes) to outArea, plus the
// outer-only and summed hole areas. Returns the count of positive-area records.
FAB_EXPORT int fab_clip_batch(const double* blob, int blobLen,
                              const int* offsets, int n, int seg,
                              double* outArea, double* outOuter,
                              double* outHole);

// Number of OpenMP threads the clip batch will use (1 without OpenMP).
FAB_EXPORT int fab_clip_threads();

// --- allocation (WASM host uses these to grow the linear memory) -----------
FAB_EXPORT void* fab_malloc(int bytes);
FAB_EXPORT void fab_free(void* p);

}  // extern "C"

#endif  // FAB_CORE_ABI_H

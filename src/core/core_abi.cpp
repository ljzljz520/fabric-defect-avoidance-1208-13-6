// Implementation of the C ABI over the portable exact core.

#include "core_abi.h"
#include "core.h"
#include "clip.h"

#include <cstdlib>
#include <cstring>
#include <vector>

using namespace fab;

namespace {

struct LoadedPiece {
  std::vector<double> outer;      // interleaved
  std::vector<std::vector<double>> holes;
  // Ring views are rebuilt on demand so vector growth can't dangle pointers.
  double contaminatedArea = 0.0;
  int caughtCount = 0;
};

struct Engine {
  std::vector<LoadedPiece> pieces;
  std::vector<Spot> spots;
  std::vector<int> spotIds;

  std::vector<Ring> holeScratch;
  Piece buildView(int idx) const {
    Piece p{};
    p.id = idx;
    p.outer = Ring{pieces[idx].outer.data(), (int)(pieces[idx].outer.size() / 2)};
    return p;
  }
};

Engine g;
std::vector<Ring> g_holeScratch;
std::vector<Piece> g_pieceViews;

// Rebuild Piece views with stable hole storage for a sweep.
void buildPieceViews() {
  g_pieceViews.assign(g.pieces.size(), Piece{});
  g_holeScratch.clear();
  size_t totalHoles = 0;
  for (auto& lp : g.pieces) totalHoles += lp.holes.size();
  g_holeScratch.reserve(totalHoles);
  for (size_t i = 0; i < g.pieces.size(); ++i) {
    LoadedPiece& lp = g.pieces[i];
    Piece& p = g_pieceViews[i];
    p.id = (int)i;
    p.outer = Ring{lp.outer.data(), (int)(lp.outer.size() / 2)};
    p.nHoles = (int)lp.holes.size();
    for (size_t h = 0; h < lp.holes.size(); ++h) {
      g_holeScratch.push_back(Ring{lp.holes[h].data(), (int)(lp.holes[h].size() / 2)});
      p.holes[h] = g_holeScratch.back();
    }
  }
}

double pieceArea(int idx, double cx, double cy, double r) {
  LoadedPiece& lp = g.pieces[idx];
  Piece p{};
  p.id = idx;
  p.outer = Ring{lp.outer.data(), (int)(lp.outer.size() / 2)};
  p.nHoles = (int)lp.holes.size();
  Ring holes[8] = {};
  for (size_t h = 0; h < lp.holes.size() && h < 8; ++h)
    holes[h] = Ring{lp.holes[h].data(), (int)(lp.holes[h].size() / 2)};
  for (size_t h = 0; h < lp.holes.size() && h < 8; ++h) p.holes[h] = holes[h];
  return pieceDiskArea(p, cx, cy, r);
}

}  // namespace

extern "C" {

FAB_EXPORT void fab_reset() {
  g.pieces.clear();
  g.spots.clear();
  g.spotIds.clear();
}

FAB_EXPORT int fab_add_piece(const double* blob, int len) {
  if (!blob || len < 2) return -1;
  int nOut = (int)blob[0];
  int nHoles = (int)blob[1];
  if (nOut < 3 || nHoles < 0 || nHoles > 8) return -1;
  const double* cursor = blob + 2;
  const double* end = blob + len;
  // Hole vertex counts.
  std::vector<int> holeCounts(nHoles);
  for (int h = 0; h < nHoles; ++h) {
    if (cursor >= end) return -1;
    holeCounts[h] = (int)*cursor++;
  }
  auto need = [&](int nd) { return cursor + nd <= end; };
  if (!need(nOut * 2)) return -1;
  LoadedPiece lp;
  lp.outer.assign(cursor, cursor + nOut * 2);
  cursor += nOut * 2;
  for (int h = 0; h < nHoles; ++h) {
    if (!need(holeCounts[h] * 2)) return -1;
    lp.holes.emplace_back(cursor, cursor + holeCounts[h] * 2);
    cursor += holeCounts[h] * 2;
  }
  g.pieces.push_back(std::move(lp));
  return (int)g.pieces.size() - 1;
}

FAB_EXPORT int fab_add_spots(const double* triplets, const int* ids, int n) {
  if (!triplets || n < 0) return -1;
  for (int i = 0; i < n; ++i) {
    Spot s;
    s.x = triplets[i * 3];
    s.y = triplets[i * 3 + 1];
    s.r = triplets[i * 3 + 2];
    s.id = ids ? ids[i] : i;
    g.spots.push_back(s);
  }
  return n;
}

FAB_EXPORT int fab_sweep(int* caughtSpot, int* caughtPiece, int cap) {
  buildPieceViews();
  for (auto& lp : g.pieces) { lp.contaminatedArea = 0.0; lp.caughtCount = 0; }
  int written = 0;
  int nPieces = (int)g.pieces.size();
  int nSpots = (int)g.spots.size();
  if (nPieces == 0) return 0;
  for (int s = 0; s < nSpots; ++s) {
    const Spot& sp = g.spots[s];
    for (int p = 0; p < nPieces; ++p) {
      Piece& pc = g_pieceViews[p];
      if (!diskMayTouchBox(pc, sp.x, sp.y, sp.r)) continue;
      double a = pieceDiskArea(pc, sp.x, sp.y, sp.r);
      if (a > 1e-9) {
        g.pieces[p].contaminatedArea += a;
        g.pieces[p].caughtCount += 1;
        if (written < cap && caughtSpot && caughtPiece) {
          caughtSpot[written] = sp.id;
          caughtPiece[written] = p;
        }
        ++written;
      }
    }
  }
  return written;
}

FAB_EXPORT int fab_piece_count() { return (int)g.pieces.size(); }
FAB_EXPORT double fab_piece_area(int i) {
  if (i < 0 || i >= (int)g.pieces.size()) return 0.0;
  return g.pieces[i].contaminatedArea;
}
FAB_EXPORT int fab_piece_caught_count(int i) {
  if (i < 0 || i >= (int)g.pieces.size()) return 0;
  return g.pieces[i].caughtCount;
}

FAB_EXPORT double fab_piece_disk_area(int i, double cx, double cy, double r) {
  if (i < 0 || i >= (int)g.pieces.size()) return 0.0;
  return pieceArea(i, cx, cy, r);
}

FAB_EXPORT double fab_coverage_batch(const double* blob, int len,
                                     const double* queries, int n, double* out) {
  fab_reset();
  int idx = fab_add_piece(blob, len);
  if (idx < 0) return 0.0;
  double sum = 0.0;
  for (int i = 0; i < n; ++i) {
    double a = pieceArea(idx, queries[i * 3], queries[i * 3 + 1], queries[i * 3 + 2]);
    out[i] = a;
    sum += a;
  }
  return sum;
}

FAB_EXPORT void* fab_malloc(int bytes) { return std::malloc((size_t)bytes); }
FAB_EXPORT void fab_free(void* p) { std::free(p); }

FAB_EXPORT int fab_clip_batch(const double* blob, int blobLen,
                             const int* offsets, int n, int seg,
                             double* outArea, double* outOuter,
                             double* outHole) {
  if (!blob || !offsets || n < 0 || !outArea) return 0;
  if (n == 0) return 0;
  if (offsets[n] > blobLen) return 0;
  return clipBatchImpl(blob, blobLen, offsets, n, seg,
                       [&](int i, double a, double o, double h) {
                         outArea[i] = a;
                         if (outOuter) outOuter[i] = o;
                         if (outHole) outHole[i] = h;
                       });
}

FAB_EXPORT int fab_clip_threads() { return fabClipThreads(); }

}  // extern "C"

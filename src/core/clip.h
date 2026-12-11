// Native polygon-intersection / clipping kernel for the per-piece settlement
// layer.
//
// The settlement adjudicator works on *polygon* contours: each circular
// deficiency ("spot") is tessellated into a convex regular polygon and each cut
// piece is an outer ring plus optional hole rings (flat interleaved doubles,
// millimetres). A clipping record is one (piece contour, spot) pair; the kernel
// clips the piece ring against the convex spot polygon with the
// Sutherland-Hodgman half-plane algorithm and subtracts the hole intersections.
//
// This translation unit is header-only and shared by the Node N-API addon.
// It is deliberately independent of the sector-fan disk integral in core.h:
// the settlement accounts are ruled by polygon intersection, while the JS
// per-piece-per-spot clipper in reference/clip-reference.js is the audit
// reference. Every produced area is a plain double; the acceptance cross-checks
// every sub-region against the JS reference to 0.1 mm^2.

#ifndef FAB_CLIP_H
#define FAB_CLIP_H

#include <cmath>
#include <cstdint>
#include <vector>
#include <algorithm>

#ifdef _OPENMP
#include <omp.h>
#endif

namespace fab {

struct ClipPoint {
  double x, y;
};

// Inside test for a CCW clip edge a->b: point p on the left side. A tiny
// tolerance keeps exact tangencies (ultra-thin grazing slivers) stable.
static inline bool clipInside(double px, double py,
                               double ax, double ay,
                               double bx, double by) {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax) >= -1e-10;
}

static inline ClipPoint clipIntersect(double sx, double sy, double ex, double ey,
                                     double ax, double ay,
                                     double bx, double by) {
  double dx = ex - sx, dy = ey - sy;
  double exx = bx - ax, eyy = by - ay;
  double den = dx * eyy - dy * exx;
  if (std::fabs(den) < 1e-18) {
    return ClipPoint{ex, ey};
  }
  double t = ((ax - sx) * eyy - (ay - sy) * exx) / den;
  return ClipPoint{sx + t * dx, sy + t * dy};
}

// Shoelace area of a flat interleaved ring (absolute, mm^2).
static inline double clipRingArea(const double* xy, int n) {
  if (n < 3 || !xy) return 0.0;
  double a = 0.0;
  for (int i = 0; i < n; ++i) {
    int j = (i + 1) % n;
    a += xy[i * 2] * xy[j * 2 + 1] - xy[j * 2] * xy[i * 2 + 1];
  }
  return std::fabs(a) * 0.5;
}

// Clip subject ring `subj` (n vertices, any orientation) against the convex CCW
// window `clip` (m vertices). Writes the resulting vertex list into `out`
// (reused across edges via the ping-pong buffers) and returns its vertex count.
static inline int shClipRing(const double* subj, int n,
                             const double* clip, int m,
                             std::vector<ClipPoint>& cur,
                             std::vector<ClipPoint>& nxt) {
  cur.clear();
  for (int i = 0; i < n; ++i) cur.push_back(ClipPoint{subj[i * 2], subj[i * 2 + 1]});

  for (int ce = 0; ce < m && !cur.empty(); ++ce) {
    double ax = clip[ce * 2], ay = clip[ce * 2 + 1];
    double bx = clip[((ce + 1) % m) * 2], by = clip[((ce + 1) % m) * 2 + 1];
    nxt.clear();
    ClipPoint s = cur.back();
    bool sIn = clipInside(s.x, s.y, ax, ay, bx, by);
    for (const ClipPoint& e : cur) {
      bool eIn = clipInside(e.x, e.y, ax, ay, bx, by);
      if (eIn) {
        if (!sIn) nxt.push_back(clipIntersect(s.x, s.y, e.x, e.y, ax, ay, bx, by));
        nxt.push_back(e);
      } else if (sIn) {
        nxt.push_back(clipIntersect(s.x, s.y, e.x, e.y, ax, ay, bx, by));
      }
      s = e;
      sIn = eIn;
    }
    cur.swap(nxt);
  }
  return (int)cur.size();
}

// Area of `ring` after clipping by the convex spot polygon `spot` (2*seg
// doubles). Scratch buffers are supplied by the caller so a 90k-record batch
// does not allocate per clip edge.
static inline double clippedRingArea(const double* ring, int n,
                                     const double* spot, int seg,
                                     std::vector<ClipPoint>& cur,
                                     std::vector<ClipPoint>& nxt) {
  int outN = shClipRing(ring, n, spot, seg, cur, nxt);
  if (outN < 3) return 0.0;
  double a = 0.0;
  for (int i = 0; i < outN; ++i) {
    int j = (i + 1) % outN;
    a += cur[i].x * cur[j].y - cur[j].x * cur[i].y;
  }
  return std::fabs(a) * 0.5;
}

static inline void tessellateSpot(double cx, double cy, double r, int seg,
                                  double* spot) {
  const double twoPi = 2.0 * M_PI;
  for (int i = 0; i < seg; ++i) {
    double th = twoPi * i / seg;
    spot[i * 2] = cx + r * std::cos(th);
    spot[i * 2 + 1] = cy + r * std::sin(th);
  }
}

// Unit circle table [cos(2πi/seg), sin(...)] shared by every record in one
// batch (the segment count is a batch-wide argument).
static inline void tessellateUnitCircle(int seg, double* unit) {
  const double twoPi = 2.0 * M_PI;
  for (int i = 0; i < seg; ++i) {
    double th = twoPi * i / seg;
    unit[i * 2] = std::cos(th);
    unit[i * 2 + 1] = std::sin(th);
  }
}

// Conservative disk-vs-outer-box reject, identical in spirit to the sweep core.
static inline bool spotMayTouchRingBox(const double* outer, int n,
                                       double cx, double cy, double r) {
  double minX = outer[0], maxX = outer[0], minY = outer[1], maxY = outer[1];
  for (int i = 1; i < n; ++i) {
    double x = outer[i * 2], y = outer[i * 2 + 1];
    if (x < minX) minX = x; else if (x > maxX) maxX = x;
    if (y < minY) minY = y; else if (y > maxY) maxY = y;
  }
  double dx = (cx < minX) ? minX - cx : (cx > maxX ? cx - maxX : 0.0);
  double dy = (cy < minY) ? minY - cy : (cy > maxY ? cy - maxY : 0.0);
  return dx * dx + dy * dy <= r * r + 1e-12;
}

// Parse one packed record at double index `off` and compute its piece-region
// intersection share. Record layout:
//   [sx, sy, sr, nOut, nHoles, holeCount..., outer(2*nOut), holes...]
// `seg` is already clamped to 16..1024; `unit` is the batch-wide unit circle
// table (2*seg doubles). Scratch vectors are owned by the calling thread and
// reused across records so a 90k batch does not allocate per record.
static inline double clipOneRecord(const double* blob, int blobLen, int off,
                                   int seg, const double* unit,
                                   std::vector<ClipPoint>& cur,
                                   std::vector<ClipPoint>& nxt,
                                   double* outOuter, double* outHole) {
  if (off + 5 > blobLen) return 0.0;
  double sx = blob[off], sy = blob[off + 1], sr = blob[off + 2];
  int nOut = (int)blob[off + 3];
  int nHoles = (int)blob[off + 4];
  if (sr <= 0.0 || nOut < 3 || nHoles < 0 || nHoles > 64) return 0.0;
  int cursor = off + 5;
  int holeCounts[64];
  for (int h = 0; h < nHoles; ++h) {
    if (cursor >= blobLen) return 0.0;
    holeCounts[h] = (int)blob[cursor++];
    if (holeCounts[h] < 3 || holeCounts[h] > 4096) return 0.0;
  }
  if (cursor + nOut * 2 > blobLen) return 0.0;
  const double* outer = blob + cursor;
  cursor += nOut * 2;

  double spot[2048];  // 2 * 1024 doubles
  for (int i = 0; i < seg; ++i) {
    spot[i * 2] = sx + sr * unit[i * 2];
    spot[i * 2 + 1] = sy + sr * unit[i * 2 + 1];
  }

  if (!spotMayTouchRingBox(outer, nOut, sx, sy, sr)) {
    if (outOuter) *outOuter = 0.0;
    if (outHole) *outHole = 0.0;
    return 0.0;
  }

  double outerA = clippedRingArea(outer, nOut, spot, seg, cur, nxt);
  double holeSum = 0.0;
  for (int h = 0; h < nHoles; ++h) {
    int hn = holeCounts[h];
    if (cursor + hn * 2 > blobLen) break;
    const double* hole = blob + cursor;
    cursor += hn * 2;
    holeSum += clippedRingArea(hole, hn, spot, seg, cur, nxt);
  }
  double area = outerA - holeSum;
  if (area < 0.0) area = (area > -1e-7 ? 0.0 : area);
  if (outOuter) *outOuter = outerA;
  if (outHole) *outHole = holeSum;
  return area > 1e-10 ? area : 0.0;
}

// Batch entry. `offsets` has n+1 double-indices into `blob`; offsets[n] is the
// end. Writes n area triples. Returns the number of records with positive area.
template <typename AreaFn>
static inline int clipBatchImpl(const double* blob, int blobLen,
                                 const int* offsets, int n, int segWanted,
                                 AreaFn&& writeArea) {
  int seg = segWanted < 16 ? 16 : (segWanted > 1024 ? 1024 : segWanted);
  std::vector<double> unit((size_t)2 * seg);
  tessellateUnitCircle(seg, unit.data());

  int hits = 0;
#pragma omp parallel
  {
    // Persistent per-thread S-H scratch; reserve once to avoid reallocations.
    std::vector<ClipPoint> cur, nxt;
    cur.reserve(512);
    nxt.reserve(512);
#pragma omp for schedule(static) reduction(+:hits)
    for (int i = 0; i < n; ++i) {
      double outerA = 0.0, holeA = 0.0;
      double a = clipOneRecord(blob, blobLen, offsets[i], seg, unit.data(),
                               cur, nxt, &outerA, &holeA);
      writeArea(i, a, outerA, holeA);
      if (a > 0.0) ++hits;
    }
  }
  return hits;
}

static inline int fabClipThreads() {
#ifdef _OPENMP
  return omp_get_max_threads();
#else
  return 1;
#endif
}

}  // namespace fab

#endif  // FAB_CLIP_H

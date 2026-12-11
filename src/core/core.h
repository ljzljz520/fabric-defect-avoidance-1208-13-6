// Portable C++ core for the fabric-spot avoidance engine.
//
// The exact same translation unit is built twice:
//   * as a Node N-API addon (native, OpenMP threads)          -> native/
//   * as a WebAssembly module via clang (browser)              -> public/
//
// Geometry is in millimetres. A pattern piece is an outer ring plus optional
// holes. Rings are flat arrays {x0,y0,x1,y1,...}. A deficiency ("spot") is a
// filled disk with a physical radius.
//
// Contaminated area of a spot against a placed piece is
//   area( {p : |p-c| <= r}  AND  p inside piece (outer minus holes) )
// Pieces are kept inside the fabric roll by construction (the editor clamps
// every drag to the roll), so a piece's interior is always on cloth. A spot
// lying off the selvage therefore cannot reach any piece and contributes zero;
// a spot straddling the roll edge only counts the part that overlaps a piece,
// which is on cloth. This keeps the area meaning "cloth that is both cut out
// and defective" without a separate rectangle clip.
//
// The sector-fan analytic integral below computes disk∩piece exactly (to
// double precision), which is what makes the 0.5 mm^2 area acceptance possible.

#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include <algorithm>

namespace fab {

struct Ring {
  const double* xy;
  int n;
};

struct Piece {
  int id;
  Ring outer;
  Ring holes[8];
  int nHoles;
};

struct Spot {
  int id;
  double x, y, r;
};

// ---------------------------------------------------------------------------
// Area of the part of triangle (O, A, B) that lies inside disk(O, R).
//
// Rotate so A lies on +x and B at angle +th, th in (0, pi). In polar form the
// triangle is radially bounded by line AB: rho(phi) = min(R, d / cos(phi-phi0))
// with d the distance from O to line AB and phi0 the foot direction. So the
// inside-disk area is 0.5 * int_0^th rho(phi)^2 dphi. The integrand is
// d^2 sec^2(phi-phi0) where the line is closer than R and R^2 otherwise,
// switching at cos(phi-phi0)=d/R. Both have closed-form antiderivatives, so
// the integral is exact to double precision. The result is unsigned; the
// caller applies sign(cross(A,B)).
// ---------------------------------------------------------------------------
static inline double triDiskAreaUnsigned(double ax, double ay,
                                        double bx, double by, double R) {
  double ra = std::sqrt(ax * ax + ay * ay);
  double rb = std::sqrt(bx * bx + by * by);
  double cr = ax * by - ay * bx;
  if (ra < 1e-12 || rb < 1e-12 || std::fabs(cr) < 1e-15) return 0.0;

  double th = std::atan2(std::fabs(cr), ax * bx + ay * by);  // (0, pi)
  if (th <= 0.0) return 0.0;

  double Bx = rb * std::cos(th);
  double By = rb * std::sin(th);
  double ex = Bx - ra, ey = By;
  double L = std::sqrt(ex * ex + ey * ey);
  if (L < 1e-12) return 0.0;
  double d = std::fabs(ra * By) / L;

  double t = -(ra * ex) / (L * L);
  double fx = ra + t * ex;
  double fy = t * ey;
  double phi0 = std::atan2(fy, fx);

  if (d >= R) return 0.5 * R * R * th;

  double delta = std::acos(d / R);
  double pts[8];
  int npts = 0;
  pts[npts++] = 0.0;
  pts[npts++] = th;
  for (int k = -2; k <= 2; ++k) {
    double base = phi0 + 2.0 * M_PI * k;
    for (double s : {-delta, delta}) {
      double p = base + s;
      if (p > 0.0 && p < th) pts[npts++] = p;
    }
  }
  std::sort(pts, pts + npts);

  double total = 0.0;
  for (int i = 0; i + 1 < npts; ++i) {
    double a = pts[i], b = pts[i + 1];
    if (b - a < 1e-15) continue;
    double mid = 0.5 * (a + b);
    double cs = std::cos(mid - phi0);
    if (cs > d / R && cs > 0.0) {
      total += 0.5 * d * d * (std::tan(b - phi0) - std::tan(a - phi0));
    } else {
      total += 0.5 * R * R * (b - a);
    }
  }
  return total > 0.0 ? total : 0.0;
}

static double ringDiskArea(const Ring& ring, double cx, double cy, double R) {
  if (ring.n < 3) return 0.0;
  double area = 0.0;
  const double* p = ring.xy;
  double ax = p[0] - cx, ay = p[1] - cy;
  for (int i = 1; i <= ring.n; ++i) {
    const double* q = (i == ring.n) ? p : p + i * 2;
    double bx = q[0] - cx, by = q[1] - cy;
    double cr = ax * by - ay * bx;
    if (cr > 0.0) area += triDiskAreaUnsigned(ax, ay, bx, by, R);
    else if (cr < 0.0) area -= triDiskAreaUnsigned(ax, ay, bx, by, R);
    ax = bx; ay = by;
  }
  return std::fabs(area);
}

// Disk inside the piece (outer minus holes).
static double pieceDiskArea(const Piece& piece, double cx, double cy, double R) {
  double a = ringDiskArea(piece.outer, cx, cy, R);
  for (int h = 0; h < piece.nHoles; ++h) a -= ringDiskArea(piece.holes[h], cx, cy, R);
  if (a < 0.0) a = 0.0;
  return a;
}

// Cheap conservative reject: does disk(c,R) possibly touch the piece's outer
// bounding box? Only `outer` is used; holes can only reduce the area, so a disk
// that misses the outer box misses the whole piece.
static inline bool diskMayTouchBox(const Piece& piece, double cx, double cy, double R) {
  const Ring& o = piece.outer;
  double minX = o.xy[0], maxX = o.xy[0], minY = o.xy[1], maxY = o.xy[1];
  for (int i = 1; i < o.n; ++i) {
    double x = o.xy[i * 2], y = o.xy[i * 2 + 1];
    if (x < minX) minX = x; else if (x > maxX) maxX = x;
    if (y < minY) minY = y; else if (y > maxY) maxY = y;
  }
  double dx = (cx < minX) ? minX - cx : (cx > maxX ? cx - maxX : 0.0);
  double dy = (cy < minY) ? minY - cy : (cy > maxY ? cy - maxY : 0.0);
  return dx * dx + dy * dy <= R * R;
}

// ---------------------------------------------------------------------------
// Sweep: for each spot, find every placed piece it lands in, and accumulate
// per-piece contaminated area and the caught spot ids. `outPiece[i]` receives
// the result for pieces[i]. `caught` is a caller-allocated buffer of
// (spotId, pieceIndex) pairs; `caughtCap` is its capacity. Returns the number
// of pairs written (may exceed caughtCap; call again with a larger buffer), or
// if caughtCap==0 only counts.
// ---------------------------------------------------------------------------
struct PieceOut {
  double contaminatedArea;
  int caughtCount;
};

template <typename Fn>
inline void sweepImpl(const Spot* spots, int nSpots,
                      const Piece* pieces, int nPieces,
                      PieceOut* outPiece,
                      int* caughtSpot, int* caughtPiece, int caughtCap,
                      int* caughtWritten, Fn&& onPair) {
  for (int p = 0; p < nPieces; ++p) {
    outPiece[p].contaminatedArea = 0.0;
    outPiece[p].caughtCount = 0;
  }
  int written = 0;
  for (int s = 0; s < nSpots; ++s) {
    const Spot& sp = spots[s];
    for (int p = 0; p < nPieces; ++p) {
      const Piece& pc = pieces[p];
      if (!diskMayTouchBox(pc, sp.x, sp.y, sp.r)) continue;
      double a = pieceDiskArea(pc, sp.x, sp.y, sp.r);
      if (a > 1e-9) {
        outPiece[p].contaminatedArea += a;
        outPiece[p].caughtCount += 1;
        onPair(s, p, a);
        if (written < caughtCap) {
          caughtSpot[written] = sp.id;
          caughtPiece[written] = p;
        }
        ++written;
      }
    }
  }
  if (caughtWritten) *caughtWritten = written;
}

}  // namespace fab

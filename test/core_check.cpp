// Standalone correctness + micro-benchmark harness for the portable core.
// Built with the host compiler; not shipped. Compares the analytic sector
// integral against an independent high-resolution radial quadrature and times
// the four-thread coverage batch used by the acceptance test.

#include "../src/core/core.h"
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <chrono>
#include <random>
#include <vector>
#include <algorithm>
#ifdef _OPENMP
#include <omp.h>
#endif

using namespace fab;

// Independent reference: integrate over the disk in polar coordinates,
// sampling the radial boundary of the polygon exactly (even-odd) at many
// angles. Slow but algorithmically distinct from the sector fan.
struct Poly {
  std::vector<double> xy;
};

static bool insidePoly(const Poly& p, double x, double y) {
  bool in = false;
  int n = (int)p.xy.size() / 2;
  for (int i = 0, j = n - 1; i < n; j = i++) {
    double xi = p.xy[i * 2], yi = p.xy[i * 2 + 1];
    double xj = p.xy[j * 2], yj = p.xy[j * 2 + 1];
    if ((yi > y) != (yj > y)) {
      double xiAt = xi + (y - yi) * (xj - xi) / (yj - yi);
      if (xiAt > x) in = !in;
    }
  }
  return in;
}

static double radialRefArea(const Poly& poly, double cx, double cy, double R, int N) {
  int n = (int)poly.xy.size() / 2;
  double tot = 0.0;
  double dth = 2.0 * M_PI / N;
  bool in0 = insidePoly(poly, cx, cy);
  for (int k = 0; k < N; ++k) {
    double th = (k + 0.5) * dth;
    double dx = cos(th), dy = sin(th);
    std::vector<double> hits;
    for (int i = 0; i < n; ++i) {
      double x1 = poly.xy[i * 2] - cx, y1 = poly.xy[i * 2 + 1] - cy;
      double x2 = poly.xy[((i + 1) % n) * 2] - cx, y2 = poly.xy[((i + 1) % n) * 2 + 1] - cy;
      double vx = x2 - x1, vy = y2 - y1;
      double den = dx * vy - dy * vx;   // cross(d, edge)
      if (fabs(den) < 1e-15) continue;
      double tt = (x1 * vy - y1 * vx) / den;   // cross(r, edge)/den
      double ss = (x1 * dy - y1 * dx) / den;   // cross(r, d)/den
      if (ss >= -1e-12 && ss <= 1 + 1e-12 && tt > 0) hits.push_back(tt);
    }
    std::sort(hits.begin(), hits.end());
    double prev = 0.0;
    bool cur = in0;
    for (double t : hits) {
      if (t > R) { if (cur) tot += 0.5 * (R * R - prev * prev); prev = R; cur = false; break; }
      if (cur) tot += 0.5 * (t * t - prev * prev);
      prev = t; cur = !cur;
    }
    if (cur && prev < R) tot += 0.5 * (R * R - prev * prev);
  }
  return tot * dth;
}

static double gridRefArea(const Poly& poly, double cx, double cy, double R, int N) {
  double cell = (2 * R / N) * (2 * R / N);
  long long cnt = 0;
  for (int iy = 0; iy < N; ++iy) {
    double y = cy - R + (iy + 0.5) * (2 * R / N);
    double dy = y - cy;
    if (fabs(dy) > R) continue;
    double hw = sqrt(std::max(0.0, R * R - dy * dy));
    for (int ix = 0; ix < N; ++ix) {
      double x = cx - R + (ix + 0.5) * (2 * R / N);
      if (fabs(x - cx) > hw) continue;
      if (insidePoly(poly, x, y)) ++cnt;
    }
  }
  return cnt * cell;
}

static void addRing(Poly& p, std::initializer_list<double> xs) { p.xy.assign(xs.begin(), xs.end()); }

// Build a guaranteed-simple convex polygon about the origin: n vertices on a
// circle of the given radius, at evenly spaced angles plus a random rotation.
// Convex polygons are always simple, and the reference programs below assume
// simple rings. Non-convex simple shapes are covered by the explicit L/U
// cases further down.
static void makeSimplePoly(std::mt19937& rng, Poly& poly, int n, double radius) {
  double rot = (rng() % 1000000) / 1000000.0 * 2 * M_PI;
  poly.xy.clear();
  for (int i = 0; i < n; ++i) {
    double a = rot + 2.0 * M_PI * i / n;
    poly.xy.push_back(radius * cos(a));
    poly.xy.push_back(radius * sin(a));
  }
}

int main(int argc, char** argv) {
  int iters = argc > 1 ? atoi(argv[1]) : 400000;

  // -------- correctness: sector fan vs two independent references --------
  std::mt19937 rng(12345);
  double worstVsGrid = 0, worstVsRadial = 0;
  int bad = 0;
  for (int trial = 0; trial < 60; ++trial) {
    Poly poly;
    int n = 5 + (int)(rng() % 8);
    makeSimplePoly(rng, poly, n, 2.0 + (rng() % 3000) / 1000.0);
    Ring ring{poly.xy.data(), n};
    for (int oi = 0; oi < 5; ++oi) {
      double cx = ((int)(rng() % 2001) - 1000) / 100.0;
      double cy = ((int)(rng() % 2001) - 1000) / 100.0;
      for (double R : {0.7, 1.5, 2.5, 4.0, 6.5}) {
        double a1 = ringDiskArea(ring, cx, cy, R);
        double a2 = gridRefArea(poly, cx, cy, R, 3000);
        double a3 = radialRefArea(poly, cx, cy, R, 400000);
        worstVsGrid = std::max(worstVsGrid, fabs(a1 - a2));
        worstVsRadial = std::max(worstVsRadial, fabs(a1 - a3));
        if (fabs(a1 - a3) > 0.005) {
          ++bad;
          if (bad <= 15)
            printf("  mismatch trial%d c(%.2f,%.2f) R%.1f fan=%.5f radial=%.5f grid=%.5f\n",
                   trial, cx, cy, R, a1, a3, a2);
        }
      }
    }
  }
  // Explicit non-convex simple shapes (L and U), checked against both
  // references at a spread of centres and radii.
  {
    const double Lshape[] = {-3,-2, 3,-2, 3,0, 0,0, 0,3, -3,3};
    // U-shape: outer rectangle with a notch cut down from the top edge.
    const double Ushape[] = {-4,-4, 4,-4, 4,4, 2,4, 2,-1, -2,-1, -2,4, -4,4};
    struct Case { const double* xy; int n; };
    Case cases[] = {{Lshape, 6}, {Ushape, 8}};
    for (auto& c : cases) {
      Poly poly; poly.xy.assign(c.xy, c.xy + c.n * 2);
      Ring ring{poly.xy.data(), c.n};
      for (double cx : {-3.5, 1.0, 2.7, 5.2}) {
        for (double cy : {-3.2, 1.0, 1.6, 4.9}) {
          for (double R : {0.6, 1.8, 3.0, 5.5}) {
            double a1 = ringDiskArea(ring, cx, cy, R);
            double a2 = gridRefArea(poly, cx, cy, R, 2200);
            worstVsGrid = std::max(worstVsGrid, fabs(a1 - a2));
            if (fabs(a1 - a2) > 0.05) {
              ++bad;
              printf("  nonconvex mismatch c(%.1f,%.1f) R%.1f fan=%.5f grid=%.5f\n",
                     cx, cy, R, a1, a2);
            }
          }
        }
      }
    }
  }

  // Hole arithmetic sanity: square with a square hole.
  {
    Poly outer, hole;
    addRing(outer, {-5, -5, 5, -5, 5, 5, -5, 5});
    addRing(hole, {-1, -1, 1, -1, 1, 1, -1, 1});
    Ring ro{outer.xy.data(), 4};
    Ring rh{hole.xy.data(), 4};
    for (auto oc : {std::make_pair(0.0, 0.0), std::make_pair(4.0, 4.0)}) {
      for (double R : {0.5, 1.5, 3.0, 6.0}) {
        double a = ringDiskArea(ro, oc.first, oc.second, R) - ringDiskArea(rh, oc.first, oc.second, R);
        // grid over outer-minus-hole
        int N = 4000; double cell = (2 * R / N) * (2 * R / N);
        long long cnt = 0;
        for (int iy = 0; iy < N; ++iy) {
          double y = oc.second - R + (iy + 0.5) * (2 * R / N);
          double dy = y - oc.second; if (fabs(dy) > R) continue;
          double hw = sqrt(std::max(0.0, R * R - dy * dy));
          for (int ix = 0; ix < N; ++ix) {
            double x = oc.first - R + (ix + 0.5) * (2 * R / N);
            if (fabs(x - oc.first) > hw) continue;
            if (insidePoly(outer, x, y) && !insidePoly(hole, x, y)) ++cnt;
          }
        }
        double g = cnt * cell;
        worstVsGrid = std::max(worstVsGrid, fabs(a - g));
        if (fabs(a - g) > 0.05) ++bad;  // grid discretisation tolerance
      }
    }
  }
  printf("correctness: worst vs grid=%.6f  worst vs radial=%.6f  bad=%d\n",
         worstVsGrid, worstVsRadial, bad);

  // -------- throughput: 4-thread coverage batch --------
  // A representative piece with one hole, 400k disk-vs-piece queries.
  std::vector<double> outer = {0,0, 260,0, 265,200, 155,390, 45,380, -5,190};
  std::vector<double> hole = {90,120, 160,120, 160,190, 90,190};
  Piece piece{};
  piece.id = 7;
  piece.outer = Ring{outer.data(), 6};
  piece.holes[0] = Ring{hole.data(), 4};
  piece.nHoles = 1;

  std::vector<double> cx(iters), cy(iters), rr(iters);
  for (int i = 0; i < iters; ++i) {
    cx[i] = -20 + (rng() % 300000) / 1000.0;
    cy[i] = -20 + (rng() % 430000) / 1000.0;
    rr[i] = 2 + (rng() % 8000) / 1000.0;
  }
  std::vector<double> out(iters);
  auto t0 = std::chrono::high_resolution_clock::now();
  double sink = 0;
#pragma omp parallel for reduction(+:sink) schedule(static)
  for (int i = 0; i < iters; ++i) {
    out[i] = pieceDiskArea(piece, cx[i], cy[i], rr[i]);
    sink += out[i];
  }
  auto t1 = std::chrono::high_resolution_clock::now();
  double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
#ifdef _OPENMP
  int nt = omp_get_max_threads();
#else
  int nt = 1;
#endif
  printf("throughput: %d queries on %d threads in %.3f ms (%.1f ns/query) sink=%.3f\n",
         iters, nt, ms, ms * 1e6 / iters, sink);
  return bad == 0 ? 0 : 1;
}

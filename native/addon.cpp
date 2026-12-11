// Node N-API addon wrapping the portable core. This is the "native engine" the
// page talks to: the renderer marshals pieces and spots through these methods
// and gets exact contaminated areas and caught spot ids back.

#include <node_api.h>
#include <vector>
#include <cstring>
#include <cstdint>
#include <cmath>

#ifdef _OPENMP
#include <omp.h>
#endif

#include "../src/core/core_abi.h"

namespace {

napi_value MakeUndefined(napi_env env) {
  napi_value v;
  napi_get_undefined(env, &v);
  return v;
}

bool GetDouble(napi_env env, napi_value v, double* out) {
  return napi_get_value_double(env, v, out) == napi_ok;
}

bool GetInt32(napi_env env, napi_value v, int32_t* out) {
  return napi_get_value_int32(env, v, out) == napi_ok;
}

// Read a JS number[] into a double buffer.
bool ReadDoubleArray(napi_env env, napi_value arr, std::vector<double>* out) {
  uint32_t len = 0;
  if (napi_get_array_length(env, arr, &len) != napi_ok) return false;
  out->resize(len);
  for (uint32_t i = 0; i < len; ++i) {
    napi_value el;
    if (napi_get_element(env, arr, i, &el) != napi_ok) return false;
    if (!GetDouble(env, el, &(*out)[i])) {
      // Accept integers too.
      int32_t iv;
      if (!GetInt32(env, el, &iv)) return false;
      (*out)[i] = (double)iv;
    }
  }
  return true;
}

bool ReadIntArray(napi_env env, napi_value arr, std::vector<int>* out) {
  uint32_t len = 0;
  if (napi_get_array_length(env, arr, &len) != napi_ok) return false;
  out->resize(len);
  for (uint32_t i = 0; i < len; ++i) {
    napi_value el;
    int32_t iv;
    if (napi_get_element(env, arr, i, &el) != napi_ok) return false;
    if (!GetInt32(env, el, &iv)) return false;
    (*out)[i] = iv;
  }
  return true;
}

// reset()
napi_value Reset(napi_env env, napi_callback_info) {
  fab_reset();
  return MakeUndefined(env);
}

// addPiece(blob: number[]) -> index
napi_value AddPiece(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::vector<double> blob;
  if (argc < 1 || !ReadDoubleArray(env, argv[0], &blob)) return MakeUndefined(env);
  int idx = fab_add_piece(blob.data(), (int)blob.size());
  napi_value out;
  napi_create_int32(env, idx, &out);
  return out;
}

// addSpots(triplets: number[], ids: number[]) -> count
napi_value AddSpots(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::vector<double> triplets;
  std::vector<int> ids;
  if (argc < 2 || !ReadDoubleArray(env, argv[0], &triplets) ||
      !ReadIntArray(env, argv[1], &ids)) {
    return MakeUndefined(env);
  }
  int n = (int)(triplets.size() / 3);
  if ((int)ids.size() < n) n = (int)ids.size();
  int r = fab_add_spots(triplets.data(), ids.data(), n);
  napi_value out;
  napi_create_int32(env, r, &out);
  return out;
}

// sweep(cap: number) -> { pairCount, caughtSpot: Int32Array, caughtPiece: Int32Array }
napi_value Sweep(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t cap = 0;
  if (argc >= 1) GetInt32(env, argv[0], &cap);
  if (cap < 0) cap = 0;
  std::vector<int> cs(cap), cp(cap);
  int total = fab_sweep(cs.data(), cp.data(), cap);
  int written = total < cap ? total : cap;

  napi_value obj, v;
  napi_create_object(env, &obj);
  napi_create_int32(env, total, &v);
  napi_set_named_property(env, obj, "pairCount", v);

  void* data = nullptr;
  napi_value arr;
  napi_create_arraybuffer(env, (size_t)written * sizeof(int32_t), &data, &arr);
  if (written > 0) std::memcpy(data, cs.data(), written * sizeof(int32_t));
  napi_create_typedarray(env, napi_int32_array, (size_t)written, arr, 0, &v);
  napi_set_named_property(env, obj, "caughtSpot", v);

  napi_create_arraybuffer(env, (size_t)written * sizeof(int32_t), &data, &arr);
  if (written > 0) std::memcpy(data, cp.data(), written * sizeof(int32_t));
  napi_create_typedarray(env, napi_int32_array, (size_t)written, arr, 0, &v);
  napi_set_named_property(env, obj, "caughtPiece", v);
  return obj;
}

// pieceCount() -> number
napi_value PieceCount(napi_env env, napi_callback_info) {
  napi_value out;
  napi_create_int32(env, fab_piece_count(), &out);
  return out;
}

// pieceArea(i) -> number
napi_value PieceArea(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t i = 0;
  if (argc >= 1) GetInt32(env, argv[0], &i);
  napi_value out;
  napi_create_double(env, fab_piece_area(i), &out);
  return out;
}

// pieceCaughtCount(i) -> number
napi_value PieceCaughtCount(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t i = 0;
  if (argc >= 1) GetInt32(env, argv[0], &i);
  napi_value out;
  napi_create_int32(env, fab_piece_caught_count(i), &out);
  return out;
}

// pieceDiskArea(i, cx, cy, r) -> number
napi_value PieceDiskArea(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t i = 0;
  double cx = 0, cy = 0, r = 0;
  if (argc >= 4) {
    GetInt32(env, argv[0], &i);
    GetDouble(env, argv[1], &cx);
    GetDouble(env, argv[2], &cy);
    GetDouble(env, argv[3], &r);
  }
  napi_value out;
  napi_create_double(env, fab_piece_disk_area(i, cx, cy, r), &out);
  return out;
}

// coverageBatch(blob: number[], qx: Float64Array, qy, qr) -> { checksum, areas }
// Parallelised across available threads with OpenMP.
napi_value CoverageBatch(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::vector<double> blob;
  if (argc < 4 || !ReadDoubleArray(env, argv[0], &blob)) return MakeUndefined(env);

  auto readFloat64 = [&](napi_value v, std::vector<double>* out, size_t* n) -> bool {
    napi_typedarray_type type;
    size_t len;
    void* data;
    napi_value ab;
    size_t offset;
    if (napi_get_typedarray_info(env, v, &type, &len, &data, &ab, &offset) != napi_ok ||
        type != napi_float64_array) {
      return false;
    }
    out->assign((double*)data, (double*)data + len);
    *n = len;
    return true;
  };
  std::vector<double> qx, qy, qr;
  size_t nx, ny, nr;
  if (!readFloat64(argv[1], &qx, &nx) || !readFloat64(argv[2], &qy, &ny) ||
      !readFloat64(argv[3], &qr, &nr)) {
    return MakeUndefined(env);
  }
  int n = (int)std::min(nx, std::min(ny, nr));

  fab_reset();
  int idx = fab_add_piece(blob.data(), (int)blob.size());
  std::vector<double> areas((size_t)n);
  double sum = 0.0;
  if (idx >= 0) {
#pragma omp parallel for reduction(+ : sum) schedule(static)
    for (int i = 0; i < n; ++i) {
      double a = fab_piece_disk_area(idx, qx[i], qy[i], qr[i]);
      areas[i] = a;
      sum += a;
    }
  }

  void* adata = nullptr;
  napi_value abuf, tarr, obj, v;
  napi_create_arraybuffer(env, (size_t)n * sizeof(double), &adata, &abuf);
  if (n > 0) std::memcpy(adata, areas.data(), (size_t)n * sizeof(double));
  napi_create_typedarray(env, napi_float64_array, (size_t)n, abuf, 0, &tarr);
  napi_create_object(env, &obj);
  napi_create_double(env, sum, &v);
  napi_set_named_property(env, obj, "checksum", v);
  napi_set_named_property(env, obj, "areas", tarr);
  return obj;
}

// clipBatch(blob: Float64Array|number[], offsets: Int32Array|number[],
//            count: int, segments: int)
// Stateless batch polygon clipping for the settlement layer. Returns
// { hitCount, threads, areas, outerAreas, holeAreas } as Float64Arrays.
napi_value ClipBatch(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 4) return MakeUndefined(env);

  // Blob: prefer a Float64Array view (zero copy), otherwise read a JS array.
  const double* blobData = nullptr;
  std::vector<double> blobCopy;
  size_t blobLen = 0;
  napi_typedarray_type bt;
  size_t btLen = 0;
  void* btData = nullptr;
  napi_value btAb;
  size_t btOffset = 0;
  if (napi_get_typedarray_info(env, argv[0], &bt, &btLen, &btData, &btAb, &btOffset) == napi_ok &&
      bt == napi_float64_array) {
    blobData = (const double*)btData;
    blobLen = btLen;
  } else {
    if (!ReadDoubleArray(env, argv[0], &blobCopy)) return MakeUndefined(env);
    blobData = blobCopy.data();
    blobLen = blobCopy.size();
  }

  const int* offData = nullptr;
  std::vector<int> offCopy;
  size_t offLen = 0;
  napi_typedarray_type ot;
  size_t otLen = 0;
  void* otData = nullptr;
  napi_value otAb;
  size_t otOffset = 0;
  if (napi_get_typedarray_info(env, argv[1], &ot, &otLen, &otData, &otAb, &otOffset) == napi_ok &&
      ot == napi_int32_array) {
    offData = (const int*)otData;
    offLen = otLen;
  } else {
    if (!ReadIntArray(env, argv[1], &offCopy)) return MakeUndefined(env);
    offData = offCopy.data();
    offLen = offCopy.size();
  }

  int32_t n = 0, seg = 128;
  GetInt32(env, argv[2], &n);
  GetInt32(env, argv[3], &seg);
  if (n < 0 || (size_t)n + 1 > offLen) return MakeUndefined(env);

  std::vector<double> areas((size_t)n, 0.0);
  std::vector<double> outer((size_t)n, 0.0);
  std::vector<double> holes((size_t)n, 0.0);
  int hits = fab_clip_batch(blobData, (int)blobLen, offData, n, seg,
                            areas.data(), outer.data(), holes.data());
  int threads = fab_clip_threads();

  napi_value obj, v, abuf;
  napi_create_object(env, &obj);
  napi_create_int32(env, hits, &v);
  napi_set_named_property(env, obj, "hitCount", v);
  napi_create_int32(env, threads, &v);
  napi_set_named_property(env, obj, "threads", v);

  auto makeF64 = [&](const std::vector<double>& src) -> napi_value {
    void* data = nullptr;
    napi_value arr;
    napi_create_arraybuffer(env, src.size() * sizeof(double), &data, &abuf);
    if (!src.empty()) std::memcpy(data, src.data(), src.size() * sizeof(double));
    napi_create_typedarray(env, napi_float64_array, src.size(), abuf, 0, &arr);
    return arr;
  };
  napi_set_named_property(env, obj, "areas", makeF64(areas));
  napi_set_named_property(env, obj, "outerAreas", makeF64(outer));
  napi_set_named_property(env, obj, "holeAreas", makeF64(holes));
  return obj;
}

// clipThreads() -> number of OpenMP threads the clip batch uses.
napi_value ClipThreads(napi_env env, napi_callback_info) {
  napi_value out;
  napi_create_int32(env, fab_clip_threads(), &out);
  return out;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
      {"reset", nullptr, Reset, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"addPiece", nullptr, AddPiece, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"addSpots", nullptr, AddSpots, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sweep", nullptr, Sweep, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"pieceCount", nullptr, PieceCount, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"pieceArea", nullptr, PieceArea, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"pieceCaughtCount", nullptr, PieceCaughtCount, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"pieceDiskArea", nullptr, PieceDiskArea, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"coverageBatch", nullptr, CoverageBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"clipBatch", nullptr, ClipBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"clipThreads", nullptr, ClipThreads, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

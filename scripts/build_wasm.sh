#!/bin/sh
# Build the portable core to WebAssembly for the browser.
#
# The same src/core/core_abi.cpp that node-gyp compiles into the native addon is
# built here with wasi-sdk clang as a WASI reactor module. Run from repo root:
#
#   WASI_SDK=/path/to/wasi-sdk sh scripts/build_wasm.sh
#
# Output: public/fabcore.wasm

set -e
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
WASI_SDK=${WASI_SDK:-/tmp/wasisdk}
CXX="$WASI_SDK/bin/clang++"
SRC="$ROOT/src/core/core_abi.cpp"
OUT="$ROOT/public/fabcore.wasm"

if [ ! -x "$CXX" ]; then
  echo "wasm compiler not found: $CXX (set WASI_SDK)" >&2
  exit 1
fi

# The core has no I/O; allow-undefined lets the three WASI libc imports
#[fd_close/fd_seek/fd_write] resolve at instantiation time (the browser binding
# supplies trivial shims).
LFLAGS=""
for sym in fab_reset fab_add_piece fab_add_spots fab_sweep \
           fab_piece_count fab_piece_area fab_piece_caught_count \
           fab_piece_disk_area fab_coverage_batch fab_malloc fab_free \
           fab_clip_batch fab_clip_threads; do
  LFLAGS="$LFLAGS -Wl,--export=$sym"
done

"$CXX" --target=wasm32-wasi -mexec-model=reactor -O3 -std=c++17 -fno-exceptions \
  -Wl,--export-memory -Wl,--allow-undefined \
  $LFLAGS \
  -o "$OUT" "$SRC"

echo "built $OUT ($(wc -c < "$OUT") bytes)"

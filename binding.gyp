{
  "targets": [
    {
      "target_name": "fabengine",
      "sources": ["native/addon.cpp", "src/core/core_abi.cpp"],
      "include_dirs": ["src/core"],
      "cflags_cc": ["-O3", "-std=c++17", "-fopenmp", "-fno-exceptions"],
      "ldflags": ["-fopenmp"]
    }
  ]
}

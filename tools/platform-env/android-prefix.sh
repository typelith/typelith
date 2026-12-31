#!/usr/bin/env bash
# android-prefix.sh [<rust triple>…] — builds the Android runtime shards (`runtime.a`, `runtime-lapis.a`, `manifest.json` and `liblith.a`)
# and installs them into the checkout's toolchain prefix next to the host's, with its allocator object:
#   out/toolchain/<host>/lib/lith/<triple>/{manifest.json,abi-manifest.json,shards/*.a,liblith.a,licenses.json,lithalloc.o}
# Default triples: x86_64-linux-android (the emulator). Needs: `rustup target add <triple>`, the NDK (source android-env.sh), the host prefix
# (node tools/lith-native.mjs prefix), and the gcc runtime on the library path for lapis-gpu's build script (linux-desktop-env.sh).
set -euo pipefail
lith=$(cd "$(dirname "$0")/../.." && pwd)
source "$(dirname "$0")/android-env.sh"
prefix=${LITH_HOME:-$lith/out/toolchain/x86_64-unknown-linux-gnu}
triples=("$@"); [ ${#triples[@]} -gt 0 ] || triples=(x86_64-linux-android)
cd "$lith"
for t in "${triples[@]}"; do
  a=${t%%-*}
  d=$prefix/lib/lith/$t; mkdir -p "$d"
  "$NDKB/${a}-linux-android29-clang" -O2 -fPIC -c crates/lith-runtime/allocator/system.c -o "$d/lithalloc.o"
  node "$lith/tools/build/liblith-cas.mjs" "$t" "$prefix"
  echo "installed $d/manifest.json"
done

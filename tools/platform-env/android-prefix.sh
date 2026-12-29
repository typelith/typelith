#!/usr/bin/env bash
# android-prefix.sh [<rust triple>…] — builds the Android liblith.a (lith-prebuild with the `superset` feature: Lapis host, lith-jni,
# the JNI_OnLoad export) and installs it into the checkout's toolchain prefix next to the host's, with its allocator object:
#   out/toolchain/<host>/lib/lith/<triple>/{liblith.a,liblith.symbols.bin,licenses.json,lithalloc.o}   (the monolithic form: no shard split for Android yet)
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
  build=(--locked -p lith-prebuild --features superset --profile lith --config crates/lith-prebuild/liblith.toml --target-dir target/superset)
  cargo build "${build[@]}" --target "$t"
  d=$prefix/lib/lith/$t; mkdir -p "$d"
  cp "target/superset/$t/lith/liblith_prebuild.a" "$d/liblith.a"
  "$NDKB/${a}-linux-android29-clang" -O2 -fPIC -c crates/lith-runtime/allocator/system.c -o "$d/lithalloc.o"
  node --input-type=module -e 'const { archiveLicenses } = await import(process.argv[1]); archiveLicenses(process.argv[2], process.argv[3], process.argv.slice(4))' "$lith/tools/build/liblith-cas.mjs" "$t" "$d/liblith.a" "${build[@]}"
  echo "installed $d/liblith.a"
done

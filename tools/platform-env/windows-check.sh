#!/usr/bin/env bash
# Type-checks the Rust code for Windows on an x86 Linux machine, without a Windows SDK or VM. Run it for every merge:
#   node tools/lib/joblock.mjs 1 4 bash tools/platform-env/windows-check.sh
# It needs nix-shell's clang ($LITH_LLVM) and the Rust target x86_64-pc-windows-msvc.
#
# NOT checked: C files that need the SDK or a C runtime (listed at the end; ring, zstd and the allocator's system.c among them),
# linking, and anything that only shows when it runs. windows-build.ps1 and windows-cargo.ps1 do that in the VM.
# Exit code: 0 when every crate passes, 1 otherwise.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "$here/../.." || exit 1
[ -x "${LITH_LLVM:-}/clang" ] || { echo "LITH_LLVM names no clang: run this in nix-shell" >&2; exit 1; }
target=x86_64-pc-windows-msvc logs=target/windows-check
mkdir -p "$logs"; export WINDOWS_CHECK_SKIPPED=$PWD/$logs/skipped.txt
touch "$WINDOWS_CHECK_SKIPPED"
export CC_x86_64_pc_windows_msvc=$here/windows-check-cc.sh CXX_x86_64_pc_windows_msvc=$here/windows-check-cc.sh
export AR_x86_64_pc_windows_msvc=$LITH_LLVM/llvm-lib

# The crates with Windows code, each with the features that bring it in, and what they are built into.
bad=0
while read -r crate features; do
  cargo check --locked --target $target --lib --tests -p "$crate" ${features:+--features "$features"} > "$logs/$crate.log" 2>&1
  rc=$?
  ! grep -q "this is a no-op" "$logs/$crate.log" || rc=no-op # cargo passes when it finds nothing to check
  echo "windows-check $crate${features:+ [$features]}: exit $rc"
  [ $rc = 0 ] || { bad=1; grep -A8 '^error' "$logs/$crate.log" | head -60; }
done <<'CRATES'
lith-abi
lith-macros
lith-winrt
lith-core process,ffi,napi,hot,inspect
lith-io fs,net,process,vfs,compress,rt
lith-runtime hot,inspect
lith hot,inspect
lith-http23
lapis-host
lapis rt,hot,inspect,text-harfrust,vulkan
lith-prebuild superset,inspect
CRATES
# Cargo keeps what a build script made, so the list has what earlier runs left out too.
echo "C files that were not compiled:"
sort -u "$WINDOWS_CHECK_SKIPPED" | sed -E 's#^([^/]+)/([^:]*).*#\1 \2#' | awk '{ n[$1]++; f[$1] = f[$1] " " $2 } END { for (c in n) print "  " c ": " n[c] (n[c] > 20 ? " files" : f[c]) }'
exit $bad

#!/usr/bin/env bash
# Type-checks the Rust code for Windows on Linux, without a Windows SDK or a VM: the suite `rust/windows`.
#   node tools/gates.mjs --step rust/windows
# It needs clang ($LITH_LLVM) and the Rust target x86_64-pc-windows-msvc (`rustup target add x86_64-pc-windows-msvc`).
#
# NOT checked: C files that need the SDK or a C runtime (listed at the end; ring, zstd and the allocator's system.c among them),
# linking, and anything that only shows when it runs. windows-build.ps1 and windows-cargo.ps1 do that in the VM.
# Exit code: 0 when everything passes, 1 otherwise, 2 when it cannot run here.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "$here/../.." || exit 1
target=x86_64-pc-windows-msvc
[ -x "${LITH_LLVM:-}/clang" ] || { echo "NOT RUN: LITH_LLVM names no clang"; exit 2; }
[ -d "$(rustc --print sysroot)/lib/rustlib/$target/lib" ] || { echo "NOT RUN: no Rust target $target"; exit 2; }
node tools/build/quickjs.mjs || exit 1
mkdir -p target/windows-check; export WINDOWS_CHECK_SKIPPED=$PWD/target/windows-check/skipped.txt
touch "$WINDOWS_CHECK_SKIPPED"
export CC_x86_64_pc_windows_msvc=$here/windows-check-cc.sh CXX_x86_64_pc_windows_msvc=$here/windows-check-cc.sh
ln -sf "$LITH_LLVM/llvm-ar" target/windows-check/llvm-lib # it is one program, and its name says what it does
export AR_x86_64_pc_windows_msvc=$PWD/target/windows-check/llvm-lib

# The crates with code for Windows and what they are built into, with the features that bring it in. Together, so that what they
# share is checked once.
crates=(lith-abi lith-runtime lith-core lith-io lith-com-rt lith lapis-host lapis lith-prebuild)
features=lith-core/process,lith-core/ffi,lith-core/napi,lith-io/fs,lith-io/net,lith-io/process,lith-io/vfs,lith-io/compress,lith-io/rt,lapis/rt,lapis/text-harfrust,lapis/vulkan,lith-prebuild/lapis
cargo check --locked --target $target --lib --tests "${crates[@]/#/--package=}" --features "$features"
rc=$?
# Cargo keeps what a build script made, so the list has what earlier runs left out too.
echo "C files that were not compiled:"
sort -u "$WINDOWS_CHECK_SKIPPED" | sed -E 's#^([^/]+)/([^:]*).*#\1 \2#' | awk '{ n[$1]++; f[$1] = f[$1] " " $2 } END { for (c in n) print "  " c ": " n[c] (n[c] > 20 ? " files" : f[c]) }'
[ $rc = 0 ]

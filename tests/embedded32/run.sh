#!/usr/bin/env bash
set -euo pipefail
ulimit -c 0
cd "$(dirname "$0")/../.."
config=$(node tools/embedded32/embedded32.mjs check)
# The tools of LLVM are those of LITH_LLVM, as everywhere; without it those of PATH.
tool() {
  local path=${LITH_LLVM:+$LITH_LLVM/}$1
  command -v "$path" > /dev/null || { echo "embedded32: no $1 in ${LITH_LLVM:-PATH}; set LITH_LLVM to the bin of an LLVM (tools/build/llvm-release.mjs)" >&2; exit 1; }
  echo "$path"
}
clang=$(tool clang)
readelf=$(tool llvm-readelf)
nm=$(tool llvm-nm)
# Only preflight can report NOT-RUN. A tool exiting 2 during the build is a failure.
trap 'rc=$?; if [[ $rc == 2 ]]; then exit 1; fi; exit "$rc"' EXIT
{ IFS= read -r target; IFS= read -r root; IFS= read -r sdk; } <<< "$config"
mkdir -p out/embedded32
# Check the standalone compiler used for both ELFs, independently of Cargo's cache.
rustc --sysroot "$root" --target "$target" --crate-type lib --emit=metadata -o out/embedded32/target.rmeta - <<'RS'
#![no_std]
#[cfg(not(all(target_arch = "arm", target_abi = "eabihf")))]
compile_error!("expected Arm hard-float");
const _: () = assert!(core::mem::size_of::<usize>() == 4);
RS
cargo rustc --frozen -p lith-abi --lib --target "$target" --message-format=json,json-render-diagnostics -- --sysroot "$root" > out/embedded32/build.jsonl
node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const rows = readFileSync("out/embedded32/build.jsonl", "utf8").trim().split("\n").map(line => JSON.parse(line));
  const paths = rows.filter(r => r.reason === "build-script-executed").map(r => r.out_dir);
  if (paths.length !== 1) throw Error("expected one lith-abi build script");
  const lib = rows.find(r => r.target?.name === "lith_abi" && r.reason === "compiler-artifact");
  console.log(paths[0]);
  for (const f of lib.filenames) console.log("--extern=lith_abi=" + f);' > out/embedded32/inputs
inputs=()
while IFS= read -r input; do inputs+=("$input"); done < out/embedded32/inputs
out=${inputs[0]}
build() {
  local module=$1 runtime=$2 elf=$3
  # the code generator alone, without the passes of clang, which could remove an operation that the check below looks for
  "$clang" --target="$target" -mcpu=cortex-m33 -mfloat-abi=hard -O2 -Xclang -disable-llvm-passes -c \
    "out/embedded32/$module.ll" -o "out/embedded32/$module.o"
  rustc --sysroot "$root" --edition 2021 --target "$target" "${inputs[@]:1}" \
    -C panic=abort -C opt-level=2 -C link-arg=-Ttests/embedded32/mps2.ld \
    -C link-arg="out/embedded32/$module.o" "tests/embedded32/$runtime.rs" -o "$elf"
  "$readelf" -h "$elf"
}
qemu=(qemu-system-arm)
if [[ $sdk != - ]]; then
  qemu=("$sdk/lib/ld-linux-aarch64.so.1" --library-path "$sdk/lib:$sdk/usr/lib" "$sdk/usr/bin/qemu-system-arm")
fi
boot() {
  timeout 15s "${qemu[@]}" -machine mps2-an505 -cpu cortex-m33 -nographic \
    -semihosting-config enable=on,target=native -kernel "$1"
}
node --no-warnings --import ./packages/host-node/src/ts-loader.mjs tests/embedded32/emit.mjs "$out/abi.json"
build codec probe out/embedded32/probe.elf
boot out/embedded32/probe.elf

for mode in --dev --release; do
  node --no-warnings --import ./packages/host-node/src/ts-loader.mjs tests/embedded32/firmware.mjs "$out/abi.json" "$mode"
  LITH_TS_ENTRY=$(cat out/embedded32/entry)
  export LITH_TS_ENTRY
  build firmware firmware out/app.elf
  "$nm" out/app.elf > out/embedded32/symbols
  if grep -E '__aeabi_(d|f2d|[ui]+2d)' out/embedded32/symbols; then
    echo "unexpected software double operation" >&2
    exit 1
  fi
  boot out/app.elf > "out/embedded32/stdout$mode"
  printf 'cold\nwarm\nprecision limit\n' | cmp - "out/embedded32/stdout$mode"
  cat "out/embedded32/stdout$mode"
done
cmp out/embedded32/stdout--dev out/embedded32/stdout--release

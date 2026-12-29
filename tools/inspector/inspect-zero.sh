#!/usr/bin/env bash
# Linux physical proof. Run from the repository root at both revisions in the same
# checkout path, with the same Rust/LLVM tools, the checker, std and default archive.
# The script owns its work directory: `before` creates DIR/base and records the
# script's own hash, `after` creates DIR/new with the same script and compares.
# Copy this script outside the checkout first to measure an older baseline:
#   cp tools/inspector/inspect-zero.sh "$X"; git checkout <base>; bash "$X" before "$DIR"
#   git checkout <candidate>; bash "$X" after "$DIR"
set -euo pipefail
mode=${1:?before or after}
dir=${2:?work directory}
self=$(sha256sum "$0" | cut -d' ' -f1)
case "$mode" in
  before) mkdir -p "$dir"; dest=$dir/base; mkdir "$dest"; echo "$self" > "$dir/script.sha256" ;;
  after) dest=$dir/new; test -d "$dir/base"; echo "$self" | cmp - "$dir/script.sha256"; mkdir "$dest" ;;
  *) exit 2 ;;
esac
dir=$(realpath "$dir")
dest=$(realpath "$dest")
triple=$(rustc -vV | sed -n 's/^host: //p')
mapfile -t flags < <(node --input-type=module -e 'import {archiveBuild} from "./tools/build/liblith-cas.mjs"; for(const arg of archiveBuild(process.argv[1]).args) console.log(arg)' "$triple")
test "${#flags[@]}" -gt 0
export ZERO_AR_DATE=1
for key in CFLAGS CXXFLAGS; do
  export "$key=$(node --input-type=module -e 'import {archiveBuild} from "./tools/build/liblith-cas.mjs"; console.log(archiveBuild(process.argv[1]).env[process.argv[2]])' "$triple" "$key")"
done
cargo build -p lith-prebuild "${flags[@]}"
archive=${CARGO_TARGET_DIR:-target}/$triple/lith/liblith_prebuild.a
# On pre-migration revisions the Node host still reads the default archive
# from target/. Keep it there while the superset and inspector are built.
cp "$archive" "$dir/default.a"
unset LITH_LIBLITH_A
unset LITH_HOME
ar t "$archive" > "$dest/members"
sha256sum "$archive" | cut -d' ' -f1 > "$dest/archive.sha256"
# Compare the complete pre-partition plain superset, including all UI members,
# and every installed plain shard. Keep the default archive comparison above.
node --input-type=module -e 'await (await import("./tools/lapis/gen-style-fields.mjs")).generateStyleFields()'
cargo build -p lith-prebuild --no-default-features --features superset "${flags[@]}"
lapis=${CARGO_TARGET_DIR:-target}/$triple/lith/liblith_prebuild.a
ar t "$lapis" > "$dest/lapis.members"
sha256sum "$lapis" | cut -d' ' -f1 > "$dest/lapis.sha256"
prefix=$PWD/out/toolchain/$triple
node tools/build/liblith-cas.mjs "$triple" "$prefix"
# Cargo hard-links this path to a cached artifact. Replace only the public name.
cp --remove-destination "$dir/default.a" "$archive"
(
  cd "$prefix/lib/lith/$triple"
  node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
const { shards, flavors } = JSON.parse(readFileSync("manifest.json"));
const extra = new Set(Object.values(flavors).flatMap(f => [...Object.values(f.replace), ...f.add]));
for (const [key, shard] of Object.entries(shards)) if (!extra.has(key)) console.log(shard.path);
JS
) > "$dest/plain"
while read -r path; do
  file=$prefix/lib/lith/$triple/$path
  ar t "$file" >> "$dest/shard.members"
  sha256sum "$file" | cut -d' ' -f1 >> "$dest/shard.sha256"
done < "$dest/plain"
# -Zprint-type-sizes prints only when lith-runtime is compiled again.
touch crates/lith-runtime/src/lib.rs
cargo rustc -p lith-runtime --features hot "${flags[@]}" -- -Zprint-type-sizes 2>&1 |
  grep '^print-type-size' > "$dest/layout"
test -s "$dest/layout"

# Fail before compiling nine programs when a field or archive already leaked.
if [[ $mode = after ]]; then
  for f in layout members archive.sha256 lapis.members lapis.sha256 plain shard.members shard.sha256; do diff -u "$dir/base/$f" "$dest/$f"; done
fi
for name in bounce sieve queens; do
  for kind in build release; do
    args=(build "tests/trace/awfy/$name.ts" --no-cache --jobs 1)
    if [[ $kind = release ]]; then args+=(--release); fi
    out="$dest/$name-$kind"
    "$(node --no-warnings tools/lib/native-lith.mjs)" "${args[@]}" --emit ll -o "$out-ir"
    "$(node --no-warnings tools/lib/native-lith.mjs)" "${args[@]}" -o "$out"
  done
done

# Copy the unmodified watch work directory at the spawn boundary, before
# runCli removes its temporary files. One job keeps the per-unit IR on disk.
MODE="$mode" DEST="$dest" node --input-type=module <<'JS'
import { runCli } from "./packages/compiler/src/driver/cli.ts";
import { createNodeCliHost } from "./packages/host-node/src/cli-host.mjs";
import { cpSync } from "node:fs";
import { dirname } from "node:path";
const host = createNodeCliHost();
const start = host.watchSupport.start;
const command = process.env.MODE === "before" ? ["watch", "--run"] : ["dev"];
for (const name of ["bounce", "sieve", "queens"]) {
  host.watchSupport.start = (path, ...args) => {
    cpSync(dirname(path), process.env.DEST + "/" + name, { recursive: true });
    return start(path, ...args);
  };
  const code = await runCli(host, [...command, "tests/trace/awfy/" + name + ".ts", "--no-cache", "--jobs", "1"]);
  if (code) process.exit(code);
}
JS
(
  cd "$dest"
  for file in *-build *-release */prog-0; do
    readelf -SWr "$file" > "$file.elf"
    objdump -d "$file" > "$file.asm"
    sha256sum "$file"
  done
)
if [[ $mode = after ]]; then diff -qr "$dir/base" "$dest"; fi

#!/usr/bin/env bash
# run.sh [--sabotage] [--limit N]: bash tests/ext/taffy/run.sh
set -euo pipefail
export LITH_EXT_CACHE="${LITH_EXT_CACHE:-$HOME/.cache/lith/test-sources/cache}"
out="$PWD/out/ext-source/taffy"; mkdir -p "$out"
commit=$(git rev-parse HEAD)
name=report; for a in "$@"; do [ "$a" = --sabotage ] && name=sabotage && export LITH_EXT_SABOTAGE=1; done
test=crates/lapis/tests/zz_ext_taffy.rs
[ ! -e "$test" ] || { echo "$test is already there"; exit 1; }
mkdir -p crates/lapis/tests; cp tests/ext/taffy/runner.rs "$test"; trap 'rm -f "$test"' EXIT
log="$out/$name.txt"
{ echo "commit $commit"; node tools/ext-source/convert/taffy.mjs "$out/$name.in" "$@"
  LITH_EXT_INPUT="$out/$name.in" cargo test --locked -q -p lapis --test zz_ext_taffy -- --ignored --nocapture; } > "$log" 2>&1 || { tail -30 "$log"; exit 1; }
grep -E '^(commit|accounting|summary|mismatch|crash|unchecked|green)' "$log" | cut -c1-400
grep -qE '^(mismatch|crash|unchecked|green)' "$log" && exit 1 || true

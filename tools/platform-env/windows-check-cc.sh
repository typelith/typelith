#!/usr/bin/env bash
# The C compiler of windows-check.sh: clang for the MSVC target, on a machine without the Windows SDK. A C file that does not
# compile there becomes an empty object and is written to $WINDOWS_CHECK_SKIPPED. For what is only preprocessed (the rows of a manifest,
# native_rows.rs) a header that is not here is an empty one.
temp=$(mktemp -d); trap 'rm -rf "$temp"' EXIT
clang() { "$LITH_LLVM/clang" "$@" -idirafter "$temp/headers" 2> "$temp/err"; }
out='' src='' prev='' mode=''
for a in "$@"; do
  [ "$prev" = -o ] && out=$a
  case "$a" in -c|-E) mode=$a ;; *.c|*.cc|*.cpp|*.S) src=$a ;; esac
  prev=$a
done
mkdir "$temp/headers"
while :; do
  clang "$@" > "$temp/out"; rc=$?
  header=$(sed -n "s/.*fatal error: '\([^']*\)' file not found.*/\1/p" "$temp/err" | head -1)
  [ $rc != 0 ] && [ "$mode" = -E ] && [ -n "$header" ] && [ ! -e "$temp/headers/$header" ] || break
  mkdir -p "$(dirname "$temp/headers/$header")"; : > "$temp/headers/$header"
done
cat "$temp/out"; cat "$temp/err" >&2
[ $rc != 0 ] || exit 0
[ "$mode" = -c ] && [ -n "$out" ] && [ -n "$src" ] || exit $rc
echo "$(basename "$PWD")/${src#"$PWD"/}: $(grep -m1 'error:' "$temp/err")" >> "$WINDOWS_CHECK_SKIPPED"
"$LITH_LLVM/clang" --target=x86_64-pc-windows-msvc -c -x c /dev/null -o "$out"

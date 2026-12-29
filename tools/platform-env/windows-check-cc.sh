#!/usr/bin/env bash
# The C compiler of windows-check.sh: clang for the MSVC target, on a machine without the Windows SDK. A C file that does not
# compile there becomes an empty object and is written to $WINDOWS_CHECK_SKIPPED.
err=$(mktemp); trap 'rm -f "$err"' EXIT
"$LITH_LLVM/clang" "$@" 2> "$err" && exit 0
rc=$?; cat "$err" >&2
out='' src='' prev='' compiles=0
for a in "$@"; do
  [ "$prev" = -o ] && out=$a
  case "$a" in -c) compiles=1 ;; *.c|*.cc|*.cpp|*.S) src=$a ;; esac
  prev=$a
done
[ $compiles = 1 ] && [ -n "$out" ] && [ -n "$src" ] || exit $rc
echo "$(basename "$PWD")/${src#"$PWD"/}: $(grep -m1 'error:' "$err")" >> "$WINDOWS_CHECK_SKIPPED"
exec "$LITH_LLVM/clang" --target=x86_64-pc-windows-msvc -c -x c /dev/null -o "$out"

#!/usr/bin/env bash
# gen-module.sh — one `lith bindgen android` module of a @lapisui/* capability package.
# Writes src/gen/<name>.gen.ts over `jni` of `lith:ffi`.
# The input is a slice of the API 29 android.jar plus any requested firmware classes from crates/lapis-host/android/lith/lapis/.
#
#   gen-module.sh --pkg <package dir> [--name <base=android>] [--dest <dir>] --classes "<internal name> …" -- <bindgen args>
#
#   --name     output stem (default `android`)
#   --dest     write generated file there instead of the package's src/gen
# Needs: a JDK (javac, jar), ANDROID_HOME (android-29, and android-35 for compiling firmware classes).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); lith=$here/../../..
pkg= dest= classes= stem=android
while [ $# -gt 0 ]; do
  case $1 in
    --pkg) pkg=$2; shift 2;; --name) stem=$2; shift 2;; --dest) dest=$2; shift 2;; --classes) classes=$2; shift 2;;
    --) shift; break;; *) echo "gen-module.sh: unknown option $1" >&2; exit 2;;
  esac
done
[ -n "$pkg" ] && [ -n "$classes" ] || { echo "gen-module.sh: --pkg and --classes are required" >&2; exit 2; }
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/slice"
fw=$lith/crates/lapis-host/android/lith/lapis
need_fw=0
for c in $classes; do
  case $c in lith/lapis/*) need_fw=1 ;; esac
done
if [ "$need_fw" = 1 ]; then
  mkdir -p "$w/cls" "$w/slice/lith/lapis"
  javac --release 8 -proc:none -nowarn -cp "$ANDROID_HOME/platforms/android-35/android.jar" -d "$w/cls" "$fw"/*.java
fi
jar_files=()
for c in $classes; do
  case $c in
    lith/lapis/*) cp "$w/cls/$c.class" "$w/slice/lith/lapis/" ;;
    *) jar_files+=("$c.class") ;;
  esac
done
(cd "$w/slice" && [ ${#jar_files[@]} -gt 0 ] && jar xf "$ANDROID_HOME/platforms/android-29/android.jar" "${jar_files[@]}"; cd "$w/slice" && jar cf "$w/slice.jar" .)
exec "$(node "$lith/tools/lib/native-lith.mjs")" bindgen android "$w/slice.jar" -o "${dest:-$pkg/src/gen}" --name "$stem.gen.ts" "$@"

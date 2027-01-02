#!/usr/bin/env bash
# gen-module.sh — one `lith bindgen android` module of a @lapisui/* capability package.
# With --ffi, writes only src/gen/<name>.gen.ts over `jni` of `lith:ffi`.
# Without --ffi (legacy packages), writes src/gen/{<name>.gen.ts,<name>.jni.gen.ts}.
# The input is a slice of the API 29 android.jar plus any requested firmware classes from crates/lapis-host/android/lith/lapis/.
#
#   gen-module.sh [--ffi] --pkg <package dir> [--module <name>] [--name <base=android>] [--dest <dir>] --classes "<internal name> …" -- <bindgen args>
#
#   --ffi      generate direct `jni` classes (no --module or .jni.gen.ts)
#   --module   legacy module name prefixing JNI table ids (required without --ffi)
#   --name     output stem (default `android`)
#   --dest     write generated file(s) there instead of the package's src/gen
# Needs: a JDK (javac, jar), ANDROID_HOME (android-29, and android-35 for compiling firmware classes).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); lith=$here/../../..
ffi=0 pkg= module= dest= classes= stem=android
while [ $# -gt 0 ]; do
  case $1 in
    --ffi) ffi=1; shift;;
    --pkg) pkg=$2; shift 2;; --module) module=$2; shift 2;; --name) stem=$2; shift 2;; --dest) dest=$2; shift 2;; --classes) classes=$2; shift 2;;
    --) shift; break;; *) echo "gen-module.sh: unknown option $1" >&2; exit 2;;
  esac
done
[ -n "$pkg" ] && [ -n "$classes" ] || { echo "gen-module.sh: --pkg and --classes are required" >&2; exit 2; }
[ "$ffi" = 1 ] || [ -n "$module" ] || { echo "gen-module.sh: --module is required without --ffi" >&2; exit 2; }
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/slice"
fw=$lith/crates/lapis-host/android/lith/lapis
need_fw=0
for c in $classes; do
  case $c in lith/lapis/*) need_fw=1 ;; esac
done
if [ "$need_fw" = 1 ] || [ "$ffi" = 0 ]; then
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
if [ "$ffi" = 0 ]; then
  # Backward compat: always include LapisContext.class for legacy modules if not explicitly listed
  [ -f "$w/slice/lith/lapis/LapisContext.class" ] || cp "$w/cls/lith/lapis/LapisContext.class" "$w/slice/lith/lapis/"
fi
(cd "$w/slice" && [ ${#jar_files[@]} -gt 0 ] && jar xf "$ANDROID_HOME/platforms/android-29/android.jar" "${jar_files[@]}"; cd "$w/slice" && jar cf "$w/slice.jar" .)
if [ "$ffi" = 1 ]; then
  exec "$(node "$lith/tools/lib/native-lith.mjs")" bindgen android "$w/slice.jar" --ffi -o "${dest:-$pkg/src/gen}" --name "$stem.gen.ts" "$@"
fi
"$(node "$lith/tools/lib/native-lith.mjs")" bindgen android "$w/slice.jar" --shared-runtime --no-batch --module "$module" -o "${dest:-$pkg/src/gen}" --name "$stem.gen.ts" --jni-out "$w/jni" "$@"

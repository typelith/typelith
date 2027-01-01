#!/usr/bin/env bash
# gen-module.sh — one `lith bindgen android` module of a @lapisui/* capability package (the package ships its pre-generated
# bindings in src/gen/{<name>.gen.ts,<name>.jni.gen.ts}). The input is a slice of the API 29
# android.jar (only the classes the package uses: unprojected members are listed by bindgen, not silently dropped, and the closure stays
# small) plus any requested firmware classes from crates/lapis-host/android/lith/lapis/.
#
#   gen-module.sh --pkg <package dir> --module <name> [--name <base=android>] [--dest <dir>] --classes "<internal name> …" -- <bindgen args>
#
#   --module   the module name; it prefixes every JNI table id, and the tables of all the modules of one program share a bridge, so it is
#              unique per package/subentry: `<package>_android` (e.g. device_android, keychain_biometric_android)
#   --name     output stem (default `android` → `android.gen.ts` + `android.jni.gen.ts`; subentries use e.g. `android-alarm` or `android-biometric`)
#   --dest     write both TypeScript files there instead of the package’s src/gen
# Needs: a JDK (javac, jar), ANDROID_HOME (android-29, and android-35 for compiling the firmware).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); lith=$here/../../..
pkg= module= dest= classes= stem=android
while [ $# -gt 0 ]; do
  case $1 in
    --pkg) pkg=$2; shift 2;; --module) module=$2; shift 2;; --name) stem=$2; shift 2;; --dest) dest=$2; shift 2;; --classes) classes=$2; shift 2;;
    --) shift; break;; *) echo "gen-module.sh: unknown option $1" >&2; exit 2;;
  esac
done
[ -n "$pkg" ] && [ -n "$module" ] && [ -n "$classes" ] || { echo "gen-module.sh: --pkg, --module and --classes are required" >&2; exit 2; }
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/cls" "$w/slice/lith/lapis"
fw=$lith/crates/lapis-host/android/lith/lapis
javac --release 8 -proc:none -nowarn -cp "$ANDROID_HOME/platforms/android-35/android.jar" -d "$w/cls" "$fw"/*.java
jar_files=()
for c in $classes; do
  case $c in
    lith/lapis/*) cp "$w/cls/$c.class" "$w/slice/lith/lapis/" ;;
    *) jar_files+=("$c.class") ;;
  esac
done
# Backward compat: always include LapisContext.class if it wasn't explicitly listed in lith/lapis/*
[ -f "$w/slice/lith/lapis/LapisContext.class" ] || cp "$w/cls/lith/lapis/LapisContext.class" "$w/slice/lith/lapis/"
(cd "$w/slice" && [ ${#jar_files[@]} -gt 0 ] && jar xf "$ANDROID_HOME/platforms/android-29/android.jar" "${jar_files[@]}"; cd "$w/slice" && jar cf "$w/slice.jar" .)
"$(node "$lith/tools/lib/native-lith.mjs")" bindgen android "$w/slice.jar" --shared-runtime --no-batch --module "$module" -o "${dest:-$pkg/src/gen}" --name "$stem.gen.ts" --jni-out "$w/jni" "$@"

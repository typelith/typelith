#!/usr/bin/env bash
# gen-module.sh — one `lith bindgen android` module of a @lapisui/* capability package (the package ships its pre-generated
# bindings in src/gen/{<name>.gen.ts,<name>.jni.gen.ts} and one entry in lith-native.json). The input is a slice of the API 29
# android.jar (only the classes the package uses: unprojected members are listed by bindgen, not silently dropped, and the closure stays
# small) plus any requested firmware classes from crates/lapis-host/android/lith/lapis/.
#
#   gen-module.sh --pkg <package dir> --module <name> [--name <base=android>] [--dest <dir>] --classes "<internal name> …" [--require key=v1,v2]… -- <bindgen args>
#
#   --module   the module name; it prefixes every JNI table id, and the tables of all the modules of one program share a bridge, so it is
#              unique per package/subentry: `<package>_android` (e.g. device_android, keychain_biometric_android)
#   --name     output stem (default `android` → `android.gen.ts` + `android.jni.gen.ts`; subentries use e.g. `android-alarm` or `android-biometric`)
#   --dest     the two .ts files and the module's own lith-native.json row are written there (for
#              packages/compiler/test/bindgen-android-packages.test.mjs); without it the package's src/gen
#              is updated and the module's entry merged into lith-native.json
#   --require  extra `requires` of the module (permissions, components, queries …): what the driver synthesizes the manifest from
# Needs: a JDK (javac, jar), LITH_ANDROID_JAR (android-29/android.jar), ANDROID_HOME (android-35 for compiling the firmware classes).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); lith=$here/../../..
pkg= module= dest= classes= stem=android requires=()
while [ $# -gt 0 ]; do
  case $1 in
    --pkg) pkg=$2; shift 2;; --module) module=$2; shift 2;; --name) stem=$2; shift 2;; --dest) dest=$2; shift 2;; --classes) classes=$2; shift 2;;
    --require) requires+=("$2"); shift 2;; --) shift; break;; *) echo "gen-module.sh: unknown option $1" >&2; exit 2;;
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
(cd "$w/slice" && [ ${#jar_files[@]} -gt 0 ] && jar xf "$LITH_ANDROID_JAR" "${jar_files[@]}"; cd "$w/slice" && jar cf "$w/slice.jar" .)
"$(node "$lith/tools/lib/native-lith.mjs")" bindgen android "$w/slice.jar" --shared-runtime --no-batch --module "$module" -o "$w/out" --name "$stem.gen.ts" --jni-out "$w/jni" "$@"
# bindgen writes a whole src/gen: take only the android pieces and merge the module's manifest row (with --dest, into a lith-native.json
# there that holds this row alone: what that test compares with the package's)
manifest=$pkg/lith-native.json
if [ -n "$dest" ]; then manifest=$dest/lith-native.json; else dest=$pkg/src/gen; fi
mkdir -p "$dest"; cp "$w/out/$stem.gen.ts" "$w/out/$stem.jni.gen.ts" "$dest/"
# The driver reads <package dir>/lith-native.json keyed by the module's path inside the package (driver/project/app-modules.ts nativeRequirements):
# the row is merged there as `src/gen/<stem>.gen.ts`.
node -e '
const fs = require("fs"); const [dst, src, key, ...req] = process.argv.slice(1);
const d = fs.existsSync(dst) ? JSON.parse(fs.readFileSync(dst)) : { version: 1, modules: {} };
const row = Object.values(JSON.parse(fs.readFileSync(src)).modules)[0];
for (const r of req) {
  const eq = r.indexOf("=");
  const k = r.slice(0, eq), v = r.slice(eq + 1);
  row.requires[k] = [...new Set([...(row.requires[k] ?? []), ...v.split(",")])].sort();
}
d.modules[key] = row;
d.modules = Object.fromEntries(Object.entries(d.modules).sort(([a], [b]) => (a < b ? -1 : 1)));
fs.writeFileSync(dst, JSON.stringify(d, null, 2) + "\n");' "$manifest" "$w/out/lith-native.json" "src/gen/$stem.gen.ts" ${requires[@]+"${requires[@]}"}

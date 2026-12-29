#!/usr/bin/env bash
# Pass the SDK FoundationContract and UniversalApiContract WinMD files.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
pkg=$here/../..
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
"$(node "$pkg/../../tools/lib/native-lith.mjs")" bindgen winmd "$@" --shared-runtime --no-batch --module notifications \
  --roots "$(paste -sd, "$here/winrt.roots")" --name windows-winrt.gen.ts -o "$out" \
  --cast ToastNotification.onActivated=ToastActivatedEventArgs --cast ToastActivatedEventArgs.getUserInput=StringMap
cp "$out"/windows-winrt{,.winrt}.gen.ts "$pkg/src/gen/"
cp "$out/lith-native.json" "$pkg/src/gen/"
node "$pkg/../../tools/platform-env/merge-native.mjs" "$pkg" "$pkg/src/gen"

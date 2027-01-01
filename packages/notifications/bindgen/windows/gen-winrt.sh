#!/usr/bin/env bash
# Pass the SDK FoundationContract and UniversalApiContract WinMD files.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
pkg=$here/../..
"$(node "$pkg/../../tools/lib/native-lith.mjs")" bindgen winmd "$@" --shared-runtime --no-batch --module notifications \
  --roots "$(paste -sd, "$here/winrt.roots")" --name windows-winrt.gen.ts -o "$pkg/src/gen" \
  --cast ToastNotification.onActivated=ToastActivatedEventArgs --cast ToastActivatedEventArgs.getUserInput=StringMap

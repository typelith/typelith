#!/usr/bin/env bash
# Regenerates src/gen/windows-winrt.gen.ts and src/gen/windows-com.gen.ts from Windows WinMetadata and Win32Metadata.
# Usage: gen-winrt.sh [<WinMetadata directory>] [<Windows.Win32.winmd>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
meta=${1:-C:/Windows/System32/WinMetadata}
win32=${2:-${LITH_WIN32_WINMD:-C:/lith-tools/win32metadata/Windows.Win32.winmd}}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$meta/Windows.ApplicationModel.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots DataTransferManager,DataRequestedEventArgs,DataRequest,DataRequestDeferral,DataPackage,DataPackagePropertySet,Uri \
  --members DataTransferManager=onDataRequested \
  --members DataRequestedEventArgs=request \
  --members DataRequest=data,getDeferral \
  --members DataRequestDeferral=complete \
  --members DataPackage=properties,setText,setWebLink \
  --members DataPackagePropertySet=title \
  --members Uri=createUri \
  --name windows-winrt.gen.ts -o "$pkg/src/gen"
"$lith" bindgen winmd "$win32" --ffi \
  --roots IDataTransferManagerInterop \
  --members IDataTransferManagerInterop=getForWindow,showShareUIForWindow \
  --name windows-com.gen.ts -o "$pkg/src/gen"

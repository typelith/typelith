#!/usr/bin/env bash
# Regenerates src/gen/windows.gen.ts from Windows.Win32.winmd.
# Usage: gen-com.sh [<Windows.Win32.winmd>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
win32=${1:-${LITH_WIN32_WINMD:-C:/lith-tools/win32metadata/Windows.Win32.winmd}}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$win32" --ffi \
  --roots FileOpenDialog=IFileOpenDialog,FileSaveDialog=IFileSaveDialog,IShellItem,IShellItemArray \
  --members FileOpenDialog=getOptions,getResult,getResults,setFileName,setFileTypes,setOptions,show \
  --members FileSaveDialog=getOptions,getResult,setFileName,setFileTypes,setOptions,show \
  --members IShellItem=getDisplayName \
  --members IShellItemArray=getCount,getItemAt \
  --main IFileOpenDialog --main IFileSaveDialog --main IShellItem --main IShellItemArray \
  --name windows.gen.ts -o "$pkg/src/gen"

#!/usr/bin/env bash
# Regenerates src/gen/windows-winrt.gen.ts and src/gen/windows-com.gen.ts from Windows WinMetadata and Win32Metadata.
# Usage: gen-winrt.sh [<WinMetadata directory>] [<Windows.Win32.winmd>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
meta=${1:-C:/Windows/System32/WinMetadata}
win32=${2:-${LITH_WIN32_WINMD:-C:/lith-tools/win32metadata/Windows.Win32.winmd}}
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen winmd "$meta/Windows.UI.winmd" "$meta/Windows.Data.winmd" "$meta/Windows.Foundation.winmd" --ffi \
  --roots ToastNotificationManager,ToastNotifier,ToastNotification,ToastActivatedEventArgs,ToastDismissedEventArgs,XmlDocument,ToastNotificationHistory \
  --members ToastNotificationManager=createToastNotifier,createToastNotifierWithId,history \
  --members ToastNotifier=show,setting \
  --members ToastNotification=createToastNotification,tag,group,suppressPopup,onActivated,onDismissed,onFailed \
  --members ToastActivatedEventArgs=arguments_,userInput \
  --members ToastDismissedEventArgs=reason \
  --members XmlDocument=create,loadXml \
  --members ToastNotificationHistory=removeGroupedTag,removeGroupedTagWithId \
  --name windows-winrt.gen.ts -o "$pkg/src/gen"
"$lith" bindgen winmd "$win32" --ffi \
  --roots ShellLink=IShellLinkW,IPersistFile,IPropertyStore \
  --members ShellLink=getPath,setPath \
  --members IPersistFile=load,save \
  --members IPropertyStore=setValue,commit \
  --name windows-com.gen.ts -o "$pkg/src/gen"

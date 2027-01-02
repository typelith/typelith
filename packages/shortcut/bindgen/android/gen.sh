#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/shortcut over `jni` of `lith:ffi`:
# LapisActivity.setShortcuts (table + timeout:0 ShortcutListener + ShortcutProvider),
# KeyboardShortcutInfo, KeyboardShortcutGroup, ArrayList / List.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisActivity lith/lapis/LapisActivity$ShortcutListener lith/lapis/LapisActivity$ShortcutProvider android/view/KeyboardShortcutInfo android/view/KeyboardShortcutGroup java/util/ArrayList java/util/List' -- \
  --roots 'LapisActivity,LapisActivity$ShortcutListener,LapisActivity$ShortcutProvider,KeyboardShortcutInfo,KeyboardShortcutGroup,ArrayList,List' \
  --members LapisActivity=setShortcuts \
  --members 'LapisActivity$ShortcutListener'=onShortcut \
  --members 'LapisActivity$ShortcutProvider'=onProvideKeyboardShortcuts \
  --members 'KeyboardShortcutInfo=<init>(Ljava/lang/CharSequence;II)V' \
  --members 'KeyboardShortcutGroup=<init>(Ljava/lang/CharSequence;Ljava/util/List;)V' \
  --members 'ArrayList=<init>()V,add(Ljava/lang/Object;)Z' \
  --members 'List=add(Ljava/lang/Object;)Z' \
  --main LapisActivity=setShortcuts

#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/shortcut (module shortcut_android):
# LapisShortcuts (dispatchKeyEvent synchronous matching + onProvideKeyboardShortcuts panel).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module shortcut_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisShortcuts lith/lapis/LapisShortcuts$ShortcutListener' -- \
  --roots LapisContext,LapisShortcuts \
  --members LapisShortcuts=register,unregister,count,panelLabels \
  --members '@LapisShortcuts=count,register,unregister'

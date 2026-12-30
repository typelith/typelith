#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/contacts (module contacts_android):
# Zero-permission ACTION_PICK for contact / phone / email via LapisHost.launchIntentForResult + ContentResolver.query.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module contacts_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$ActivityResultCallback android/content/Context android/content/ContentResolver android/content/Intent android/database/Cursor android/net/Uri' -- \
  --roots LapisContext,LapisHost,Context,ContentResolver,Intent,Cursor,Uri \
  --members LapisHost=launchIntentForResult \
  --members Context=getContentResolver \
  --members ContentResolver=query \
  --members Intent='<init>,getData' \
  --members Cursor=moveToFirst,getColumnIndex,getString,isNull,close \
  --members Uri=parse,toString \
  --members '@Intent=getData,init,initStringUri'

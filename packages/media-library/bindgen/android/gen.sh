#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/media-library (module media_library_android):
# MediaStore pending insert + streaming write + publish/cleanup. 0 runtime permissions on Android 10+.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module media_library_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext android/content/Context android/content/ContentResolver android/content/ContentValues android/net/Uri java/io/OutputStream' -- \
  --roots LapisContext,Context,ContentResolver,ContentValues,Uri,OutputStream \
  --members Context=getContentResolver \
  --members ContentResolver=insert,openOutputStream,update,delete \
  --members ContentValues='<init>,put' \
  --members Uri=parse,toString \
  --members OutputStream=write,flush,close \
  --members '@ContentResolver=delete_,insert,openOutputStream,update' \
  --members '@ContentValues=init,putStringInteger,putStringString' \
  --members '@OutputStream=close_,flush,write,writeByteArray'

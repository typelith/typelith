#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/media-library over `jni` of `lith:ffi`:
# MediaStore pending insert + streaming write + publish/cleanup. 0 runtime permissions on Android 10+.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/ContentResolver android/content/ContentValues android/net/Uri java/io/OutputStream' -- \
  --roots Context,ContentResolver,ContentValues,Uri,OutputStream \
  --members Context=getContentResolver \
  --members 'ContentResolver=insert(Landroid/net/Uri;Landroid/content/ContentValues;)Landroid/net/Uri;,openOutputStream(Landroid/net/Uri;)Ljava/io/OutputStream;,update(Landroid/net/Uri;Landroid/content/ContentValues;Ljava/lang/String;[Ljava/lang/String;)I,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I' \
  --members 'ContentValues=<init>()V,put(Ljava/lang/String;Ljava/lang/String;)V,put(Ljava/lang/String;Ljava/lang/Integer;)V' \
  --members Uri=parse \
  --members 'OutputStream=write([B)V,flush,close' \
  --pool ContentResolver \
  --pool OutputStream

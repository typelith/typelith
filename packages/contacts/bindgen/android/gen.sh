#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/contacts over `jni` of `lith:ffi`:
# Zero-permission ACTION_PICK for contact / phone / email via launchActivityForResult + ContentResolver.query.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/ContentResolver android/content/Intent android/database/Cursor android/net/Uri' -- \
  --roots Context,ContentResolver,Intent,Cursor,Uri \
  --members Context=getContentResolver \
  --members 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;' \
  --members 'Intent=<init>(Ljava/lang/String;Landroid/net/Uri;)V,getData,ACTION_PICK' \
  --members Cursor=moveToFirst,getColumnIndex,getString,isNull,close \
  --members Uri=parse \
  --pool 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;'

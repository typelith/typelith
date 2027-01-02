#!/usr/bin/env bash
# Regenerates src/gen/android-full.gen.ts of @lapisui/calendar/full over `jni` of `lith:ffi`:
# Isolated module for READ_CALENDAR / WRITE_CALENDAR and CalendarContract full CRUD.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-full.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-full ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/ContentResolver android/content/ContentValues android/content/ContentUris android/database/Cursor android/net/Uri java/util/TimeZone' -- \
  --roots Context,ContentResolver,ContentValues,ContentUris,Cursor,Uri,TimeZone \
  --members Context=getContentResolver \
  --members 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;,insert(Landroid/net/Uri;Landroid/content/ContentValues;)Landroid/net/Uri;,update(Landroid/net/Uri;Landroid/content/ContentValues;Ljava/lang/String;[Ljava/lang/String;)I,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I' \
  --members 'ContentValues=<init>()V,put(Ljava/lang/String;Ljava/lang/String;)V,put(Ljava/lang/String;Ljava/lang/Long;)V' \
  --members ContentUris=parseId,withAppendedId \
  --members Cursor=moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=parse \
  --members TimeZone=getDefault,getID \
  --pool 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;,insert(Landroid/net/Uri;Landroid/content/ContentValues;)Landroid/net/Uri;,update(Landroid/net/Uri;Landroid/content/ContentValues;Ljava/lang/String;[Ljava/lang/String;)I,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I'

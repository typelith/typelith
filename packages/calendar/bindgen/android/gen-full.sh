#!/usr/bin/env bash
# Regenerates src/gen/android-full.{gen,jni.gen}.ts of @lapisui/calendar/full (module calendar_full_android):
# Isolated module for READ_CALENDAR / WRITE_CALENDAR and CalendarContract full CRUD.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-full.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module calendar_full_android --name android-full ${1:+--dest "$1"} \
  --require permissions=android.permission.READ_CALENDAR,android.permission.WRITE_CALENDAR \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback android/content/Context android/content/ContentResolver android/content/ContentValues android/content/ContentUris android/database/Cursor android/net/Uri java/util/TimeZone' -- \
  --roots LapisContext,LapisHost,Context,ContentResolver,ContentValues,ContentUris,Cursor,Uri,TimeZone \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members Context=getContentResolver,checkSelfPermission \
  --members ContentResolver=query,insert,update,delete \
  --members ContentValues='<init>,put' \
  --members ContentUris=parseId,withAppendedId \
  --members Cursor=moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=parse,toString \
  --members TimeZone=getDefault,getID \
  --members '@ContentValues=init,putStringLong,putStringString'

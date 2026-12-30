#!/usr/bin/env bash
# Regenerates src/gen/android-full.{gen,jni.gen}.ts of @lapisui/contacts/full (module contacts_full_android):
# Isolated module for READ_CONTACTS / WRITE_CONTACTS and ContactsContract full CRUD.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-full.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module contacts_full_android --name android-full ${1:+--dest "$1"} \
  --require permissions=android.permission.READ_CONTACTS,android.permission.WRITE_CONTACTS \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback android/content/Context android/content/ContentResolver android/content/ContentValues android/content/ContentProviderOperation android/content/ContentProviderOperation$Builder android/content/ContentProviderResult android/content/ContentUris android/database/Cursor android/net/Uri' -- \
  --roots LapisContext,LapisHost,Context,ContentResolver,ContentProviderOperation,ContentProviderOperation_Builder,ContentProviderResult,ContentValues,ContentUris,Cursor,Uri \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members Context=getContentResolver,checkSelfPermission \
  --members ContentResolver=query,applyBatch,delete \
  --members ContentProviderOperation=newInsert,newUpdate,newDelete \
  --members 'ContentProviderOperation$Builder=withValues,withValueBackReference,withSelection,withExpectedCount,build' \
  --members ContentProviderResult=uri \
  --members ContentValues='<init>,put,putNull,size' \
  --members ContentUris=parseId \
  --members Cursor=moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=parse \
  --members '@ContentResolver=applyBatch,delete_,query' \
  --members '@ContentUris=parseId' \
  --members '@ContentValues=init,putNull,size,putStringInteger,putStringLong,putStringString'

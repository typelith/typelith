#!/usr/bin/env bash
# Regenerates src/gen/android-full.gen.ts of @lapisui/contacts/full over `jni` of `lith:ffi`:
# Isolated module for READ_CONTACTS / WRITE_CONTACTS and ContactsContract full CRUD.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-full.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-full ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/ContentResolver android/content/ContentValues android/content/ContentProviderOperation android/content/ContentProviderOperation$Builder android/content/ContentProviderResult android/content/ContentUris android/database/Cursor android/net/Uri java/util/ArrayList' -- \
  --roots 'Context,ContentResolver,ContentProviderOperation,ContentProviderOperation$Builder,ContentProviderResult,ContentValues,ContentUris,Cursor,Uri,ArrayList' \
  --members Context=getContentResolver \
  --members 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;,applyBatch,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I' \
  --members ContentProviderOperation=newInsert,newUpdate,newDelete \
  --members 'ContentProviderOperation$Builder=withValues,withValueBackReference,withSelection,withExpectedCount,build' \
  --members ContentProviderResult=uri \
  --members 'ContentValues=<init>()V,put(Ljava/lang/String;Ljava/lang/String;)V,put(Ljava/lang/String;Ljava/lang/Integer;)V,put(Ljava/lang/String;Ljava/lang/Long;)V,putNull,size' \
  --members ContentUris=parseId \
  --members Cursor=moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=parse \
  --members 'ArrayList=<init>()V,add(Ljava/lang/Object;)Z' \
  --pool 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;,applyBatch,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I'

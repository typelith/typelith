#!/usr/bin/env bash
# Regenerates src/gen/android-manage.gen.ts of @lapisui/media-library/manage over `jni` of `lith:ffi`:
# Android 14+ limited visual media selection (READ_MEDIA_VISUAL_USER_SELECTED) and MediaStore query/open/delete.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-manage.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-manage ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback android/content/Context android/content/ContentResolver android/content/ContentUris android/database/Cursor android/net/Uri android/os/Build$VERSION android/os/Bundle android/os/BaseBundle android/provider/MediaStore android/provider/MediaStore$Files android/app/PendingIntent android/app/RemoteAction android/app/RecoverableSecurityException android/content/IntentSender java/util/Collections java/util/List java/util/Collection' -- \
  --roots 'LapisDocument,LapisDocument$Callback,Context,ContentResolver,ContentUris,Cursor,Uri,Build$VERSION,Bundle,MediaStore,MediaStore$Files,PendingIntent,RemoteAction,RecoverableSecurityException,IntentSender,Collections,List' \
  --members LapisDocument=at,open,read,stat,readAt,release \
  --members 'LapisDocument$Callback=onResult' \
  --members Context=getContentResolver \
  --members 'ContentResolver=query(Landroid/net/Uri;[Ljava/lang/String;Landroid/os/Bundle;Landroid/os/CancellationSignal;)Landroid/database/Cursor;,delete(Landroid/net/Uri;Ljava/lang/String;[Ljava/lang/String;)I,QUERY_ARG_SQL_SELECTION,QUERY_ARG_SQL_SELECTION_ARGS,QUERY_ARG_SQL_SORT_ORDER,QUERY_ARG_LIMIT' \
  --members ContentUris=withAppendedId \
  --members 'Cursor=moveToNext,isNull,getString,getInt,getLong,close' \
  --members Uri=parse \
  --members 'Build$VERSION'=SDK_INT \
  --members 'Bundle=<init>()V' --members BaseBundle=putString,putStringArray,putInt \
  --members MediaStore=setRequireOriginal \
  --members 'MediaStore$Files=getContentUri(Ljava/lang/String;)Landroid/net/Uri;' \
  --members PendingIntent=getIntentSender \
  --members RemoteAction=getActionIntent \
  --members RecoverableSecurityException=getUserAction \
  --members IntentSender=- \
  --members Collections=singletonList \
  --members List=- --members Collection=- \
  --pool ContentResolver

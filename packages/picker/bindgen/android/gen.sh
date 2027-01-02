#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/picker over `jni` of `lith:ffi`: SAF (ACTION_OPEN_DOCUMENT,
# ACTION_OPEN_DOCUMENT_TREE, ACTION_CREATE_DOCUMENT) and Android 13+ Photo Picker (ACTION_PICK_IMAGES) launched via
# @typelith/bindgen-android/context, ContentResolver streaming & DocumentsContract directory traversal. 0 permissions.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback android/content/Context android/content/ContentResolver android/content/Intent android/content/ClipData android/content/ClipData$Item android/database/Cursor android/net/Uri android/provider/DocumentsContract android/os/Build$VERSION' -- \
  --roots 'LapisDocument,LapisDocument$Callback,Context,ContentResolver,Intent,ClipData,ClipData$Item,Cursor,Uri,DocumentsContract,Build$VERSION' \
  --members LapisDocument=at,open,read,stat,readAt,release,write,commit,discard \
  --members 'LapisDocument$Callback=onResult' \
  --members Context=getContentResolver \
  --members 'ContentResolver=getType,query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;' \
  --members 'Intent=<init>(Ljava/lang/String;)V,addCategory,setType,putExtra(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;,putExtra(Ljava/lang/String;Z)Landroid/content/Intent;,putExtra(Ljava/lang/String;I)Landroid/content/Intent;,putExtra(Ljava/lang/String;[Ljava/lang/String;)Landroid/content/Intent;,addFlags,getData,getClipData,ACTION_OPEN_DOCUMENT,ACTION_OPEN_DOCUMENT_TREE,ACTION_CREATE_DOCUMENT,CATEGORY_OPENABLE,EXTRA_ALLOW_MULTIPLE,EXTRA_MIME_TYPES,EXTRA_TITLE,FLAG_GRANT_READ_URI_PERMISSION,FLAG_GRANT_WRITE_URI_PERMISSION' \
  --members ClipData=getItemCount,getItemAt \
  --members 'ClipData$Item=getUri' \
  --members Cursor=moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=getLastPathSegment \
  --members DocumentsContract=getTreeDocumentId,buildChildDocumentsUriUsingTree,buildDocumentUriUsingTree \
  --members 'Build$VERSION=SDK_INT' \
  --pool 'LapisDocument=write'

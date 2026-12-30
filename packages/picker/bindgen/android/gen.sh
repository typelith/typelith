#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/picker (module picker_android): SAF (ACTION_OPEN_DOCUMENT,
# ACTION_OPEN_DOCUMENT_TREE, ACTION_CREATE_DOCUMENT) and Android 13+ Photo Picker (ACTION_PICK_IMAGES) launched via
# LapisHost.launchIntentForResult, ContentResolver streaming & DocumentsContract directory traversal. 0 permissions.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module picker_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$ActivityResultCallback lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback android/content/Context android/content/ContentResolver android/content/Intent android/content/ClipData android/content/ClipData$Item android/database/Cursor android/net/Uri android/provider/DocumentsContract android/os/Build android/os/Build$VERSION' -- \
  --roots LapisContext,LapisHost,LapisDocument,Context,ContentResolver,Intent,ClipData,ClipData_Item,Cursor,Uri,DocumentsContract,Build_VERSION \
  --members LapisHost=launchIntentForResult \
  --members LapisDocument=at,open,read,stat,readAt,release,write,commit,discard \
  --members Context=getContentResolver \
  --members ContentResolver='getType,query' \
  --members Intent='<init>,addCategory,setType,putExtra,addFlags,getData,getClipData' \
  --members ClipData='getItemCount,getItemAt' \
  --members 'ClipData$Item'=getUri \
  --members Cursor='moveToFirst,moveToNext,getColumnIndex,getString,getLong,isNull,close' \
  --members Uri='parse,getLastPathSegment,toString' \
  --members DocumentsContract='getTreeDocumentId,buildChildDocumentsUriUsingTree,buildDocumentUriUsingTree' \
  --members Build=MODEL --members 'Build$VERSION'=SDK_INT \
  --members '@Intent=addCategory,addFlags,getClipData,getData,initString,putExtraStringBoolean,putExtraStringInt,putExtraStringString,putExtraStringStringArray,setType'

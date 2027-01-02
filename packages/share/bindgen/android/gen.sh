#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/share over `jni` of `lith:ffi`: ACTION_SEND / ACTION_SEND_MULTIPLE /
# ACTION_SENDTO Intents, Intent.createChooser, ClipData URI grants, and LapisFileProvider staging.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisFileProvider android/content/Context android/content/Intent android/content/ClipData android/content/ClipData$Item android/net/Uri java/io/File java/io/FileOutputStream java/util/ArrayList' -- \
  --roots 'LapisFileProvider,Context,Intent,ClipData,ClipData$Item,Uri,File,FileOutputStream,ArrayList' \
  --members LapisFileProvider=expireShared,prepareStage,uriForStage,revoke \
  --members 'Context=startActivity(Landroid/content/Intent;)V,getContentResolver' \
  --members 'Intent=<init>(Ljava/lang/String;)V,setType,putExtra(Ljava/lang/String;Landroid/os/Parcelable;)Landroid/content/Intent;,putExtra(Ljava/lang/String;Ljava/lang/String;)Landroid/content/Intent;,putParcelableArrayListExtra,setClipData,createChooser(Landroid/content/Intent;Ljava/lang/CharSequence;)Landroid/content/Intent;,addFlags,setData,ACTION_SEND,ACTION_SEND_MULTIPLE,ACTION_SENDTO,EXTRA_TEXT,EXTRA_SUBJECT,EXTRA_TITLE,EXTRA_STREAM,FLAG_GRANT_READ_URI_PERMISSION,FLAG_ACTIVITY_NEW_TASK' \
  --members ClipData=newUri,addItem \
  --members 'ClipData$Item=<init>(Landroid/net/Uri;)V' \
  --members Uri=parse \
  --members File=getName \
  --members 'FileOutputStream=<init>(Ljava/io/File;)V,write([B)V,close' \
  --members 'ArrayList=<init>()V,add(Ljava/lang/Object;)Z' \
  --pool 'FileOutputStream=write([B)V'

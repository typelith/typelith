#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/share (module share_android): ACTION_SEND / ACTION_SEND_MULTIPLE /
# ACTION_SENDTO Intents, Intent.createChooser, ClipData URI grants, and LapisFileProvider staging.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module share_android ${1:+--dest "$1"} \
  --require 'components=provider:lith.lapis.LapisFileProvider:authorities=@PACKAGE@.lith.fileprovider;grantUriPermissions=true' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisFileProvider android/content/Context android/content/ContentResolver android/content/Intent android/content/ClipData android/content/ClipData$Item android/net/Uri android/os/Parcelable java/io/File java/io/FileOutputStream java/io/OutputStream' -- \
  --roots LapisContext,LapisFileProvider,Context,ContentResolver,Intent,ClipData,ClipData_Item,Uri,Parcelable,File,FileOutputStream,OutputStream \
  --members LapisFileProvider=expireShared,prepareStage,uriForStage,stageBytes,revoke \
  --members Context=startActivity,getContentResolver \
  --members ContentResolver=getType \
  --members Intent='<init>,setType,putExtra,putParcelableArrayListExtra,setClipData,createChooser,addFlags,setData' \
  --members ClipData='newUri,addItem' \
  --members 'ClipData$Item'='<init>' \
  --members Uri=parse \
  --members Parcelable=CONTENTS_FILE_DESCRIPTOR \
  --members File=getName \
  --members FileOutputStream='<init>' \
  --members OutputStream='write,close' \
  --members '@ClipData=addItem,newUri' \
  --members '@ClipData_Item=init,initUri' \
  --members '@ContentResolver=-' \
  --members '@FileOutputStream=init,initString' \
  --members '@Intent=addFlags,createChooser,init,initString,putExtraStringParcelable,putExtraStringString,putParcelableArrayListExtra,setClipData,setData,setType' \
  --members '@LapisFileProvider=expireShared,prepareStage,revoke,uriForStage' \
  --members '@OutputStream=close_,write,writeByteArray' \
  --members '@Parcelable=-'

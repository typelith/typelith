#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/clipboard (module clipboard_android): ClipboardManager of Context.getSystemService
# (--cast), ClipData / ClipData.Item / ClipDescription, Uri.parse / ClipData.newUri, PersistableBundle for API 33 EXTRA_IS_SENSITIVE,
# LapisFileProvider + ContentResolver + BitmapFactory/Bitmap for imagePng, Build.VERSION.SDK_INT.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module clipboard_android ${1:+--dest "$1"} \
  --require 'components=provider:lith.lapis.LapisFileProvider:authorities=@PACKAGE@.lith.fileprovider;grantUriPermissions=true' \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisFileProvider android/content/Context android/content/ContentResolver android/content/ClipboardManager android/content/ClipData android/content/ClipData$Item android/content/ClipDescription android/net/Uri android/os/PersistableBundle android/os/BaseBundle android/os/Build android/os/Build$VERSION java/io/InputStream java/io/OutputStream java/io/ByteArrayOutputStream android/graphics/Bitmap android/graphics/Bitmap$CompressFormat android/graphics/BitmapFactory' -- \
  --roots LapisContext,LapisFileProvider,Context,ContentResolver,ClipboardManager,ClipData,ClipDescription,Uri,PersistableBundle,Build_VERSION,InputStream,ByteArrayOutputStream,Bitmap,Bitmap_CompressFormat,BitmapFactory \
  --members LapisFileProvider=stageBytes,readChunk \
  --members Context=getSystemService,getContentResolver \
  --members ContentResolver=getType,openInputStream \
  --members ClipboardManager=getPrimaryClip,setPrimaryClip,clearPrimaryClip,hasPrimaryClip,getPrimaryClipDescription \
  --members ClipData=newPlainText,newHtmlText,newRawUri,newUri,getItemAt,getItemCount,getDescription \
  --members 'ClipData$Item'=getText,getHtmlText,coerceToText,getUri \
  --members ClipDescription=hasMimeType,setExtras,getLabel \
  --members Uri=parse \
  --members PersistableBundle='<init>' --members BaseBundle=putBoolean --members Build=MODEL --members 'Build$VERSION'=SDK_INT \
  --members InputStream=close --members OutputStream=close --members ByteArrayOutputStream='<init>,toByteArray' \
  --members Bitmap=compress,recycle --members BitmapFactory=decodeByteArray \
  --cast Context.getSystemService=android.content.ClipboardManager \
  --members '@ByteArrayOutputStream=init,toByteArray' \
  --members '@ClipDescription=hasMimeType,setExtras' \
  --members '@PersistableBundle=init'

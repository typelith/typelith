#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/clipboard over `jni` of `lith:ffi`:
# Context (ContentResolver, cacheDir, packageName), File, ClipboardManager, ClipData / ClipData.Item / ClipDescription,
# Uri, PersistableBundle (API 33 EXTRA_IS_SENSITIVE), Build.VERSION.SDK_INT, ContentResolver, InputStream,
# ByteArrayOutputStream, Bitmap / Bitmap.CompressFormat / BitmapFactory for imagePng.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context java/io/File android/content/ContentResolver android/content/ClipboardManager android/content/ClipData android/content/ClipData$Item android/content/ClipDescription android/net/Uri android/os/PersistableBundle android/os/BaseBundle android/os/Build$VERSION java/io/InputStream java/io/OutputStream java/io/ByteArrayOutputStream android/graphics/Bitmap android/graphics/Bitmap$CompressFormat android/graphics/BitmapFactory' -- \
  --roots 'Context,File,ContentResolver,ClipboardManager,ClipData,ClipData$Item,ClipDescription,Uri,PersistableBundle,Build$VERSION,InputStream,ByteArrayOutputStream,Bitmap,Bitmap$CompressFormat,BitmapFactory' \
  --members Context=getContentResolver,getCacheDir,getPackageName \
  --members File=getPath \
  --members ContentResolver=openInputStream \
  --members ClipboardManager=getPrimaryClip,setPrimaryClip,clearPrimaryClip,getPrimaryClipDescription \
  --members ClipData=newPlainText,newHtmlText,newRawUri,newUri,getItemAt,getItemCount,getDescription \
  --members 'ClipData$Item'=getText,getHtmlText,coerceToText,getUri \
  --members ClipDescription=hasMimeType,setExtras \
  --members Uri=parse \
  --members 'PersistableBundle=<init>()V' --members BaseBundle=putBoolean --members 'Build$VERSION'=SDK_INT \
  --members 'InputStream=read([B)I,close' --members OutputStream=- --members 'ByteArrayOutputStream=<init>()V,toByteArray' \
  --members Bitmap=compress,recycle --members 'Bitmap$CompressFormat'=PNG --members 'BitmapFactory=decodeByteArray([BII)Landroid/graphics/Bitmap;' \
  --pool ClipboardManager \
  --pool ContentResolver=openInputStream \
  --pool ClipData=newUri \
  --pool 'ClipData$Item=coerceToText' \
  --pool InputStream \
  --pool Bitmap=compress \
  --pool BitmapFactory

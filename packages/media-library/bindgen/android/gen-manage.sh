#!/usr/bin/env bash
# Regenerates src/gen/android-manage.{gen,jni.gen}.ts of @lapisui/media-library/manage (module media_library_manage_android):
# Isolated module for READ_MEDIA_IMAGES/VIDEO/VISUAL_USER_SELECTED and MediaStore query/open/delete.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-manage.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module media_library_manage_android --name android-manage ${1:+--dest "$1"} \
  --require permissions=android.permission.ACCESS_MEDIA_LOCATION,android.permission.READ_MEDIA_IMAGES,android.permission.READ_MEDIA_VIDEO,android.permission.READ_MEDIA_VISUAL_USER_SELECTED,android.permission.READ_EXTERNAL_STORAGE \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$PermissionResultCallback lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback lith/lapis/LapisMedia android/content/Context android/content/ContentResolver android/content/ContentUris android/net/Uri android/os/Build android/os/Build$VERSION' -- \
  --roots LapisContext,LapisHost,LapisDocument,LapisMedia,Context,ContentUris,Uri,Build_VERSION \
  --members LapisHost=requestRuntimePermissions,permissionAsked \
  --members LapisDocument=at,open,read,stat,readAt,release \
  --members LapisMedia=original,query,deleteRow \
  --members Context=checkSelfPermission \
  --members ContentUris=withAppendedId \
  --members Uri=parse,toString \
  --members Build=MODEL --members 'Build$VERSION'=SDK_INT

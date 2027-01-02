#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/app over `jni` of `lith:ffi`: the app's package name and directories, VIEW /
# settings Intents, LapisIntents (launches), ContentResolver/Cursor/LapisDocument for opened files,
# java.util.Locale / TimeZone / DateFormat.is24HourFormat, and BroadcastReceiver (via `extend`).
# AlertDialog lives in android-dialog.gen.ts (gen-dialog.sh) so the main entry does not pull dialog bindings in.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisIntents lith/lapis/LapisIntents$LaunchListener lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback android/content/Context android/content/ContentResolver android/content/Intent android/content/IntentFilter android/database/Cursor android/net/Uri java/io/File java/util/Locale java/util/TimeZone android/text/format/DateFormat' -- \
  --roots 'LapisIntents,LapisIntents$LaunchListener,LapisDocument,LapisDocument$Callback,Context,ContentResolver,Intent,IntentFilter,Cursor,Uri,File,Locale,TimeZone,DateFormat' \
  --members LapisIntents=takeNext,addLaunchListener,removeListener,intentArgs,intentText,intentUris \
  --members 'LapisIntents$LaunchListener=onLaunch' \
  --members LapisDocument=at,open,read,stat,readAt,release \
  --members 'LapisDocument$Callback=onResult' \
  --members 'Context=getPackageName,getFilesDir,getCacheDir,getContentResolver,startActivity(Landroid/content/Intent;)V,registerReceiver(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;,unregisterReceiver' \
  --members 'ContentResolver=getType,query(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;' \
  --members 'Intent=<init>(Ljava/lang/String;Landroid/net/Uri;)V,addFlags,getAction,getDataString,getType,ACTION_VIEW,ACTION_SEND,ACTION_SEND_MULTIPLE,FLAG_ACTIVITY_NEW_TASK' \
  --members 'IntentFilter=<init>(Ljava/lang/String;)V,addAction' \
  --members Cursor=moveToFirst,getColumnIndex,getString,getLong,isNull,close \
  --members Uri=parse,getLastPathSegment \
  --members 'File=<init>(Ljava/lang/String;Ljava/lang/String;)V,mkdirs,getAbsolutePath' \
  --members Locale=getDefault,toLanguageTag,getCountry \
  --members TimeZone=getDefault,getID \
  --members DateFormat=is24HourFormat \
  --pool 'Context=registerReceiver(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;,unregisterReceiver'

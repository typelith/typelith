#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/app (module app_android): the app's package name and directories, VIEW /
# settings Intents, LapisIntents (deepLinks + openItems), ContentResolver/Cursor/LapisDocument for openItems,
# java.util.Locale / TimeZone and DateFormat.is24HourFormat, and a woven BroadcastReceiver for locale broadcasts.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module app_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$DialogCallback lith/lapis/LapisIntents lith/lapis/LapisIntents$Listener lith/lapis/LapisIntents$ActivationListener lith/lapis/LapisDocument lith/lapis/LapisDocument$Callback android/content/Context android/content/ContentResolver android/content/Intent android/content/IntentFilter android/content/BroadcastReceiver android/database/Cursor android/net/Uri java/io/File java/util/Locale java/util/TimeZone android/text/format/DateFormat' -- \
  --roots LapisContext,LapisHost,LapisIntents,LapisDocument,Context,ContentResolver,Intent,IntentFilter,BroadcastReceiver,Cursor,Uri,File,Locale,TimeZone,DateFormat \
  --members LapisHost=showDialog \
  --members LapisDocument=at,open,read,stat,readAt,release \
  --members Context=getPackageName,getFilesDir,getCacheDir,getContentResolver,startActivity,registerReceiver,unregisterReceiver \
  --members ContentResolver=getType,query \
  --members Intent='<init>,addFlags,getAction,getDataString,getType' \
  --members IntentFilter='<init>,addAction' --members BroadcastReceiver='<init>' \
  --members Cursor='moveToFirst,getColumnIndex,getString,getLong,isNull,close' \
  --members Uri='parse,getScheme,getLastPathSegment,toString' \
  --members File='<init>,mkdirs,getAbsolutePath' \
  --members Locale=getDefault,toLanguageTag,getCountry --members TimeZone=getDefault,getID --members DateFormat=is24HourFormat \
  --weave BroadcastReceiver \
  --members '@Context=getCacheDir,getContentResolver,getFilesDir,getPackageName,registerReceiver,startActivity,unregisterReceiver' \
  --members '@File=getAbsolutePath,initStringString,mkdirs' \
  --members '@Intent=addFlags,getAction,getDataString,getType,initString,initStringUri' \
  --members '@IntentFilter=addAction,initString,initStringString' \
  --members '@Uri=getLastPathSegment,parse'

#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/browser (module browser_android): startActivity of an ACTION_VIEW Intent
# (Custom Tabs extras by Bundle.putBinder), PackageManager.queryIntentServices to see whether a CustomTabsService provider exists.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module browser_android ${1:+--dest "$1"} \
  --require permissions=android.permission.INTERNET \
  --require queries=action:android.support.customtabs.action.CustomTabsService \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisHost lith/lapis/LapisHost$ResumeListener lith/lapis/LapisIntents lith/lapis/LapisIntents$Listener android/content/Context android/content/Intent android/content/pm/PackageManager android/content/pm/ResolveInfo android/net/Uri android/os/Bundle android/os/IBinder' -- \
  --roots LapisContext,LapisHost,LapisIntents,Context,Intent,PackageManager,ResolveInfo,Uri,Bundle,IBinder \
  --members LapisHost=addResumeListener,removeResumeListener \
  --members LapisIntents=addRedirectListener,removeListener,ack \
  --members Context=startActivity,getPackageManager --members Intent='<init>,addFlags,putExtra,putExtras,getAction,getDataString,ACTION_VIEW,FLAG_ACTIVITY_NEW_TASK' \
  --members PackageManager=queryIntentServices --members ResolveInfo=isDefault --members Uri=parse --members Bundle='<init>,putBinder' \
  --members IBinder=pingBinder,isBinderAlive \
  --members '@Bundle=init,putBinder' \
  --members '@Context=getPackageManager,startActivity' \
  --members '@IBinder=-' \
  --members '@Intent=ACTION_VIEW,FLAG_ACTIVITY_NEW_TASK,addFlags,getAction,getDataString,init,initStringUri,putExtraStringInt,putExtrasBundle' \
  --members '@ResolveInfo=-'

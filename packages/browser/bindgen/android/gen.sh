#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/browser over `jni` of `lith:ffi`: startActivity of an ACTION_VIEW Intent
# (Custom Tabs extras by Bundle.putBinder), PackageManager.queryIntentServices to see whether a CustomTabsService provider exists.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisHost lith/lapis/LapisHost$ResumeListener lith/lapis/LapisIntents lith/lapis/LapisIntents$Listener android/content/Context android/content/Intent android/content/pm/PackageManager android/net/Uri android/os/Bundle java/util/List' -- \
  --roots 'LapisHost,LapisHost$ResumeListener,LapisIntents,LapisIntents$Listener,Context,Intent,PackageManager,Uri,Bundle,List' \
  --members LapisHost=addResumeListener,removeResumeListener \
  --members 'LapisHost$ResumeListener=onResumed' \
  --members LapisIntents=addRedirectListener,removeListener \
  --members 'LapisIntents$Listener=onIntent' \
  --members Context=startActivity,getPackageManager \
  --members 'Intent=<init>(Ljava/lang/String;)V,<init>(Ljava/lang/String;Landroid/net/Uri;)V,addFlags,putExtra(Ljava/lang/String;I)Landroid/content/Intent;,putExtras(Landroid/os/Bundle;)Landroid/content/Intent;,getDataString,ACTION_VIEW,FLAG_ACTIVITY_NEW_TASK' \
  --members PackageManager=queryIntentServices \
  --members Uri=parse \
  --members 'Bundle=<init>()V,putBinder' \
  --members List=size

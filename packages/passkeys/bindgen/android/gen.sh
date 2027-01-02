#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/passkeys over `jni` of `lith:ffi`:
# Activity / Context / PackageManager / Intent / Bundle / Build.VERSION (API 34+ CredentialManager classes are looked up lazily; no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/app/Activity android/content/Context android/content/Intent android/content/pm/PackageManager android/os/BaseBundle android/os/Build$VERSION android/os/Bundle java/util/List java/util/concurrent/Executor' -- \
  --roots 'Activity,Context,Intent,PackageManager,BaseBundle,Build$VERSION,Bundle,List,Executor' \
  --members Activity=isFinishing,isDestroyed \
  --members Context=getPackageManager,getMainExecutor \
  --members 'Intent=<init>(Ljava/lang/String;)V' \
  --members 'PackageManager=queryIntentServices(Landroid/content/Intent;I)Ljava/util/List;' \
  --members 'BaseBundle=putString(Ljava/lang/String;Ljava/lang/String;)V,getString(Ljava/lang/String;)Ljava/lang/String;' \
  --members 'Build$VERSION'=SDK_INT \
  --members 'Bundle=<init>()V' \
  --members List=isEmpty \
  --members Executor=-

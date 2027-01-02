#!/usr/bin/env bash
# Regenerates src/gen/android-dialog.gen.ts of @lapisui/app/dialog over `jni` of `lith:ffi`: framework AlertDialog.
# Kept apart from android.gen.ts so importing @lapisui/app does not pull dialog bindings into the program.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-dialog.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-dialog ${1:+--dest "$1"} \
  --classes 'android/R$string android/app/Activity android/app/AlertDialog$Builder android/content/DialogInterface$OnClickListener android/content/DialogInterface$OnDismissListener' -- \
  --roots 'R$string,Activity,AlertDialog$Builder,DialogInterface$OnClickListener,DialogInterface$OnDismissListener' \
  --members 'R$string=ok,cancel' \
  --members Activity=isFinishing,isDestroyed \
  --members 'AlertDialog$Builder=<init>(Landroid/content/Context;)V,setMessage(Ljava/lang/CharSequence;)Landroid/app/AlertDialog$Builder;,setPositiveButton(ILandroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;,setNegativeButton(ILandroid/content/DialogInterface$OnClickListener;)Landroid/app/AlertDialog$Builder;,setOnDismissListener,show' \
  --members 'DialogInterface$OnClickListener=onClick' \
  --members 'DialogInterface$OnDismissListener=onDismiss' \
  --main 'AlertDialog$Builder'

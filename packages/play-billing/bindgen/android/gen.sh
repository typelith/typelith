#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/play-billing (module play_billing_android):
# LapisBilling runtime Play Store & BillingClient 9.x AAR probe.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module play_billing_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisBilling android/content/Context' -- \
  --roots LapisContext,LapisBilling,Context \
  --members LapisBilling=isPlayStoreInstalled,hasBillingClientLibrary \
  --members Context=getPackageName \
  --members '@Context=-'

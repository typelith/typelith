#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/passkeys (module passkeys_android):
# Android 14+ CredentialManager passkey registration & authentication via LapisCredentials.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module passkeys_android ${1:+--dest "$1"} \
  --require queries=action:android.service.credentials.CredentialProviderService \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisCredentials lith/lapis/LapisCredentials$Callback android/content/Context' -- \
  --roots LapisContext,LapisCredentials,Context \
  --members Context=getPackageName \
  --members '@Context=-'

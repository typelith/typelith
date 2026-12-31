#!/usr/bin/env bash
# Regenerates src/gen/android-biometric.{gen,jni.gen}.ts of @lapisui/keychain/biometric (module keychain_biometric_android): the BiometricPrompt that
# unlocks a cipher. Keys, ciphers and files are those of module keychain_android; this one is apart so that @lapisui/keychain main stays
# 0-permission (no USE_BIOMETRIC). Its Cipher has no members: it is how one of that module is handed to the prompt.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-biometric.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module keychain_biometric_android --name android-biometric ${1:+--dest "$1"} \
  --require permissions=android.permission.USE_BIOMETRIC \
  --classes 'lith/lapis/LapisContext android/content/Context android/content/ContextWrapper android/view/ContextThemeWrapper android/app/Activity android/hardware/biometrics/BiometricPrompt android/hardware/biometrics/BiometricPrompt$Builder android/hardware/biometrics/BiometricPrompt$AuthenticationCallback android/hardware/biometrics/BiometricPrompt$AuthenticationResult android/hardware/biometrics/BiometricPrompt$CryptoObject android/content/DialogInterface android/content/DialogInterface$OnClickListener android/os/CancellationSignal java/util/concurrent/Executor javax/crypto/Cipher' -- \
  --roots LapisContext,Context,Activity,BiometricPrompt,BiometricPrompt_Builder,BiometricPrompt_AuthenticationCallback,BiometricPrompt_AuthenticationResult,BiometricPrompt_CryptoObject,DialogInterface,CancellationSignal,Executor,Cipher \
  --members Context=getMainExecutor \
  --members ContextWrapper=getBaseContext \
  --members ContextThemeWrapper=setTheme \
  --members Activity=isFinishing \
  --members BiometricPrompt=authenticate \
  --members 'BiometricPrompt$Builder'='<init>,setTitle,setNegativeButton,build' \
  --members 'BiometricPrompt$AuthenticationCallback'='onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members 'BiometricPrompt$AuthenticationResult'=getCryptoObject \
  --members 'BiometricPrompt$CryptoObject'='<init>' \
  --members DialogInterface=BUTTON_NEGATIVE \
  --members CancellationSignal='<init>,cancel' \
  --members Executor=- \
  --members Cipher=getIV \
  --weave 'android/hardware/biometrics/BiometricPrompt$AuthenticationCallback#onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members '@Activity=-' \
  --members '@BiometricPrompt=authenticateCryptoObjectCancellationSignalExecutorAuthenticationCallback' \
  --members '@BiometricPrompt_AuthenticationCallback=-' \
  --members '@BiometricPrompt_AuthenticationResult=-' \
  --members '@Cipher=-' \
  --members '@ContextThemeWrapper=-' \
  --members '@ContextWrapper=-' \
  --members '@DialogInterface=-'

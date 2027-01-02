#!/usr/bin/env bash
# Regenerates src/gen/android-biometric.gen.ts of @lapisui/keychain/biometric over `jni` of `lith:ffi`: the BiometricPrompt that
# unlocks a cipher. Keys, ciphers and files are those of android.gen.ts; this one is apart so that @lapisui/keychain main stays
# 0-permission (no USE_BIOMETRIC).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-biometric.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-biometric ${1:+--dest "$1"} \
  --classes 'android/content/Context android/hardware/biometrics/BiometricPrompt android/hardware/biometrics/BiometricPrompt$Builder android/hardware/biometrics/BiometricPrompt$AuthenticationCallback android/hardware/biometrics/BiometricPrompt$CryptoObject android/content/DialogInterface android/content/DialogInterface$OnClickListener android/os/CancellationSignal java/util/concurrent/Executor javax/crypto/Cipher' -- \
  --roots 'Context,BiometricPrompt,BiometricPrompt$Builder,BiometricPrompt$AuthenticationCallback,BiometricPrompt$CryptoObject,DialogInterface,DialogInterface$OnClickListener,CancellationSignal,Executor,Cipher' \
  --members Context=getMainExecutor \
  --members 'BiometricPrompt=authenticate(Landroid/hardware/biometrics/BiometricPrompt$CryptoObject;Landroid/os/CancellationSignal;Ljava/util/concurrent/Executor;Landroid/hardware/biometrics/BiometricPrompt$AuthenticationCallback;)V' \
  --members 'BiometricPrompt$Builder=<init>(Landroid/content/Context;)V,setTitle,setNegativeButton,build' \
  --members 'BiometricPrompt$AuthenticationCallback=-' \
  --members 'BiometricPrompt$CryptoObject=<init>(Ljavax/crypto/Cipher;)V' \
  --members DialogInterface=- \
  --members 'DialogInterface$OnClickListener=onClick' \
  --members 'CancellationSignal=<init>()V,cancel' \
  --members Executor=- \
  --members Cipher=-

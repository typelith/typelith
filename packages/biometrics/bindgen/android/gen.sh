#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/biometrics over `jni` of `lith:ffi`: framework BiometricManager
# and BiometricPrompt (0 AndroidX, no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/hardware/biometrics/BiometricManager android/hardware/biometrics/BiometricPrompt android/hardware/biometrics/BiometricPrompt$Builder android/hardware/biometrics/BiometricPrompt$AuthenticationCallback android/content/DialogInterface android/content/DialogInterface$OnClickListener android/os/CancellationSignal java/util/concurrent/Executor' -- \
  --roots 'Context,BiometricManager,BiometricPrompt,BiometricPrompt$Builder,BiometricPrompt$AuthenticationCallback,DialogInterface,DialogInterface$OnClickListener,CancellationSignal,Executor' \
  --members Context=getMainExecutor \
  --members 'BiometricManager=canAuthenticate()I' \
  --members 'BiometricPrompt=authenticate(Landroid/os/CancellationSignal;Ljava/util/concurrent/Executor;Landroid/hardware/biometrics/BiometricPrompt$AuthenticationCallback;)V' \
  --members 'BiometricPrompt$Builder=<init>(Landroid/content/Context;)V,setTitle,setNegativeButton,setDeviceCredentialAllowed,build' \
  --members 'BiometricPrompt$AuthenticationCallback=-' \
  --members DialogInterface=- \
  --members 'DialogInterface$OnClickListener=onClick' \
  --members 'CancellationSignal=<init>()V,cancel' \
  --members Executor=-

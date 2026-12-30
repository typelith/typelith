#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/biometrics (module biometrics_android): framework BiometricManager
# (Context.getSystemService --cast) and BiometricPrompt (0 AndroidX, woven AuthenticationCallback).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module biometrics_android ${1:+--dest "$1"} \
  --require permissions=android.permission.USE_BIOMETRIC \
  --classes 'lith/lapis/LapisContext android/content/Context android/content/ContextWrapper android/view/ContextThemeWrapper android/app/Activity android/hardware/biometrics/BiometricManager android/hardware/biometrics/BiometricPrompt android/hardware/biometrics/BiometricPrompt$Builder android/hardware/biometrics/BiometricPrompt$AuthenticationCallback android/hardware/biometrics/BiometricPrompt$AuthenticationResult android/content/DialogInterface android/content/DialogInterface$OnClickListener android/os/CancellationSignal java/util/concurrent/Executor' -- \
  --roots LapisContext,Context,Activity,BiometricManager,BiometricPrompt,BiometricPrompt_Builder,BiometricPrompt_AuthenticationCallback,BiometricPrompt_AuthenticationResult,DialogInterface,CancellationSignal,Executor \
  --members Context='getSystemService,getMainExecutor' \
  --members ContextWrapper=getBaseContext \
  --members ContextThemeWrapper=setTheme \
  --members Activity=isFinishing \
  --members BiometricManager='canAuthenticate,BIOMETRIC_SUCCESS,BIOMETRIC_ERROR_NO_HARDWARE,BIOMETRIC_ERROR_HW_UNAVAILABLE,BIOMETRIC_ERROR_NONE_ENROLLED' \
  --members BiometricPrompt='authenticate,BIOMETRIC_ERROR_HW_UNAVAILABLE,BIOMETRIC_ERROR_UNABLE_TO_PROCESS,BIOMETRIC_ERROR_TIMEOUT,BIOMETRIC_ERROR_NO_SPACE,BIOMETRIC_ERROR_CANCELED,BIOMETRIC_ERROR_LOCKOUT,BIOMETRIC_ERROR_LOCKOUT_PERMANENT,BIOMETRIC_ERROR_USER_CANCELED,BIOMETRIC_ERROR_NO_BIOMETRICS,BIOMETRIC_ERROR_HW_NOT_PRESENT,BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL' \
  --members 'BiometricPrompt$Builder'='<init>,setTitle,setNegativeButton,setDeviceCredentialAllowed,build' \
  --members 'BiometricPrompt$AuthenticationCallback'='<init>,onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members DialogInterface=BUTTON_NEGATIVE \
  --members CancellationSignal='<init>,cancel' \
  --members Executor=execute \
  --cast Context.getSystemService=android.hardware.biometrics.BiometricManager \
  --weave 'android/hardware/biometrics/BiometricPrompt$AuthenticationCallback#onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members '@Activity=-' \
  --members '@BiometricPrompt=BIOMETRIC_ERROR_HW_UNAVAILABLE,authenticate' \
  --members '@BiometricPrompt_AuthenticationCallback=-' \
  --members '@ContextThemeWrapper=-' \
  --members '@ContextWrapper=-' \
  --members '@DialogInterface=-'

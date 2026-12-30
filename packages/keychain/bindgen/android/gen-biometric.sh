#!/usr/bin/env bash
# Regenerates src/gen/android-biometric.{gen,jni.gen}.ts of @lapisui/keychain/biometric (module keychain_biometric_android):
# AndroidKeyStore AES-256-GCM key with setUserAuthenticationRequired(true) bound to BiometricPrompt.CryptoObject(cipher).
# Isolated in its own module so @lapisui/keychain main stays 0-permission (no USE_BIOMETRIC).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-biometric.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module keychain_biometric_android --name android-biometric ${1:+--dest "$1"} \
  --require permissions=android.permission.USE_BIOMETRIC \
  --classes 'lith/lapis/LapisContext android/content/Context android/content/ContextWrapper android/view/ContextThemeWrapper android/app/Activity android/hardware/biometrics/BiometricManager android/hardware/biometrics/BiometricPrompt android/hardware/biometrics/BiometricPrompt$Builder android/hardware/biometrics/BiometricPrompt$AuthenticationCallback android/hardware/biometrics/BiometricPrompt$AuthenticationResult android/hardware/biometrics/BiometricPrompt$CryptoObject android/content/DialogInterface android/content/DialogInterface$OnClickListener android/os/CancellationSignal java/util/concurrent/Executor android/security/keystore/KeyGenParameterSpec android/security/keystore/KeyGenParameterSpec$Builder java/security/KeyStore java/security/Key java/security/spec/AlgorithmParameterSpec javax/crypto/KeyGenerator javax/crypto/SecretKey javax/crypto/Cipher javax/crypto/spec/GCMParameterSpec java/io/File java/nio/file/Path java/nio/file/Files java/nio/file/OpenOption java/io/InputStream java/io/FileOutputStream java/io/FileDescriptor' -- \
  --roots LapisContext,Context,Activity,BiometricManager,BiometricPrompt,BiometricPrompt_Builder,BiometricPrompt_AuthenticationCallback,BiometricPrompt_AuthenticationResult,BiometricPrompt_CryptoObject,DialogInterface,CancellationSignal,Executor,KeyGenParameterSpec,KeyGenParameterSpec_Builder,KeyStore,Key,AlgorithmParameterSpec,KeyGenerator,SecretKey,Cipher,GCMParameterSpec,File,FileOutputStream,FileDescriptor,Path,Files,OpenOption \
  --members Context='getPackageName,getNoBackupFilesDir,getSystemService,getMainExecutor' \
  --members ContextWrapper=getBaseContext \
  --members ContextThemeWrapper=setTheme \
  --members Activity=isFinishing \
  --members BiometricManager='canAuthenticate,BIOMETRIC_SUCCESS,BIOMETRIC_ERROR_NO_HARDWARE,BIOMETRIC_ERROR_HW_UNAVAILABLE,BIOMETRIC_ERROR_NONE_ENROLLED' \
  --members BiometricPrompt='authenticate,BIOMETRIC_ERROR_CANCELED,BIOMETRIC_ERROR_USER_CANCELED,BIOMETRIC_ERROR_LOCKOUT,BIOMETRIC_ERROR_LOCKOUT_PERMANENT,BIOMETRIC_ERROR_NO_BIOMETRICS,BIOMETRIC_ERROR_HW_NOT_PRESENT,BIOMETRIC_ERROR_HW_UNAVAILABLE' \
  --members 'BiometricPrompt$Builder'='<init>,setTitle,setNegativeButton,build' \
  --members 'BiometricPrompt$AuthenticationCallback'='<init>,onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members 'BiometricPrompt$AuthenticationResult'=getCryptoObject \
  --members 'BiometricPrompt$CryptoObject'='<init>,getCipher' \
  --members DialogInterface=BUTTON_NEGATIVE \
  --members CancellationSignal='<init>,cancel' \
  --members Executor=execute \
  --members 'KeyGenParameterSpec$Builder'='<init>,setBlockModes,setEncryptionPaddings,setKeySize,setRandomizedEncryptionRequired,setUnlockedDeviceRequired,setUserAuthenticationRequired,setInvalidatedByBiometricEnrollment,build' \
  --members KeyGenParameterSpec=getKeystoreAlias \
  --members KeyStore='getInstance,load,containsAlias,getKey,deleteEntry' \
  --members Key='getAlgorithm,getFormat' \
  --members KeyGenerator='getInstance,init,generateKey' \
  --members Cipher='getInstance,init,updateAAD,doFinal,getIV' \
  --members GCMParameterSpec='<init>' \
  --members File='<init>,mkdirs,exists,delete,renameTo,toPath,getAbsolutePath' \
  --members FileOutputStream='<init>,write,getFD,close' --members FileDescriptor=sync --members Files='readAllBytes,write' --members InputStream=close --members Path=toString \
  --cast Context.getSystemService=android.hardware.biometrics.BiometricManager \
  --weave 'android/hardware/biometrics/BiometricPrompt$AuthenticationCallback#onAuthenticationError,onAuthenticationSucceeded,onAuthenticationFailed' \
  --members '@Activity=-' \
  --members '@BiometricManager=-' \
  --members '@BiometricPrompt=authenticateCryptoObjectCancellationSignalExecutorAuthenticationCallback' \
  --members '@BiometricPrompt_AuthenticationCallback=-' \
  --members '@Cipher=doFinalByteArray,getIV,getInstance,getInstanceStringString,init,initIntKeyAlgorithmParameterSpec,updateAAD' \
  --members '@Context=getMainExecutor,getNoBackupFilesDir,getPackageName' \
  --members '@ContextThemeWrapper=-' \
  --members '@ContextWrapper=-' \
  --members '@DialogInterface=-' \
  --members '@File=delete_,exists,getAbsolutePath,init,initFileString,mkdirs,renameTo,toPath' \
  --members '@FileOutputStream=init,writeByteArray,getFD,close_' \
  --members '@FileDescriptor=sync' \
  --members '@GCMParameterSpec=init' \
  --members '@Key=-' \
  --members '@KeyGenParameterSpec=-' \
  --members '@SecretKey=-'

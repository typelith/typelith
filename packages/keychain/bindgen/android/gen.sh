#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/keychain (module keychain_android): AndroidKeyStore (an AES-256-GCM key per
# service: KeyGenerator + KeyGenParameterSpec, Cipher + GCMParameterSpec), the ciphertext files under Context.getNoBackupFilesDir()
# (java.io.File / java.nio.file.Files). See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module keychain_android ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisContext android/content/Context java/io/File java/io/InputStream java/nio/file/Files java/nio/file/Path java/nio/file/OpenOption java/io/FileOutputStream java/io/FileDescriptor java/security/KeyStore java/security/Key java/security/spec/AlgorithmParameterSpec javax/crypto/KeyGenerator javax/crypto/SecretKey android/security/keystore/KeyGenParameterSpec android/security/keystore/KeyGenParameterSpec$Builder javax/crypto/Cipher javax/crypto/spec/GCMParameterSpec' -- \
  --roots LapisContext,Context,File,FileOutputStream,FileDescriptor,Files,KeyStore,KeyGenerator,KeyGenParameterSpec_Builder,Cipher,GCMParameterSpec \
  --members Context=getNoBackupFilesDir,getPackageName --members File='<init>,exists,delete,mkdirs,renameTo,toPath,getAbsolutePath' \
  --members FileOutputStream='<init>,write,getFD,close' --members FileDescriptor=sync --members InputStream=close,available --members Files=readAllBytes,write --members Path=toFile,getFileName \
  --members KeyStore=getInstance,load,containsAlias,getKey,deleteEntry --members Key=getAlgorithm,getFormat \
  --members KeyGenerator=getInstance,init,generateKey --members 'KeyGenParameterSpec$Builder'='<init>,setBlockModes,setEncryptionPaddings,setKeySize,setUnlockedDeviceRequired,setRandomizedEncryptionRequired,setUserAuthenticationRequired,setInvalidatedByBiometricEnrollment,build' \
  --members KeyGenParameterSpec=getKeystoreAlias --members Cipher=getInstance,init,doFinal,updateAAD,getIV --members GCMParameterSpec='<init>' \
  --members '@Cipher=doFinalByteArray,getIV,getInstance,getInstanceStringString,init,initIntKeyAlgorithmParameterSpec,updateAAD' \
  --members '@FileOutputStream=init,writeByteArray,getFD,close_' --members '@FileDescriptor=sync' --members '@File=delete_,exists,getAbsolutePath,init,initFileString,mkdirs,renameTo,toPath' \
  --members '@GCMParameterSpec=init' \
  --members '@Key=-' \
  --members '@KeyGenParameterSpec=-' \
  --members '@Path=-' \
  --members '@SecretKey=-'

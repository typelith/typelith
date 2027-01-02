#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/keychain over `jni` of `lith:ffi`: AndroidKeyStore (an AES-256-GCM key per
# service: KeyGenerator + KeyGenParameterSpec, Cipher + GCMParameterSpec), and the ciphertext files under Context.getNoBackupFilesDir()
# (java.io.File / java.nio.file.Files). See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context java/io/File java/io/FileOutputStream java/io/FileDescriptor java/nio/file/Files java/nio/file/Path java/security/KeyStore java/security/KeyStore$LoadStoreParameter java/security/Key java/security/spec/AlgorithmParameterSpec javax/crypto/KeyGenerator javax/crypto/SecretKey android/security/keystore/KeyGenParameterSpec android/security/keystore/KeyGenParameterSpec$Builder javax/crypto/Cipher javax/crypto/spec/GCMParameterSpec' -- \
  --roots 'Context,File,FileOutputStream,FileDescriptor,Files,Path,KeyStore,KeyStore$LoadStoreParameter,Key,AlgorithmParameterSpec,KeyGenerator,SecretKey,KeyGenParameterSpec,KeyGenParameterSpec$Builder,Cipher,GCMParameterSpec' \
  --members Context=getNoBackupFilesDir,getPackageName \
  --members 'File=<init>(Ljava/lang/String;)V,<init>(Ljava/io/File;Ljava/lang/String;)V,exists,delete,mkdirs,renameTo,toPath,getAbsolutePath' \
  --members 'FileOutputStream=<init>(Ljava/io/File;)V,write([B)V,getFD,close' \
  --members FileDescriptor=sync \
  --members 'Files=readAllBytes(Ljava/nio/file/Path;)[B' \
  --members Path=- \
  --members 'KeyStore=getInstance(Ljava/lang/String;)Ljava/security/KeyStore;,load(Ljava/security/KeyStore$LoadStoreParameter;)V,containsAlias,getKey,deleteEntry' \
  --members 'KeyStore$LoadStoreParameter=-' \
  --members Key=- \
  --members AlgorithmParameterSpec=- \
  --members 'KeyGenerator=getInstance(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;,init(Ljava/security/spec/AlgorithmParameterSpec;)V,generateKey' \
  --members SecretKey=- \
  --members KeyGenParameterSpec=- \
  --members 'KeyGenParameterSpec$Builder=<init>(Ljava/lang/String;I)V,setBlockModes,setEncryptionPaddings,setKeySize,setUnlockedDeviceRequired,setRandomizedEncryptionRequired,setUserAuthenticationRequired,setInvalidatedByBiometricEnrollment,build' \
  --members 'Cipher=getInstance(Ljava/lang/String;)Ljavax/crypto/Cipher;,init(ILjava/security/Key;)V,init(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V,doFinal([B)[B,updateAAD([B)V,getIV' \
  --members 'GCMParameterSpec=<init>(I[B)V'

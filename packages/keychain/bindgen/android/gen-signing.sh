#!/usr/bin/env bash
# Regenerates src/gen/android-signing.gen.ts of @lapisui/keychain/signing over `jni` of `lith:ffi` (no handwritten Java):
# AndroidKeyStore EC P-256 signing keys, KeyguardManager lock check, KeyInfo hardware check, and cross-isolate/cross-process locking.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen-signing.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" --name android-signing ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisHost android/app/KeyguardManager android/content/Context android/os/Build android/os/Build$VERSION android/security/keystore/KeyGenParameterSpec android/security/keystore/KeyGenParameterSpec$Builder android/security/keystore/KeyInfo java/io/File java/io/RandomAccessFile java/lang/Class java/nio/channels/FileChannel java/nio/channels/FileLock java/security/Key java/security/KeyFactory java/security/KeyPair java/security/KeyPairGenerator java/security/KeyStore java/security/KeyStore$LoadStoreParameter java/security/PrivateKey java/security/PublicKey java/security/Signature java/security/cert/Certificate java/security/spec/AlgorithmParameterSpec java/security/spec/ECGenParameterSpec java/security/spec/KeySpec java/util/concurrent/Semaphore java/util/concurrent/TimeUnit' -- \
  --roots 'LapisHost,KeyguardManager,Context,Build,Build$VERSION,KeyGenParameterSpec,KeyGenParameterSpec$Builder,KeyInfo,File,RandomAccessFile,Class,FileChannel,FileLock,Key,KeyFactory,KeyPair,KeyPairGenerator,KeyStore,KeyStore$LoadStoreParameter,PrivateKey,PublicKey,Signature,Certificate,AlgorithmParameterSpec,ECGenParameterSpec,KeySpec,Semaphore,TimeUnit' \
  --members LapisHost=lock \
  --members KeyguardManager=isDeviceLocked \
  --members Context=getNoBackupFilesDir \
  --members Build=HARDWARE \
  --members 'Build$VERSION'=SDK_INT \
  --members KeyGenParameterSpec=- \
  --members 'KeyGenParameterSpec$Builder=<init>(Ljava/lang/String;I)V,setAlgorithmParameterSpec,setDigests,setUserAuthenticationRequired,setUnlockedDeviceRequired,setIsStrongBoxBacked,build' \
  --members KeyInfo=isInsideSecureHardware \
  --members 'File=<init>(Ljava/io/File;Ljava/lang/String;)V' \
  --members 'RandomAccessFile=<init>(Ljava/io/File;Ljava/lang/String;)V,getChannel,close' \
  --members Class=- \
  --members 'FileChannel=tryLock()Ljava/nio/channels/FileLock;' \
  --members FileLock=close \
  --members Key=getEncoded \
  --members 'KeyFactory=getInstance(Ljava/lang/String;Ljava/lang/String;)Ljava/security/KeyFactory;,getKeySpec' \
  --members KeyPair=- \
  --members 'KeyPairGenerator=getInstance(Ljava/lang/String;Ljava/lang/String;)Ljava/security/KeyPairGenerator;,initialize(Ljava/security/spec/AlgorithmParameterSpec;)V,generateKeyPair' \
  --members 'KeyStore=getInstance(Ljava/lang/String;)Ljava/security/KeyStore;,load(Ljava/security/KeyStore$LoadStoreParameter;)V,containsAlias,getKey,getCertificate,deleteEntry' \
  --members 'KeyStore$LoadStoreParameter=-' \
  --members PrivateKey=- \
  --members PublicKey=- \
  --members 'Signature=getInstance(Ljava/lang/String;)Ljava/security/Signature;,initSign(Ljava/security/PrivateKey;)V,update([B)V,sign()[B' \
  --members Certificate=getPublicKey \
  --members AlgorithmParameterSpec=- \
  --members 'ECGenParameterSpec=<init>(Ljava/lang/String;)V' \
  --members KeySpec=- \
  --members 'Semaphore=tryAcquire(JLjava/util/concurrent/TimeUnit;)Z,release()V' \
  --members TimeUnit=MILLISECONDS \
  --pool 'Semaphore=tryAcquire(JLjava/util/concurrent/TimeUnit;)Z'

#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/nfc over `jni` of `lith:ffi`:
# Framework NfcAdapter.enableReaderMode, Tag, Ndef, NdefFormatable, IsoDep, NdefMessage, NdefRecord,
# Activity, Application.ActivityLifecycleCallbacks (no handwritten Java).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisHost android/app/Activity android/app/Application android/app/Application$ActivityLifecycleCallbacks android/nfc/NfcAdapter android/nfc/NfcAdapter$ReaderCallback android/nfc/Tag android/nfc/NdefMessage android/nfc/NdefRecord android/nfc/tech/Ndef android/nfc/tech/NdefFormatable android/nfc/tech/IsoDep android/nfc/tech/TagTechnology' -- \
  --roots 'LapisHost,Activity,Application,Application$ActivityLifecycleCallbacks,NfcAdapter,NfcAdapter$ReaderCallback,Tag,NdefMessage,NdefRecord,Ndef,NdefFormatable,IsoDep' \
  --members LapisHost=acquireLock,releaseLock,claimSlot,yieldSlot,releaseSlot \
  --members Activity=isFinishing,isDestroyed \
  --members Application=registerActivityLifecycleCallbacks \
  --members 'Application$ActivityLifecycleCallbacks=onActivityCreated,onActivityStarted,onActivityResumed,onActivityPaused,onActivityStopped,onActivitySaveInstanceState,onActivityDestroyed' \
  --members 'NfcAdapter=getDefaultAdapter,isEnabled,enableReaderMode,disableReaderMode,FLAG_READER_NFC_A,FLAG_READER_NFC_B,FLAG_READER_NFC_F,FLAG_READER_NFC_V,FLAG_READER_SKIP_NDEF_CHECK' \
  --members 'NfcAdapter$ReaderCallback=onTagDiscovered' \
  --members Tag=getId \
  --members 'NdefMessage=<init>([B)V,getRecords' \
  --members NdefRecord=getTnf,getType,getId,getPayload \
  --members Ndef=get,getNdefMessage,writeNdefMessage \
  --members NdefFormatable=get,format \
  --members IsoDep=get,transceive \
  --members TagTechnology=isConnected,connect,close \
  --main 'NfcAdapter=enableReaderMode,disableReaderMode' \
  --pool 'LapisHost=acquireLock' \
  --pool 'Ndef=getNdefMessage,writeNdefMessage' \
  --pool 'NdefFormatable=format' \
  --pool 'IsoDep=transceive' \
  --pool 'TagTechnology=connect,close'

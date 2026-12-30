#!/usr/bin/env bash
# Regenerates src/gen/android.{gen,jni.gen}.ts of @lapisui/nfc (module nfc_android):
# LapisNfc (NfcAdapter.enableReaderMode, Ndef, IsoDep.transceive off UI thread) + NFC permission.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module nfc_android ${1:+--dest "$1"} \
  --require permissions=android.permission.NFC \
  --classes 'lith/lapis/LapisContext lith/lapis/LapisNfc lith/lapis/LapisNfc$SessionCallback lith/lapis/LapisNfc$BytesCallback lith/lapis/LapisNfc$OpCallback android/content/Context' -- \
  --roots LapisContext,LapisNfc,Context \
  --members LapisNfc=readingAvailable,openSession,readNdef,transceive,writeNdef,cancelWrite,closeSession \
  --members Context=getPackageName \
  --members '@Context=-'

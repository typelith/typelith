#!/usr/bin/env bash
set -euo pipefail
pkg=$(cd "$(dirname "$0")/../.." && pwd)
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --module keychain_signing_android --name android-signing ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisSigning' -- --roots LapisSigning --members LapisSigning=open,remove,hardware,publicPoint,signature

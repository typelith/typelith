#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${LITH_IOS_OUT:-out/ios-todolist}
build() {
  node tools/darwin/package.mjs --project examples/ios-todolist/tsconfig.json \
    --info examples/ios-todolist/Info.plist --target "$1" --output "$out/$1/TodoList.app"
}
case "${1:-both}" in
  --sim) build aarch64-apple-ios-sim ;;
  --device) build aarch64-apple-ios ;;
  both) build aarch64-apple-ios-sim; build aarch64-apple-ios ;;
  *) echo "usage: build-ios.sh [--sim|--device]" >&2; exit 2 ;;
esac

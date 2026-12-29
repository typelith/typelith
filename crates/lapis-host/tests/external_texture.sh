#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:?}/external.XXXXXX")
trap 'rm -rf "$out"' EXIT
flags=(-Iinclude -fobjc-arc -fblocks -O2 -std=c11 -Wall -Werror)
for sdk in iphoneos iphonesimulator; do
    target=arm64-apple-ios17.0
    if [[ $sdk == iphonesimulator ]]; then target+=-simulator; fi
    xcrun --sdk "$sdk" clang -target "$target" "${flags[@]}" -fsyntax-only native/external_texture.m ../lapis-gpu/native/metal.m
done
xcrun --sdk macosx clang -target arm64-apple-macosx14.0 "${flags[@]}" \
    tests/external_texture.m native/{darwin_presenter,external_texture}.m \
    -framework Foundation -framework QuartzCore -framework Metal -framework CoreVideo \
    -framework CoreGraphics -framework IOSurface -o "$out/probe"
"$out/probe"

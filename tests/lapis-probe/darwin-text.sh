#!/usr/bin/env bash
# From the repository root on a Mac with the device and simulator Rust targets installed.
set -euo pipefail
for target in aarch64-apple-ios aarch64-apple-ios-sim aarch64-apple-darwin; do
    cargo build --locked -p lapis-host --features lapis-platform --target "$target"
    archive="${CARGO_TARGET_DIR:-target}/$target/debug/liblapis_host.rlib"
    symbols=$(llvm-nm -u "$archive")
    # Ensure we inspected a real CoreText build, including the glyph path.
    grep -q '_CGContextSetShouldSmoothFonts' <<<"$symbols"
    if [[ $target == aarch64-apple-darwin ]]; then
        grep -q '_CFPreferencesGetAppIntegerValue' <<<"$symbols"
        grep -q '_dispatch_once_f' <<<"$symbols"
    elif grep 'CFPreferences' <<<"$symbols"; then
        echo "$target must not query font preferences" >&2
        exit 1
    fi
    echo "PASS $target"
done

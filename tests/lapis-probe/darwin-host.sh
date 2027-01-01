#!/usr/bin/env bash
# From the repository root on Darwin. Build each staticlib separately to avoid Cargo
# feature unification. Usage: darwin-host.sh CLI.a macOS.a iOS.a simulator.a
set -euo pipefail
if [[ $# != 4 ]]; then echo "expected CLI, macOS, iOS and simulator archives" >&2; exit 2; fi
node tools/darwin/audit.mjs aarch64-apple-darwin "$1" "$2"
node tools/darwin/audit.mjs aarch64-apple-ios "$3"
node tools/darwin/audit.mjs aarch64-apple-ios-sim "$4"
work=$(mktemp -d "${TMPDIR:-/tmp}/lapis-host.XXXXXX")
trap 'rm -r "$work"' EXIT
# Reject Swift in the kernel itself as well as linked and unlinked imports.
if find crates/lapis-host crates/lapis crates/lapis-edit -name '*.swift' | grep .; then exit 1; fi
llvm-nm "$1" > "$work/cli"
if grep -E ' _swift_' "$work/cli"; then exit 1; fi
grep -Eq ' T _lith_host_main$' "$work/cli"
if grep -E '_lgm_|_lith_(mac|ios|edit|a11y|text|darwin|effect|platform_input)_|_lith_effect$|_LDP|_LithEffects|AppKit|UIKit|CoreText|CAMetal|NSApplication|MTLCreate|apple_metal_pool|lapis_host' "$work/cli"; then
    echo 'GUI symbol in CLI' >&2
    exit 1
fi
echo 'PASS CLI has a launcher and zero GUI symbols'
for archive in "$2" "$3" "$4"; do
    llvm-nm "$archive" > "$work/gui"
    # the main of a program: the runtime's on macOS (main_thread.m, which the UI host registers with), the host's own on iOS
    start=_lith_host_main
    if [[ $archive == "$2" ]]; then start=_lith_main_thread; fi
    [[ $(grep -c " T $start$" "$work/gui") == 1 ]]
    if grep -E ' _swift_' "$work/gui"; then exit 1; fi
    if [[ $archive == "$2" ]]; then
        for api in lith_darwin_register_main lith_mac_mount lith_mac_unmount; do
            grep -q " T _$api$" "$work/gui"
        done
        grep -Fq ' _OBJC_CLASS_$_LithMacView' "$work/gui"
    else
        grep -q ' T _lith_darwin_register_ios_classes$' "$work/gui"
        grep -q ' U _UIApplicationMain$' "$work/gui"
        for class in LithAppDelegate LithSceneDelegate LithIOSView LithSurfaceRootView PlatformViewSlot LapisIOSEditView LithAXElement; do
            grep -E ' [SD] _OBJC_CLASS_' "$work/gui" | grep -F '$_'"$class" > /dev/null
        done
    fi
    echo "PASS $archive"
done
# A static archive alone cannot show whether ld64 kept QA1490 classes.
cat > "$work/entry.c" <<'C'
#include <TargetConditionals.h>
#if TARGET_OS_OSX
#define lith_host_main lith_main_thread
#endif
extern int lith_host_main(int, char **, int (*)(int, char **));
static int run(int argc, char **argv) { return 37; }
int main(int argc, char **argv) { return lith_host_main(argc, argv, run); }
C
link_host() {
    local sdk=$1 triple=$2 archive=$3
    shift 3
    xcrun --sdk "$sdk" clang -target "$triple" "$work/entry.c" crates/lith-runtime/allocator/system.c \
        "$archive" -Wl,-dead_strip "$@" -framework Metal -framework Foundation -framework QuartzCore \
        -framework CoreFoundation -framework CoreGraphics -framework CoreText -framework CoreVideo \
        -framework IOSurface -lobjc -lsqlite3 -liconv -o "$work/$sdk"
    llvm-nm "$work/$sdk" > "$work/linked"
    if grep -E ' _swift_' "$work/linked"; then exit 1; fi
    if [[ $sdk == macosx ]]; then
        local status=0
        "$work/$sdk" --help || status=$?
        [[ $status == 37 ]]
    else
        for class in LithAppDelegate LithSceneDelegate LithIOSView LithSurfaceRootView PlatformViewSlot LapisIOSEditView LithAXElement; do
            grep -Fq '_OBJC_CLASS_$_'"$class" "$work/linked"
        done
    fi
    echo "PASS $sdk dead strip"
}
link_host macosx arm64-apple-macosx14.0 "$2" -framework AppKit -framework Carbon
link_host iphoneos arm64-apple-ios17.0 "$3" -framework UIKit -framework GameController
link_host iphonesimulator arm64-apple-ios17.0-simulator "$4" -framework UIKit -framework GameController
cd crates/lapis-host
flags=(-target arm64-apple-macosx14.0 -std=c11 -fblocks -fobjc-arc)
xcrun clang "${flags[@]}" -framework AppKit -framework CoreFoundation -DLITH_LAPIS native/launcher.m ../lith-core/main_thread.m tests/dormant_mac.m -o "$work/dormant"
"$work/dormant"
xcrun clang "${flags[@]}" -framework Foundation -framework CoreGraphics -framework QuartzCore native/darwin_presenter.m tests/presenter.m -o "$work/presenter"
"$work/presenter"
xcrun clang "${flags[@]}" -framework AppKit -framework Foundation -framework QuartzCore native/darwin_presenter.m native/surface_effect.m tests/effects.m -o "$work/effects"
"$work/effects"
xcrun clang -target arm64-apple-macosx14.0 -std=c11 -Wall -Wextra -Werror -Inative -Iinclude tests/ios_edit.c -o "$work/ios_edit"
"$work/ios_edit"

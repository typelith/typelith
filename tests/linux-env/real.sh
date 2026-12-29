#!/usr/bin/env bash
# The Linux cases the merge gate skips (the daily step linux-real runs them), because they need a display server or desktop services:
#
#   bash tests/linux-env/real.sh [--out <table.md>] [<filter> ...]      # filters: parts of step names, e.g. shortcut x11
#
# Run it in a prepared checkout (pnpm install, the native compiler and its prefix and the Lapis archive) with Rust, Node and LITH_LLVM (the bin
# directory of LLVM 23) in the environment. tools/platform-env/linux-desktop.sh and linux-desktop-capl2.sh build the desktop tools once.
# It never reaches the desktop of the user who runs it: no DISPLAY / WAYLAND_DISPLAY, a session bus address that does not exist,
# private XDG directories; the tests start their own Xvfb, sway, dbus-daemon and services. More tools come from
# `nix shell`, nothing is installed. LITH_REAL_CPUS (default: the last four) is the CPU set.
set -euo pipefail
lith="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$lith"
[ -x "${LITH_LLVM:-}/clang" ] || { echo "real.sh needs LITH_LLVM, the bin directory of LLVM 23" >&2; exit 1; }
desktop="${LITH_LINUX_DESKTOP:-$HOME/toolchains/linux-desktop}" extras="$HOME/toolchains/capl2"
for f in "$desktop/linux-desktop-env.sh" "$extras/env.sh"; do
  [ -f "$f" ] || { echo "real.sh needs $f: run tools/platform-env/linux-desktop.sh and linux-desktop-capl2.sh" >&2; exit 1; }
done
# mise reads only configurations it trusts: this one, for this call. Without mise the caller provides Node.
if command -v mise > /dev/null; then node="$(MISE_TRUSTED_CONFIG_PATHS="$lith" mise which node)"; export PATH="${node%/*}:$PATH"; fi
want="$(sed -n 's/^node = "\(.*\)"/\1/p' mise.toml)"
[ "$(node --version)" = "v$want" ] || { echo "real.sh needs Node $want, found $(node --version)" >&2; exit 1; }
export PATH="$LITH_LLVM:$PATH"
source "$desktop/linux-desktop-env.sh"
source "$extras/env.sh"
export PATH="$PATH:$desktop/gcroots/dunst/bin"

unset DISPLAY WAYLAND_DISPLAY XAUTHORITY SWAYSOCK ANDROID_SERIAL AT_SPI_BUS_ADDRESS
export DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent/lith-no-user-session
private="$(mktemp -d /tmp/lith-real-XXXXXX)"
trap 'rm -rf "${private:?}"' EXIT
mkdir -m 700 "$private/run"; mkdir "$private"/{config,data,state,cache,tmp}
export XDG_RUNTIME_DIR="$private/run" XDG_CONFIG_HOME="$private/config" XDG_DATA_HOME="$private/data" XDG_STATE_HOME="$private/state" XDG_CACHE_HOME="$private/cache" TMPDIR="$private/tmp"
export LITH_HOME="${LITH_HOME:-$lith/out/toolchain/$(uname -m)-unknown-linux-gnu}" VK_ICD_FILENAMES="$(ls "$desktop"/gcroots/mesa*/share/vulkan/icd.d/lvp_icd.*.json | head -1)"
last="$(($(nproc --all) - 1))"
cpus="${LITH_REAL_CPUS:-$((last > 3 ? last - 3 : 0))-$last}"
export CARGO_BUILD_JOBS=4 LITH_MAX_JOBS=4 GOMAXPROCS=4 RAYON_NUM_THREADS=4

gst="$(nix build --no-link --print-out-paths nixpkgs#gst_all_1.gstreamer^out nixpkgs#gst_all_1.gst-plugins-base^out nixpkgs#pipewire^out 2>/dev/null || true)"
for p in $gst; do export GST_PLUGIN_SYSTEM_PATH_1_0="${GST_PLUGIN_SYSTEM_PATH_1_0:+$GST_PLUGIN_SYSTEM_PATH_1_0:}$p/lib/gstreamer-1.0"; done
run() { taskset -c "$cpus" nice -n 10 "$@"; }
tools=() # gnome-shell comes from the system: it has to match the graphics drivers
for p in gst_all_1.gstreamer^bin grim wtype mako openbox xprop; do if nix build --no-link "nixpkgs#$p" 2>/dev/null; then tools+=("nixpkgs#$p"); fi; done
if [ ${#tools[@]} -gt 0 ]; then run nix shell "${tools[@]}" -c node --no-warnings tests/linux-env/real.mjs "$@"
else run node --no-warnings tests/linux-env/real.mjs "$@"; fi

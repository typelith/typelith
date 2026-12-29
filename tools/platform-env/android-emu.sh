#!/usr/bin/env bash
# android-emu.sh start|stop|status — the headless x86_64 AVD `lith35` (android-35 AOSP image, KVM, 4 cores, 3 GiB).
# One-time: avdmanager create avd -n lith35 -k "system-images;android-35;default;x86_64" -d pixel_6
# stop kills only the emulator process this script started (PID file), via `adb emu kill` first.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/android-env.sh"
# LITH_ANDROID_EMU_CAMERA: what the back camera sees (emulator -help-camera-back), e.g. imagefile:<absolute png>
state=${LITH_ANDROID_EMU_STATE:-$HOME/toolchains/tmp}
mkdir -p "$state"
booted() {
  for ((i = 0; ; i += 3)); do
    [ "$(adb -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ] && return
    if ! kill -0 $pid 2>/dev/null || [ $i -ge 600 ]; then
      echo "emulator did not boot" >&2; tail -n 20 "$state/emulator.log" >&2; kill $pid 2>/dev/null || true; exit 1
    fi
    sleep 3
  done
}
case "${1:-status}" in
  start)
    adb start-server >/dev/null 2>&1
    nohup emulator -avd lith35 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -accel on -cores 4 -memory 3072 -no-metrics \
      ${LITH_ANDROID_EMU_CAMERA:+-camera-back "$LITH_ANDROID_EMU_CAMERA"} \
      > "$state/emulator.log" 2>&1 &
    pid=$!
    echo $pid > "$state/emulator.pid"
    booted
    # A test that sets a PIN (1234) and dies leaves the user locked: no ordinary app starts until it is entered.
    if adb -s emulator-5554 shell am get-started-user-state 0 | grep -q RUNNING_LOCKED; then
      adb -s emulator-5554 shell locksettings clear --old 1234
      adb -s emulator-5554 reboot; sleep 5
      adb -s emulator-5554 wait-for-device
      booted
    fi
    echo "booted (pid $pid)" ;;
  stop)
    adb -s emulator-5554 emu kill >/dev/null 2>&1 || true
    # a stale pid file may name another process by now
    if pid=$(cat "$state/emulator.pid" 2>/dev/null) && grep -qa lith35 "/proc/$pid/cmdline" 2>/dev/null; then kill "$pid" 2>/dev/null || true; fi
    rm -f "$state/emulator.pid" ;;
  status) adb -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' | sed 's/^1$/booted/' ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2 ;;
esac

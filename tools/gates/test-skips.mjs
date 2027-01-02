// A skipped test did not run. Every skip in a gate step is one of:
//   platform      the test is for another operating system: nothing is missing here
//   environment   this host has no such device, desktop session or vendored file
//   browser       no browser was configured for the player tests
//   benchmark     a measurement run by hand, not a check
//   undefined     it should have run here (no checker, no libLLVM, no archive), the thing it misses is here, or the reason is
//                 not listed: the step fails
// The tables match the reason the test gives. Add a row only for something a gate host may lack.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

const PLATFORM = [
  [/^NOT[- ]RUN: Windows only\b/, "win32"],
  [/^requires macOS\b|\(a Mac\)$/, "darwin"],
  [/^Linux only\b|^requires Linux\b/, "linux"],
];
const ENVIRONMENT = [
  // Android: an emulator, the SDK, Google services
  /^NOT RUN: (?:ANDROID_SERIAL is not set|no Android emulator|no JDK|needs ANDROID_HOME|emulator below API)\b/,
  /^NOT RUN: (?:Android emulator AVD|AOSP emulator)\b/,
  /^NOT RUN: real decoder support and screen colours require testing on physical phones\b/,
  // Linux desktop: a session, its services and mock hardware
  /^NOT RUN: no (?:Xvfb|xdg-desktop-portal|gnome-keyring-daemon|gnome-shell|fprintd|umockdev-run|sway|swaymsg|wtype|xdotool|xwininfo|xclip|wl-copy|wl-paste|stalonetray|snixembed|secret-tool|bluetoothd|dunst|NetworkManager|UPower|GeoClue2|org\.freedesktop\.timedate1)\b/,
  /^NOT RUN: this host has a real accelerometer\b/,
  // The debugger
  /^NOT RUN: no lldb\b/,
  // Rust tests: a GPU driver, fonts, the keyboard and Wayland libraries
  /^NOT RUN: no (?:Vulkan device|Metal device|pinned system fonts|libxkbcommon|libwayland-client)\b/,
  // macOS: what the login session gives the test of real windows
  /^NOT RUN: macOS app interactions require a person at the desktop$/,
  /^NOT RUN: no (?:access to OS events|unlocked screen|display that shows frames|presented times)\b/,
  // macOS: what only a person can do or see
  /^NOT RUN: observing macOS window activation requires a person$/,
  /^NOT RUN: macOS file panels require a person to choose and cancel$/,
  /^NOT RUN: real camera access requires a person with a camera and an application bundle$/,
  /^NOT RUN: changing power and Wi-Fi on a Mac requires manual testing$/,
  /^NOT RUN: Touch ID requires a person to cancel and approve prompts$/,
  /^NOT RUN: keychain access requires a person to approve the updated application$/,
  /^NOT RUN: macOS notification delivery needs a person to grant permission and press a button$/,
  // A user namespace, to mount a file system as noexec: some hosts and containers forbid it
  /^NOT RUN: a user cannot mount a noexec file system here\b/,
  // A build for the other architecture: its libc, its archive (tools/build/linux-sysroot.mjs)
  /^NOT RUN: no system files of both architectures\b/,
  // Sound on Linux, and the media library, which is built by hand
  /^NOT RUN: no (?:pulseaudio|liblapis_av\.so)\b/,
  // Suites from elsewhere (tests/ext): fetched and run by hand with tools/ext-source, never part of a gate
  /^external vectors$/,
  // Windows: the desktop and the logon session of a user, which SSH alone has not
  /^NOT-RUN: no interactive user is logged on to the console$/,
  // Microsoft's metadata, not vendored
  /^NOT-RUN: set LITH_(?:WIN32_WINMD|WINMD_DIR) to\b/,
];

/** The reason names a variable that is set, or a tool that is on PATH (a tool taken from a gcroot need not be the one there). */
function contradicted(reason, env) {
  const names = [...reason.matchAll(/\bset ([A-Z][A-Z0-9_]+)\b|\b([A-Z][A-Z0-9_]+) is not set|\$([A-Z][A-Z0-9_]+) names no/g)].map(m => m[1] ?? m[2] ?? m[3]);
  if (names.some(name => env[name])) return true;
  const list = /^NOT RUN: no ([^;:]+)/.exec(reason)?.[1].replace(/[\w-]+ \(gcroot [^)]*\)/g, "").replace(/\([^)]*\)/g, "") ?? "";
  return list.split(",").map(name => name.trim()).some(name => /^[\w-]+$/.test(name)
    && (env.PATH ?? "").split(delimiter).some(dir => dir !== "" && existsSync(join(dir, name))));
}

export const emptyNotRun = () => ({ files: 0, platform: 0, environment: 0, browser: 0, benchmark: 0 });

export function skipKind(reason, platform = process.platform, env = process.env) {
  if (typeof reason !== "string") return undefined;
  if (reason === "NOT RUN: root can list directories without read permission" && process.getuid?.() === 0) return "environment";
  if (/^benchmark\b/.test(reason)) return "benchmark";
  const foreign = PLATFORM.find(([re]) => re.test(reason));
  if (foreign) return foreign[1] === platform ? undefined : "platform";
  if (/^NOT RUN: \$CHROME names no browser\b/.test(reason)) return contradicted(reason, env) ? undefined : "browser";
  return ENVIRONMENT.some(re => re.test(reason)) && !contradicted(reason, env) ? "environment" : undefined;
}

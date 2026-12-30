// Shared by the Android end-to-end tests of the @lapisui/* capability packages: build a program into a signed APK with
// `lith build --apk` (dev and release), install it on the Android *emulator*, start it, read what it logs (android.util.Log, tag
// LithE2E, through ./log.ts) and compare it with the platform's own answer (dumpsys, cmd, adb emu …). A test is NOT RUN (skipped
// with the reason and the command that would make it run), never passed, when adb / the emulator / the toolchain prefix is missing.
//   source tools/platform-env/android-env.sh; bash tools/platform-env/android-emu.sh start;  LITH_HOME=<prefix> node --test …
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

import { runLith } from "../../compiler/test/support/lith.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const LITH = resolve(HERE, "../../..");

export const adb = (...args) => spawnSync("adb", args, { encoding: "utf8", timeout: 60000 });
export const shell = (...args) => adb("shell", ...args).stdout;
const serial = process.env.ANDROID_SERIAL;
const abi = serial ? adb("shell", "getprop", "ro.product.cpu.abi").stdout?.trim() : "";
export const target = { x86_64: "x86_64-linux-android", "arm64-v8a": "aarch64-linux-android" }[abi];
export const prefix = process.env.LITH_HOME ?? join(LITH, "out/toolchain/x86_64-unknown-linux-gnu");
export const apiLevel = Number(serial ? shell("getprop", "ro.build.version.sdk")?.trim() : 0);
const emulator = serial?.startsWith("emulator-");

/** `false` when the end-to-end tests can run, else the NOT RUN reason (for node:test's `skip`). `testOnDevice`: the test only reads. */
export function skipReason({ mutatesDevice = true } = {}) {
  if (!serial) return "NOT RUN: ANDROID_SERIAL is not set (source tools/platform-env/android-env.sh; bash tools/platform-env/android-emu.sh start)";
  if (abi === undefined) return "NOT RUN: adb is unavailable";
  if (!emulator && !(process.env.LITH_ANDROID_TEST_ALLOW_DEVICE === "1" && !mutatesDevice))
    return `NOT RUN: ${serial} is not an emulator (these tests change device state; a physical phone is never touched)`;
  if (target === undefined) return `NOT RUN: unsupported device ABI ${JSON.stringify(abi)} (adb -s ${serial} shell getprop ro.product.cpu.abi)`;
  if (!existsSync(join(prefix, "lib/lith", target, "liblith.a")))
    return `NOT RUN: no ${target} liblith.a in the toolchain prefix ${prefix} (bash tools/platform-env/android-prefix.sh ${target})`;
  if (!existsSync(join(prefix, "lib/lith/android/firmware/firmware.json"))) return `NOT RUN: no Lapis firmware sources in ${prefix}/lib/lith/android/firmware (node tools/lith-native.mjs prefix)`;
  if (spawnSync("apksigner", ["--version"]).error) return "NOT RUN: Android build-tools (aapt2, zipalign, apksigner, d8) are not on PATH (source tools/platform-env/android-env.sh)";
  return false;
}

/**
 * Builds `mainTs` (the e2e program: it may import `@lapisui/<package>` and `../../../bindgen-android/test-support/log.js`, relative to the
 * package's test/ dir) into <root>/app.apk with `lith build --apk --<mode>`. A `.tsx` program is a Lapis application (JSX, the UI
 * macros). `lib`: another archive than the prefix's. `paths`: as in tsconfig.json, absolute. Returns { root, apk, cleanup }.
 */
export async function buildApk({ pkgDir, mainTs, appId, name, mode, schemes = [], shareTypes = [], backgroundTasks = [], extraEntries = {}, extraFiles = {}, lib, paths, android }) {
  const root = mkdtempSync(join(pkgDir, "test", ".e2e-"));
  const ui = mainTs.endsWith(".tsx"), main = ui ? "main.tsx" : "main.ts";
  copyFileSync(mainTs, join(root, main));
  if (ui) {
    // With a package.json of its own the program no longer sees the package it is in by name.
    const link = join(root, "node_modules", JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(pkgDir, link);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "e2e-ui", type: "module",
    dependencies: { "@lapisui/core": "file:" + join(LITH, "packages/lapis") }, lith: { macros: { "@lapisui/compiler": {} } } }));
  }
  const appJson = {
    id: appId,
    name,
    android,
    ...(schemes.length ? { schemes } : {}),
    ...(shareTypes.length ? { shareTypes } : {}),
    ...(backgroundTasks.length ? { backgroundTasks } : {}),
  };
  writeFileSync(join(root, "lapis.app.json"), JSON.stringify(appJson));
  for (const [rel, text] of Object.entries(extraFiles)) writeFileSync(join(root, rel), text);
  const files = [main];
  const entryArgs = ["--entry", `main=${join(root, main)}`];
  for (const [entryName, srcPath] of Object.entries(extraEntries)) {
    const destName = `${entryName}.ts`;
    copyFileSync(srcPath, join(root, destName));
    files.push(destName);
    entryArgs.push("--entry", `${entryName}=${join(root, destName)}`);
  }
  const project = join(root, "tsconfig.json");
  writeFileSync(project, JSON.stringify({
    extends: join(LITH, ui ? "examples/tsconfig.base.json" : "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"], ...(paths === undefined ? {} : { paths }) }, files,
  }));
  const env = { ...process.env, LITH_HOME: prefix, LITH_CACHE_DIR: join(root, "cache") };
  const apk = join(root, "app.apk");
  const { code, output } = await runLith(["build", "--project", project, ...entryArgs, `--${mode}`, "--target", target, "--apk", ...(lib === undefined ? [] : ["--lib", lib]), "-o", apk, "--jobs", "4"], { env });
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  if (code !== 0 || !existsSync(apk)) { cleanup(); throw new Error(`lith build --apk (${mode}) failed (${code}):\n${output}`); }
  return { root, apk, cleanup };
}

/** Installs `apk` (replacing), grants `perms`, clears the log and starts the app's activity. */
export function installAndStart(apk, appId, { grant = [], before = () => {} } = {}) {
  const install = adb("install", "-r", apk);
  if (install.status !== 0) throw new Error(`adb install: ${install.stdout}${install.stderr}`);
  for (const p of grant) {
    const r = adb("shell", "pm", "grant", appId, p);
    if (r.status !== 0) throw new Error(`pm grant ${p}: ${r.stdout}${r.stderr}`);
  }
  before();
  adb("shell", "am", "force-stop", appId);
  launch(appId);
}
/** Starts (or returns to) the app as its launcher icon does, with an empty log. The process is left as it is. */
export function launch(appId) {
  adb("logcat", "-c");
  const start = adb("shell", "am", "start", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", `${appId}/lith.lapis.LapisActivity`);
  if (start.status !== 0) throw new Error(`am start: ${start.stdout}${start.stderr}`);
}
/**
 * The screen of a test that is red: a test stops its application before anybody knows that it is. With LITH_SHOTS=<dir> each red test
 * leaves its screen and the log of the device there.
 */
let lastScreen;
const shots = emulator && process.env.LITH_SHOTS;
const screen = () => shots ? spawnSync("adb", ["exec-out", "screencap", "-p"], { timeout: 60000, maxBuffer: 64 << 20 }).stdout : undefined;
if (shots) afterEach(t => {
  if (!t.passed) {
    const file = process.argv[1].startsWith(LITH) ? relative(join(LITH, "packages"), process.argv[1]) : basename(process.argv[1]);
    const name = join(shots, `red ${file.replace(/\.test\.mjs$/, "")} ${t.name}`.replaceAll(/[^\w.]+/g, "-").slice(0, 150));
    mkdirSync(shots, { recursive: true });
    writeFileSync(name + ".png", lastScreen ?? screen());
    writeFileSync(name + ".log", adb("logcat", "-d", "-t", "5000").stdout);
  }
  lastScreen = undefined;
});
/** The app's process id, "" when it has none. */
export const appPid = (appId) => shell("pidof", appId).trim();
export const stopApp = (appId) => { lastScreen = screen(); adb("shell", "am", "force-stop", appId); adb("uninstall", appId); };

export const logLines = () => [...adb("logcat", "-d", "-s", "LithE2E:I").stdout.matchAll(/LithE2E\s*: (.*)/g)].map(m => m[1]);

/** Polls the app's log lines until `want(lines)` returns a defined value (the program's own "error …" line fails at once). */
export function waitLog(want, what, { seconds = 40 } = {}) {
  for (let i = 0; i < seconds * 2; i++) {
    const lines = logLines();
    const err = lines.find(l => l.startsWith("error "));
    if (err !== undefined) throw new Error(`the program failed: ${err}`);
    const hit = want(lines);
    if (hit !== undefined) return hit;
    spawnSync("sleep", ["0.5"]);
  }
  throw new Error(`the app never logged ${what} (adb logcat -d -s LithE2E:I; a crash: adb logcat -d | tail)`);
}
/** Polls `probe` until it returns a defined value. */
export function until(probe, what, { seconds = 15 } = {}) {
  for (let i = 0; i < seconds * 2; i++) {
    const hit = probe();
    if (hit !== undefined) return hit;
    spawnSync("sleep", ["0.5"]);
  }
  throw new Error(`it never happened that ${what}`);
}
/** The text after `prefix` of the first line that starts with it. */
export const afterPrefix = (prefix) => (lines) => lines.find(l => l.startsWith(prefix))?.slice(prefix.length);

/** The screen's [r, g, b] at (x, y), fractions of its size: what the user sees, from SurfaceFlinger's own composition. */
function pixel(x, y) {
  const { stdout: b } = spawnSync("adb", ["exec-out", "screencap"], { timeout: 60000, maxBuffer: 1 << 28 });
  const w = b.readUInt32LE(0), h = b.readUInt32LE(4), at = b.length - w * h * 4 + (Math.floor(y * h) * w + Math.floor(x * w)) * 4;
  return [...b.subarray(at, at + 3)];
}
/** Polls `pixel(x, y)` until it is `want`; returns the last colour read, for the caller to assert on. */
export function waitPixel(x, y, want, { seconds = 10 } = {}) {
  let got;
  for (let i = 0; i < seconds * 2; i++) {
    got = pixel(x, y);
    if (got.every((c, k) => c === want[k])) break;
    spawnSync("sleep", ["0.5"]);
  }
  return got;
}

/**
 * An HTTP server the app reaches at 127.0.0.1:<port> through `adb reverse` (a process of its own: the tests block their event loop).
 * Answers with "lith" or the fixture module's handle(req, res). `connections()`: TCP connections. Close with `close()`.
 */
export function serveToApp(port, fixture = "") {
  const log = join(mkdtempSync(join(tmpdir(), "lith-serve-")), "log");
  const child = spawn(process.execPath, ["-e", `const fs = require("fs"), log = process.argv[1];
    const handle = process.argv[2] ? require(process.argv[2]).handle : (q, r) => r.end("lith");
    const s = require("http").createServer(handle).on("connection", () => fs.appendFileSync(log, "c"));
    s.listen(0, "127.0.0.1", () => fs.writeFileSync(log, s.address().port + "\\n"));`, log, fixture], { stdio: "inherit" });
  for (let i = 0; !existsSync(log) || !readFileSync(log, "utf8"); i++) { if (i > 50) throw new Error("no test server"); spawnSync("sleep", ["0.1"]); }
  const host = Number(readFileSync(log, "utf8").split("\n")[0]);
  const r = adb("reverse", `tcp:${port}`, `tcp:${host}`);
  if (r.status !== 0) throw new Error(`adb reverse: ${r.stderr}`);
  return {
    connections: () => readFileSync(log, "utf8").split("\n")[1].length,
    close() { adb("reverse", "--remove", `tcp:${port}`); child.kill(); rmSync(dirname(log), { recursive: true, force: true }); },
  };
}

/** Answers the system's runtime permission dialog as the user would; fails when none appears. */
export function answerPermission(allow) {
  const id = allow ? "permission_allow(?:_foreground_only)?_button" : "permission_deny(?:_and_dont_ask_again)?_button";
  const at = findUiCenter(new RegExp(`<node[^>]*resource-id="com\\.android\\.permissioncontroller:id/${id}"[^>]*>`));
  if (!at) throw new Error(`no permission dialog appeared; foreground: ${shell("dumpsys", "activity", "activities").match(/topResumedActivity=.*/)?.[0]}`);
  adb("shell", "input", "tap", String(at.x), String(at.y));
}

/** What is on the screen, "" when Android cannot say. The file of an earlier call is not taken for it. */
const dumpUi = () => shell("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml > /dev/null; cat /sdcard/ui.xml");

/** Finds the center (x, y) of a UI node matching `pattern` via `uiautomator dump`. */
export function findUiCenter(pattern, tries = 18) {
  for (let i = 0; i < tries; i++) {
    const ui = dumpUi(), m = pattern.exec(ui);
    if (m) {
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(m[0]);
      if (b) return { x: Math.round((Number(b[1]) + Number(b[3])) / 2), y: Math.round((Number(b[2]) + Number(b[4])) / 2), ui };
    }
    shell("sleep", "0.5");
  }
  return null;
}

/** The PIN that tests give the emulator. */
export const PIN = "1234";
export const clearPin = () => shell("locksettings", "clear", "--old", PIN); // fingerprints go with it

/** What a test can leave behind that keeps the next one from the screen: what it is, whether it is there, and how it goes. */
const LEFT_BEHIND = [
  ["a PIN", () => /CredentialType: PIN/.test(shell("dumpsys", "lock_settings")), clearPin],
  ["the screen off", () => !/mWakefulness=Awake/.test(shell("dumpsys", "power")), () => shell("input", "keyevent", "KEYCODE_WAKEUP")],
  ["the lock screen", () => /isKeyguardShowing=true/.test(shell("dumpsys", "window")), () => shell("wm", "dismiss-keyguard")],
  ["a turned screen", () => /^[1-3]/.test(shell("settings", "get", "system", "user_rotation")), () => shell("settings", "put", "system", "user_rotation", "0")],
  ["installed applications", () => testApps().length > 0, () => testApps().forEach(stopApp)],
];
const testApps = () => [...shell("pm", "list", "packages", "dev.typelith.").matchAll(/^package:(\S+)/gm)].map(m => m[1]);

/** Every file starts from the same state. What is found otherwise is the fault of the file before, which is named. */
function toKnownState() {
  const before = shell("settings", "get", "global", "lith_test_file").trim();
  for (const [what, there, undo] of LEFT_BEHIND) {
    if (!there()) continue;
    console.log(`ANDROID STATE: ${what}, left by ${before === "null" ? "the start of the emulator" : before}`);
    undo();
    until(() => !there() || undefined, `the emulator is without ${what}`);
  }
  shell("cmd", "statusbar", "collapse");
  shell("input", "keyevent", "KEYCODE_HOME");
  shell("settings", "put", "global", "lith_test_file", relative(LITH, process.argv[1] ?? "").replaceAll("\\", "/"));
}
if (emulator && abi) toKnownState();

function hasEnrolledFingerprint() {
  const dump = shell("dumpsys", "fingerprint");
  return /numEnrolled=[1-9]|"count":\s*[1-9]|enrolled.*[1-9]/i.test(dump);
}

/** Enrolls simulated fingerprint #1 on the emulator if none is enrolled (idempotent). It takes a PIN: the file ends with `clearPin`. */
export function ensureEmulatorFingerprint() {
  if (hasEnrolledFingerprint()) return true;
  adb("shell", "locksettings", "set-pin", PIN);
  shell("am", "start", "-a", "android.settings.FINGERPRINT_ENROLL");
  const seen = [];
  for (let step = 0; step < 30; step++) {
    if (hasEnrolledFingerprint()) break;
    const ui = dumpUi(), texts = [...ui.matchAll(/ text="([^"]+)"/g)].map(m => m[1].slice(0, 80)).join(" | ") || "nothing";
    if (seen.at(-1) !== texts) seen.push(texts);
    if (/Enter your PIN|Confirm your PIN|Re-enter your PIN/i.test(ui)) {
      shell("input", "text", PIN);
      shell("input", "keyevent", "KEYCODE_ENTER");
      shell("sleep", "1");
      continue;
    }
    const next = /<node[^>]*text="(?:I agree|More|Next|Done|OK|Start)"[^>]*>/i.exec(ui);
    if (next) {
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(next[0]);
      if (b) {
        adb("shell", "input", "tap", String(Math.round((Number(b[1]) + Number(b[3])) / 2)), String(Math.round((Number(b[2]) + Number(b[4])) / 2)));
        shell("sleep", "1");
        continue;
      }
    }
    adb("emu", "finger", "touch", "1");
    shell("sleep", "0.8");
  }
  const enrolled = hasEnrolledFingerprint();
  if (!enrolled) lastScreen = screen();
  shell("input", "keyevent", "KEYCODE_HOME");
  if (!enrolled) throw new Error("no fingerprint is enrolled after 30 steps; the wizard showed:\n  " + seen.join("\n  "));
  return true;
}

/**
 * The drift check every capability package registers: the committed src/gen/android.{gen,jni.gen}.ts equal a regeneration by the package's
 * bindgen/android/gen.sh from the real API 29 android.jar. NOT RUN (skipped with the reason) without the SDK / a JDK / LITH_HOME.
 */
export function registerDriftTest(test, assert, pkgDir, { script = "bindgen/android/gen.sh", stem = "android" } = {}) {
  const skip = !process.env.LITH_ANDROID_JAR || !process.env.ANDROID_HOME || !process.env.LITH_HOME || spawnSync("javac", ["-version"]).error
    ? `NOT RUN: needs LITH_ANDROID_JAR (android-29), ANDROID_HOME (android-35), LITH_HOME and a JDK (source tools/platform-env/android-env.sh; bash ${script})` : false;
  test(`the committed ${stem} bindings equal a regeneration from the real API 29 android.jar`, { skip }, () => {
    const out = mkdtempSync(join(pkgDir, "test", ".gen-"));
    try {
      const r = spawnSync("bash", [join(pkgDir, script), out], { encoding: "utf8", timeout: 180000 });
      assert.equal(r.status, 0, r.stderr);
      for (const f of [`${stem}.gen.ts`, `${stem}.jni.gen.ts`]) assert.equal(readFileSync(join(out, f), "utf8"), readFileSync(join(pkgDir, "src/gen", f), "utf8"), `${f} drifted: bash ${script}`);
      const row = (dir) => JSON.parse(readFileSync(join(dir, "lith-native.json"), "utf8")).modules[`src/gen/${stem}.gen.ts`];
      assert.deepEqual(row(pkgDir), row(out), `lith-native.json drifted: bash ${script}`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
}

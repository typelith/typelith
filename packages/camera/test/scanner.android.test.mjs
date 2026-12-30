// The preview and the QR scanner of @lapisui/camera on the emulator, whose camera sees the picture test/android/scene.png: a code from
// qrencode with a red bar above it, a blue one below, a green one on its left and a yellow one on its right.
// The code gets into the clipboard from the field itself, cut out of it.
// (It is not in the middle of the picture: a phone held upright sees the left part of it, x 0–530 of 1280.)
//   LITH_ANDROID_EMU_CAMERA=imagefile:$PWD/packages/camera/test/android/scene.png bash tools/platform-env/android-emu.sh start
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, answerPermission, appPid, buildApk, installAndStart, launch, skipReason, stopApp, until, waitLog, waitPixel } from "../../bindgen-android/test-support/e2e.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { readZip } from "../../compiler/src/bindgen/jvm/jvm-class.ts";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2escan";
const TEXT = "example-link://pair?host=box.example.net:8443&code=493817";
const skip = skipReason() || (/scene\.png$/.test(process.env.LITH_ANDROID_EMU_CAMERA ?? "") ? false
  : "NOT RUN: the emulator's camera does not show test/android/scene.png (LITH_ANDROID_EMU_CAMERA=imagefile:…, see this file)");

function checkedAdb(...args) {
  const result = adb(...args);
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return result.stdout;
}
const shell = (...args) => checkedAdb("shell", ...args);
const press = key => shell("input", "keycombination", "KEYCODE_CTRL_LEFT", `KEYCODE_${key}`);
/** Log lines count up through a run: `press` and wait for its own. */
let round = 0;
const act = (key, word) => { press(key); const n = ++round; return waitLog(afterPrefix(`${word} ${n}`), `${word} ${n}`).trim(); };
const start = (...grant) => { round = 0; installAndStart(built.apk, APP, { grant }); waitLog(ls => ls.includes("ready") || undefined, "ready"); };
/** The camera service's own list of who uses a camera */
const inUse = () => {
  const clients = shell("dumpsys", "media.camera").split("Active Camera Clients:")[1];
  assert.ok(clients, "no camera client list in dumpsys");
  return clients.split("Allowed")[0].includes(APP);
};
const released = when => until(() => !inUse() || undefined, `the camera is released ${when}`, { seconds: 5 });
const scanning = () => shell("run-as", APP, "ps", "-T", "-o", "CMD", "-p", appPid(APP)).includes("LapisScanner");

const size = () => shell("wm", "size").match(/(\d+)x(\d+)/).slice(1).map(Number);
const density = () => Number(shell("wm", "density").match(/(\d+)/)[1]) / 160;
const names = { red: [255, 0, 0], blue: [0, 0, 255], green: [0, 255, 0], yellow: [255, 255, 0], page: [7, 89, 133] };
/** The colour at a point of the preview, given as fractions of it (the page: 96 dp above it, 256 dp high). */
function shown(x, y, turned = false) {
  const h = size()[turned ? 0 : 1], d = density();
  const rgb = waitPixel(x, (96 + 256 * y) * d / h, [], { seconds: 0.5 });
  return Object.keys(names).find(k => names[k].every((c, i) => Math.abs(c - rgb[i]) < 60)) ?? JSON.stringify(rgb);
}
const waitShown = (want, x, y, turned) => {
  let got;
  for (let i = 0; i < 16 && got !== want; i++) got = shown(x, y, turned);
  assert.equal(got, want, `at ${x}, ${y} of the preview`);
};

let built;
before(async () => { if (!skip) built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/scan-main.tsx"), appId: APP, name: "E2EScan", mode: "dev" }); });
after(() => { if (built) { stopApp(APP); built.cleanup(); } });

test("the preview stands upright and the scanner reads one code; nothing of it is in the log", { skip }, () => {
  start("android.permission.CAMERA");
  const files = () => shell("run-as", APP, "find", ".", "-type", "f").split("\n").sort().join("\n"), old = files();
  act("B", "shown");
  waitShown("red", 0.5, 0.15);
  waitShown("blue", 0.5, 0.85);
  waitShown("green", 0.28, 0.5);
  waitShown("yellow", 0.72, 0.5);
  assert.equal(act("S", "read"), "qr_code true");
  until(() => !scanning() || undefined, "the scanner's thread ended with the code");
  assert.equal(act("S", "read"), "qr_code true", "a second scan of the same session");
  press("O");
  assert.equal(waitLog(afterPrefix("option "), "option"), "UNSUPPORTED_OPTION");
  const log = checkedAdb("logcat", "-d");
  assert.ok(log.trim(), "empty logcat output");
  assert.ok(!log.includes("box.example.net"), "the text of a code is logged");
  press("Q");
  assert.equal(waitLog(afterPrefix("left "), "left"), "INTERNAL INTERNAL");
  released("when the page is left");
  waitShown("page", 0.5, 0.15);
  assert.equal(files(), old, "the camera leaves files behind");
});

test("the camera is released in the background and on a locked screen, and goes on when the user is back", { skip }, () => {
  start("android.permission.CAMERA");
  act("B", "shown");
  waitShown("red", 0.5, 0.15);
  assert.ok(inUse(), "dumpsys media.camera names the application while the preview runs");
  for (const [away, back] of [["KEYCODE_HOME", () => launch(APP)], ["KEYCODE_SLEEP", () => { shell("input", "keyevent", "KEYCODE_WAKEUP"); shell("wm", "dismiss-keyguard"); }]]) {
    shell("input", "keyevent", away);
    released(`after ${away}`);
    back();
    until(() => inUse() || undefined, `the camera runs again after ${away}`);
    waitShown("red", 0.5, 0.15);
    assert.equal(act("S", "read"), "qr_code true", `after ${away}`);
  }
});

test("the preview stays upright when the screen turns", { skip }, () => {
  const old = ["accelerometer_rotation", "user_rotation"].map(k => [k, shell("settings", "get", "system", k).trim()]);
  start("android.permission.CAMERA");
  act("B", "shown");
  waitShown("red", 0.5, 0.15);
  try {
    shell("settings", "put", "system", "accelerometer_rotation", "0");
    // The scene does not turn with the phone here: what was on the phone's right side is up in rotation 1, what was on its left in rotation 3.
    for (const [turn, up, left, right] of [["1", "yellow", "red", "blue"], ["3", "green", "blue", "red"]]) {
      shell("settings", "put", "system", "user_rotation", turn);
      waitShown(up, 0.5, 0.06, true);
      waitShown(left, 0.376, 0.3, true);
      waitShown(right, 0.624, 0.3, true);
      assert.equal(act("S", "read"), "qr_code true", `rotation ${turn}`);
    }
  } finally {
    for (const [k, v] of old) shell("settings", "put", "system", k, v);
  }
});

test("without the permission, also when Android no longer asks, the code can be pasted", { skip }, () => {
  stopApp(APP); // an update keeps the permission
  start();
  for (let i = 0; i < 2; i++) {
    press("B");
    answerPermission(false);
    assert.equal(waitLog(afterPrefix(`refused ${++round} `), "refused"), "PERMISSION_DENIED denied");
  }
  assert.equal(act("B", "refused"), "PERMISSION_DENIED denied", "no dialog any more, and still an answer");
  press("P");
  waitLog(ls => ls.includes("focused") || undefined, "that the field has the focus");
  press("A");
  press("X");
  waitLog(ls => ls.includes("cut") || undefined, "the empty field");
  press("V");
  waitLog(ls => ls.includes("pasted true") || undefined, "the pasted code");
});

test("an application without the camera carries nothing of it", { skip }, async () => {
  const plain = await buildApk({ pkgDir: join(PKG, "../bindgen-android"), mainTs: join(PKG, "../bindgen-android/test/android/ui-main.tsx"), appId: APP + ".plain", name: "E2EPlain", mode: "dev" });
  try {
    const parts = apk => {
      const all = readZip(readFileSync(apk), apk), text = name => Buffer.from(all.find(e => e.name.endsWith(name)).data).toString("latin1");
      const dex = text("classes.dex"), lib = text("libapp.so");
      return { camera: dex.includes("LapisCamera"), scanner: dex.includes("LapisScanner"), natives: /lith\/lapis\/Lapis(Camera|Scanner)/.test(lib) };
    };
    const permissions = apk => execFileSync("aapt2", ["dump", "permissions", apk], { encoding: "utf8" });
    assert.match(permissions(built.apk), /android\.permission\.CAMERA/);
    assert.doesNotMatch(permissions(plain.apk), /CAMERA/);
    assert.deepEqual(parts(plain.apk), { camera: false, scanner: false, natives: false });
    assert.deepEqual(parts(built.apk), { camera: true, scanner: true, natives: true });
  } finally { plain.cleanup(); }
});

test("a scan feed that has nothing outstanding stops no other feed's scan", async () => {
  const state = { stopped: 0 };
  const { scan } = await importWithStubs(new URL("../src/host/scanner/android.ts", import.meta.url), {
    "@typelith/bindgen-android": `export const createAndroidBinding = () => () => {};`,
    "lith:native:barcode": `export const installScanner = () => true;`,
    "../../gen/android-scanner.gen.js": `export const installTransport = () => {}, LapisScanner = { scan() {}, stop: () => state.stopped++ };`,
    "../../gen/android-scanner.jni.gen.js": `export const JNI_TABLE = "";`,
    "../android.js": `export const sessionId = () => 1, toError = () => {};`,
  }, state);
  const idle = await scan({});
  await idle.close();
  assert.equal(state.stopped, 0);
  const busy = await scan({});
  void busy[Symbol.asyncIterator]().next();
  await busy.close();
  assert.equal(state.stopped, 1);
});

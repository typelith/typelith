// A Lapis application on Android as a user runs it: the APK is started from the launcher with nothing set up for it (no
// environment variable, no granted permission), and the checks look at the screen, the process list and what the app logs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, appPid, buildApk, installAndStart, launch, logLines, serveToApp, shell, skipReason, stopApp, until, waitLog, waitPixel } from "../test-support/e2e.mjs";

const PKG = resolve(fileURLToPath(new URL("..", import.meta.url)));
const APP = "dev.typelith.e2eui";
const SKY = [7, 89, 133]; // sky-800
const skip = skipReason();

let built;
before(async () => { if (!skip) built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/ui-main.tsx"), appId: APP, name: "E2EUi", mode: "release" }); });
after(() => { if (built) { stopApp(APP); built.cleanup(); } });

test("an application started from the launcher shows its interface", { skip }, () => {
  installAndStart(built.apk, APP);
  waitLog(afterPrefix("run "), "run");
  assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
  assert.deepEqual(waitPixel(0.5, 0.08, SKY), SKY, "a system title bar covers the top of the interface");
});

const run = () => waitLog(afterPrefix("run "), "run");
const back = () => shell("input", "keyevent", "KEYCODE_BACK");

test("Back ends the program and its process, and opening the application again shows its interface", { skip }, () => {
  installAndStart(built.apk, APP);
  const first = run();
  assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
  back();
  waitLog(ls => ls.includes(`closed ${first}`) || undefined, "closed");
  assert.equal(until(() => appPid(APP) === "" || undefined, "the process ended"), true);
  launch(APP);
  assert.notEqual(run(), first);
  assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
});

test("the program keeps running and stays on screen when Android recreates the Activity", { skip }, () => {
  installAndStart(built.apk, APP);
  const id = run(), pid = appPid(APP);
  assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
  // Bold text is a configuration change the Activity does not handle itself: it is destroyed and created again.
  // (Deleting the setting leaves the last value in force, so the test starts from 0 and ends there.)
  const old = shell("settings", "get", "secure", "font_weight_adjustment").trim();
  shell("settings", "put", "secure", "font_weight_adjustment", "0");
  spawnSync("sleep", ["2"]);
  adb("logcat", "-b", "events", "-c");
  try {
    shell("settings", "put", "secure", "font_weight_adjustment", "300");
    until(() => /wm_(relaunch|on_destroy)/.test(adb("logcat", "-d", "-b", "events").stdout) || undefined, "the Activity was recreated");
    const beats = () => logLines().filter(l => l.startsWith(`beat ${id} `)).length;
    const seen = beats();
    until(() => beats() > seen + 2 || undefined, "the same program still runs");
    assert.equal(appPid(APP), pid);
    assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
    assert.equal(logLines().filter(l => l.startsWith("run ")).length, 1);
  } finally {
    shell("settings", "put", "secure", "font_weight_adjustment", "0");
    if (old === "null") shell("settings", "delete", "secure", "font_weight_adjustment");
    else shell("settings", "put", "secure", "font_weight_adjustment", old);
  }
});

test("a hardware keyboard types every character and its Ctrl and Alt chords reach the application", { skip }, () => {
  installAndStart(built.apk, APP);
  run();
  assert.deepEqual(waitPixel(0.5, 0.6, SKY), SKY);
  const keys = () => logLines().filter(l => l.startsWith("key ")).map(l => JSON.parse(l.slice(4)));
  const value = want => waitLog(ls => ls.findLast(l => l.startsWith("value ")) === `value ${JSON.stringify(want)}` || undefined, `value ${want}`);
  const size = shell("wm", "size").match(/(\d+)x(\d+)/), density = Number(shell("wm", "density").match(/(\d+)/)[1]) / 160;
  assert.ok(size && density > 0);
  shell("input", "tap", String(Math.round(100 * density)), String(Math.round(120 * density)));
  spawnSync("sleep", ["1.5"]);
  // One character a second: the keyboard application marks the word being typed in between.
  for (const c of "abc") { shell("input", "text", c); spawnSync("sleep", ["1"]); }
  value("abc");
  shell("input", "text", "def");
  value("abcdef");
  shell("input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A");
  waitLog(() => keys().some(k => k[0] === "a" && k[2]) || undefined, "Ctrl+A");
  shell("input", "text", "x");
  value("x"); // Ctrl+A selected everything
  // Right Alt is AltGr where it picks a character; an accent waits for its letter.
  shell("input", "keycombination", "KEYCODE_ALT_RIGHT", "KEYCODE_C");
  value("xç");
  shell("input", "keycombination", "KEYCODE_ALT_LEFT", "KEYCODE_E");
  shell("input", "keyevent", "KEYCODE_E");
  value("xçé");
  // (Android keeps every Meta chord for itself, so none can be sent to an application here.)
  shell("input", "keycombination", "KEYCODE_ALT_LEFT", "KEYCODE_K");
  waitLog(() => keys().some(k => k[0] === "k" && k[3]) || undefined, "Alt+K");
});

test("fetch, cancelled document opens and share retention in an application that declares no permission", { skip }, async () => {
  const id = "dev.typelith.e2enet", net = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/net-main.ts"), appId: id, name: "E2ENet", mode: "release" });
  const server = serveToApp(18080);
  try {
    installAndStart(net.apk, id);
    assert.equal(waitLog(afterPrefix("fetched "), "fetched"), "200 lith");
    // A document that never answers, open and not even open, is let go of. "held" has a writer for a while; "silent" gets one after the release.
    waitLog(ls => ls.includes("pipes wanted") || undefined, "pipes wanted");
    const cache = `/data/user/0/${id}/cache`;
    const pipe = name => `mkfifo ${cache}/${name} && chmod 666 ${cache}/${name} && chcon $(stat -c %C ${cache}) ${cache}/${name}`;
    const writer = spawn("adb", ["shell", `su 0 sh -c '${pipe("silent")} && ${pipe("held")} && exec sleep 60 1<>${cache}/held'`], { stdio: "inherit" });
    waitLog(ls => ls.includes("released silent") || undefined, "released silent");
    shell(`su 0 sh -c "echo late > ${cache}/silent"`);
    assert.equal(waitLog(afterPrefix("cancelled held "), "cancelled held"), "INTERNAL at once");
    assert.equal(waitLog(afterPrefix("cancelled silent "), "cancelled silent"), "INTERNAL at once");
    writer.kill();
    waitLog(ls => ls.includes("share closed") || undefined, "share closed");
    const gc = adb("shell", "su", "0", "kill", "-USR1", appPid(id));
    assert.equal(gc.status, 0, gc.stderr);
    waitLog(ls => ls.includes("providers done") || undefined, "providers done");
  } finally {
    server.close();
    stopApp(id);
    net.cleanup();
  }
});

test("two Workers get their own callbacks, and one that was terminated gets no more", { skip }, async () => {
  const id = "dev.typelith.e2eworkers";
  shell("am", "force-stop", APP); // it tells its heartbeat in the same log
  const app = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/workers-main.ts"), appId: id, name: "E2EWorkers", mode: "release",
    extraFiles: { "workers-worker.ts": readFileSync(join(PKG, "test/android/workers-worker.ts"), "utf8") } });
  try {
    installAndStart(app.apk, id);
    waitLog(ls => ls.includes("b armed") || undefined, "B ready after A exited");
    const release = adb("shell", "am", "start", "-n", `${id}/lith.lapis.LapisActivity`, "--es", "lith.arg", "release");
    assert.equal(release.status, 0, release.stderr);
    waitLog(ls => ls.includes("b exit 0") || undefined, "b ended");
    const lines = logLines();
    assert.deepEqual(lines.slice(0, 2).sort(), ["a first", "b first"]);
    assert.deepEqual(lines.slice(2), ["a exit 1", "b armed", "b second", "b exit 0"]);
    assert.doesNotMatch(adb("logcat", "-d", "-b", "crash").stdout, new RegExp(id));
  } finally {
    stopApp(id);
    app.cleanup();
  }
});

test("a listener of a Worker that has ended does nothing when the system calls it", { skip }, async t => {
  const id = "dev.typelith.e2eended", KIND = "/data/local/tmp/lith-listener";
  const app = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/ended-main.ts"), appId: id, name: "E2EEnded", mode: "release", ffi: true,
    extraFiles: { "ended-worker.ts": readFileSync(join(PKG, "test/android/ended-worker.ts"), "utf8") } });
  try {
    for (const [kind, call] of [
      ["lifecycle", () => shell("input", "keyevent", "KEYCODE_HOME")],
      ["sensor", () => {}], // it goes on sending
      ["battery", () => { for (const level of ["31", "32"]) shell("dumpsys", "battery", "set", "level", level); }],
    ]) await t.test(kind, () => {
      adb("logcat", "-b", "crash", "-c");
      installAndStart(app.apk, id, { before: () => shell(`echo ${kind} > ${KIND}; chmod 644 ${KIND}`) });
      waitLog(ls => ls.includes("ended " + kind) || undefined, "ended " + kind);
      const pid = appPid(id);
      call();
      spawnSync("sleep", ["3"]);
      assert.doesNotMatch(adb("logcat", "-d", "-b", "crash").stdout, new RegExp(id));
      assert.ok(pid !== "" && appPid(id) === pid, "the application still runs");
    });
  } finally {
    shell("dumpsys", "battery", "reset");
    shell("rm", "-f", KIND);
    stopApp(id);
    app.cleanup();
  }
});

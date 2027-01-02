// `jni` of lith:ffi on Android: the programs of tests/jni as applications. What they print there is what they print on a desktop.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LITH, adb, afterPrefix, buildApk, findUiCenter, installAndStart, logLines, shell, skipReason, stopApp, until, waitLog } from "../test-support/e2e.mjs";

const PKG = join(LITH, "packages/bindgen-android"), JNI = join(LITH, "tests/jni");
const skip = skipReason();
const text = name => readFileSync(join(JNI, name), "utf8");
const tool = name => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name) : name;

let dir, jar;
before(() => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "lith-jni-"));
  const classes = join(dir, "classes"), sources = join(JNI, "java/org/example/words");
  mkdirSync(classes);
  execFileSync(tool("javac"), ["--release", "8", "-parameters", "-Xlint:-options", "-d", classes, ...readdirSync(sources).map(f => join(sources, f))]);
  execFileSync(tool("jar"), ["cf", jar = join(dir, "words.jar"), "-C", classes, "."]);
});
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

/** With LITH_SHOTS=<dir> what was seen stays there. */
function keep(name, data) {
  if (!process.env.LITH_SHOTS) return;
  mkdirSync(process.env.LITH_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LITH_SHOTS, name), data);
}
/**
 * What the program logs until its end. `tail` is added to it: a program prints, and android-log.ts has that in the log with `flush`.
 * A development build is debuggable, and then Android checks each use of JNI (CheckJNI).
 */
async function run(name, mode, tail = "") {
  const main = join(dir, "main.ts");
  writeFileSync(main, `import { flush } from "./android-log.js";\n${text(name)}${tail}`);
  const id = `dev.typelith.e2ejni.${mode}`;
  const app = await buildApk({ pkgDir: PKG, mainTs: main, appId: id, name: "E2EJni", mode, ffi: true, android: { jars: [jar] },
    extraFiles: { "android-log.ts": text("android-log.ts") } });
  try {
    installAndStart(app.apk, id);
    waitLog(lines => lines.includes("end") || undefined, "end", { seconds: 90 });
    const lines = logLines().slice(0, -1);
    keep(`jni ${name} ${mode}.log`, lines.join("\n") + "\n");
    return lines;
  } finally {
    stopApp(id);
    app.cleanup();
  }
}

for (const mode of ["dev", "release"]) {
  test(`the tour (${mode})`, { skip }, async () => {
    const want = text("tour.expected").trimEnd().split("\n");
    // the class library of Android throws it at another place than that of the JDK
    want[want.indexOf("where it was thrown: java.lang.NumberFormatException.forInputString")] = "where it was thrown: java.lang.Integer.parseInt";
    assert.deepEqual(await run("tour.ts", mode, "flush();\n"), want);
  });
  test(`services, the main thread and a receiver that is extended (${mode})`, { skip }, async () => {
    const lines = await run("android.ts", mode);
    console.log(`# ${afterPrefix("time ")(lines)} (${mode})`);
    assert.deepEqual(lines.filter(l => !l.startsWith("time ")), [
      "a service: the screen is on",
      "another one: it has sensors",
      'the thread of the program: true, thread: "main": true',
      "a receiver: ping in lith.ffi.BroadcastReceiver_…",
    ]);
  });
}

test("an interface proxy survives hidden default methods on Android", { skip }, async () => {
  const main = join(dir, "lifecycle.ts");
  writeFileSync(main, `import { jni } from "lith:ffi";
import { application, log } from "./android-log.js";
const Application = jni.find("android.app.Application");
const Callbacks = jni.find("android.app.Application$ActivityLifecycleCallbacks");
const app = application.as("android.app.Application");
const unreg = Application.method("unregisterActivityLifecycleCallbacks", { arguments: ["android.app.Application$ActivityLifecycleCallbacks"], return: "void" });
const cb = Callbacks.implement({
  onActivityCreated: { arguments: ["android.app.Activity", "android.os.Bundle?"], return: "void", timeout: 0, call(a, b) { a.close(); b?.close(); } },
  onActivityStarted: { arguments: ["android.app.Activity"], return: "void", timeout: 0, call(a) { a.close(); } },
  onActivityResumed: { arguments: ["android.app.Activity"], return: "void", timeout: 0, call(a) { a.close(); } },
  onActivityPaused: {
    arguments: ["android.app.Activity"], return: "void", timeout: 0,
    call(a) { a.close(); log("paused"); unreg(app, cb); cb.close(); log("end"); },
  },
  onActivityStopped: { arguments: ["android.app.Activity"], return: "void", timeout: 0, call(a) { a.close(); } },
  onActivitySaveInstanceState: { arguments: ["android.app.Activity", "android.os.Bundle"], return: "void", timeout: 0, call(a, b) { a.close(); b.close(); } },
  onActivityDestroyed: { arguments: ["android.app.Activity"], return: "void", timeout: 0, call(a) { a.close(); } },
}).ref();
Application.method("registerActivityLifecycleCallbacks", { arguments: ["android.app.Application$ActivityLifecycleCallbacks"], return: "void" })(app, cb);
log("ready");
`);
  const id = "dev.typelith.e2ejni.lifecycle";
  const old = ["accelerometer_rotation", "user_rotation"].map(k => [k, shell("settings", "get", "system", k).trim()]);
  const app = await buildApk({ pkgDir: PKG, mainTs: main, appId: id, name: "E2EJniLifecycle", mode: "dev", ffi: true,
    extraFiles: { "android-log.ts": text("android-log.ts") } });
  try {
    installAndStart(app.apk, id);
    waitLog(ls => ls.includes("ready") || undefined, "ready", { seconds: 60 });
    shell("settings", "put", "system", "accelerometer_rotation", "0");
    shell("settings", "put", "system", "user_rotation", "1");
    await new Promise(r => setTimeout(r, 1500));
    shell("input", "keyevent", "KEYCODE_HOME");
    waitLog(ls => ls.includes("end") || undefined, "end", { seconds: 30 });
    assert.ok(logLines().includes("paused"), "onActivityPaused ran after configuration change");
  } finally {
    for (const [k, v] of old) shell("settings", "put", "system", k, v);
    stopApp(id);
    app.cleanup();
  }
});
test("every type, callers on other threads, and what is released", { skip }, async () => {
  const want = text("cases.expected").trimEnd().split("\n");
  assert.match(want.splice(0, 4).join(), /^no VM: .*,no Java: .*,twice: .*,an option: /); // there is a VM from the start
  want[want.indexOf("the main thread of Android: main of Android")] = "the main thread of Android: main"; // the real one
  assert.deepEqual(await run("cases.ts", "dev", "setTimeout(flush, 2000);\n"), want);
});

test("a widget of the home screen that TypeScript draws, with the application not running", { skip }, async () => {
  const id = "dev.typelith.e2ewidget", widget = name => readFileSync(join(JNI, "widget", name), "utf8");
  const app = await buildApk({ pkgDir: PKG, mainTs: join(JNI, "widget/main.ts"), appId: id, name: "E2EWidget", mode: "release", ffi: true,
    extraEntries: { clock: join(JNI, "widget/clock.ts") },
    extraFiles: Object.fromEntries(["res/layout/clock.xml", "res/xml/clock.xml"].map(f => [f, widget(f)])),
    android: { resources: "res", receivers: [{ entry: "clock", actions: ["android.appwidget.action.APPWIDGET_UPDATE"], metadata: { "android.appwidget.provider": "@xml/clock" } }] } });
  try {
    installAndStart(app.apk, id);
    assert.equal(waitLog(afterPrefix("asked: "), "asked"), "true");
    const add = findUiCenter(/<node[^>]*text="Add (?:automatically|to home screen)"[^>]*>/i);
    assert.ok(add, "the home screen asks whether to take the widget");
    shell("input", "tap", String(add.x), String(add.y));
    waitLog(lines => lines.some(l => l.startsWith("widget: ")) || undefined, "the first drawing");
    shell("input", "keyevent", "KEYCODE_HOME");

    const pids = () => shell("pgrep", "-f", id).trim().split("\n").filter(Boolean);
    const stop = () => { shell("su", "0", "am", "kill", id); for (const pid of pids()) shell("su", "0", "kill", "-9", pid); until(() => pids().length === 0 || undefined, "no process of the application is left"); };
    const update = () => {
      adb("logcat", "-b", "all", "-c"); // the starts of processes are in a buffer of their own
      assert.match(shell("su", "0", "am", "broadcast", "-a", "android.appwidget.action.APPWIDGET_UPDATE", "-n", `${id}/lith.receivers.clock`), /Broadcast completed/);
      return waitLog(afterPrefix("widget: "), "widget");
    };
    const times = [];
    for (let i = 0; i < 5; i++) {
      stop();
      assert.equal(update(), "TypeScript was here 1 time");
      const at = line => Number(/^\s*(\d+\.\d+)/.exec(line)[1]) * 1000, log = adb("logcat", "-d", "-v", "epoch", "-b", "events,main").stdout.split("\n");
      times.push(Math.round(at(log.find(l => l.includes("widget: "))) - at(log.find(l => l.includes("am_proc_start") && l.includes(id + ":clock")))));
    }
    assert.ok(Math.max(...times) < 10_000, `${times} ms: Android waits 10 seconds for a receiver`);
    assert.equal(pids().length, 1, "only the process of the receiver was started");
    assert.equal(update(), "TypeScript was here 2 times", "a second one comes to the same program");
    const shown = findUiCenter(/<node[^>]*text="TypeScript was here 2 times"[^>]*>/);
    assert.ok(shown, "the home screen shows it");
    console.log(`# from the start of the process to the update: ${times.join(", ")} ms`);
    keep("jni widget.png", spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }).stdout);
  } finally {
    stopApp(id);
    app.cleanup();
  }
});

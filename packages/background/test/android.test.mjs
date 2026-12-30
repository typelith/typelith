import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  adb, appPid, buildApk, installAndStart, launch, logLines, registerDriftTest, shell, skipReason, stopApp, until, waitLog,
} from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(import.meta.dirname, "..");
const APP = "dev.typelith.e2ebg";
const TASK = APP + ":task";
registerDriftTest(test, assert, PKG);

const line = text => waitLog(lines => lines.includes(text) || undefined, text);
function command(...args) {
  const result = adb("shell", "cmd", "jobscheduler", ...args);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}
function run(job) {
  assert.match(command("run", "-f", APP, String(job)), /running job/i);
}
function finished(job, failed) {
  const message = `finished ${job} failed=${failed}`;
  until(() => adb("logcat", "-d", "-s", "LapisJob:I").stdout.includes(message) || undefined, message);
  until(() => !appPid(TASK) || undefined, "the job process exited");
}

for (const mode of ["dev", "release"]) {
  test(`Android wakes a stopped program, aborts work beside a live window and retries failures (${mode})`, { skip: skipReason() }, async () => {
    const root = join(PKG, "test/android");
    const built = await buildApk({
      pkgDir: PKG, mainTs: join(root, "background-main.tsx"), appId: APP, name: "E2EBackground", mode,
      backgroundTasks: ["sync", "stop", "throw"].map((name, i) => ({
        id: APP + "." + name, entry: i === 0 ? "sync-worker" : "controlled", kind: "refresh", androidJobId: 1042 + i,
      })),
      extraEntries: { "sync-worker": join(root, "sync-worker.ts"), controlled: join(root, "controlled.ts") },
    });
    try {
      installAndStart(built.apk, APP);
      line("scheduled");
      // force-stop cancels scheduled jobs. Make the process killable and kill it without marking the package stopped.
      shell("input", "keyevent", "KEYCODE_HOME");
      until(() => {
        shell("am", "kill", APP);
        return !appPid(APP) || undefined;
      }, "the application was killed");
      assert.equal(appPid(TASK), "");
      adb("logcat", "-c");
      run(1042);
      line("wrote " + APP + ".sync");
      finished(1042, false);
      assert.equal(appPid(APP), "");
      assert.ok(!logLines().includes("scheduled"));
      const removed = adb("shell", "cmd", "jobscheduler", "get-job-state", APP, "1042");
      assert.match(removed.stdout + removed.stderr, /unknown|not found|no such|could not find/i);

      launch(APP);
      line("file " + APP + ".sync");
      const window = appPid(APP);
      assert.ok(window);
      run(1043);
      line("waiting " + APP + ".stop");
      const task = appPid(TASK);
      assert.ok(task && task !== window);
      shell("input", "tap", "160", "300");
      line("clicked");
      assert.equal(appPid(TASK), task);
      const stop = /\bstop\s+\[/.test(shell("cmd", "jobscheduler", "help")) ? "stop" : "timeout";
      command(stop, APP, "1043");
      line("aborted true");
      until(() => !appPid(TASK) || undefined, "aborted process exited");
      assert.match(command("get-job-state", APP, "1043"), /waiting|pending|ready|active/i);
      assert.equal(appPid(APP), window);

      run(1044);
      line("throwing");
      finished(1044, true);
      assert.match(command("get-job-state", APP, "1044"), /waiting|pending|ready|active/i);
      assert.equal(appPid(APP), window);
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

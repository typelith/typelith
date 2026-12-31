// @lapisui/notifications/foreground on Android: the service, its notification and every way it ends, read from the system.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, apiLevel, appPid, buildApk, findUiCenter, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eforeground";

const TIMEOUT = ["activity_manager", "data_sync_fgs_timeout_duration"];
test("a foreground service keeps the process, and ends by its button, the application or the time limit", { skip: skipReason() || (apiLevel < 35 ? "NOT RUN: emulator below API 35 (dataSync time limit)" : false) }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/foreground-main.tsx"), appId: APP, name: "E2EForeground", mode: "release",
    extraFiles: { "foreground-worker.ts": readFileSync(join(PKG, "test/android/foreground-worker.ts"), "utf8") } });
  const service = () => {
    const text = shell("dumpsys", "activity", "services", APP);
    return /lith\.lapis\.LapisService/.test(text) ? { foreground: /isForeground=true/.test(text), type: parseInt(/types=(?:0x)?(\w+)/.exec(text)?.[1] ?? "", 16) } : undefined;
  };
  const notice = () => shell("dumpsys", "notification", "--noredact").split(/\n(?=\s*NotificationRecord\()/).filter(r => r.includes(`pkg=${APP} `))
    .map(r => ({ title: /android\.title=String \((.*)\)/.exec(r)?.[1], stop: /"Stop"/.test(r) }));
  // Android posts a notice some time after it was asked to, and lists it twice meanwhile: as posted and as on its way.
  const shows = (want, what) => {
    let last;
    try { until(() => isDeepStrictEqual(last = notice(), want) || undefined, what); } catch { assert.deepEqual(last, want, what); }
  };
  const line = text => waitLog(ls => ls.includes(text) || undefined, text);
  try {
    installAndStart(built.apk, APP, { before: () => { adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS"); } });
    line("first started");
    assert.deepEqual(service(), { foreground: true, type: 16 }, "connectedDevice");
    shows([{ title: "2 agents working", stop: true }], "the first notice");
    line("second UNSUPPORTED_OPTION");
    // Back at the root ends a program; with the service running it only leaves the screen.
    const pid = appPid(APP);
    const activity = () => /ActivityRecord\{\w+/.exec(shell("dumpsys", "activity", "activities").split("\n").find(l => l.includes(`${APP}/lith.lapis.LapisActivity`)) ?? "")?.[0];
    const shown = activity();
    assert.ok(shown);
    shell("input", "keyevent", "KEYCODE_BACK");
    until(() => !/topResumedActivity=.*/.exec(shell("dumpsys", "activity", "activities"))?.[0].includes(APP) || undefined, "the application left the screen");
    line("updated");
    assert.equal(appPid(APP), pid);
    assert.equal(activity(), shown, "the activity is in the background, not closed");
    shows([{ title: "1 agent working", stop: true }], "the update takes its place");
    shell("sleep", "2");
    const score = Number(shell("cat", `/proc/${appPid(APP)}/oom_score_adj`));
    assert.ok(score <= 200, `in the background the process stays perceptible, not cached: ${score}`);

    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    let stop = findUiCenter(/<node[^>]*text="Stop"[^>]*>/i, 3);
    if (!stop) {
      const expand = findUiCenter(/<node[^>]*resource-id="android:id\/expand_button"[^>]*>/, 3);
      if (expand) shell("input", "tap", String(expand.x), String(expand.y));
      stop = findUiCenter(/<node[^>]*text="Stop"[^>]*>/i, 5);
    }
    if (process.env.LITH_SHOTS) {
      mkdirSync(process.env.LITH_SHOTS, { recursive: true });
      writeFileSync(join(process.env.LITH_SHOTS, "foreground.png"), spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }).stdout);
    }
    assert.ok(stop, "the notification has the Stop button");
    adb("shell", "device_config", "put", ...TIMEOUT, "4000");
    // In front again before the press: the program starts the next service right after it.
    shell("cmd", "statusbar", "collapse");
    shell("am", "start", "-n", `${APP}/lith.lapis.LapisActivity`);
    shell("sleep", "1");
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    stop = findUiCenter(/<node[^>]*text="Stop"[^>]*>/i, 3) ?? stop;
    shell("input", "tap", String(stop.x), String(stop.y));
    line("first ended user");
    shell("cmd", "statusbar", "collapse");
    line("own started");
    assert.equal(service()?.type, 1, "dataSync");
    shows([{ title: "2 agents working", stop: true }], "an update after the end posted nothing");
    line("own ended app");
    line("limited started");
    shell("input", "keyevent", "KEYCODE_HOME"); // in front the time does not count
    line("limited ended timeout");
    until(() => (service() === undefined && notice().length === 0) || undefined, "the service and its notification are gone");
    assert.ok(appPid(APP), "the application goes on");
    line("waiting");
    line("background SYSTEM_POLICY");
  } finally {
    adb("shell", "device_config", "delete", ...TIMEOUT);
    shell("cmd", "statusbar", "collapse");
    stopApp(APP);
    built.cleanup();
  }
});

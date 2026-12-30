// @lapisui/notifications/foreground on Android: the service, its notification and every way it ends, read from the system.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { adb, apiLevel, appPid, buildApk, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eforeground";
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-foreground.sh", stem: "android-foreground" });

test("only /foreground declares the service and its permissions", () => {
  const { modules } = JSON.parse(readFileSync(join(PKG, "lith-native.json"), "utf8"));
  for (const [key, m] of Object.entries(modules)) {
    assert.equal(/FOREGROUND_SERVICE|LapisService/.test(JSON.stringify(m.requires)), key === "src/gen/android-foreground.gen.ts", key);
  }
});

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
  const line = text => waitLog(ls => ls.includes(text) || undefined, text);
  try {
    installAndStart(built.apk, APP, { before: () => { adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS"); } });
    line("first started");
    assert.deepEqual(service(), { foreground: true, type: 16 }, "connectedDevice");
    assert.deepEqual(notice(), [{ title: "2 agents working", stop: true }]);
    line("second UNSUPPORTED_OPTION");
    // Back at the root ends a program; with the service running it only leaves the screen.
    const pid = appPid(APP);
    shell("input", "keyevent", "KEYCODE_BACK");
    until(() => !/topResumedActivity=.*/.exec(shell("dumpsys", "activity", "activities"))?.[0].includes(APP) || undefined, "the application left the screen");
    line("updated");
    assert.equal(appPid(APP), pid);
    assert.deepEqual(notice(), [{ title: "1 agent working", stop: true }]);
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
    assert.deepEqual(notice(), [{ title: "2 agents working", stop: true }], "an update after the end posted nothing");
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

test("an update with an icon that is still being read does not overtake the one after it", async () => {
  const state = { titles: [] };
  const { startForeground } = await importWithStubs(new URL("../src/host/foreground/android.ts", import.meta.url), {
    "../../gen/android-foreground.gen.js": `export const LapisService = { reserve(listen) { state.listen = listen; return 1; },
      start() { state.listen("started"); }, update(app, token, stop, id, title) { state.titles.push(title); }, stop() {}, cancelReservation() {} };`,
    "./android-bridge.js": "export const foregroundApplicationContext = () => ({});",
    "../icon.js": "export const iconBytes = async icon => { await new Promise(resolve => setTimeout(resolve, 20)); return new Uint8Array(); };",
  }, state);
  const service = await startForeground({ type: "dataSync", stopTitle: "Stop", notification: { id: "n", title: "0" } });
  await Promise.all([service.update({ id: "n", title: "1", icon: {} }), service.update({ id: "n", title: "2" })]);
  assert.deepEqual(state.titles, ["1", "2"]);
});

// Each JNI handle is a global reference, and a process has 51200: a notice that is shown again and again keeps none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { adb, appPid, buildApk, installAndStart, shell, skipReason, stopApp, until, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { screenshot } from "./android-ui.mjs";

const PKG = resolve(import.meta.dirname, "..");

test("a notice shown again keeps no handle", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?handles", import.meta.url), `
    export const live = new Set();
    const plain = { getImportance: 3, areNotificationsEnabled: true, checkSelfPermission: 0, createNotificationChannel: undefined, notifyStringIntNotification: undefined };
    const object = name => {
      const it = new Proxy({}, { get: (_, method) => method === "then" ? undefined : method === "close" ? async () => { live.delete(it); } : (...args) => {
        if (!live.has(it) || args.some(a => a !== null && typeof a === "object" && !(a instanceof Uint8Array) && !live.has(a))) throw Error(name + "." + method + ": closed");
        return method in plain ? plain[method] : object(name + "." + method);
      } });
      live.add(it);
      return it;
    };
    const app = object("app");
    live.app = app;
    const make = name => new Proxy({}, { get: () => (...args) => object(name) });
    export const applicationContext = () => app, Build_VERSION = { SDK_INT: () => 34 }, R_drawable = { ic_dialog_info: () => 1 };
    export const LapisHost = { permissionAsked: () => true }, LapisReceiver = { notificationPendingIntent: () => object("pending"), requireAuthentication() {} };
    export const Icon = make("Icon"), Notification_Action_Builder = make("Action"), Notification_BigTextStyle = make("Style"), Notification_Builder = make("Builder"), NotificationChannel = make("Channel"), RemoteInput_Builder = make("Input");`);
  await host.show({ id: "a", title: "t", body: "b", ongoing: true, progress: 0.5, actions: [{ id: "x", title: "X", authenticationRequired: true }, { id: "r", title: "R", replyPlaceholder: "…" }],
    icon: { mimeType: "image/png", openStream: async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]).stream() } });
  assert.equal(fixture.live.size, 1, "all but the application's Context");
  await assert.rejects(host.createChannel({ id: "", name: "n", importance: "default" }), { code: "UNSUPPORTED_OPTION" });
});

test("the application's Context is asked for once", async () => {
  const { androidApplication } = await importWithStubs(new URL("../../bindgen-android/src/index.ts", import.meta.url), {
    "lith:native:jni": `export const Jni = {}, JniListener = {};`,
  }, {});
  let asked = 0, app;
  const context = androidApplication(() => {}, () => { asked++; return app; });
  assert.throws(context, { code: "UNSUPPORTED_OS" });
  app = {};
  for (let i = 0; i < 3; i++) assert.equal(context(), app);
  assert.equal(asked, 2);
});

test("on a device a thousand refreshes leave no global reference behind, and the last one is shown", { skip: skipReason() }, async t => {
  const appId = "dev.typelith.e2ehandles";
  /** From the runtime's own dump of the process ("JNI: CheckJNI is on; globals=123 (plus 4 weak)"). */
  const globals = () => {
    const dump = shell("su", "0", "debuggerd", "-j", appPid(appId)), found = /\bglobals=(\d+)/.exec(dump);
    assert.ok(found, "the runtime tells its global references: " + dump.slice(0, 300));
    return Number(found[1]);
  };
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/refresh-main.ts"), appId, name: "E2EHandles", mode: "release" });
  try {
    installAndStart(built.apk, appId, { before: () => { adb("shell", "pm", "grant", appId, "android.permission.POST_NOTIFICATIONS"); } });
    waitLog(lines => lines.includes("warm") || undefined, "warm");
    const before = globals();
    waitLog(lines => lines.includes("refreshed") || undefined, "refreshed", { seconds: 180 });
    const after = globals();
    t.diagnostic(`global references: ${before}, after 1000 refreshes ${after}`);
    const record = until(() => shell("dumpsys", "notification", "--noredact").split(/\n(?=\s*NotificationRecord\()/).find(r => r.includes(`pkg=${appId} `) && r.includes("android.title=String (Step 1000)")), "the last refresh is posted");
    assert.match(record, /android\.progress=Integer \(1000\)/);
    assert.match(record, /"Stop"[^]*"Reply"/);
    shell("cmd", "statusbar", "expand-notifications");
    shell("sleep", "1");
    screenshot("refreshed");
    assert.ok(after <= before + 20, `${before} global references, ${after} after 1000 refreshes`);
  } finally {
    shell("cmd", "statusbar", "collapse");
    stopApp(appId);
    built.cleanup();
  }
});

// @lapisui/notifications on Android, what needs no device: see android-handles.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a notice shown again keeps no handle", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?handles", import.meta.url), `
    export const live = new Set();
    const plain = { getImportance: 3, areNotificationsEnabled: true, createNotificationChannel: undefined, notify: undefined, cancel: undefined };
    const object = name => {
      const it = new Proxy({}, { get: (_, method) => {
        if (method === "then") return undefined;
        if (method === "close" || method === Symbol.dispose) return () => { live.delete(it); };
        if (method === "as") return () => object(name + ".as");
        return (...args) => {
          if (!live.has(it) || args.some(a => a !== null && typeof a === "object" && !(a instanceof Uint8Array) && !live.has(a))) throw Error(name + "." + String(method) + ": closed");
          return method in plain ? plain[method] : object(name + "." + String(method));
        };
      } });
      live.add(it);
      return it;
    };
    const app = object("app");
    live.app = app;
    const make = name => new Proxy({}, { get: () => (...args) => object(name) });
    export class NotificationManager {
      constructor(svc) { this._svc = svc; }
      areNotificationsEnabled() { return this._svc.areNotificationsEnabled(); }
      createNotificationChannel(c) { return this._svc.createNotificationChannel(c); }
      getNotificationChannel(id) { return this._svc.getNotificationChannel(id); }
      notify(t, i, n) { return this._svc.notify(t, i, n); }
      cancel(t, i) { return this._svc.cancel(t, i); }
      close() { this._svc.close(); }
      [Symbol.dispose]() { this.close(); }
    }
    export const application = () => app;
    export const systemService = () => object("svc");
    export const hasPermission = () => true, permissionAsked = () => true, requestPermissions = async () => {};
    export const Build_VERSION = { SDK_INT: 34 }, R_drawable = { ic_dialog_info: 1 };
    export const LapisReceiver = { notificationPendingIntent: () => object("pending"), requireAuthentication() {} };
    export const LapisReceiver_InteractionListener = {};
    export const Icon = make("Icon"), Notification_Action_Builder = make("Action"), Notification_BigTextStyle = make("Style"), Notification_Builder = make("Builder"), NotificationChannel = make("Channel"), RemoteInput_Builder = make("Input");
  `);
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

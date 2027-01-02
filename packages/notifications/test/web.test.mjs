import { test } from "node:test";
import assert from "node:assert/strict";
import * as notices from "../src/host/web.ts";
import * as push from "../src/host/push/web.ts";
import { icon, notIcon } from "./icon-source.ts";

test("requires explicit grant and refuses to discard channel or action semantics", async () => {
  const shown = [];
  globalThis.Notification = class {
    static permission = "default";
    static requestPermission() { return this.permission = "granted"; }
    constructor(title, options) { shown.push([title, options]); }
    close() { shown.push('closed'); }
  };
  const notice = { id: "1", title: "Hi", body: "Hello" };
  assert.equal(await notices.permission.get(), "prompt");
  await assert.rejects(notices.show(notice), { code: "PERMISSION_DENIED" });
  assert.equal(await notices.permission.request(), "granted");
  await notices.show(notice);
  await assert.rejects(notices.show({ ...notice, channelId: "news" }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(notices.show({ ...notice, actions: [{ id: "a", title: "Reply" }] }),
    { code: "UNSUPPORTED_OPTION" });
  const locked = { id: "a", title: "Allow", authenticationRequired: true };
  await assert.rejects(notices.show({ ...notice, actions: [locked, { id: "b", title: "B" }] }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(shown, [["Hi", { body: "Hello", tag: "1", data: { id: "1" } }]]);
  await assert.rejects(notices.show({ ...notice, progress: 0.5 }), { code: "UNSUPPORTED_OPTION" });
  await notices.cancel("never shown");
  assert.equal(shown.length, 1);
  await notices.cancel("1");
  assert.equal(shown[1], "closed");
  assert.equal(await notices.canRequireAuthentication(), false);
  await notices.show({ ...notice, id: "2", actions: [locked] });
  assert.deepEqual(shown[2], ["Hi", { body: "Hello", tag: "2", data: { id: "2" } }], "without the button");
  const feed = notices.interactions();
  await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
  const aborted = notices.interactions({ signal: AbortSignal.abort() });
  assert.equal((await aborted[Symbol.asyncIterator]().next()).done, true);
});

test("push retains subscription encryption keys and unregisters", async () => {
  const keys = { auth: "a", p256dh: "b" };
  let removed = false;
  navigator.serviceWorker = { getRegistration: async () => ({ active: {}, pushManager: {
    subscribe(options) {
      assert.deepEqual(options, { userVisibleOnly: true, applicationServerKey: Uint8Array.of(1) });
      return { endpoint: "https://example.org", toJSON: () => ({ keys }) };
    },
    getSubscription: () => ({ unsubscribe: () => removed = true }),
  } }) };
  assert.deepEqual(await push.register({ applicationServerKey: Uint8Array.of(1) }),
    { provider: "web", endpoint: "https://example.org", keys });
  await push.unregister();
  assert.equal(removed, true);
});

test("the icon goes along as a data URL, and only a PNG is one", async () => {
  delete navigator.serviceWorker;
  const shown = [];
  globalThis.Notification = class {
    static permission = "granted";
    constructor(title, options) { shown.push(options.icon); }
  };
  await notices.show({ id: "1", title: "Hi", icon });
  assert.deepEqual(Buffer.from(await (await fetch(shown[0])).arrayBuffer()), Buffer.from(await new Response(await icon.openStream()).arrayBuffer()));
  await assert.rejects(notices.show({ id: "1", title: "Hi", icon: notIcon }), { code: "UNSUPPORTED_OPTION" });
});

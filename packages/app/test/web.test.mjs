import { getEventListeners } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as app from "../src/host/web.ts";
import * as dialog from "../src/host/dialog/web.ts";

test("web identity, directories and unsupported native actions", async () => {
  assert.deepEqual(await app.info(), { id: null, packaging: "web" });
  await assert.rejects(app.dirs(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(app.openSettings(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(app.autostart.get(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(app.autostart.set(true), { code: "UNSUPPORTED_OS" });
  await assert.rejects(app.singleInstance(), { code: "UNSUPPORTED_OS" });
  delete globalThis.window;
  const noQueue = app.launches();
  await assert.rejects(noQueue[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
  const preAborted = app.launches({ signal: AbortSignal.abort() });
  assert.deepEqual(await preAborted[Symbol.asyncIterator]().next(), { done: true, value: undefined });
});

test("web launches() reads PWA launchQueue, enforces single reader, and preserves unread launches", async t => {
  let consumer;
  globalThis.window = {
    launchQueue: { setConsumer(fn) { consumer = fn; } },
  };
  t.after(() => { delete globalThis.window; });
  const handle = { name: "note.txt", async getFile() { return new File(["hello"], "note.txt"); } };

  const f1 = app.launches();
  assert.equal(typeof consumer, "function");
  consumer({ targetURL: "https://app.example/open?x=1", files: [handle] });
  consumer({ targetURL: "https://app.example/second", files: [] });

  // Second concurrent reader rejects on first read (not synchronously) with SYSTEM_POLICY.
  const f2 = app.launches();
  await assert.rejects(f2[Symbol.asyncIterator]().next(), { code: "SYSTEM_POLICY" });

  const first = (await f1[Symbol.asyncIterator]().next()).value;
  assert.deepEqual(first.args, []);
  assert.deepEqual(first.urls, ["https://app.example/open?x=1"]);
  assert.equal(first.files.length, 1);
  assert.equal(first.files[0].name, "note.txt");
  assert.equal(await new Response(await first.files[0].openStream()).text(), "hello");
  await first.files[0].close();
  await assert.rejects(first.files[0].openStream(), { name: "AbortError" });
  await f1.close();

  // Closing f1 leaves the unread second launch for the next reader.
  const f3 = app.launches();
  const second = (await f3[Symbol.asyncIterator]().next()).value;
  assert.deepEqual(second.urls, ["https://app.example/second"]);
  assert.deepEqual(second.files, []);
  await f3.close();
});

test("badge update and clear use distinct browser operations", async () => {
  const calls = [];
  navigator.setAppBadge = n => calls.push(n);
  navigator.clearAppBadge = () => calls.push(null);
  await app.setBadge(4);
  await app.setBadge(null);
  await assert.rejects(app.setBadge(-1), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(calls, [4, null]);
});

test("aborting locale subscription settles pending read and detaches listeners", async () => {
  globalThis.window = new EventTarget();
  const controller = new AbortController();
  const feed = app.watchLocale({ signal: controller.signal });
  assert.ok((await app.locale()).language);
  const pending = feed[Symbol.asyncIterator]().next();
  controller.abort();
  assert.equal((await pending).done, true);
  await feed[Symbol.asyncDispose]();
  assert.equal(getEventListeners(window, "languagechange").length, 0);
  assert.equal(getEventListeners(window, "focus").length, 0);
});

test("a locale subscription keeps the last change nobody has read, and ignores an event without a change", async t => {
  globalThis.window = new EventTarget();
  let language = "en-US";
  t.mock.method(Intl.DateTimeFormat.prototype, "resolvedOptions", () => ({ locale: language, timeZone: "UTC", hour12: false }));
  const feed = app.watchLocale();
  const change = (to, event) => {
    language = to;
    window.dispatchEvent(new Event(event));
  };
  change("en-US", "focus");
  change("de-AT", "languagechange");
  change("ja-JP", "focus");
  const reader = feed[Symbol.asyncIterator]();
  assert.equal((await reader.next()).value.language, "ja-JP");
  await feed.close();
  assert.equal((await reader.next()).done, true);
});

test("dialog and safe external launch", async () => {
  const calls = [];
  globalThis.window = {
    alert: msg => calls.push(msg), confirm: () => true,
    open: () => ({ location: { replace: href => calls.push(href) } }),
  };
  await dialog.alert("hello");
  assert.equal(await dialog.confirm("ok?"), true);
  assert.equal(await app.openUrl("https://example.org"), true);
  assert.equal(await app.openUrl("spotify:track:1"), true);
  for (const url of ["javascript:void(0)", " \n JavaScript:void(0)", "FILE:///etc/passwd", "content://x/1", "\u0001intent://x", "data:text/html,x", "not a url"]) {
    await assert.rejects(app.openUrl(url), { code: "UNSUPPORTED_OPTION" }, JSON.stringify(url));
  }
  assert.deepEqual(calls, ["hello", "https://example.org/", "spotify:track:1"]);
});

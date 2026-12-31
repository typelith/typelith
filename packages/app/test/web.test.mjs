import { getEventListeners } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as app from "../src/host/web.ts";

test("web identity, directories and unsupported native actions", async () => {
  assert.deepEqual(await app.info(), { id: null, packaging: "web" });
  assert.equal(await app.dirs(), null);
  await assert.rejects(app.openSettings(), { code: "UNSUPPORTED_OS" });
  assert.equal(await app.autostartStatus(), "unsupported");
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
  await app.alert("hello");
  assert.equal(await app.confirm("ok?"), true);
  assert.equal(await app.openUrl("https://example.org"), true);
  assert.equal(await app.openUrl("spotify:track:1"), true);
  for (const url of ["javascript:void(0)", " \n JavaScript:void(0)", "FILE:///etc/passwd", "content://x/1", "\u0001intent://x", "data:text/html,x", "not a url"]) {
    await assert.rejects(app.openUrl(url), { code: "UNSUPPORTED_OPTION" }, JSON.stringify(url));
  }
  assert.deepEqual(calls, ["hello", "https://example.org/", "spotify:track:1"]);
});

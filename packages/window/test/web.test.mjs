import { test } from "node:test";
import assert from "node:assert/strict";
import { currentWindow } from "../src/host/web.ts";
import { openWindow } from "../src/host/web/web.ts";

function setup() {
  const child = Object.assign(new EventTarget(), {
    document: {}, location: { replace(href) { this.href = href; } },
    close() { this.closed = true; },
  });
  globalThis.window = Object.assign(new EventTarget(), {
    location: new URL("https://app.example/start"), document: {},
    open(...args) { child.args = args; return child; },
    focus() { this.focused = true; },
    close() { assert.fail("borrowed window closed"); },
  });
  return child;
}

test("borrowed handle, independent subscriptions and release", async () => {
  setup();
  const win = currentWindow();
  assert.equal(await win.setCaptureProtection(true), "unsupported");
  await win.setTitle("Inbox");
  assert.equal(window.document.title, "Inbox");
  await assert.rejects(win.activate(), { code: "UNSUPPORTED_OPTION" }, "a page cannot ask for attention");
  assert.equal(window.focused, undefined);
  await win.activate({});
  assert.equal(window.focused, true);
  const feed = win.events();
  const pending = feed[Symbol.asyncIterator]().next();
  await feed.close();
  assert.equal((await pending).done, true);
  const iter = win.events()[Symbol.asyncIterator]();
  for (const type of ["focus", "resize", "blur"]) {
    window.dispatchEvent(new Event(type));
    assert.deepEqual((await iter.next()).value, { type });
  }
  await win.close();
  assert.deepEqual((await iter.next()).value, { type: "closed" });
  assert.equal((await iter.next()).done, true);
  await assert.rejects(win.setTitle("late"), { code: "SYSTEM_POLICY" });
});

test("same-origin popup applies options and closes on disposal", async () => {
  const child = setup();
  const win = await openWindow({ kind: "normal", route: "/detail", width: 320, height: 240, title: "Detail" });
  await win[Symbol.asyncDispose]();
  await win.close();
  assert.deepEqual(child.args, ["about:blank", "_blank", "width=320,height=240"]);
  assert.equal(child.location.href, "https://app.example/detail");
  assert.equal(child.opener, null);
  assert.equal(child.document.title, "Detail");
  assert.equal(child.closed, true);
});

test("browser policy and unavailable desktop options are explicit", async () => {
  setup();
  window.open = () => null;
  for (const options of [{ route: "https://other.example" }, { route: "javascript:void(0)" },
    { kind: "panel" }, { kind: "popover" }, { width: -1 }]) {
    await assert.rejects(openWindow(options), { code: "UNSUPPORTED_OPTION" });
  }
  await assert.rejects(openWindow(), { code: "SYSTEM_POLICY" });
});

test("user closing a popup ends its event feed", { timeout: 3000 }, async () => {
  const child = setup();
  const win = await openWindow();
  try {
    const iter = win.events()[Symbol.asyncIterator]();
    const pending = iter.next();
    child.close();
    assert.deepEqual((await pending).value, { type: "closed" });
    assert.equal((await iter.next()).done, true);
  } finally { await win.close(); }
});

test("user closing during navigation cancels the request", async () => {
  const child = setup();
  child.location.replace = () => child.close();
  await assert.rejects(openWindow({ route: "/inbox" }), { code: "USER_CANCELLED" });
});

test("beforeunload asks synchronously and closing after confirmation bypasses the guard", async () => {
  const child = setup();
  const win = await openWindow();
  try {
    let calls = 0;
    const off = win.onCloseRequested(request => {
      calls++;
      assert.equal(request.type, "close-requested");
      request.preventDefault();
      assert.equal(request.defaultPrevented, true);
    });
    const stream = win.events()[Symbol.asyncIterator]();
    assert.equal(child.dispatchEvent(new Event("beforeunload", { cancelable: true })), false);
    const event = (await stream.next()).value;
    assert.equal(event.defaultPrevented, true);
    assert.equal(child.closed, undefined);
    off();
    assert.equal(child.dispatchEvent(new Event("beforeunload", { cancelable: true })), true);
    const late = (await stream.next()).value;
    late.preventDefault();
    assert.equal(late.defaultPrevented, false);
    await win.close();
    assert.equal((await stream.next()).value.type, "closed");
    assert.equal(calls, 1);
  } finally { await win.close(); }
});

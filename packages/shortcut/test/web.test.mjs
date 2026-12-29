import { test } from "node:test";
import assert from "node:assert/strict";
import { registerShortcut } from "../src/host/web.ts";

globalThis.HTMLElement = class extends EventTarget {};
globalThis.window = new HTMLElement();

function press(overrides = {}) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "k", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...overrides,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

test("exact chord, IME, repeat and text filtering, unregister and feed lifetime", async () => {
  let calls = 0;
  const reg = await registerShortcut("Ctrl+K", () => calls++);
  assert.equal(reg.effectiveAccelerator, "Ctrl+K");
  const feed = reg.changes();
  const pending = feed[Symbol.asyncIterator]().next();
  for (const option of [{ key: "j" }, { shiftKey: true }, { ctrlKey: false }, { repeat: true }, { isComposing: true }]) {
    assert.equal(press(option), false);
  }
  assert.equal(press(), true);
  window.tagName = "INPUT";
  assert.equal(press(), false);
  delete window.tagName;
  await reg[Symbol.asyncDispose]();
  assert.equal((await pending).done, true);
  await reg.close();
  assert.equal(press(), false);
  assert.equal(calls, 1);
});

test("closing a watcher does not unregister the shortcut", async () => {
  const reg = await registerShortcut("Ctrl+Space", () => {}, { allowInTextInput: true });
  const feed = reg.changes();
  const pending = feed[Symbol.asyncIterator]().next();
  await feed.close();
  assert.equal((await pending).done, true);
  window.isContentEditable = true;
  assert.equal(press({ key: " " }), true);
  delete window.isContentEditable;
  await reg.close();
});

test("global and malformed shortcuts are rejected", async () => {
  await assert.rejects(registerShortcut("K", () => {}, { scope: "global" }), { code: "UNSUPPORTED_OPTION" });
  for (const chord of ["", "Ctrl+", "Ctrl", "Ctrl+Ctrl+K", "Unknown+K", "Cmd+K", "Command+K", "Super+K", "Control+K", "Option+K"]) {
    await assert.rejects(registerShortcut(chord, () => {}), { code: "UNSUPPORTED_OPTION" }, chord);
  }
});

test("returning a pending changes iterator releases its watcher", async () => {
  const reg = await registerShortcut("Ctrl+K", () => {});
  const iter = reg.changes()[Symbol.asyncIterator]();
  const pending = iter.next();
  assert.equal((await iter.return()).done, true);
  assert.equal((await pending).done, true);
  await reg.close();
});

test("the key has the names it has on the desktops, and \"+\" is a key", async () => {
  for (const [accelerator, key] of [["Ctrl+Esc", "Escape"], ["Ctrl+Return", "Enter"], ["Ctrl+Left", "ArrowLeft"], ["Ctrl++", "+"]]) {
    let calls = 0;
    const reg = await registerShortcut(accelerator, () => calls++);
    press({ key });
    assert.equal(calls, 1, accelerator);
    await reg.close();
  }
});

// @lapisui/shortcut on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { META_ALT_ON, META_CTRL_ON, META_META_ON, META_SHIFT_ON, parseAndroidAccelerator } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("parseAndroidAccelerator maps modifiers and keys accurately", () => {
  assert.deepEqual(parseAndroidAccelerator("Ctrl+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.deepEqual(parseAndroidAccelerator("Meta+Shift+P"), { keyCode: 44, metaState: META_META_ON | META_SHIFT_ON });
  assert.deepEqual(parseAndroidAccelerator("Alt+Space"), { keyCode: 62, metaState: META_ALT_ON });
  assert.deepEqual(parseAndroidAccelerator("F5"), { keyCode: 135, metaState: 0 });
  assert.throws(() => parseAndroidAccelerator("Ctrl+Ctrl+A"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl+UnknownKey"), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(parseAndroidAccelerator("Cmd+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Command+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Super+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Control+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.throws(() => parseAndroidAccelerator("Option+K"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl++"), { code: "UNSUPPORTED_OPTION" });
});

test("open pushes packed table to LapisActivity with timeout: 0 hit callback, populates panel, and clears on close", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=table", import.meta.url), `
    export const updates = [];
    export let listener = null, provider = null, nextOwner = 1;
    export const LapisActivity = {
      async setShortcuts(owner, table, l, p) {
        const token = owner !== 0 ? owner : nextOwner++;
        updates.push([token, [...table]]);
        listener = l;
        provider = p;
        return table.length === 0 ? 0 : token;
      },
    };
    export const LapisActivity_ShortcutListener = {
      implement(methods, timeout) {
        return { methods, timeout, closed: false, reffed: false, ref() { this.reffed = true; return this; }, close() { this.closed = true; } };
      },
    };
    export const LapisActivity_ShortcutProvider = {
      implement(methods, timeout) {
        return { methods, timeout, closed: false, close() { this.closed = true; } };
      },
    };
    export const ArrayList = {
      create() { const items = []; return { items, add(x) { items.push(x); return true; }, close() {}, [Symbol.dispose]() {} }; },
    };
    export const KeyboardShortcutInfo = {
      create(label, keyCode, meta) { return { label, keyCode, meta, close() {}, [Symbol.dispose]() {} }; },
    };
    export const KeyboardShortcutGroup = {
      create(label, list) { return { label, items: [...list.items], close() {}, [Symbol.dispose]() {} }; },
    };
  `);

  const reg = await host.open("Ctrl+K", { title: "Quick Find", allowInTextInput: true });
  assert.equal(reg.accelerator, "Ctrl+K");
  const presses = reg.presses();
  assert.deepEqual(fixture.updates, [[1, [1, 39, META_CTRL_ON, 1]]]);
  assert.equal(fixture.listener.timeout, 0);
  assert.equal(fixture.listener.reffed, true);

  fixture.listener.methods.onShortcut(1);
  assert.deepEqual(await presses.next(), { done: false, value: undefined });

  const ac = new AbortController();
  const scoped = reg.presses({ signal: ac.signal });
  const waitScoped = scoped.next();
  ac.abort();
  assert.equal((await waitScoped).done, true);

  const groups = [];
  fixture.provider.methods.onProvideKeyboardShortcuts({ add(g) { groups.push(g); return true; }, close() {}, [Symbol.dispose]() {} });
  assert.deepEqual(groups.map(g => ({ label: g.label, items: g.items.map(i => [i.label, i.keyCode, i.meta]) })), [
    { label: "App Shortcuts", items: [["Quick Find", 39, META_CTRL_ON]] },
  ]);

  const prevListener = fixture.listener, prevProvider = fixture.provider;
  const endPress = presses.next();
  await reg.close();
  assert.equal((await endPress).done, true);
  assert.deepEqual(fixture.updates, [[1, [1, 39, META_CTRL_ON, 1]], [1, []]]);
  assert.equal(fixture.listener, null);
  assert.equal(fixture.provider, null);
  assert.equal(prevListener.closed, true);
  assert.equal(prevProvider.closed, true);
});

test("two isolates register and close shortcuts under distinct owners without clobbering each other", async () => {
  const shared = globalThis.__lithShortcutOwners = { next: 1, groups: new Map() };
  const stub = `
    const shared = globalThis.__lithShortcutOwners;
    export const LapisActivity = {
      async setShortcuts(owner, table, listener, provider) {
        const key = owner !== 0 ? owner : shared.next++;
        if (table.length === 0) { shared.groups.delete(key); return 0; }
        shared.groups.set(key, { table: [...table], listener, provider });
        return key;
      },
    };
    export const LapisActivity_ShortcutListener = {
      implement: methods => ({ methods, ref() { return this; }, close() {} }),
    };
    export const LapisActivity_ShortcutProvider = {
      implement: methods => ({ methods, close() {} }),
    };
    export const ArrayList = { create: () => ({ add() {}, close() {}, [Symbol.dispose]() {} }) };
    export const KeyboardShortcutInfo = { create: () => ({ close() {}, [Symbol.dispose]() {} }) };
    export const KeyboardShortcutGroup = { create: () => ({ close() {}, [Symbol.dispose]() {} }) };
  `;
  const { host: a } = await androidHost(new URL("../src/host/android.ts?isolate=a", import.meta.url), stub);
  const { host: b } = await androidHost(new URL("../src/host/android.ts?isolate=b", import.meta.url), stub);
  const regA = await a.open("Ctrl+K");
  const regB = await b.open("Ctrl+L");
  assert.equal(shared.groups.size, 2);
  await regB.close();
  assert.equal(shared.groups.size, 1);
  assert.deepEqual([...shared.groups.values()][0].table, [1, 39, META_CTRL_ON, 0]);
  await regA.close();
  assert.equal(shared.groups.size, 0);
});

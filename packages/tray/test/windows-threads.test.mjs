// The threads behind @lapisui/tray on Windows, with the system stubbed: a native callback slot is never given back, so an icon that is
// closed leaves its thread, window procedure and window class to the next one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const icon = { name: "i.png", mimeType: "image/png", size: png.length, replay: "reopen", openStream: async () => new Blob([png]).stream() };

test("icons that follow one another share a thread, icons at the same time do not", async () => {
  const state = { threads: [], refs: 0 };
  const { open } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:worker": `export class Worker {
      listeners = { message: new Set(), error: new Set(), exit: new Set() };
      constructor() { state.threads.push(this); this.hwnd = String(state.threads.length); }
      on(event, listener) { this.listeners[event].add(listener); return this; }
      off(event, listener) { this.listeners[event].delete(listener); return this; }
      ref() { state.refs++; } unref() { state.refs--; }
      emit(event, value) { for (const listener of [...this.listeners[event]]) listener(value); }
      postMessage(data) { setTimeout(() => {
        this.emit("message", { type: "ready", error: data.tooltip === "bad" ? 5 : 0, hwnd: this.hwnd });
        if (data.tooltip === "bad") this.emit("message", { type: "closed" });
      }); } }`,
    "../gen/windows.gen.js": `export const PostMessageW = (hwnd, message) => { setTimeout(() => state.threads[Number(hwnd) - 1].emit("message", { type: "closed" })); return 1; };`,
    "@typelith/bindgen-windows/win32": `export const NativeBlock = {};`,
  }, state);
  for (let i = 0; i < 20; i++) {
    const tray = await open({ icon });
    const events = tray.events()[Symbol.asyncIterator]();
    if (i === 0) {
      const caller = new AbortController();
      const bySignal = tray.events({ signal: caller.signal })[Symbol.asyncIterator]();
      const waiting = bySignal.next();
      caller.abort();
      assert.equal((await waiting).done, true);
      state.threads[0].emit("message", { type: "restored", error: 5 });
      const waits = new Promise(resolve => setTimeout(resolve, 1000, { done: false }).unref());
      assert.equal((await Promise.race([events.next(), waits])).done, true, "an icon that did not come back after the taskbar restarted has no more events");
    }
    await Promise.all([tray.close(), tray.close()]);
    assert.equal((await events.next()).done, true, "its events end with it");
  }
  assert.deepEqual([state.threads.length, state.refs], [1, 0]);
  await assert.rejects(open({ icon, tooltip: "bad" }), { code: "INTERNAL" });
  assert.deepEqual([state.threads.length, state.refs], [1, 0], "an icon that did not come gives its thread back too");
  const both = await Promise.all([open({ icon }), open({ icon })]);
  assert.deepEqual([state.threads.length, state.refs], [2, 2]);
  await Promise.all(both.map(tray => tray.close()));
  assert.deepEqual([state.threads.length, state.refs], [2, 0]);
  const lost = await open({ icon }), left = lost.events()[Symbol.asyncIterator](), thread = state.threads.find(t => t.listeners.error.size > 0);
  thread.emit("error", new Error("nothing caught this"));
  assert.equal((await left.next()).done, true, "the events end with an error of the thread");
  const next = await Promise.all([open({ icon }), open({ icon })]);
  assert.deepEqual([state.threads.length, thread.listeners.error.size], [3, 0], "no icon gets a thread that failed");
  await Promise.all(next.map(tray => tray.close()));
  assert.ok(state.threads.every(t => Object.values(t.listeners).every(listeners => listeners.size === 0)));
});

test("the thread keeps its window procedure and its class for the next icon", async () => {
  const state = { log: [], replies: [], titles: [], callbacks: 0, quit: false, icons: 0 };
  await importWithStubs(new URL("../src/host/windows-tray-thread.ts", import.meta.url), {
    "lith:worker": `export const parentPort = { postMessage(m) { state.replies.push([m.type, m.error]); }, on(event, listener) { state.show = listener; } };`,
    "lith:ffi": `export class FfiCallback { pointer = BigInt(40 + ++state.callbacks); constructor(type, run) { state.proc = run; } close() { state.log.push("callback closed"); } }
      export const toBuffer = () => new Uint8Array(0);`,
    "lith:process": `export const sleepSync = ms => { state.slept = (state.slept ?? 0) + ms; };`,
    "@typelith/bindgen-windows/win32": `const none = () => 0; export const NativeBlock = { of: () => ({ address: 1n, free() {} }) }, wide = text => text, lastError = () => 5,
      hiWord = none, loWord = value => Number(value & 0xffffn), readI32 = none, readU32 = none, signedWord = none, writePointer = none, writeU32 = none, writeWideField = none;`,
    "../gen/windows.gen.js": `
      const at = new Proxy({}, { get: () => ({ offset: 0 }) }), type = { size: 8, fields: at }, none = () => 1;
      export const MSG = type, NOTIFYICONDATAW = type, NOTIFYICONIDENTIFIER = type, RECT = type, WNDCLASSEXW = type, NOTIFY_ICON_MESSAGE = { NIM_ADD: 0, NIM_DELETE: 2 };
      export const AppendMenuW = (menu, flags, id, text) => { state.titles.push(text); return 1; }, CreatePopupMenu = none, DefWindowProcW = none, DestroyMenu = none, DispatchMessageW = none, GetDpiForMonitor = none,
        GetModuleHandleW = () => 1n, MonitorFromRect = none, PostMessageW = none, RegisterWindowMessageW = none, SetForegroundWindow = none, SetThreadDpiAwarenessContext = none,
        Shell_NotifyIconGetRect = none, TrackPopupMenuEx = none, TranslateMessage = none,
        CreateIconFromResourceEx = () => { state.icons++; return 9n; }, DestroyIcon = () => { state.icons--; return 1; },
        RegisterClassExW = () => { state.log.push("register"); return 1; }, CreateWindowExW = (style, name) => { state.log.push(name); return 5n; },
        Shell_NotifyIconW = message => message === 0 && (state.refuse || state.busy-- > 0) ? 0 : 1, PostQuitMessage = () => { state.quit = true; },
        DestroyWindow = hwnd => { state.proc(hwnd, 0x0002, 0n, 0n); return 1; },
        // The first message that arrives is WM_CLOSE
        GetMessageW = () => { if (!state.quit) state.proc(5n, 0x0010, 0n, 0n); state.quit = false; return 0; };`,
  }, state);
  const data = { icon: png, tooltip: "t", menu: [], menuOnLeftClick: false };
  state.show(data);
  state.refuse = true;
  state.show(data);
  state.refuse = false;
  state.show(data);
  assert.deepEqual(state.replies, [["ready", 0], ["closed", 0], ["ready", 5], ["closed", 0], ["ready", 0], ["closed", 0]]);
  assert.deepEqual(state.log, ["register", "LithLapisTray41", "LithLapisTray41", "LithLapisTray41"]);
  assert.deepEqual([state.callbacks, state.icons, state.quit], [1, 0, false], "one callback, no icon left, no WM_QUIT left for the next loop");
  // TaskbarCreated (the registered message is 1 here) while the new taskbar is not ready yet
  state.busy = 2;
  state.proc(5n, 1, 0n, 0n);
  assert.deepEqual(state.replies.at(-1), ["restored", 0]);
  assert.ok(state.slept > 0);
  // a context menu: a single & in a title is not an underline
  state.show({ ...data, menu: [{ id: "a", title: "Save & quit" }] });
  state.proc(5n, 0x8001, 0n, 0x7bn);
  assert.deepEqual(state.titles, ["Save && quit"]);
});

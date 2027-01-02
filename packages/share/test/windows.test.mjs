// @lapisui/share on Windows: invokes real WinRT IDataTransferManagerInterop (GetForWindow +
// ShowShareUIForWindow + deferred DataRequested callback) in the VM's interactive console session.
// Built and run in both dev and release modes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
& $exe
# Dismiss the Share host popup if it stays open after the short-lived test process exits
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.SendKeys]::SendWait('{ESC}')
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/share invokes real IDataTransferManagerInterop on Windows (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/share-main.ts"), "share", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 240);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.deepEqual(lines, [
      "can-empty false",
      "can-text true",
      "can-url true",
      `result {"status":"indeterminate","channel":"sheet","target":null}`,
      "repeated 20",
      "empty-err UNSUPPORTED_OPTION",
    ]);
  });
}

/** The STA share thread with Win32 and wincom/winrt stubbed; `state.send(req)` runs one share and resolves to its reply. */
async function shareThread(state) {
  Object.assign(state, { now: 0n, peeks: 0, log: [], callbacks: 0, classes: [], closedSubs: 0 });
  await importWithStubs(new URL("../src/host/windows-share-thread.ts", import.meta.url), {
    "lith:worker": `export const parentPort = { postMessage(m) { state.resolve?.(m); }, on(event, listener) { state.send = (data) => new Promise(resolve => { state.resolve = resolve; listener(data); }); } };`,
    "lith:ffi": `
      const disp = () => ({ close() {}, [Symbol.dispose]() {} });
      export class FfiCallback { pointer = BigInt(++state.callbacks); closed = false; constructor(signature, call) { (state.fns ??= []).push(call); } close() { this.closed = true; } }
      export const wincom = { fromPointer: () => disp() };
      export const winrt = { fromPointer: () => disp() };`,
    "@typelith/bindgen-windows/win32": `
      const block = () => ({ address: 1n, free() {} });
      export const NativeBlock = { of: block }, guid = () => new Uint8Array(16), lastError = () => 0,
        readPointer = () => 1n, wide = (text) => text, writePointer = () => {}, writeU32 = () => {};`,
    "../gen/windows.gen.js": `
      const at = { offset: 0 };
      export const MSG = { size: 48 }, WNDCLASSEXW = { size: 80, fields: { cbSize: at, lpfnWndProc: at, hInstance: at, lpszClassName: at } };
      export const CreateWindowExW = (style, name) => { state.classes.push(name); return 5n; }, DefWindowProcW = () => 0n, GetModuleHandleW = () => 1n,
        RegisterClassExW = () => { state.log.push("register"); return 1; }, SetForegroundWindow = () => 1, ShowWindow = () => 1,
        TranslateMessage = () => 1, RoInitialize = () => state.roInitHr ?? 0, RoGetActivationFactory = () => 0,
        WindowsCreateString = () => 0, WindowsDeleteString = () => 0,
        GetTickCount64 = () => { state.now += 50n; return state.now; },
        PeekMessageW = () => { state.peeks++; if (!(state.queue[0] <= state.now)) return 0; state.queue.shift(); return 1; },
        DispatchMessageW = () => { state.log.push("dispatch"); return 0n; }, DestroyWindow = () => { state.log.push("destroy"); return 1; };`,
    "../gen/windows-com.gen.js": `
      export const IDataTransferManagerInterop = { from: () => ({
        getForWindow: () => 2n,
        showShareUIForWindow() {
          if (state.invokeOnShow) state.handler?.(null, {});
        },
        close() {}, [Symbol.dispose]() {},
      }) };`,
    "../gen/windows-winrt.gen.js": `
      const disp = (x = {}) => ({ ...x, close() {}, [Symbol.dispose]() {} });
      export class DataTransferManager {
        constructor() {}
        onDataRequested(handler) {
          state.handler = handler;
          return { close() { state.closedSubs++; }, [Symbol.dispose]() { this.close(); } };
        }
        close() {} [Symbol.dispose]() {}
      }
      export const DataRequestedEventArgs = { $of: (x) => x && disp({
        request: disp({
          getDeferral: () => disp({ complete() {} }),
          data: disp({ properties: disp({ title: "" }), setText() {}, setWebLink() {} }),
        }),
      }) };
      export const Uri = { createUri: (url) => { if (state.failing === "uri") throw new Error("Uri failed: " + url); return disp(); } };`,
  }, state);
  return state;
}

test("the share thread yields while idle and keeps its window until the last message is dispatched", async () => {
  const state = await shareThread({ queue: [0n, 100n], invokeOnShow: true });
  assert.deepEqual(await state.send({ title: "t" }), { ok: true, dataRequested: true });
  assert.ok(state.peeks <= 10, `${state.peeks} polls: the idle loop spins`);
  assert.deepEqual(state.log, ["register", "dispatch", "dispatch", "destroy"]);
  assert.equal(state.closedSubs, 1);
});

test("a second share takes no more callbacks and no second window class", async () => {
  const state = await shareThread({ queue: [], invokeOnShow: true });
  const callbacks = state.callbacks;
  for (const title of ["one", "two"]) {
    assert.deepEqual(await state.send({ title }), { ok: true, dataRequested: true });
  }
  assert.equal(state.callbacks, callbacks);
  assert.equal(callbacks, 1);
  assert.deepEqual(state.log, ["register", "destroy", "destroy"]);
  assert.equal(state.classes[0], state.classes[1]);
  assert.match(state.classes[0], /^LithLapisShareHost\d+$/, "a name that no earlier thread of the process has registered");
});

test("shares use one thread, one at a time, that does not keep the process; one that ended is replaced", async () => {
  const state = { threads: [], refs: 0, running: 0 };
  const { share } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:worker": `export class Worker {
      listeners = { message: new Set(), error: new Set(), exit: new Set() };
      constructor() { state.threads.push(this); }
      on(event, listener) { this.listeners[event].add(listener); return this; }
      off(event, listener) { this.listeners[event].delete(listener); return this; }
      ref() { state.refs++; } unref() { state.refs--; }
      emit(event, value) { for (const listener of this.listeners[event]) listener(value); }
      postMessage(data) {
        if (++state.running > 1) throw new Error("two at a time");
        setTimeout(() => { state.running--; if (data.title === "end") this.emit("exit", 1); else this.emit("message", { ok: true, dataRequested: true }); });
      } }`,
  }, state);
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => share({ title: "t" + i })));
  assert.equal(results.length, 20);
  assert.deepEqual([state.threads.length, state.refs], [1, 0]);
  assert.ok(Object.values(state.threads[0].listeners).every(l => l.size === 0), "no listener stays");
  await assert.rejects(share({ title: "end" }), { code: "INTERNAL" });
  assert.equal((await share({ title: "again" })).status, "indeterminate");
  assert.equal(state.threads.length, 2);
});

test("a share that Windows never asked the data of is a failure, and a bad payload is refused the same everywhere", async () => {
  const state = { reply: { ok: true, dataRequested: false } };
  const { canShare, prepare, share } = await importWithStubs(new URL("../src/host/windows.ts?answers", import.meta.url), {
    "lith:worker": `export class Worker { on(event, listener) { if (event === "message") this.message = listener; return this; } off() { return this; } ref() {} unref() {}
      postMessage() { setTimeout(() => this.message(state.reply)); } }`,
  }, state);
  await assert.rejects(share({ text: "x" }), { code: "INTERNAL" });
  assert.equal(canShare({ url: "not a url" }), false);
  assert.equal(canShare({ url: "https://example.org/" }), true);
  const prepared = await prepare({ text: "x" });
  await prepared.close();
  await assert.rejects(share(prepared), { code: "UNSUPPORTED_OPTION" });
});

test("a link Windows cannot take fails the share instead of leaving it out", async () => {
  const state = await shareThread({ queue: [], invokeOnShow: true, failing: "uri" });
  const reply = await state.send({ title: "t", url: "https://example.org/" });
  assert.equal(reply.ok, false);
  assert.match(reply.error ?? "", /Uri/);
});

test("RoInitialize failure is reported", async () => {
  const failedInit = await shareThread({ queue: [], roInitHr: -2147417850 });
  const initReply = await failedInit.send({ title: "t" });
  assert.equal(initReply.ok, false);
  assert.match(initReply.error ?? "", /RoInitialize failed: 0x80010106/);
});

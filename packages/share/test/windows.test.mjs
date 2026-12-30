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

/** The share thread with the platform stubbed; `state.share(data)` sends it a request and gives its reply. */
async function shareThread(state) {
  Object.assign(state, { now: 0n, peeks: 0, log: [], callbacks: 0, classes: [] });
  await importWithStubs(new URL("../src/host/windows-share-thread.ts", import.meta.url), {
    "lith:process": `export const sleepSync = (ms) => { state.now += BigInt(ms); state.log.push("sleep"); };`,
    "lith:worker": `export const parentPort = { postMessage(m) { state.reply = m; }, on(event, listener) { state.share = (data) => { listener(data); return state.reply; }; } };`,
    "lith:ffi": `
      export class FfiCallback { pointer = BigInt(++state.callbacks); closed = false; constructor(signature, call) { (state.fns ??= []).push(call); (state.cbs ??= []).push(this); } close() { this.closed = true; } }
      export const fromPointer = () => (...args) => state.onCall ? state.onCall(...args) : 0, toBuffer = (pointer, size) => new Uint8Array(size);`,
    "@typelith/bindgen-windows/win32": `
      const block = (size) => { const b = { address: 1n, freed: false, view: () => new Uint8Array(size), free() { this.freed = true; } }; (state.blocks ??= []).push(b); return b; };
      export const NativeBlock = { alloc: block, of: () => block(0) }, guid = () => new Uint8Array(16), lastError = () => 0, readPointer = () => 1n,
        wide = (text) => text, writePointer = () => {}, writeU32 = () => {};`,
    "../gen/windows-winrt.winrt.gen.js": `export const WINRT_MEMBERS = new Proxy({}, { get: () => ({ iid: "", slot: 1, params: [{ delegate: "" }] }) });`,
    "../gen/windows.gen.js": `
      const at = { offset: 0 };
      export const MSG = { size: 48 }, WNDCLASSEXW = { size: 80, fields: { cbSize: at, lpfnWndProc: at, hInstance: at, lpszClassName: at } };
      export const CreateWindowExW = (style, name) => { state.classes.push(name); return 5n; }, DefWindowProcW = () => 0n, GetModuleHandleW = () => 1n,
        RegisterClassExW = () => { state.log.push("register"); return 1; }, SetForegroundWindow = () => 1, ShowWindow = () => 1,
        TranslateMessage = () => 1, RoGetActivationFactory = () => state.failing === "uriFactory" && state.named === "Windows.Foundation.Uri" ? -1 : 0, RoInitialize = () => state.roInitHr ?? 0,
        WindowsCreateString = (text) => { state.named = text; return 0; }, WindowsDeleteString = () => 0,
        GetTickCount64 = () => ++state.now, // a loop that never sleeps still ends, and is then counted
        PeekMessageW = () => { state.peeks++; if (!(state.queue[0] <= state.now)) return 0; state.queue.shift(); return 1; },
        DispatchMessageW = () => { state.log.push("dispatch"); if (state.failing) state.fns[4](0n, 0n, 9n); return 0n; }, DestroyWindow = () => { state.log.push("destroy"); return 1; };`,
  }, state);
  return state;
}

test("the share thread sleeps while idle and keeps its window until the last message is dispatched", async () => {
  const state = await shareThread({ queue: [5n, 2600n] });
  assert.deepEqual(state.share({ title: "t", text: "x" }), { ok: true, dataRequested: false });
  const sleeps = state.log.filter((x) => x === "sleep").length;
  assert.ok(sleeps > 0 && state.peeks <= sleeps + 2, `${state.peeks} polls for ${sleeps} sleeps: the idle loop spins`);
  assert.deepEqual(state.log.filter((x) => x !== "sleep"), ["register", "dispatch", "dispatch", "destroy"]);
});

test("a second share takes no more callbacks and no second window class", async () => {
  const state = await shareThread({ queue: [] });
  const callbacks = state.callbacks;
  for (const title of ["one", "two"]) assert.equal(state.share({ title }).ok, true);
  assert.equal(state.callbacks, callbacks);
  assert.deepEqual(state.log.filter((x) => x !== "sleep"), ["register", "destroy", "destroy"]);
  assert.equal(state.classes[0], state.classes[1]);
  assert.match(state.classes[0], /^LithLapisShareHost\d+$/, "a name that no earlier thread of the process has registered");
});

test("shares use one thread, one at a time, that does not keep the process; one that ended is replaced", async () => {
  const state = { threads: [], refs: 0, open: 0 };
  const { share } = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:worker": `export class Worker {
      listeners = { message: new Set(), error: new Set(), exit: new Set() };
      constructor() { state.threads.push(this); }
      on(event, listener) { this.listeners[event].add(listener); return this; }
      off(event, listener) { this.listeners[event].delete(listener); return this; }
      ref() { state.refs++; } unref() { state.refs--; }
      emit(event, value) { for (const listener of this.listeners[event]) listener(value); }
      postMessage(data) {
        if (++state.open > 1) throw new Error("two at a time");
        setTimeout(() => { state.open--; if (data.title === "end") this.emit("exit", 1); else this.emit("message", { ok: true, dataRequested: true }); });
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
  const { canShare, prepare, share } = await importWithStubs(new URL("../src/host/windows.ts?answers", import.meta.url), {
    "lith:worker": `export class Worker { on(event, listener) { if (event === "message") this.message = listener; return this; } off() { return this; } ref() {} unref() {}
      postMessage() { setTimeout(() => this.message({ ok: true, dataRequested: false })); } }`,
  }, {});
  await assert.rejects(share({ text: "x" }), { code: "INTERNAL" });
  assert.equal(canShare({ url: "not a url" }), false);
  assert.equal(canShare({ url: "https://example.org/" }), true);
  const prepared = await prepare({ text: "x" });
  await prepared.close();
  await assert.rejects(share(prepared), { code: "UNSUPPORTED_OPTION" });
});

test("a link Windows cannot take fails the share instead of leaving it out", async () => {
  const state = await shareThread({ queue: [1n] });
  state.failing = "uriFactory";
  assert.match(state.share({ title: "t", url: "https://example.org/" }).error ?? "", /Uri/);
});

test("RoInitialize failure is reported and a COM handler held past timeout is only freed once refCount reaches 0", async () => {
  const failedInit = await shareThread({ queue: [], roInitHr: -2147417850 });
  const initReply = failedInit.share({ title: "t" });
  assert.equal(initReply.ok, false);
  assert.match(initReply.error ?? "", /RoInitialize failed: 0x80010106/);

  const state = await shareThread({ queue: [] });
  // fns: [0]=wndproc, [1]=cbQI, [2]=cbAddRef, [3]=cbRelease, [4]=cbInvoke
  const firstHandlerCbs = state.cbs.slice(1, 5);
  const firstVtbl = state.blocks[0];
  const firstObj = state.blocks[1];
  // Simulate COM AddRef during add_DataRequested and NOT releasing before timeout/drain completes.
  assert.equal(state.fns[2](1n), 2);
  assert.deepEqual(state.share({ title: "timed-out" }), { ok: true, dataRequested: false });
  // Shell still holds 1 reference (our base ref dropped: 2 -> 1), so vtable and callbacks MUST stay alive!
  assert.equal(firstVtbl.freed, false);
  assert.equal(firstObj.freed, false);
  assert.ok(firstHandlerCbs.every((cb) => !cb.closed));

  // Next share allocates a fresh handler without reusing the still-held one.
  assert.deepEqual(state.share({ title: "next" }), { ok: true, dataRequested: false });
  assert.equal(state.callbacks, 9);

  // Now Windows shell finally calls Release() on the retired first handler -> refCount hits 0 and frees it.
  assert.equal(state.fns[3](1n), 0);
  assert.equal(firstVtbl.freed, true);
  assert.equal(firstObj.freed, true);
  assert.ok(firstHandlerCbs.every((cb) => cb.closed));
});

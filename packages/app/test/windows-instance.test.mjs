// The single instance on Windows with its kernel objects in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const names = "ACTCTXW, ActivateActCtx, AllowSetForegroundWindow, CoInitializeEx, CoUninitialize, CreateActCtxW, DeactivateActCtx, GetLocaleInfoEx, GetTempPathW, GetUserDefaultLocaleName, ILCreateFromPathW, ILFree, ReleaseActCtx, SHOpenFolderAndSelectItems";
/** `state.gaps`: how often the pipe is not there when it is opened. */
const load = state => importWithStubs(new URL("../src/host/windows-extra.ts", import.meta.url), {
  "lith:worker": `
    export class Worker {
      #on = {};
      constructor(url, options) { state.pipe = options.workerData.pipeName; state.worker = this; queueMicrotask(() => this.#on.message({ type: "ready", error: 0 })); }
      on(event, call) { this.#on[event] = call; }
      terminate() { state.terminated = true; return new Promise(() => {}); }
      unref() { state.unref = true; }
      got(text) { if (text === "__LITH_CLOSE__") this.#on.exit(); else this.#on.message({ type: "activation", args: JSON.parse(text).args }); }
    }`,
  "@typelith/bindgen-windows/win32": `
    const view = b => new DataView(b.buffer, b.byteOffset);
    export const wide = text => text, fromWide = String, lastError = () => state.error, readU32 = (b, at) => view(b).getUint32(at, true);
    export const NativeBlock = {}, executableName = () => "app.exe", readPointer = () => 0n, writePointer = () => {}, writeU32 = () => {};`,
  "../gen/windows.gen.js": `
    export const ${names.split(", ").map(name => name + " = () => 0").join(", ")};
    export const GetCurrentProcessId = () => 9, ProcessIdToSessionId = (pid, out) => { new DataView(out.buffer).setUint32(out.byteOffset, state.session ?? 1, true); return 1; };
    export const CreateMutexW = (a, own, name) => { state.error = state.mutexes.has(name) ? 183 : 0; state.mutexes.add(name); return 1n; };
    export const CreateFileW = () => { if (state.denied) { state.error = 5; return (1n << 64n) - 1n; } if (state.gaps-- > 0) { state.error = 2; return (1n << 64n) - 1n; } return 7n; };
    export const WriteFile = (h, bytes, length, written) => { new DataView(written.buffer).setUint32(0, length, true); state.worker.got(new TextDecoder().decode(bytes)); return 1; };
    export const GetNamedPipeServerProcessId = () => 0, FlushFileBuffers = () => 1, CloseHandle = () => 1, ReleaseMutex = () => { state.released = true; return 1; };`,
}, state);

test("a launch and a close that come while the pipe is made anew wait for it", async () => {
  const state = { mutexes: new Set(), gaps: 0 };
  const acquire = (await load(state)).makeSingleInstance(() => "app");
  const first = await acquire();
  const items = first.activations[Symbol.asyncIterator]();
  state.gaps = 3;
  assert.deepEqual(await acquire({ args: ["x"] }), { isPrimary: false });
  assert.deepEqual((await items.next()).value, { args: ["x"] });
  state.gaps = 150;
  await first.close();
  assert.ok(!process.getActiveResourcesInfo().includes("Timeout"), "nothing keeps the program running");
  assert.equal(state.released, true);
});

test("programs whose names have other letters are not one program", async () => {
  const state = { mutexes: new Set(), gaps: 0 };
  const { makeSingleInstance } = await load(state);
  const prefix = "界".repeat(40);
  for (const name of ["笔记", "日历", "a_b", "a~b", "a/b", "plain app-1", prefix, prefix + "A.exe", prefix + "B.exe"]) {
    assert.equal((await makeSingleInstance(() => name)()).isPrimary, true, name);
  }
  assert.ok(state.mutexes.has("Local\\LithSingleInstance_plain app-1"), "a plain name stays as it was");
});

test("close() ends within its time when the pipe refuses it, and lets the program go on meanwhile", async () => {
  const state = { mutexes: new Set(), gaps: 0 };
  const first = await (await load(state)).makeSingleInstance(() => "app")();
  const next = first.activations[Symbol.asyncIterator]().next();
  state.denied = true;
  const start = Date.now();
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 100);
  await first.close();
  clearInterval(timer);
  assert.ok(Date.now() - start < 6000);
  assert.ok(ticks > 20, `other work ran meanwhile: ${ticks}`);
  assert.deepEqual([state.released, state.terminated, state.unref, await next], [true, true, true, { done: true, value: undefined }]);
});

test("two dialogs take turns, so their activation contexts leave in the order they came", async () => {
  const state = { stack: [], next: 0n, early: 0, workers: [] };
  const host = await importWithStubs(new URL("../src/host/windows-extra.ts", import.meta.url), {
    "lith:fs": "export const writeFileSync = () => {}, unlinkSync = () => {}, existsSync = () => false;",
    "lith:worker": `export class Worker { #on = {}; constructor() { state.workers.push(() => this.#on.message({ ok: true, accepted: true })); } on(e, f) { this.#on[e] = f; } }`,
    "@typelith/bindgen-windows/win32": `
      export const wide = text => text, fromWide = () => "C:\\\\t", lastError = () => 0, readU32 = () => 0, executableName = () => "app.exe";
      export const NativeBlock = { of: () => ({ free() {} }) }, writePointer = () => {}, writeU32 = () => {};
      export const readPointer = b => new DataView(b.buffer).getBigUint64(0, true);`,
    "../gen/windows.gen.js": `
      export const ${names.split(", ").filter(n => !/actctx/i.test(n)).map(n => n + " = () => 0").join(", ")};
      export const CreateFileW = () => 0n, WriteFile = () => 0, CloseHandle = () => 1, ReleaseMutex = () => 1, CreateMutexW = () => 1n, GetNamedPipeServerProcessId = () => 0, FlushFileBuffers = () => 1;
      export const GetCurrentProcessId = () => 0, ProcessIdToSessionId = () => 1;
      export const ACTCTXW = { size: 64, fields: { cbSize: { offset: 0 }, lpSource: { offset: 8 } } }, CreateActCtxW = () => 1n, ReleaseActCtx = () => {};
      export const ActivateActCtx = (ctx, out) => { const cookie = ++state.next; state.stack.push(cookie); new DataView(out.buffer).setBigUint64(0, cookie, true); return 1; };
      export const DeactivateActCtx = (flags, cookie) => { if (state.stack.at(-1) !== cookie) state.early++; state.stack.splice(state.stack.indexOf(cookie), 1); };`,
  }, state);
  const both = [host.alert("a"), host.confirm("b")];
  for (let shown = 0; shown < 2; shown++) {
    while (state.workers.length === 0) await new Promise(resolve => setImmediate(resolve));
    state.workers.shift()();
  }
  assert.deepEqual(await Promise.all(both), [undefined, true]);
  assert.equal(state.early, 0);
  await assert.rejects(host.revealFile("no\\such\\file"), { code: "UNSUPPORTED_OPTION" });
});

test("an autostart command longer than the Run key takes is refused", async () => {
  const state = { written: 0 };
  const registry = "RegDeleteKeyValueW, RegGetValueW, CoTaskMemFree, GetCurrentPackageFamilyName, GetTempPathW, SHGetKnownFolderPath, ShellExecuteW";
  const host = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "@typelith/bindgen-windows/win32": `
      export const wide = text => text, fromWide = String, readWide = String, lastError = () => 0, readPointer = () => 0n, executableName = () => "app";`,
    "../gen/windows.gen.js": `
      export const ${registry.split(", ").map(n => n + " = () => 2").join(", ")};
      export const FOLDERID_LocalAppData = 0, FOLDERID_RoamingAppData = 0, RegSetKeyValueW = () => { state.written++; return 0; };
      export const GetModuleFileNameW = (m, buffer) => { return 1; };`,
    "./windows-extra.js": "export const alert = 0, beginCompletion = 0, confirm = 0, deepLinks = 0, locale = 0, openItems = 0, requestReview = 0, revealFile = 0, setBadge = 0, watchLocale = 0, makeSingleInstance = () => 0;",
  }, state);
  await assert.rejects(host.setAutostart(true, { args: ["x".repeat(260)] }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(state.written, 0);
});

test("each sign-in session has its own pipe, as it has its own mutex", async () => {
  const pipes = [];
  for (const session of [1, 2]) {
    const state = { mutexes: new Set(), gaps: 0, session };
    const first = await (await load(state)).makeSingleInstance(() => "app")();
    pipes.push(state.pipe);
    await first.close();
  }
  assert.notEqual(pipes[0], pipes[1]);
});

test("windows-single-instance-thread pre-creates overlapping pipe instances with FIRST_PIPE_INSTANCE only on first open", async () => {
  const state = { created: [], open: new Set(), nextHandle: 10n, messages: [], payloads: ['{"args":["--one"]}', "__LITH_CLOSE__"], minOpenDuringRead: Infinity };
  await importWithStubs(new URL("../src/host/windows-single-instance-thread.ts", import.meta.url), {
    "lith:worker": `
      export const workerData = { pipeName: "\\\\\\\\.\\\\pipe\\\\LithSingleInstance_1_app" };
      export const parentPort = { postMessage(m) { state.messages.push(m); }, close() { state.portClosed = true; } };`,
    "@typelith/bindgen-windows/win32": `
      export const wide = (t) => t, lastError = () => 0, readU32 = (b, at) => new DataView(b.buffer, b.byteOffset).getUint32(at, true);`,
    "../gen/windows.gen.js": `
      export function CreateNamedPipeW(_name, openMode, _pipeMode, maxInstances) {
        const h = ++state.nextHandle;
        state.created.push({ h, openMode, maxInstances });
        state.open.add(h);
        return h;
      }
      export function ConnectNamedPipe() { return 1; }
      export function ReadFile(h, buf, _len, readOut) {
        state.minOpenDuringRead = Math.min(state.minOpenDuringRead, state.open.size);
        const key = "read_" + String(h);
        if (state[key]) { new DataView(readOut.buffer).setUint32(0, 0, true); return 1; }
        state[key] = true;
        const bytes = new TextEncoder().encode(state.payloads.shift() ?? "");
        buf.set(bytes, 0);
        new DataView(readOut.buffer).setUint32(0, bytes.length, true);
        return 1;
      }
      export function DisconnectNamedPipe() { return 1; }
      export function CloseHandle(h) { state.open.delete(h); return 1; }`,
  }, state);
  assert.equal(state.created[0].openMode & 0x00080000, 0x00080000, "first pipe uses FILE_FLAG_FIRST_PIPE_INSTANCE");
  assert.equal(state.created[1].openMode & 0x00080000, 0, "subsequent instances omit FILE_FLAG_FIRST_PIPE_INSTANCE");
  assert.equal(state.created[0].maxInstances, 255, "allows multiple concurrent instances");
  assert.ok(state.minOpenDuringRead >= 2, "next pipe instance is already open while reading active client");
  assert.equal(state.open.size, 0, "all pipe handles closed on __LITH_CLOSE__");
  assert.deepEqual(state.messages, [{ type: "ready", error: 0 }, { type: "activation", args: ["--one"] }]);
});

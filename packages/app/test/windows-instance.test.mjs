// The single instance on Windows with its kernel objects in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const names = "AllowSetForegroundWindow, CoInitializeEx, CoUninitialize, GetLocaleInfoEx, GetUserDefaultLocaleName, ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems";
/** `state.gaps`: how often the pipe is not there when it is opened. */
const load = state => importWithStubs(new URL("../src/host/windows-extra.ts", import.meta.url), {
  "./launch-hub.js": true,
  "lith:process": "export const argv = ['node', 'app'];",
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
    export const wide = text => text, fromWide = String, lastError = () => state.error, readU32 = (b, at) => view(b).getUint32(at, true);`,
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
  const mod = await load(state);
  const acquire = mod.makeSingleInstance(() => "app");
  const first = await acquire();
  assert.notEqual(first, null);
  const feed = mod.launches();
  const items = feed[Symbol.asyncIterator]();
  state.gaps = 3;
  assert.equal(await acquire({ args: ["x"] }), null);
  assert.deepEqual((await items.next()).value.args, ["x"]);
  await feed.close();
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
    assert.notEqual(await makeSingleInstance(() => name)(), null, name);
  }
  assert.ok(state.mutexes.has("Local\\LithSingleInstance_plain app-1"), "a plain name stays as it was");
});

test("close() ends within its time when the pipe refuses it, and lets the program go on meanwhile", async () => {
  const state = { mutexes: new Set(), gaps: 0 };
  const first = await (await load(state)).makeSingleInstance(() => "app")();
  assert.notEqual(first, null);
  state.denied = true;
  const start = Date.now();
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 100);
  await first.close();
  clearInterval(timer);
  assert.ok(Date.now() - start < 6000);
  assert.ok(ticks > 20, `other work ran meanwhile: ${ticks}`);
  assert.deepEqual([state.released, state.terminated, state.unref], [true, true, true]);
});

test("the context for a dialog is on its own thread, from before the library is loaded until the dialog is closed", async () => {
  const state = { log: [], replies: [] };
  for (const hr of [0, -1]) {
    await importWithStubs(new URL("../src/host/windows-dialog-thread.ts", import.meta.url), {
      "lith:worker": `export const workerData = { kind: "confirm", title: "app", message: "b" }, parentPort = { postMessage: m => state.replies.push(m), close() {} };`,
      "@typelith/bindgen-windows/win32": `
        export const wide = text => text, readI32 = () => 1, writePointer = () => {}, writeU32 = () => {}, NativeBlock = { of: () => ({ address: 1n, free() {} }) };
        export const fromWide = () => "C:\\\\t", lastError = () => 0, readPointer = () => 7n;`,
      "./windows-common-controls.js": true,
      "lith:fs": "export const writeFileSync = () => {}, unlinkSync = () => {};",
      "../gen/windows.gen.js": `
        export const GetTempPathW = () => 3, ACTCTXW = { size: 56, fields: { cbSize: { offset: 0 }, lpSource: { offset: 8 } } };
        export const CreateActCtxW = () => 5n, ActivateActCtx = () => { state.log.push("enter"); return 1; };
        export const DeactivateActCtx = (flags, cookie) => { state.log.push("leave " + cookie); }, ReleaseActCtx = context => { state.log.push("release " + context); };`,
      "../gen/dialog/windows.gen.js": `
        state.log.push("load");
        export const TASKDIALOGCONFIG = { size: 160, fields: new Proxy({}, { get: () => ({ offset: 0 }) }) }, TASKDIALOG_COMMON_BUTTON_FLAGS = {};
        export const TaskDialogIndirect = () => { state.log.push("show"); return ${hr}; };`,
    }, state);
  }
  assert.deepEqual(state.log, Array(2).fill(["enter", "load", "show", "leave 7", "release 5"]).flat());
  assert.deepEqual(state.replies.map(r => r.ok), [true, false]);
  const extra = await load({ mutexes: new Set(), gaps: 0 });
  await assert.rejects(extra.revealFile("no\\such\\file"), { code: "UNSUPPORTED_OPTION" });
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
    "./windows-extra.js": "export const launches = 0, locale = 0, revealFile = 0, setBadge = 0, watchLocale = 0, makeSingleInstance = () => 0;",
  }, state);
  await assert.rejects(host.autostart.set(true, { args: ["x".repeat(260)] }), { code: "UNSUPPORTED_OPTION" });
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

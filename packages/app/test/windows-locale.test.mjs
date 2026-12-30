import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("on Windows watchLocale tells of a changed setting, once, until it is closed", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const state = { clock: "HH:mm", asked: 0 };
  const names = "ACTCTXW, ActivateActCtx, AllowSetForegroundWindow, CloseHandle, CoInitializeEx, CoUninitialize, CreateActCtxW, CreateFileW, CreateMutexW, DeactivateActCtx, FlushFileBuffers, GetCurrentProcessId, ProcessIdToSessionId, GetNamedPipeServerProcessId, GetTempPathW, ILCreateFromPathW, ILFree, ReleaseActCtx, ReleaseMutex, SHOpenFolderAndSelectItems, WaitNamedPipeW, WriteFile";
  const { watchLocale } = await importWithStubs(new URL("../src/host/windows-extra.ts", import.meta.url), {
    "@typelith/bindgen-windows/win32": `
      export const wide = text => new Uint8Array(Buffer.from(text + "\\0", "utf16le")), fromWide = bytes => Buffer.from(bytes).toString("utf16le").split("\\0")[0];
      export const NativeBlock = {}, executableName = () => "app.exe", lastError = () => 0, readPointer = () => 0n, readU32 = () => 0, writePointer = () => {}, writeU32 = () => {};`,
    "../gen/windows.gen.js": `
      export const ${names.split(", ").map(name => name + " = {}").join(", ")};
      const put = (text, out) => { const b = Buffer.from(text + "\\0", "utf16le"); new Uint8Array(out.buffer, out.byteOffset).set(b); return text.length + 1; };
      export const GetUserDefaultLocaleName = out => put("de-DE", out);
      export const GetLocaleInfoEx = (name, type, out) => { state.asked++; return put(type === 0x79 ? state.clock : "0", out); };`,
  }, state);
  const feed = watchLocale(), items = feed[Symbol.asyncIterator]();
  assert.equal((await items.next()).value.hour24, true);
  const next = items.next();
  t.mock.timers.tick(10_000);
  state.clock = "h:mm tt";
  t.mock.timers.tick(10_000);
  assert.equal((await next).value.hour24, false);
  const last = items.next();
  await feed.close();
  assert.equal((await last).done, true);
  const asked = state.asked;
  t.mock.timers.tick(10_000);
  assert.equal(state.asked, asked);
});

import { compileSource } from "./support/front-end.mjs";
import { verify } from "../../../tests/bindgen/probes.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeWinmd } from "../../../tests/bindgen/winmd/winmd-writer.mjs";
import { methodSig, readWinmd } from "../src/bindgen/windows/winmd-read.ts";
import { emitData, lowerData } from "../src/bindgen/windows/win32-data.ts";
import { emitNative, runBindgen } from "../src/bindgen/cli.ts";

const F = "Windows.Win32.Foundation";
const desc = { module: "Windows.Win32.winmd", types: [
  { kind: "struct", win32: true, ns: F, name: "HWND", attrs: [["NativeTypedef"]], fields: [["Value", { ptr: "void" }]] },
  { kind: "enum", win32: true, ns: F, name: "MODS", underlying: "u32", members: [["MOD_ALT", 1], ["MOD_SHIFT", 4]] },
  { kind: "struct", win32: true, ns: F, name: "INNER", fields: [["a", "u8"], ["b", "u16"]] },
  // u32, (pad 4) HWND, MODS, INNER{u8,(pad),u16}, u8, (pad 7) -> size 40? computed by the x64 rules below
  { kind: "struct", win32: true, ns: F, name: "OUTER", fields: [["id", "u32"], ["h", F + ".HWND"], ["m", F + ".MODS"], ["in", F + ".INNER"], ["tail", "u8"]] },
] };

test("struct layout follows the x64 rules; enums list their members", () => {
  const md = readWinmd(writeWinmd(desc));
  const { decls, rest } = lowerData([md], ["OUTER", "MODS", "Elsewhere"]);
  assert.deepEqual(rest, ["Elsewhere"]);
  const outer = decls[0];
  assert.equal(outer.kind, "struct");
  assert.deepEqual(outer.fields.map(f => [f.name, f.offset, f.size, f.type]), [
    ["id", 0, 4, "uint32"], ["h", 8, 8, "pointer"], ["m", 16, 4, "uint32"], ["in", 20, 4, "INNER"], ["tail", 24, 1, "uint8"]]);
  assert.equal(outer.size, 32);
  assert.equal(outer.align, 8);
  assert.match(emitData(decls), /export const MODS = \{ MOD_ALT: 1, MOD_SHIFT: 4 \} as const;/);
  assert.match(emitData(decls), /export const OUTER = \{ size: 32, align: 8,/);
  assert.deepEqual(lowerData([md], ["MOD_SHIFT"]).decls, [{ kind: "const", name: "MOD_SHIFT", value: 4 }]);
});

test("ELEMENT_TYPE_ARRAY and FNPTR are consumed, not rejected (Win32Metadata fixed arrays, function pointers)", () => {
  // DEFAULT, 2 params, void return; param 0: ARRAY of U2 rank 1 sizes [128] lobounds []; param 1: I4
  const sig = methodSig(Uint8Array.of(0, 2, 0x01, 0x14, 0x07, 1, 1, 0x80, 0x80, 0, 0x08));
  assert.deepEqual(sig.params, [{ k: "array", of: { k: "prim", e: 0x07 }, len: 128 }, { k: "prim", e: 0x08 }]);
  // FNPTR (DEFAULT, 1 param I4, void) followed by U1
  const fp = methodSig(Uint8Array.of(0, 2, 0x01, 0x1b, 0, 1, 0x01, 0x08, 0x05));
  assert.deepEqual(fp.params, [{ k: "other", e: 0x1b }, { k: "prim", e: 0x05 }]);
});

test("a fixed array field is laid out by its one dimension; any other shape is refused", () => {
  const field = (array) => ({ module: "Windows.Win32.winmd", types: [
    { kind: "struct", win32: true, ns: F, name: "S", fields: [["a", array], ["tail", "u32"]] }] });
  const lower = (array) => lowerData([readWinmd(writeWinmd(field(array)))], ["S"]).decls[0];
  const one = lower({ array: "u16", rank: 1, sizes: [6] });
  assert.deepEqual([one.fields.map(f => [f.name, f.offset, f.size]), one.size], [[["a", 0, 12], ["tail", 12, 4]], 16]);
  for (const shape of [{ rank: 2, sizes: [2, 3] }, { rank: 2, sizes: [2] }, { rank: 1, sizes: [] }])
    assert.throws(() => lower({ array: "u16", ...shape }), /one dimension with a size/, JSON.stringify(shape));
});

test("string and floating-point constants keep their values", () => {
  const md = readWinmd(writeWinmd({ module: "Windows.Win32.winmd", types: [
    { kind: "class", win32: true, ns: F, name: "Apis", literals: [["WC_BUTTON", "string", 'But"ton'], ["HALF", "f32", 0.5], ["TENTH", "f64", 0.1]] }] }));
  const { decls } = lowerData([md], ["WC_BUTTON", "HALF", "TENTH"]);
  assert.deepEqual(decls.map((d) => d.value), ['But"ton', 0.5, 0.1]);
  assert.ok(emitData(decls).includes('export const WC_BUTTON = "But\\"ton";'));
});

test("data-only roots write a module with no ffi header and no libraries", async () => {
  const out = new Map();
  runBindgen({ join, mkdirp() {}, stdout() {}, exists: p => p === "x.winmd", resolvePath: p => p,
    readFile: () => writeWinmd(desc), writeFile: (p, d) => out.set(p, d) }, ["winmd", "x.winmd", "--roots", "OUTER,MOD_ALT"]);
  const code = out.get("src/gen/windows.gen.ts");
  assert.doesNotMatch(code, /lith:ffi/);
  assert.match(code, /export const MOD_ALT = 1;/);
  const fe = await compileSource(code);
  assert.deepEqual(fe.moduleFiles.get(fe.program.entryModules[0]).native.requires.libraries, []);
});

// The real system metadata: Win32Metadata (microsoft/win32metadata, MIT) is 24 MB and not vendored. The Windows VM has it at
// C:\lith-tools\winmd; copy it and set LITH_WIN32_WINMD to run this against the real thing.
const real = process.env.LITH_WIN32_WINMD;
const slice = ["CredWriteW", "CredReadW", "CredDeleteW", "CredFree", "CREDENTIALW", "CRED_TYPE_GENERIC", "CRED_PERSIST_LOCAL_MACHINE",
  "RegisterHotKey", "UnregisterHotKey", "HOT_KEY_MODIFIERS", "SHGetKnownFolderPath", "CoTaskMemFree", "FOLDERID_LocalAppData", "FOLDERID_RoamingAppData",
  "OpenClipboard", "CloseClipboard", "EmptyClipboard", "GetClipboardData", "SetClipboardData", "IsClipboardFormatAvailable",
  "GetClipboardSequenceNumber", "CF_UNICODETEXT", "GlobalAlloc", "GlobalLock", "GlobalUnlock", "GlobalFree", "GMEM_MOVEABLE",
  "Shell_NotifyIconW", "NOTIFYICONDATAW", "NOTIFY_ICON_MESSAGE", "ShellExecuteW", "SetWindowDisplayAffinity"];
test("real Win32Metadata: clipboard / keychain / hotkey / known-folder slice equals the golden", { skip: real ? false : "NOT-RUN: set LITH_WIN32_WINMD to Windows.Win32.winmd (24 MB, not vendored)" }, async () => {
  assert.ok(existsSync(real), real);
  const out = new Map();
  runBindgen({ join, mkdirp() {}, stdout() {}, exists: p => p === real, resolvePath: p => p,
    readFile: () => readFileSync(real), writeFile: (p, d) => out.set(p, d) }, ["winmd", real, "--roots", slice.join(",")]);
  const code = out.get("src/gen/windows.gen.ts");
  const binding = emitNative("windows", "win32", undefined, {});
  assert.equal(code, verify("winmd/win32-slice/windows.gen.ts", code.slice(0, -binding.length)) + binding);
  const fe = await compileSource(code, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
  assert.deepEqual(fe.moduleFiles.get(fe.program.entryModules[0]).native.requires.libraries.sort(),
    ["ADVAPI32.dll", "KERNEL32.dll", "OLE32.dll", "SHELL32.dll", "USER32.dll"]);
});

// The real WinRT metadata (C:\Windows\System32\WinMetadata\Windows.*.winmd on any Windows 10+): the text-clipboard slice.
const winrtDir = process.env.LITH_WINMD_DIR;
test("real WinRT metadata: Clipboard / DataPackage project the text path, deterministically", { skip: winrtDir ? false : "NOT-RUN: set LITH_WINMD_DIR to a copy of C:\\Windows\\System32\\WinMetadata" }, async () => {
  const { mkdtempSync, readFileSync: rf } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { resolve } = await import("node:path");
  const files = ["ApplicationModel", "Foundation", "Storage", "UI", "System", "Data"].map(n => join(winrtDir, `Windows.${n}.winmd`));
  const run = () => {
    const out = new Map();
    runBindgen({ join, mkdirp() {}, stdout() {}, exists: existsSync, resolvePath: resolve, readFile: p => rf(p),
      compilerSrc: join(import.meta.dirname, "../src"), writeFile: (p, d) => out.set(p, d) },
      ["winmd", ...files, "--roots", "Clipboard,DataPackage,DataPackageView", "--module", "clipboard", "-o", mkdtempSync(join(tmpdir(), "w2-"))]);
    return [...out].filter(([k]) => /\.gen\.ts$/.test(k)).map(([k, v]) => [k.split("/").pop(), String(v)]);
  };
  const a = run(), b = run();
  assert.deepEqual(a, b);
  const all = a.map(x => x[1]).join("\n");
  for (const m of [/class Clipboard\b/, /class DataPackage\b/, /getContent/i, /setContent/i, /getTextAsync/i, /setText/i]) assert.match(all, m);
});

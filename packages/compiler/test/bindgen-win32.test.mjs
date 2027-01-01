import { compileSource } from "./support/front-end.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeWinmd } from "../../../tests/bindgen/winmd/winmd-writer.mjs";
import { readWinmd } from "../src/bindgen/windows/winmd-read.ts";
import { lowerImports } from "../src/bindgen/windows/win32.ts";
import { runBindgen } from "../src/bindgen/cli.ts";
import { join } from "node:path";

const ns = "Windows.Win32.Foundation";
const desc = { module: "Windows.Win32.winmd", types: [
  { kind: "struct", win32: true, ns, name: "BOOL", attrs: [["NativeTypedef"]], fields: [["Value", "i32"]] },
  { kind: "class", win32: true, ns, name: "Apis", methods: [
    { name: "Write", dll: "Advapi32.dll", entry: "CredWriteW", params: [["p", { ptr: "void" }], ["flags", "u32"]], ret: { val: ns + ".BOOL" } },
    { name: "Unused", dll: "Unused.dll", ret: "string" },
  ] },
] };

test("ImplMap scopes and entry aliases, narrow and wide heaps", () => {
  for (const wide of [false, true]) {
    const md = readWinmd(writeWinmd({ ...desc, wide }));
    const { symbols, rest } = lowerImports([md], [ns + ".Apis.Write", "SomeClass"]);
    assert.deepEqual(rest, ["SomeClass"]);
    assert.deepEqual(symbols, [{ name: "Write", entry: "CredWriteW", library: "Advapi32.dll", args: ["pointer", "uint32"], result: "int32" }]);
    assert.throws(() => lowerImports([md, md], ["Write"]), /ambiguous/);
    assert.throws(() => lowerImports([md], ["Unused"]), /unsupported/);
    const bytes = Buffer.from(writeWinmd({ ...desc, wide }));
    // Blob length, DEFAULT, two parameters, valuetype BOOL, void*, uint32.
    const pos = bytes.indexOf(Buffer.from([7, 0, 2, 0x11, 8, 0x0f, 1, 9]));
    assert.ok(pos >= 0);
    bytes[pos + 1] = 0x05;
    assert.throws(() => lowerImports([readWinmd(bytes)], ["Write"]), /VARARG/);
  }
});

test("a 32-bit pointer width is refused for every kind of root, before anything is written", () => {
  const out = new Map();
  const host = { join, mkdirp() {}, stdout() {}, exists: p => p === "x.winmd", resolvePath: p => p, readFile: () => writeWinmd(desc), writeFile: (p, data) => out.set(p, data) };
  for (const root of ["Write", ns + ".BOOL"]) {
    assert.throws(() => runBindgen(host, ["winmd", "x.winmd", "--pointer-width", "32", "--roots", root]), /only 64-bit Windows/);
  }
  assert.equal(out.size, 0);
  runBindgen(host, ["winmd", "x.winmd", "--pointer-width", "64", "--roots", "Write"]);
});

test("static DLL command emits only the selected package module", async () => {
  const out = new Map();
  runBindgen({ join, mkdirp() {}, stdout() {}, exists: p => p === "x.winmd", resolvePath: p => p,
    readFile: () => writeWinmd(desc), writeFile: (p, data) => out.set(p, data) }, ["winmd", "x.winmd", "--roots", "Write"]);
  assert.deepEqual([...out.keys()], ["src/gen/windows.gen.ts"]);
  const code = out.get("src/gen/windows.gen.ts");
  assert.match(code, /getSymbol\("CredWriteW"\)/);
  assert.doesNotMatch(code, /Unused|slot|QueryInterface/);
  assert.equal(code.split("Advapi32.dll").length, 2);
  const fe = await compileSource(code, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
  assert.deepEqual(fe.moduleFiles.get(fe.program.entryModules[0]).native.requires.libraries, ["Advapi32.dll"]);
});

// BE-7.3 (B80.4): the Win32 data layouts and the COM dispatch table give one struct one layout. The sizes and offsets are
// checked against a C compiler's `sizeof` / `offsetof`, not against each other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWinmd } from "../../../tests/bindgen/winmd/winmd-writer.mjs";
import { readWinmd } from "../src/bindgen/windows/winmd-read.ts";
import { lowerData, supportsX64 } from "../src/bindgen/windows/win32-data.ts";
import { lowerWinmd } from "../src/bindgen/windows/winmd-lower.ts";

const F = "Windows.Win32.Foundation", T = "Windows.Win32.Test", U = "Windows.Win32.System.Com";
const base = [
  { kind: "struct", win32: true, ns: F, name: "HRESULT", attrs: [["NativeTypedef"]], fields: [["Value", "i32"]] },
  { kind: "struct", win32: true, ns: F, name: "HWND", attrs: [["NativeTypedef"]], fields: [["Value", { ptr: "void" }]] },
  { kind: "enum", win32: true, ns: T, name: "MODE", underlying: "u32", members: [["OFF", 0], ["ON", 1]] },
  { kind: "interface", win32: true, ns: U, name: "IUnknown", guid: "{00000000-0000-0000-c000-000000000046}", methods: [] },
];
const struct = (name, fields, layout = {}) => ({ kind: "struct", win32: true, ns: T, name, fields, ...layout });
/** Metadata of `structs` and a COM interface `IUse` with one method per struct. */
function metadata(structs, extra = []) {
  return readWinmd(writeWinmd({ module: "Windows.Win32.winmd", types: [...base, ...extra, ...structs,
    { kind: "interface", win32: true, ns: T, name: "IUse", guid: "{11111111-0000-0000-c000-000000000046}", interfaces: [{ type: `${U}.IUnknown` }],
      methods: structs.map((s) => ({ name: `Use${s.name}`, params: [["value", { val: `${T}.${s.name}` }]], ret: { val: `${F}.HRESULT` } })) }] }));
}
const data = (md, name) => {
  const s = lowerData([md], [name]).decls[0];
  return { size: s.size, align: s.align, offsets: s.fields.map((f) => f.offset) };
};
const com = (l, name) => {
  const s = l.structs[name];
  return s && { size: s.size, align: s.align, offsets: s.fields.map((f) => f.offset) };
};

test("Pack = 0, 1, 2, 4, 8 and nesting: both projections equal the C compiler's sizeof, alignof and offsetof", () => {
  const C = { u8: "unsigned char", u16: "unsigned short", i32: "int", i64: "long long", f64: "double" };
  const ctype = (t) => typeof t === "string" ? C[t] : { HWND: "void *", MODE: "unsigned int" }[t.val.split(".").pop()] ?? `struct ${t.val.split(".").pop()}`;
  const packs = [0, 1, 2, 4, 8];
  const structs = [
    ...packs.map((pack) => struct(`P${pack}`, [["a", "u8"], ["b", "i32"], ["c", "u16"], ["d", "i64"], ["e", "u8"]], { pack })),
    ...packs.map((pack) => struct(`N${pack}`, [["tag", "u8"], ["inner", { val: `${T}.P${pack}` }], ["h", { val: `${F}.HWND` }], ["mode", { val: `${T}.MODE` }], ["last", "u8"]], { pack })),
    // a naturally aligned struct and a packed one, side by side
    ...packs.map((pack) => struct(`X${pack}`, [["a", "u8"], ["natural", { val: `${T}.P0` }], ["packed", { val: `${T}.P1` }], ["f", "f64"]], { pack })),
  ];
  const source = ["#include <stddef.h>", "#include <stdio.h>",
    ...structs.map((s) => `${s.pack ? `#pragma pack(push, ${s.pack})` : "#pragma pack(push)\n#pragma pack()"}\nstruct ${s.name} { ${s.fields.map(([n, t]) => `${ctype(t)} ${n};`).join(" ")} };\n#pragma pack(pop)`),
    "int main(void) {",
    ...structs.map((s) => `printf("${s.name} %zu %zu${" %zu".repeat(s.fields.length)}\\n", sizeof(struct ${s.name}), _Alignof(struct ${s.name}), ${s.fields.map(([n]) => `offsetof(struct ${s.name}, ${n})`).join(", ")});`),
    "return 0; }"].join("\n");
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-layout-"));
  const dir = tmp.path;
  writeFileSync(join(dir, "layout.c"), source);
  execFileSync("clang", ["-std=c11", join(dir, "layout.c"), "-o", join(dir, "layout")]);
  const md = metadata(structs);
  const l = lowerWinmd([md], ["IUse"], "layout");
  assert.deepEqual(l.skipped, []);
  const lines = execFileSync(join(dir, "layout"), { encoding: "utf8" }).trim().split("\n");
  assert.equal(lines.length, structs.length);
  for (const line of lines) {
    const [name, size, align, ...offsets] = line.split(" ");
    const want = { size: +size, align: +align, offsets: offsets.map(Number) };
    assert.deepEqual(data(md, name), want, `${name}: win32-data`);
    assert.deepEqual(com(l, name), want, `${name}: the COM table`);
  }
});

test("explicit offsets and the least class size are the metadata's; overlapping fields have no COM value", () => {
  const md = metadata([
    struct("Gap", [["a", "u8", 0], ["b", "i32", 8]], { explicit: true }),
    struct("Sized", [["a", "i32"]], { size: 24 }),
    struct("Overlay", [["i", "i32", 0], ["f", "f32", 0]], { explicit: true }),
    struct("Holder", [["tag", "i32"], ["value", { val: `${T}.Overlay` }]]),
  ]);
  const l = lowerWinmd([md], ["IUse"], "layout");
  for (const [name, want] of [["Gap", { size: 12, align: 4, offsets: [0, 8] }], ["Sized", { size: 24, align: 4, offsets: [0] }]]) {
    assert.deepEqual(data(md, name), want);
    assert.deepEqual(com(l, name), want);
  }
  // data only: the caller reads one member of a union through its offset
  assert.deepEqual(data(md, "Overlay"), { size: 4, align: 4, offsets: [0, 0] });
  assert.equal(com(l, "Overlay"), undefined);
  assert.equal(com(l, "Holder"), undefined);
  assert.deepEqual(l.doc.decls.find((d) => d.name === "IUse").methods.map((m) => m.name), ["useGap", "useSized"]);
  assert.ok(l.skipped.some((s) => /IUse\.UseOverlay: .*overlap/.test(s)), l.skipped.join("\n"));
  assert.ok(l.skipped.some((s) => /IUse\.UseHolder: .*overlap/.test(s)), l.skipped.join("\n"));
});

test("an explicit layout whose metadata lacks a field offset is refused, not placed at 0", () => {
  const md = metadata([struct("Broken", [["a", "i32", 0], ["b", "i32"]], { explicit: true })]);
  assert.throws(() => lowerData([md], ["Broken"]), /Broken\.b: .*offset/);
  const l = lowerWinmd([md], ["IUse"], "layout");
  assert.equal(com(l, "Broken"), undefined);
  assert.ok(l.skipped.some((s) => /Broken\.b: .*offset/.test(s)), l.skipped.join("\n"));
});

test("a nested type is not looked up by its bare name: every anonymous union of Win32Metadata has the same one", () => {
  const anonymous = { ...struct("_Anonymous_e__Struct", [["x", "u8"]]), ns: "" };
  const md = metadata([struct("First", [["a", "i32"]]), struct("Second", [["b", { val: "._Anonymous_e__Struct" }]])], [anonymous]);
  const row = (n) => md.types.find((t) => t.name === n).row;
  md.nested.set(row("_Anonymous_e__Struct"), row("First")); // belongs to First; Second's reference must not find it by name
  const l = lowerWinmd([md], ["IUse"], "layout");
  assert.equal(com(l, "Second"), undefined);
  assert.ok(l.skipped.some((s) => /Second.*nested type _Anonymous_e__Struct/.test(s)), l.skipped.join("\n"));
});

test("the COM table takes the 64-bit variant of a struct Win32Metadata keeps per architecture", () => {
  const md = metadata([struct("ByArch", [["a", "u8"]], { attrs: [["SupportedArchitecture", 1]] })]);
  const x64 = { ...md.types.find((t) => t.name === "ByArch"), attrs: [], fields: [{ ...md.types.find((t) => t.name === "ByArch").fields[0], type: { k: "prim", e: 0x0a } }] };
  md.types.push(x64);
  assert.equal(data(md, "ByArch").size, 8);
  // an ARM64-only layout is not the x64 one
  assert.equal(supportsX64({ attrs: [{ type: `${F}.Metadata.SupportedArchitectureAttribute`, args: [4] }] }), false);
  assert.equal(com(lowerWinmd([md], ["IUse"], "layout"), "ByArch").size, 8);
});

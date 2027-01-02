// What the frontends of `lith bindgen` share: the declarations between the lowering of a Swift interface and its output, what the roots reach
// with the native requirements, and the options of the command that are not of one frontend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { BindgenUsageError, runBindgen } from "../src/bindgen/cli.ts";
import { IrError, parseIr } from "../src/bindgen/ir.ts";
import { reachable } from "../src/bindgen/closure.ts";
import { compileSource } from "./support/front-end.mjs";

const doc = (decls) => ({ version: 1, platform: "test", module: "m", decls });
const struct = (name, fields) => ({ kind: "struct", name, fields: fields.map(([n, type]) => ({ name: n, type })) });

test("the declarations refuse what is ambiguous or has no meaning", () => {
  const refused = [
    [doc([{ kind: "class", name: "Sensor", methods: [], requires: { permissions: ["p"] } }]), /lith.android/],
    [doc([struct("S", [["x", { opt: { opt: "u8" } }]])]), /optional of an optional/],
    [doc([struct("S", [["x", { ref: "Nope" }]])]), /unknown type "Nope"/],
    [doc([struct("S", [["x", { callback: {} }]])]), /callback is a parameter only/],
    [doc([struct("S", [["x", { map: ["f64", "u8"] }]])]), /map key/],
    [doc([struct("S", [["x", "void"]])]), /void is a result type only/],
    [doc([struct("Promise", [])]), /reserved word/],
    [doc([struct("S", []), struct("S", [])]), /declared twice/],
    [doc([{ kind: "function", name: "f", params: [{ name: "default", type: "u8" }] }]), /reserved word/],
    [doc([{ kind: "function", name: "f", thread: "ui" }]), /"any" or "main"/],
    [doc([{ kind: "function", name: "f", params: [{ name: "cb", type: { callback: { mode: "later" } } }] }]), /mode/],
    [doc([{ kind: "enum", name: "E", cases: [] }]), /without cases/],
    [doc([{ kind: "enum", name: "E", cases: [{ name: "A", fields: [{ name: "kind", type: "u8" }] }] }]), /discriminant/],
    [doc([struct("S", [["x", "u8"]])].concat([{ kind: "struct", name: "T", fields: [], extra: 1 }])), /unknown key "extra"/],
    [{ ...doc([]), version: 2 }, /version/],
  ];
  for (const [d, re] of refused) assert.throws(() => parseIr(d), (e) => e instanceof IrError && re.test(e.message), JSON.stringify(d));
  parseIr(doc([struct("T", [["next", { opt: { ref: "T" } }], ["kids", { array: { ref: "T" } }]])]));
});

test("only what the roots reach is projected, in the order of the declarations, with its native requirements", () => {
  const needs = (...frameworks) => ({ requires: { frameworks } });
  const ir = parseIr(doc([
    struct("Item", [["note", { opt: "string" }]]),
    { kind: "enum", name: "Change", cases: [{ name: "Added", fields: [{ name: "item", type: { ref: "Item" } }] }, { name: "Cleared" }] },
    { kind: "class", name: "Store", ...needs("Foundation"), methods: [
      { name: "byTag", returns: { map: ["string", { array: { opt: { ref: "Item" } } }] }, requires: { frameworks: ["UIKit"], infoPlist: ["NSUserTrackingUsageDescription"] } },
      { name: "watch", params: [{ name: "listener", type: { callback: { params: [{ name: "change", type: { ref: "Change" } }] } } }] },
    ] },
    { kind: "function", name: "version", returns: "string", ...needs("Foundation") },
    struct("Unreached", [["x", "f64"]]),
    { kind: "class", name: "Camera", ...needs("AVFoundation") },
  ]));
  const c = reachable(ir, ["version", "Store"]);
  assert.deepEqual(c.decls.map((d) => d.name), ["Item", "Change", "Store", "version"]);
  assert.deepEqual(c.requires, { frameworks: ["Foundation", "UIKit"], infoPlist: ["NSUserTrackingUsageDescription"] });
  assert.deepEqual(reachable(ir, ["Camera"]).requires, { frameworks: ["AVFoundation"] });
  assert.deepEqual(reachable(ir, ["Item"]).decls.map((d) => d.name), ["Item"]);
  assert.throws(() => reachable(ir, ["Stor"]), /root "Stor" is not declared/);
  assert.throws(() => reachable(ir, []), /no roots/);
});

test("--kind is in the constant that the build reads, and a wrong call writes nothing", async () => {
  const out = new Map();
  const run = (...args) => runBindgen({ join, mkdirp() {}, stdout() {}, exists: () => true, resolvePath: (p) => p, writeFile: (p, d) => out.set(p, d),
    readFile: () => new TextEncoder().encode("// swift-module-flags: -module-name M\npublic func f() -> Swift.Int32\n") }, args);
  const swift = ["swift", "M.swiftinterface", "--platform", "macos"], f = [...swift, "--roots", "f"];
  assert.throws(() => run(...f, "--kind", "window"), (e) => e instanceof BindgenUsageError && /--kind must be one of foreground, ui, gpu: window/.test(e.message));
  assert.throws(() => run(...swift), (e) => e instanceof BindgenUsageError && /missing --roots/.test(e.message));
  assert.throws(() => run(...swift, "--roots", "Nope"), (e) => e instanceof IrError && /root "Nope" is not declared/.test(e.message));
  assert.throws(() => run("ir", "x.json", "--roots", "f"), (e) => e instanceof BindgenUsageError && /unknown declaration source "ir"/.test(e.message));
  assert.equal(out.size, 0);
  const native = async () => {
    const fe = await compileSource(out.get("macos.gen.ts"), { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
    return fe.moduleFiles.get(fe.program.entryModules[0]).native;
  };
  run(...f);
  assert.equal((await native()).kind, undefined);
  run(...f, "--kind", "ui");
  assert.equal((await native()).kind, "ui");
});

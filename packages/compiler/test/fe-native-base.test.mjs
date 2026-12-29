// User TS classes must not extend a class of a native app module (`lith:native:<name>`, ObjectKind::Native): the subclass's `new`
// allocates a SlotObject, but native method entries (native_fast_entry! of #[lith::fast]) read and write it as a Rust object. The frontend reports TSS1085
// against the whole-program class table before dispatching t3..t6 (findNativeBaseViolations in fe/assemble/classes.ts, fe/session.ts). Native modules are derived the same way as by the driver (manifest lines →
// driver/project/app-modules.ts → ResolveProjectSpecOptions.appModules) and run with the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { appModulesOf, writeAppModules } from "../src/driver/project/app-modules.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";

const STD_ROOT = resolve(import.meta.dirname, "../../std");
const i32 = { kind: "number", repr: "i32" };
const fn = (sym, name, params, result, extra) => ({ k: "fn", m: "lith:native:demo", rt: 1, abi: "status-out", sym, name, params, result, ...extra });
// Widget has a public constructor entry (otherwise the declaration is private constructor() and TypeScript reports TS2675 first); Handle has none
const ROWS = [
  { k: "class", m: "lith:native:demo", rt: 1, name: "Widget", size: 32, align: 8, dataOffset: 16, fields: [{ name: "ready", type: { kind: "bool" }, offset: 16, readonly: true }] },
  { k: "class", m: "lith:native:demo", rt: 1, name: "Handle", size: 24, align: 8, dataOffset: 16, fields: [] },
  fn("lithapp_demo_Widget_new", "new", [], { kind: "class", name: "Widget" }, { class: "Widget", static: true, constructor: true }),
  fn("lithapp_demo_Widget_poke", "poke", [{ name: "n", type: i32 }], i32, { class: "Widget", static: false, constructor: false, abi: "scalar" }),
  fn("lithapp_demo_open", "open", [], { kind: "class", name: "Handle" }),
];

async function compile(source) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-native-base-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: ["main.ts"],
  }));
  writeFileSync(join(dir, "main.ts"), source);
  const appModules = writeAppModules(createNodeDriverHost(), join(dir, ".app"), appModulesOf(ROWS));
  return await compileFresh(dir, { stdRoot: STD_ROOT, appModules });
}

const codes = (out) => (out.diagnostics ?? []).map((d) => d.code);
const show = (out) => (out.diagnostics ?? []).map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join("\n");

describe("TSS1085: a user class may not extend a class of a native app module", () => {
  it("class Sub extends <native class> is reported on the base class after extends", async () => {
    const out = await compile('import { Widget } from "lith:native:demo";\n\nclass Sub extends Widget {\n  extra = 1;\n}\nnew Sub().poke(2);\n');
    assert.equal(out.ok, false);
    assert.deepEqual(codes(out), ["TSS1085"], show(out));
    const [d] = out.diagnostics;
    assert.equal(d.line, 3, show(out));
    assert.equal(d.col, 19, show(out));
    assert.match(d.message, /Class 'Sub' cannot extend 'Widget' from native module 'lith:native:demo'/);
  });

  it("block-level classes and class expressions are rejected too; indirect inheritance through a user class is reported on the direct subclass", async () => {
    const out = await compile([
      'import { Widget } from "lith:native:demo";',
      "function make(): Widget {",
      "  class Local extends Widget {}",
      "  return new Local();",
      "}",
      "const Anon = class extends Widget {};",
      "class Mid extends Widget {}",
      "class Leaf extends Mid {}",
      "console.log(make().poke(1), new Anon().poke(2), new Leaf().poke(3));",
      "",
    ].join("\n"));
    assert.equal(out.ok, false);
    assert.deepEqual(codes(out), ["TSS1085", "TSS1085", "TSS1085"], show(out));
    assert.deepEqual(out.diagnostics.map((d) => d.line), [3, 6, 7], show(out));
  });

  it("a native class without a public constructor: TypeScript itself reports TS2675 first (declared private constructor())", async () => {
    const out = await compile('import { Handle, open } from "lith:native:demo";\nclass Sub extends Handle {}\nconsole.log(open() instanceof Handle, Sub.name);\n');
    assert.equal(out.ok, false);
    assert.ok(codes(out).includes("TS2675"), show(out));
  });

  it("positive: using the native class directly and ordinary class inheritance still compile", async () => {
    const out = await compile([
      'import { Widget, open } from "lith:native:demo";',
      "class Base { n = 1; get(): number { return this.n; } }",
      "class Derived extends Base { override get(): number { return super.get() + 1; } }",
      "class Holder { readonly w = new Widget(); poke(n: number): number { return this.w.poke(n); } }",
      "const w = new Widget();",
      "console.log(w.poke(1), w.ready, new Derived().get(), new Holder().poke(2), open() !== undefined);",
      "",
    ].join("\n"));
    assert.equal(out.ok, true, show(out));
  });
});

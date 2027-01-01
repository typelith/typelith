import { checkoutAbi } from "./support/rt-table.mjs";
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { runReleasePasses } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

it("u8-hot dev canary: concrete element access has no dynamic dispatch", async () => {
  const src = readFileSync(new URL("../../../tests/trace/own/typed-u8-hot.ts", import.meta.url), "utf8");
  const fe = await compileSource(src, ({ stdClosure: true }));
  const layout = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi };
  const units = emitDevUnits(fe, layout);
  const main = units.find((u) => u.name === sym.moduleUnit("demo:main.ts"));
  assert.ok(main);
  assert.doesNotMatch(main.llText, /@"?lith_ds\./);
  for (const name of ["taGetU8", "taSetU8"]) {
    const symbol = sym.fn(fe.std.index.lang.get(name).def);
    assert.ok(main.llText.includes(symbol), name);
    const body = units.flatMap((u) => u.llText.split(/(?=^define )/m)).find((f) => f.split("\n")[0].includes(symbol));
    assert.ok(body, name);
    assert.doesNotMatch(body.slice(0, body.indexOf("\n}")), /@"?lith_ds\./);
  }
});

it("post-inline specialization still rewrites ordinary overridden methods", async () => {
  const fe = await compileSource(`
    class Base { m(): number { return 0; } }
    class A extends Base { override m(): number { return 1; } }
    class B extends Base { override m(): number { return 2; } }
    function call(x: Base): number { return x.m(); }
    function known(): number { const x: Base = new A(); return x.m(); }
    console.log(call(new A()), call(new B()), known());
  `, ({ stdClosure: true }));
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
  const mods = [...fe.hirModules.values()].map((m) => lowerModuleMir1(m, view));
  const build = (...disabled) => {
    const main = runReleasePasses(view, mods, { disabled: new Set(disabled) }).modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
    return (name) => printFunc(main.mir1, main.instances.find((i) => i.defKey.endsWith(`#${name}`)).func);
  };
  const dispatch = /send\.table v\d+, "m"/, callsCall = /call @"demo:main\.ts#call"/;
  const release = build();
  // `call` itself has two receiver classes and keeps the dispatch; its copies in the module body know theirs.
  assert.match(release("call"), dispatch);
  assert.doesNotMatch(release("<init>"), callsCall);
  assert.doesNotMatch(release("<init>"), dispatch);
  // Without the first pass only the rewrite inside m3-inline-small can resolve the copies.
  const postInline = build("m3-specialize-access");
  assert.doesNotMatch(postInline("<init>"), callsCall);
  assert.doesNotMatch(postInline("<init>"), dispatch);
  // Without the inliner only the first pass can resolve a receiver, and nothing resolves the calls through `call`.
  const first = build("m3-inline-small");
  assert.match(first("known"), /call @"demo:main\.ts#A\.m"/);
  assert.doesNotMatch(first("known"), dispatch);
  assert.match(first("<init>"), callsCall);
  // Without both the dispatch is there: the patterns above name what a lost rewrite leaves behind.
  assert.match(build("m3-specialize-access", "m3-inline-small")("known"), dispatch);
});

it("t4 element-set nodes retain per-kind direct typed-array bindings", async () => {
  const kinds = [
    ["Int8Array", "I8"], ["Uint8Array", "U8"], ["Uint8ClampedArray", "U8C"],
    ["Int16Array", "I16"], ["Uint16Array", "U16"], ["Int32Array", "I32"],
    ["Uint32Array", "U32"], ["Float32Array", "F32"], ["Float64Array", "F64"],
  ];
  const src = kinds.map(([name], i) =>
    `const a${i} = new ${name}(2); a${i}[0] = 7; console.log(a${i}[0]);`).join("\n");
  const fe = await compileSource(src, ({ stdClosure: true }));
  const layout = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi };
  const main = emitDevUnits(fe, layout).find((u) => u.name === sym.moduleUnit("demo:main.ts"));
  assert.ok(main);
  assert.doesNotMatch(main.llText, /@"?lith_ds\./);
  for (const [, kind] of kinds) {
    for (const op of ["Get", "Set"]) {
      const name = `ta${op}${kind}`;
      assert.ok(main.llText.includes(sym.fn(fe.std.index.lang.get(name).def)), name);
    }
  }
});

it("release eliminates Float64Array number|undefined phi box/unbox for adjacent xs[i]! * ys[i]! while preserving nullish fallback", async () => {
  const fe = await compileSource(`
    export function dot(xs: Float64Array, ys: Float64Array, n: number): number {
      let s = 0;
      for (let i = 0; i < n; i++) s += xs[i]! * ys[i]!;
      return s;
    }
    export function fallback(xs: Float64Array, i: number): number {
      return xs[i] ?? -1;
    }
    const a = new Float64Array(4);
    const b = new Float64Array(4);
    a[0] = 2; b[0] = 3;
    console.log(dot(a, b, 4), fallback(a, 10));
  `, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
  const mods = [...fe.hirModules.values()].map((m) => lowerModuleMir1(m, view));
  const res = runReleasePasses(view, mods);
  const main = res.modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(main);
  const dotInst = main.instances.find((i) => i.defKey.endsWith("#dot"));
  assert.ok(dotInst);
  const dotMir = printFunc(main.mir1, dotInst.func);
  assert.doesNotMatch(dotMir, /!checked/, dotMir);
  assert.match(dotMir, /num\.binop \* v\d+, v\d+/, dotMir);
  const fbInst = main.instances.find((i) => i.defKey.endsWith("#fallback"));
  assert.ok(fbInst);
  const fbMir = printFunc(main.mir1, fbInst.func);
  assert.match(fbMir, /nullish\.test/, fbMir);
});

it("release narrows hidden u32 fields (M2 fieldIntRange) into integer loop phis but not visible ones", async () => {
  const fe = await compileSource(`
    class Closed {
      #h = 0x6a09e667;
      step(): number {
        let a = this.#h;
        for (let i = 0; i < 64; i++) a = (a + ((a >>> 2) | (a << 30))) >>> 0;
        this.#h = (this.#h + a) >>> 0;
        return this.#h;
      }
    }
    class Visible {
      h = 1;
      step(): number {
        let a = this.h;
        for (let i = 0; i < 64; i++) a = (a + ((a >>> 2) | (a << 30))) >>> 0;
        this.h = (this.h + a) >>> 0;
        return this.h;
      }
    }
    console.log(new Closed().step(), new Visible().step());
  `, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
  const mods = [...fe.hirModules.values()].map((m) => lowerModuleMir1(m, view));
  const res = runReleasePasses(view, mods);
  const main = res.modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(main);
  const closedStep = printFunc(main.mir1, main.instances.find((i) => i.defKey.endsWith("#Closed.step")).func);
  const visibleStep = printFunc(main.mir1, main.instances.find((i) => i.defKey.endsWith("#Visible.step")).func);
  // Closed.step narrows loop accumulator `a` to int (i64)
  assert.match(closedStep, /b\d+\(v\d+: \w+ \w+, v\d+: int i64\):/, closedStep);
  // a visible field can be written by name or reflectively with any number: `a` stays f64
  assert.doesNotMatch(visibleStep, /b\d+\(v\d+: \w+ \w+, v\d+: int i64\):/, visibleStep);
});

it("release types integer byte loads as int and passes int values to byte stores (registry ByteElem)", async () => {
  const fe = await compileSource(`
    export function mix(b: Uint8Array, o: Uint8Array, n: number): void {
      for (let i = 0; i < n; i++) o[i] = (b[i]! << 1) ^ b[i]!;
    }
    const a = new Uint8Array([1, 2, 200]);
    const out = new Uint8Array(3);
    mix(a, out, 3);
    console.log(out.join(","));
  `, { stdClosure: true });
  const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
  const mods = [...fe.hirModules.values()].map((m) => lowerModuleMir1(m, view));
  const res = runReleasePasses(view, mods);
  const main = res.modules.find((m) => m.mir1.moduleKey === "demo:main.ts");
  const text = printFunc(main.mir1, main.instances.find((i) => i.defKey.endsWith("#mix")).func);
  assert.match(text, /= intrinsic bytes\.loadU8/, text);
  assert.doesNotMatch(text, /f64 = intrinsic bytes\.loadU8/, text);
  const store = text.split("\n").find((l) => l.includes("intrinsic bytes.store8"));
  assert.ok(store, text);
  const value = store.trim().split(", ").at(-1);
  assert.match(text, new RegExp(`${value}: int i64 =`), text);
});

it("buffer slice keeps private memmove and uses atomic bytes for shared storage", async () => {
  const fe = await compileSource(`
    const buf = new SharedArrayBuffer(8);
    console.log(buf.slice(1, 5).byteLength);
  `, { stdClosure: true });
  const layout = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi };
  const bodies = emitDevUnits(fe, layout).flatMap(u => u.llText.split(/(?=^define )/m));
  const copies = bodies.filter(body => /call void @"?llvm\.memmove\./.test(body));
  assert.ok(copies.length > 0);
  for (const body of copies) {
    assert.match(body, /load atomic i8, ptr .* unordered, align 1/);
    assert.match(body, /store atomic i8 .* unordered, align 1/);
  }
});

it("a byte access does not ask whether the memory is shared; a wider one does", async () => {
  const fe = await compileSource(`
    export function bytes(a: Uint8Array): void { a[0] = a[1]! ^ 1; }
    export function words(a: Uint16Array): void { a[0] = a[1]! ^ 1; }
    bytes(new Uint8Array(2)); words(new Uint16Array(2));
  `, { stdClosure: true });
  const layout = { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi };
  const bodies = emitDevUnits(fe, layout).flatMap(u => u.llText.split(/(?=^define )/m));
  const count = (re) => bodies.filter(b => re.test(b)).length;
  assert.ok(count(/load atomic i8, ptr .* unordered, align 1/) > 0 && count(/store atomic i8 .* unordered, align 1/) > 0);
  assert.equal(count(/(load|store) i8[ ,].*align 1, !tbaa !5/), 0); // no private arm, so no test in front of it
  assert.ok(count(/load atomic i16, ptr .* unordered, align 2/) > 0 && count(/load i16, ptr .* align 1, !tbaa !5/) > 0);
});

// The real checker: types the front end gives calls, overloads and short-circuit operators
// checked on the HIR. The e2e side is the corpus (soundness/x13b_overload_str,
// own/dev-this-type-lie, wasmnizer/expression_binary_select). Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dumpTreeSeg, verifyHirSeg } from "../src/hir/index.ts";
import { DECL_FUNC } from "../src/hir/tree/segment.ts";
import { TY_FUNC, TY_UNION, TypeTable } from "../src/hir/types/types.ts";
import { compileSource } from "./support/front-end.mjs";

async function hirOf(source) {
  const out = await compileSource(source);
  const hir = out.hirModules.get("demo:main.ts");
  assert.equal(verifyHirSeg(hir).ok, true);
  return { hir, dump: dumpTreeSeg(hir), types: TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s)) };
}

/** The dump of the declaration `fn` (its `(decl #i "fn" …` line and body, up to the next declaration). */
function fnDump(dump, fn) {
  const at = dump.search(new RegExp(`\\(decl #\\d+ "${fn}" `));
  assert.ok(at >= 0, `no ${fn} in\n${dump}`);
  const next = dump.indexOf("(decl #", at + 1);
  return dump.slice(at, next < 0 ? undefined : next);
}

describe("real checker: call, overload and short-circuit types", () => {
  it("#65: a short-circuit edge the left operand's type rules out is not written", async () => {
    const { dump } = await hirOf(
      "export function and(b: boolean): boolean { const a = 10; return a && !b; }\n" +
        "export function andDead(f: false, b: number): boolean { return f && b > 1; }\n" +
        "export function or(b: number): number { const a = 10; return a || b; }\n" +
        "export function orSeq(u: undefined, b: number): number { return u || b; }\n" +
        "export function nullish(s: string, t: string): string { return s ?? t; }\n" +
        "export function both(x: number, b: boolean): number | boolean { return x && b; }\n" +
        "class K { v = 1; }\n" +
        "export function objAnd(ks: K[]): number | undefined { return ks[3] && ks[3].v; }\n" +
        "export function objOr(ks: K[], d: K): K { return ks[3] || d; }\n",
    );
    // `10 && !b`: the left edge is dead (10 is never falsy): HK_SEQ(a, !b) typed boolean
    assert.doesNotMatch(fnDump(dump, "and"), /HK_LOGICAL/, dump);
    assert.match(fnDump(dump, "and"), /HK_SEQ/, dump);
    // `f && …` with f: false, `10 || b`: the right operand never runs and is not written
    for (const f of ["andDead", "or"]) assert.doesNotMatch(fnDump(dump, f), /HK_LOGICAL|HK_SEQ/, `${f}\n${dump}`);
    // `u || b` with u: undefined: the left edge is dead
    assert.match(fnDump(dump, "orSeq"), /HK_SEQ/, dump);
    // kept: both edges live; `??` (an element read or `x!` can be undefined under a non-nullable type); an object
    // left operand (`objs[i] && …` guards a missing element)
    for (const f of ["both", "nullish", "objAnd", "objOr"]) assert.match(fnDump(dump, f), /HK_LOGICAL/, `${f}\n${dump}`);
  });

  it("#58: an overloaded function's declaration has the implementation's signature", async () => {
    const { hir, types } = await hirOf(
      "function f(x: number): number;\nfunction f(x: string): string;\n" +
        "function f(x: number | string): number | string { return x; }\n" +
        "class C {\n  m(x: number): number;\n  m(x: string): string;\n  m(x: number | string): number | string { return x; }\n}\n" +
        "console.log(f(1), f(\"a\"), new C().m(\"b\"));\n",
    );
    for (const path of ["f", "C.m"]) {
      let decl;
      for (let i = 0; i < hir.declCount; i++) if (hir.getDecl(i).declPath === path) decl = hir.getDecl(i);
      assert.ok(decl !== undefined, path);
      const fn = types.getType(decl.typeId);
      assert.equal(fn?.tag, TY_FUNC, path);
      assert.equal(fn.signatures.length, 1, `${path}: one signature, the implementation's`);
      const sig = fn.signatures[0];
      assert.equal(types.getType(sig.params[0].type)?.tag, TY_UNION, path);
      assert.equal(types.getType(sig.returnType)?.tag, TY_UNION, path);
    }
  });

  it("keeps callable intersection values separate from expando implementation signatures", async () => {
    const { hir, dump, types } = await hirOf(`
      type Factory = (() => number[]) & (() => number[]);
      type Tagged = ((x: number) => number) & { label: string };
      export function callFactory(f: Factory): number[] { return f(); }
      export function callTagged(f: Tagged): number { return f(1); }
      function declared(x: number): number { return x + 1; }
      declared.label = "declared";
      const arrow = (x: number): number => x + 2;
      arrow.label = "arrow";
      console.log(declared(1), callTagged(arrow));
    `);
    for (const name of ["callFactory", "callTagged"]) {
      assert.match(fnDump(dump, name), /HK_CALL_CLOSURE/, dump);
    }
    for (let i = 0; i < hir.declCount; i++) {
      const decl = hir.getDecl(i);
      if (decl.kind === DECL_FUNC) assert.equal(types.getType(decl.typeId)?.tag, TY_FUNC, decl.declPath);
    }
  });

  it("#59: a `this`-returning method called on a subclass receiver is checked at the call", async () => {
    const { dump } = await hirOf(
      "class A { x = 1; me(): this { return this; } }\nclass B extends A { y = 2; }\n" +
        "export function onB(b: B): number { return b.me().y; }\n" +
        "export function onA(a: A): number { return a.me().x; }\n",
    );
    assert.match(fnDump(dump, "onB"), /HK_CONVERT[^\n]*conv=CHECK/, dump);
    assert.doesNotMatch(fnDump(dump, "onA"), /HK_CONVERT/, dump);
  });

  it("C36: a `this`-returning getter, and a method of a generic base class, are checked on a subclass receiver", async () => {
    const { dump } = await hirOf(
      "class A { x = 1; get self(): this { return this; } }\nclass B extends A { y = 2; }\n" +
        "class Box<T> { v: T; constructor(v: T) { this.v = v; } me(): this { return this; } }\n" +
        "class Sub extends Box<number> { y = 2; }\n" +
        "export function getterOnB(b: B): number { return b.self.y; }\n" +
        "export function getterOnA(a: A): number { return a.self.x; }\n" +
        "export function genericBase(s: Sub): number { return s.me().y; }\n",
    );
    assert.match(fnDump(dump, "getterOnB"), /HK_CONVERT[^\n]*conv=CHECK/, dump);
    assert.doesNotMatch(fnDump(dump, "getterOnA"), /HK_CONVERT/, dump);
    assert.match(fnDump(dump, "genericBase"), /HK_CONVERT[^\n]*conv=CHECK/, dump);
  });

  it("C29: a merge that subtype reduction collapses onto a same-shape subclass reads the declared type", async () => {
    const { hir, dump } = await hirOf(
      "class Base { x = 1; }\nclass SubA extends Base {}\n" +
        "export function merged(xm: Base, checkSub: boolean): number {\n" +
        "  if (checkSub) { if (!(xm instanceof SubA)) return -1; }\n  return xm.x;\n}\n" +
        "export function proven(xp: Base): number {\n  if (!(xp instanceof SubA)) return -1;\n  return xp.x;\n}\n",
    );
    const bindType = (name) => {
      for (let b = 1; b <= hir.bindCount; b++) if (hir.getBind(b).name === name) return hir.getBind(b).typeId;
      return undefined;
    };
    const reads = (fn, name) =>
      [...fnDump(dump, fn).matchAll(new RegExp(`HK_PROP :t\\d+ "x" \\(HK_LOCAL_GET :t(\\d+) b\\d+\\("${name}"\\)`, "g"))].map((m) => Number(m[1]));
    // after the merge the value may be a Base: the read is typed Base (the binding's type), not SubA
    assert.deepEqual(reads("merged", "xm"), [bindType("xm")], dump);
    // dominated by the positive `instanceof SubA` branch: the narrowing is kept
    const p = reads("proven", "xp");
    assert.equal(p.length, 1, dump);
    assert.notEqual(p[0], bindType("xp"), dump);
  });

  it("C38: direct calls pack rest arguments by the callee's implementation signature, once", async () => {
    const { hir, dump } = await hirOf(
      "function log(s: string): void;\nfunction log(...xs: unknown[]): void;\nfunction log(...xs: unknown[]): void { console.log(xs.length); }\n" +
        "class Base { constructor(a: number, ...rest: string[]) { console.log(a, rest.length); } }\n" +
        "class D extends Base { constructor() { super(1, \"x\", \"y\"); } }\n" +
        "class E extends Base {}\n" +
        "export function main(): void { log(\"hi\"); new D(); new E(2, \"p\"); }\n",
    );
    const main = fnDump(dump, "main");
    // the selected overload `(s: string)` is the call's signature; the implementation takes `...xs`
    assert.match(main, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_STR :t\d+ "hi"\)\)/, dump);
    // E has no constructor of its own: `new E` is packed by Base's
    assert.match(main, /HK_NEW_DIRECT :t\d+ target=\d+ \(HK_LIT_NUM :t\d+ 2\) \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_STR :t\d+ "p"\)\)/, dump);
    // super(...) without a spread is packed too
    assert.match(fnDump(dump, "D.constructor"), /HK_SUPER_CTOR[^\n]*\(HK_LIT_NUM :t\d+ 1\) \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_STR :t\d+ "x"\)\s*\(HK_LIT_STR :t\d+ "y"\)\)/, dump);
    // no pass-through constructor for a derived class without instance field initializers
    for (let i = 0; i < hir.declCount; i++) assert.notEqual(hir.getDecl(i).declPath, "E.constructor", dump);
  });

  it("class field initializers and `as` operands are contextually typed in the t5 pass (object literals keep their type)", async () => {
    const { hir, dump } = await hirOf(
      "interface Props { a: number; b?: string }\n" +
        "class C { p: Props = { a: 1 }; xs: unknown[] = [1, 2]; static s: unknown[] = [3]; }\n" +
        "export function main(): void { const c = new C(); c.p.b = \"x\"; console.log(({ a: 2 } as Props), c.xs, C.s); }\n",
    );
    const declType = (pred) => {
      for (let i = 0; i < hir.declCount; i++) if (pred(hir.getDecl(i))) return hir.getDecl(i).typeId;
      assert.fail(dump);
    };
    const props = declType((d) => d.declPath.endsWith("Props") && d.kind === 11); // DECL_IFACE: the interface's body type
    const unknownArr = declType((d) => d.declPath === "C.xs");
    // object literals keep their own type (no slot for the absent optional `b`, writing it later goes to ext)
    assert.equal([...dump.matchAll(new RegExp(`HK_OBJECT_LIT :t${props}\\b`, "g"))].length, 0, dump);
    // the instance and the static field's array literals are unknown[]
    assert.equal([...dump.matchAll(new RegExp(`HK_ARRAY_LIT :t${unknownArr}\\b`, "g"))].length >= 2, true, dump);
  });

  it("Checker exports dependent defaults on both the signature and the parameter", async () => {
    const { hir, types } = await hirOf("export function f<T = number, U = T[]>(x: U): U { return x; }");
    const decl = Array.from({ length: hir.declCount }, (_, i) => hir.getDecl(i)).find(d => d.declPath === "f");
    const [t, u] = types.getType(decl.typeId).signatures[0].typeParams;
    for (const p of [t, u]) {
      assert.ok(p.defaultType > 0);
      assert.equal(types.getType(p.paramId).defaultType, p.defaultType);
    }
    assert.equal(types.getType(u.defaultType).elem, t.paramId);
  });

  for (const access of ['b["self"].y', 'b?.self.y', 'b?.["self"].y', 'b?.me().y', 'b?.me?.().y']) {
    it(`checks inherited this inside ${access}`, async () => {
      const { dump } = await hirOf(
        "class A { get self(): this { return this; } me(): this { return this; } } class B extends A { y = 1; } " +
        `export function read(b: B${access.includes("?") ? " | undefined" : ""}) { return ${access}; }`,
      );
      assert.match(fnDump(dump, "read"), /HK_CONVERT[^\n]*conv=CHECK/, dump);
    });
  }
  for (const args of ["", "<number>"]) {
    it(`keeps type arguments on id?.${args}(1)`, async () => {
      const { dump } = await hirOf(`function id<T>(x: T): T { return x; } export function read() { return id?.${args}(1); }`);
      assert.match(fnDump(dump, "read"), /targs=\[t\d+\]/, dump);
    });
  }
});

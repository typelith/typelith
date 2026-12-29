// The real checker: front-end answers to the dev backend's requests checked
// on the HIR. The e2e side (same programs against Node) is test/fixtures/dev/*.ts. Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dumpTreeSeg, verifyHirSeg } from "../src/hir/index.ts";
import { TY_ARRAY, TY_UNKNOWN, TY_UNION, TypeTable } from "../src/hir/types/types.ts";
import { BIND_FLAG_HAS_DEFAULT, DECL_CLASS, DECL_FLAG_ANONYMOUS, DECL_FUNC, defRefIndex, isLocalDefRef } from "../src/hir/tree/segment.ts";
import { BOP_INSTANCEOF, HK_BINARY, HK_CLOSURE, HK_INSTANCEOF, HK_SUPER_CTOR } from "../src/hir/schema.ts";
import { compileSource } from "./support/front-end.mjs";

async function hirOf(source) {
  const out = await compileSource(source);
  const hir = out.hirModules.get("demo:main.ts");
  assert.equal(verifyHirSeg(hir).ok, true);
  return { hir, dump: dumpTreeSeg(hir), types: TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s)) };
}

describe("real checker: front-end answers to the dev backend", () => {
  it("#14 / #15: a statically named class in instanceof is HK_INSTANCEOF; every super(...) targets the parent class", async () => {
    const { hir, dump } = await hirOf(
      "class P { n: number; constructor(n: number) { this.n = n; } }\n" +
        "class Q extends P { f = 1; }\nclass R extends Q { g = 2; }\n" +
        "class S extends P { constructor() { super(5); } }\n" +
        "export function t(x: unknown, k: typeof P): boolean[] { return [x instanceof Q, x instanceof R, x instanceof k]; }\n" +
        "console.log(t(new R(1), Q), new S().n);\n",
    );
    let instanceofs = 0;
    let valueInstanceofs = 0;
    let superCtors = 0;
    for (let id = 1; id < hir.nodeCount; id++) {
      const k = hir.kindOf(id);
      if (k === HK_INSTANCEOF) {
        instanceofs++;
        const ref = hir.slotB(id);
        assert.ok(isLocalDefRef(ref) && hir.getDecl(defRefIndex(ref)).kind === DECL_CLASS, dump);
      } else if (k === HK_BINARY && hir.flagsOf(id) === BOP_INSTANCEOF) {
        valueInstanceofs++;
        assert.notEqual(hir.kindOf(hir.slotB(id)), HK_CLOSURE, `a literal class value on the right of instanceof\n${dump}`);
      } else if (k === HK_SUPER_CTOR) {
        superCtors++;
        const ref = hir.extra[hir.slotB(id)];
        assert.ok(isLocalDefRef(ref) && hir.getDecl(defRefIndex(ref)).kind === DECL_CLASS, `super(...) target ${ref}\n${dump}`);
      }
    }
    assert.equal(instanceofs, 2, dump);
    assert.equal(valueInstanceofs, 1, dump);
    assert.equal(superCtors, 3, dump); // Q's and R's synthesized constructors and S's explicit one
  });

  it("#22: a capture-box read has the binding's declared type, not the narrowing at the read site", async () => {
    const { hir, dump } = await hirOf(
      "class A { w = 1; }\nclass B { w = \"b\"; }\n" +
        "export function f(): number | string {\n  let o: A | B = new A();\n  const write = (): void => { o = new B(); };\n" +
        "  if (o instanceof A) { write(); return o.w; }\n  return 0;\n}\n",
    );
    let declared;
    for (let b = 1; b <= hir.bindCount; b++) if (hir.getBind(b).name === "o") declared = hir.getBind(b).typeId;
    assert.ok(declared !== undefined);
    const reads = [...dump.matchAll(/HK_BOX_GET :t(\d+)/g)].map((m) => Number(m[1]));
    assert.ok(reads.length >= 2, dump);
    for (const t of reads) assert.equal(t, declared, dump);
  });

  it("#21: fresh arrays take the array type they land on (let, assignment, return, expression body, argument, nested)", async () => {
    const { dump, types } = await hirOf(
      "const a: unknown[] = [1, 2];\n" +
        "export function r(): (number | string)[] { return [1, 2]; }\n" +
        "let c: (string | number)[] | undefined;\nc = [3];\n" +
        "function take(xs: unknown[]): number { return xs.length; }\n" +
        "const nested: unknown[][] = [[1], [2, 3]];\n" +
        "const arrow = (): unknown[] => [7];\n" +
        "console.log(a, c, take([1, 2]), nested, arrow());\n",
    );
    const lits = [...dump.matchAll(/HK_ARRAY_LIT :t(\d+)/g)].map((m) => types.getType(Number(m[1])));
    assert.equal(lits.length, 8, dump);
    for (const e of lits) {
      assert.equal(e?.tag, TY_ARRAY, dump);
      const el = types.getType(e.elem);
      // every literal's element type is the target's: unknown, number | string, or unknown[] for the outer nested one
      const ok = el?.tag === TY_UNKNOWN || el?.tag === TY_UNION || (el?.tag === TY_ARRAY && types.getType(el.elem)?.tag === TY_UNKNOWN);
      assert.ok(ok, `literal of element type tag ${el?.tag}\n${dump}`);
    }
  });

  it("#16: declarations t6 synthesizes are in the program's declaration and class tables", async () => {
    const out = await compileSource(
      "class C { x = 1; y: number[] = []; }\nclass D extends C { z = 2; }\n" +
        "const f = (a: number): number => a + new D().z;\nconsole.log(f(1), new C().x);\n",
    );
    const hir = out.hirModules.get("demo:main.ts");
    const { decls, classes, types } = out.program;
    for (let i = 0; i < hir.declCount; i++) {
      const d = hir.getDecl(i);
      const e = decls.resolveAndGet(`demo:main.ts#${d.declPath}`);
      assert.ok(e !== undefined, `${d.declPath} not in the declaration table`);
      assert.equal(e.kind, d.kind, d.declPath);
      assert.equal(e.declIndex, i, d.declPath);
      if (d.typeId !== 0) assert.notEqual(types.toGlobalType("demo:main.ts", e.localTypeId), 0, d.declPath);
    }
    assert.ok(Array.from({ length: hir.declCount }, (_, i) => hir.getDecl(i)).some(d => d.name === "f" && d.kind === DECL_FUNC && d.bodyNode !== 0));
    assert.ok(out.program.sharedBacking(false).byteLength > 0); // the extended tables still encode
    for (const c of ["C", "D"]) {
      const ctor = classes.getClass(`demo:main.ts#${c}`)?.ctorDeclId;
      assert.ok(ctor !== undefined, `${c} has no constructor`);
      assert.equal(decls.getDecl(ctor)?.declPath, `${c}.constructor`);
    }
  });

  it("#23: parameters with defaults are flagged; function values carry their inferred names", async () => {
    const out = await compileSource(
      "function p(a: number, b = 2, c?: number, ...r: number[]): number { return a + b + (c ?? 0) + r.length; }\n" +
        "const h = (): number => 1;\nlet k: () => number;\nk = () => 5;\n" +
        "const o = { m: (): number => 2, n: function (): number { return 3; } };\n" +
        "class K { x = (): number => 4; static s = (): number => 6; }\n" +
        "function outer(d = (): number => 7): number { return d(); }\n" +
        "const anon = [(): number => 9];\nconst prop: { q?: () => number } = {};\nprop.q = () => 10;\n" +
        "console.log(p(1), h(), k(), o.m(), o.n(), new K().x(), K.s(), outer(), anon.length, prop.q());\n",
    );
    const hir = out.hirModules.get("demo:main.ts");
    const pIdx = [...Array(hir.declCount).keys()].find((i) => hir.getDecl(i).declPath === "p");
    const flags = hir.declParamsOf(pIdx).map((b) => [hir.getBind(b).name, (hir.getBind(b).kindAndFlags & BIND_FLAG_HAS_DEFAULT) !== 0]);
    assert.deepEqual(flags, [["a", false], ["b", true], ["c", false], ["r", false]]);
    const functionValues = new Set();
    for (let id = 1; id < hir.nodeCount; id++) {
      if (hir.is(id, HK_CLOSURE) && isLocalDefRef(hir.slotA(id))) functionValues.add(hir.slotA(id));
    }
    const names = [...functionValues].map(ref => hir.getDecl(defRefIndex(ref)).name);
    // the two anonymous arrows and K's `@new` factory have no JS name: "" with DECL_FLAG_ANONYMOUS
    assert.deepEqual(names.sort(), ["", "", "", "d", "h", "k", "m", "n", "s", "x"]);
    for (const ref of functionValues) {
      const d = hir.getDecl(defRefIndex(ref));
      assert.equal((d.flags & DECL_FLAG_ANONYMOUS) !== 0, d.name === "", d.declPath);
    }
  });
  it("`#x` reads and writes carry the member name; a receiver that is not statically the declaring class is brand-checked", async () => {
    const { dump } = await hirOf(
      "class A {\n  #x = 1;\n  get(): number { return this.#x; }\n  set(v: number): void { this.#x = v; }\n" +
        "  static either(o: B | C): number { return o.#x; }\n  static sub(b: B): number { return b.#x; }\n}\n" +
        "class B extends A { b = 1; }\nclass C extends A { c = 2; }\n" +
        "console.log(new A().get(), A.either(new B()), A.sub(new B()));\n",
    );
    const names = [...dump.matchAll(/HK_PROP(?:_SET)? :t\d+ (?:flags=1 )?(?:prop=)?"([^"]*#x)"/g)].map((m) => m[1]);
    assert.ok(names.length >= 5, dump); // initializer, get, set, either, sub
    for (const n of names) assert.equal(n, "#x", dump);
    // o: B | C is converted (checked) to A; b: B (a subclass) and this are not
    assert.equal([...dump.matchAll(/HK_CONVERT :t\d+ conv=CHECK/g)].length, 1, dump);
    assert.match(dump, /HK_PROP :t\d+ flags=1 "#x" \(HK_CONVERT :t\d+ conv=CHECK \(HK_LOCAL_GET :t\d+ b\d+\("o"\)\)\)/, dump);
  });
  it("#27: std's \"@@iterator\" spelling is the well-known member \"@\\x01iterator\"; a user string key \"@@iterator\" is not", async () => {
    const out = await compileSource(
      'class R { *[Symbol.iterator](): Generator<number> { yield 1; } }\nconst o = { "@@iterator": 1 };\n' +
        "function* g(): Generator<number> { yield 2; }\nfor (const x of g()) console.log(x, [...new R()], o[\"@@iterator\"]);\n",
      { stdClosure: true },
    );
    const iter = dumpTreeSeg(out.hirModules.get("std:src/collections/iter.ts"));
    assert.match(iter, /\(decl #\d+ "__Generator\.@\\x01iterator" kind=5/, iter);
    assert.doesNotMatch(iter, /"@@iterator"/, iter);
    const main = dumpTreeSeg(out.hirModules.get("demo:main.ts"));
    assert.match(main, /"R\.@\\x01iterator"/, main);
    assert.match(main, /"@@iterator"/, main); // the user's own string key
  });
  it("#45: a static private method is called without a receiver", async () => {
    const { dump } = await hirOf(
      "class D {\n  static #s(n: number): number { return n * 2; }\n  static go(): number { return D.#s(3); }\n}\nconsole.log(D.go());\n",
    );
    assert.match(dump, /\(HK_RETURN \(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LIT_NUM :t\d+ 3\)\)\)/, dump);
  });
  it("#46: each synthesized function value lists its own parameters (nested expression-bodied arrows)", async () => {
    const out = await compileSource(
      "const curry = (a: number) => (b: number) => (c: number) => a + b + c;\n" +
        "const blk = (p: number) => { return (q: number) => p + q; };\n" +
        "function outer(x: number): (y: number) => number { return (y) => x * y; }\n" +
        "console.log(curry(1)(2)(3), blk(1)(2), outer(2)(3));\n",
    );
    const seg = out.hirModules.get("demo:main.ts");
    const params = {};
    for (let i = 0; i < seg.declCount; i++) params[seg.getDecl(i).declPath] = (seg.declParamsOf(i) ?? []).map((b) => seg.getBind(b).name).join(",");
    const got = Object.values(params).filter((v) => v !== "").sort();
    assert.deepEqual(got, ["a", "b", "c", "p", "q", "x", "y"], JSON.stringify(params));
  });
  it("an imported function taken as a value is a zero-capture HK_CLOSURE of the import, like a local one", async () => {
    const out = await compileSource(
      'import { twice } from "./a.js";\nconst h = twice;\nconsole.log(h(2), [1, 2].map(twice));\n',
      {},
      { "a.ts": "export function twice(n: number): number { return n * 2; }\n" },
    );
    const hir = out.hirModules.get("demo:main.ts");
    assert.equal(verifyHirSeg(hir).ok, true);
    const dump = dumpTreeSeg(hir);
    assert.match(dump, /HK_LET var=const b\d+\("h"\) \(HK_CLOSURE :t\d+ imp#\d+\("demo:a\.ts#twice"\)\)/, dump);
    assert.doesNotMatch(dump, /HK_GLOBAL_GET :t\d+ imp#\d+\("demo:a\.ts#twice"\)/, dump);
  });
  it("a binding read keeps a nominal narrowing and drops a structural collapse at a merge", async () => {
    const { hir, dump } = await hirOf(
      "interface Shape { w: number }\nclass A implements Shape { w = 1; }\nclass B implements Shape { w = 2; h = 3; }\n" +
        "class Pup extends A {}\nclass Dog extends A { bark(): string { return \"woof\"; } }\n" +
        "function takesPup(p: Pup): number { return p.w; }\nfunction takesTypeError(e: TypeError): string { return e.message; }\n" +
        "export function merged(oShape: Shape): number {\n  let n = 0;\n  if (oShape instanceof A) n = 1;\n" +
        "  else if (oShape instanceof B) n = 2;\n  return n + oShape.w;\n}\n" +
        "export function pup(aPup: A): number { if (aPup instanceof Pup) return takesPup(aPup); return 0; }\n" +
        "export function err(eErr: Error): string { if (eErr instanceof TypeError) return takesTypeError(eErr); return \"\"; }\n" +
        "export function dog(aNull: A | null): string { if (aNull instanceof Dog) return aNull.bark(); return \"\"; }\n",
    );
    const declOf = (name) => {
      for (let b = 1; b <= hir.bindCount; b++) if (hir.getBind(b).name === name) return hir.getBind(b).typeId;
      assert.fail(`no binding ${name}`);
    };
    const reads = (name) => [...dump.matchAll(new RegExp(`HK_LOCAL_GET :t(\\d+) b\\d+\\("${name}"\\)`, "g"))].map((m) => Number(m[1]));
    // the merge read `oShape.w` (A | B | Shape reduced to A) is written with the declared type
    assert.equal(reads("oShape").at(-1), declOf("oShape"), dump);
    // the narrowed reads passed on / called on are the subclass, though Pup ≡ A and TypeError ≡ Error structurally
    for (const name of ["aPup", "eErr", "aNull"]) {
      const rs = reads(name);
      assert.equal(rs.length, 2, dump);
      assert.notEqual(rs[1], declOf(name), `${name}\n${dump}`);
      assert.notEqual(rs[1], rs[0], `${name}\n${dump}`);
    }
  });
});

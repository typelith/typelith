// End to end against the real checker: the type-model extensions — user brand
// types (①), closed object-type intersections (②) and the primitive-admission mask (③). Behaviour lives in fixtures
// under tests/trace/own (brand-types, ...); this file covers what the front end accepts, how it is written into
// SEC_TYPES, and what is still rejected with which code. Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { compileSource } from "./support/front-end.mjs";

const TY_INTERSECTION = 22;

/** the entries of main.ts's SEC_TYPES */
function mainTypes(out) {
  const seg = [...out.tirModules].find(([m]) => m.endsWith("main.ts"))[1];
  const types = seg.types;
  const entries = [];
  for (let id = 1; id <= types.size; id++) entries.push(types.getType(id));
  return entries;
}

const BRANDS = `declare const BRAND: unique symbol;
type Brand<T, Names extends object> = T & { readonly [BRAND]: Names };
export type NodeId = Brand<number, { readonly NodeId: true }>;
export type ExprId = Brand<NodeId, { readonly ExprId: true }>;
export type Path = string & { readonly __path: true };
`;

describe("real checker lithEmitTir: type model", () => {
  it("① brands are erased to their primitive: no intersection entry is written", async () => {
    const main = `import type { ExprId, NodeId, Path } from "./brands.js";
const e = 3 as ExprId;
const n: NodeId = e;
const p = "/a" as Path;
const plain: string & {} = "x";
const sized: string & { readonly length: number } = "y";
type Dir = ("up" | "down") & { readonly __dir: true };
const d = "up" as Dir;
console.log(e + n, p.length, plain, sized.length, d);
`;
    const out = await compileSource(main, ({ stdClosure: true }), { "brands.ts": BRANDS });
    assert.equal(out.ok, true);
    assert.equal(mainTypes(out).filter((e) => e?.tag === TY_INTERSECTION).length, 0);
  });

  it("① reading a brand member is TSS1080", async () => {
    await assert.rejects(
      compileSource(`import type { Path } from "./brands.js";\nconst p = "/a" as Path;\nconsole.log(p.__path);\n`, ({ stdClosure: true }), { "brands.ts": BRANDS }),
      /TSS1080/,
    );
    for (const read of ["const { __a: a } = id; return a;", "return id[k];"]) {
      const source = `type Id = number & { readonly __a: true; readonly __b: true };
        export function read(id: Id, k: "__a" | "__b") { ${read} }`;
      await assert.rejects(compileSource(source, ({ stdClosure: true })), /TSS1080/);
    }
    const viaSymbol = `declare const B: unique symbol;
type Id = number & { readonly [B]: "Id" };
const i = 1 as Id;
console.log(i[B]);
`;
    await assert.rejects(compileSource(viaSymbol, ({ stdClosure: true })), /TSS1080/);
  });

  it("① a primitive with an object type that is not a brand is TSS1081", async () => {
    await assert.rejects(compileSource(`type T = string & { length: string };\nconst t = "a" as unknown as T;\nconsole.log(t);\n`, ({ stdClosure: true })), /TSS1081/);
    await assert.rejects(compileSource(`type T = number & { (): void };\nconst t = 1 as unknown as T;\nconsole.log(t);\n`, ({ stdClosure: true })), /TSS1081/);
  });

  it("① two brands under the same key collapse to never in TS: TSS1083", async () => {
    const main = `declare const B: unique symbol;
type Brand<T, N> = T & { readonly [B]: N };
type A = Brand<number, "A">;
type AB = Brand<A, "B">;
function f(x: AB): number { return x; }
console.log(f);
`;
    await assert.rejects(compileSource(main, ({ stdClosure: true })), /TSS1083/);
  });

  it("② a closed object intersection is one merged TY_OBJECT with the checker's member flags", async () => {
    const main = `interface Named { readonly name: string; label?: string }
type Sized = { width: number; label?: string; area(): number };
export type Box = Named & Sized;
export function show(b: Box): string { return b.name + b.width + b.area(); }
console.log(show({ name: "a", width: 2, area: () => 4 }));
`;
    const out = await compileSource(main, ({ stdClosure: true }));
    assert.equal(out.ok, true);
    const entries = mainTypes(out);
    assert.equal(entries.filter((e) => e?.tag === TY_INTERSECTION).length, 0);
    const merged = entries.find((e) => e?.tag === 16 && e.members.length === 4);
    assert.ok(merged, "no merged object entry with 4 members");
    const flags = Object.fromEntries(merged.members.map((m) => [m.name, m.flags]));
    assert.deepEqual(flags, { name: 2, label: 1, width: 0, area: 4 }); // readonly / optional (both sides) / plain / method
  });

  it("② class & object is TSS1082, conflicting members TSS1083, a number index signature in the merge TSS8001", async () => {
    for (const intersection of ["T & C", "C & unknown[]"]) {
      await assert.rejects(compileSource(`class C { x = 1 }
        export function read<T>(v: ${intersection}): number { return v.x; }`, ({ stdClosure: true })), /TSS1082/);
    }
    await assert.rejects(compileSource(`class C { x = 1 }\nfunction f(v: C & { y: number }): number { return v.x + v.y; }\nconsole.log(f);\n`, ({ stdClosure: true })), /TSS1082/);
    await assert.rejects(compileSource(`type T = { a: string } & { a: number };\nfunction f(v: T): T { return v; }\nconsole.log(f);\n`, ({ stdClosure: true })), /TSS1083/);
    await assert.rejects(compileSource(`type T = { a: number } & { [k: number]: number };\nfunction f(v: T): number { return v.a; }\nconsole.log(f);\n`, ({ stdClosure: true })), /`number` keys/);
  });

  it("② a string index signature in the merge is one TY_OBJECT with stringIndex, as without the intersection", async () => {
    const main = `type T = { a: number } & { [k: string]: number };
export function f(v: T): number { return v.a + (v["b"] ?? 0); }
console.log(f({ a: 1, b: 2 }));
`;
    const out = await compileSource(main, ({ stdClosure: true }));
    assert.equal(out.ok, true);
    const entries = mainTypes(out);
    assert.equal(entries.filter((e) => e?.tag === TY_INTERSECTION).length, 0);
    const merged = entries.find((e) => e?.tag === 16 && e.stringIndex !== undefined && e.members.length === 1);
    assert.ok(merged, "no TY_OBJECT with member a and a string index");
    assert.equal(merged.members[0].name, "a");
  });

  it("③ structural objects and interface references carry the checker's primitive-admission mask", async () => {
    const main = `export function a(x: { toString(): string }): string { return String(x); }
export function b(x: { readonly length: number }): number { return x.length; }
export function c(x: { a?: number }): number { return x.a ?? 0; }
export interface Fixed { toFixed(digits?: number): string }
export function d(x: Fixed): string { return String(x); }
export function e(x: Object): string { return typeof x; }
export function f(x: { size: number }): number { return x.size; }
console.log(a(1), b("ab"), c({}), d(2), e(true), f({ size: 1 }));
`;
    const out = await compileSource(main, ({ stdClosure: true }));
    assert.equal(out.ok, true);
    const entries = mainTypes(out);
    const objAdmits = (name) => {
      const o = entries.find((e) => e?.tag === 16 && e.members.length === 1 && e.members[0].name === name);
      assert.ok(o, `no object with member ${name}`);
      return (o.flags >>> 3) & 15;
    };
    assert.equal(objAdmits("toString"), 1 | 2 | 4 | 8);
    assert.equal(objAdmits("length"), 1); // strings only
    assert.equal(objAdmits("a"), 0); // a weak type admits no primitive
    assert.equal(objAdmits("size"), 0);
    const iface = (name) => entries.find((e) => e?.tag === 17 && e.def.endsWith(`#${name}`));
    assert.equal(iface("Fixed").admits, 2); // numbers only
    assert.equal(iface("Object").admits, 1 | 2 | 4 | 8);
  });

  it("② stage 2: a type parameter with one object type stays TY_INTERSECTION; with two object types it is rejected", async () => {
    const main = `export function f<P extends object>(p: { mode?: string } & P): string { return p.mode ?? "sync"; }
console.log(f({ x: 1 }));
`;
    const out = await compileSource(main, ({ stdClosure: true }));
    assert.equal(out.ok, true);
    const inter = mainTypes(out).filter((e) => e?.tag === TY_INTERSECTION);
    assert.ok(inter.length > 0, "no TY_INTERSECTION for { mode?: string } & P");
    await assert.rejects(
      compileSource(`export function g<P>(p: { a: number } & { b: number } & P): number { return p.a + p.b; }\nconsole.log(g);\n`, ({ stdClosure: true })),
      /TSS8001.*this intersection/,
    );
  });

  it("① a unique-symbol computed key is allowed in a type only, not in an object literal", async () => {
    const main = `declare const B: unique symbol;
const o = { [B]: 1 };
console.log(o);
`;
    await assert.rejects(compileSource(main, ({ stdClosure: true })), /TSS1027/);
  });

  // The canonical keys of a dense cycle are computed once per entry (hir/types/canon-key-run.ts); the path-based keys took 18 s at n = 9 (n = 10 hit the 120 s front-end timeout).
  it("12 mutually referencing anonymous object type aliases compile in seconds", async () => {
    const n = 12;
    const lines = [];
    for (let i = 0; i < n; i++) {
      const fields = [`v${i}: number`];
      for (let j = 0; j < n; j++) if (j !== i) fields.push(`f${j}: U${j} | null`);
      lines.push(`type U${i} = { ${fields.join("; ")} };`);
    }
    const init = ["v0: 0"];
    for (let j = 1; j < n; j++) init.push(`f${j}: null`);
    lines.push(`const u0: U0 = { ${init.join(", ")} };`, "console.log(u0.v0);");
    const t0 = performance.now();
    await compileSource(lines.join("\n") + "\n");
    const s = (performance.now() - t0) / 1000;
    assert.ok(s < 30, `front end took ${s.toFixed(1)} s for n = ${n}`);
  });

  it("a private member without a type in a declaration is unknown; a written `any` is still rejected", async () => {
    const main = 'import type { C } from "./lib/c.js";\ndeclare class D { private z; w: string }\nexport const f = (c: C, d: D): string => `${c.y}${d.w}`;\n';
    const withClass = (body) => compileSource(main, {}, {}, undefined, undefined, undefined, { "lib/c.d.ts": `export declare class C { ${body} y: number; }\n` });
    assert.ok((await withClass("private x; private m; private static s;")).ok);
    await assert.rejects(withClass("private x: any;"), /TSS1001/);
  });
});

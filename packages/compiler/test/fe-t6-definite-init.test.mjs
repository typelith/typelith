// The source of the definitely-initialized fact (fe/passes/t6/t6-definite-init.ts): on the final HIR, t6 analyzes constructors for "written on every path before this escapes"
// and marks DECL_FLAG_DEFINITELY_INIT on the field rows and constructor rows of SEC_DECLS. Cases cover escapes, branches and read-before-write counterexamples.
// Runs the real checker.

import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { DECL_CTOR, DECL_FLAG_DEFINITELY_INIT, DECL_FIELD } from "../src/hir/tree/segment.ts";
import { compileSource } from "./support/front-end.mjs";

const SOURCE = `
class Rng { s = 1; next(): number { this.s = (this.s * 31) % 1000; return this.s; } }
const rng = new Rng();
const o = { f: true };
export class Root1 { a: number; constructor(a: number) { this.a = a; } }
export class Root2 { a = 1; b = 2; }
export class Root4 { n: number; items: number[]; constructor(xs: number[]) { this.items = xs.slice(); this.n = xs.length; } }
export class Root5 { flag: boolean; constructor() { this.flag = o.f; } }
export class Root6 { a: number; b: number; constructor(c: boolean) { this.a = 1; if (c) console.log("c"); this.b = 2; } }
export class Ball { x: number; y: number; constructor() { this.x = rng.next() % 500; this.y = rng.next() % 500; } }
export class Sub1 extends Root1 { b: number; constructor() { super(1); this.b = 2; } }
export class Sub2 extends Root1 { b = 2; }
export class Branch { a: number; constructor(c: boolean) { if (c) { this.a = 1; } else { this.a = 2; } } }
export class OneArm { a?: number; b: number; constructor(c: boolean) { if (c) this.a = 1; this.b = 3; } }
export class Escapes { a: number; b: number; constructor() { this.a = 1; this.m(); this.b = 2; } m(): void {} }
export class Captures { a: number; b: number; f: () => number; constructor() { this.a = 1; this.f = () => this.a; this.b = 2; } }
export class ReadFirst { x?: number; y: number; constructor() { this.y = (this.x ?? 0) + 1; this.x = 2; } }
export class Early { a: number; b?: number; constructor(c: boolean) { this.a = 1; if (c) return; this.b = 2; } }
export class FromEscaper extends Escapes { z: number; constructor() { super(); this.z = 1; } }
`;

/** class name → { ctor: whether the constructor row carries the flag, fields: own field names carrying it } */
function flagsByClass(out) {
  const decls = out.program.decls;
  const byClass = new Map();
  for (const mod of out.program.initOrder) {
    for (const id of decls.declsOfModule(mod)) {
      const d = decls.getDecl(id);
      if (d.ownerId === 0) continue;
      const owner = decls.getDecl(d.ownerId);
      if (owner === undefined) continue;
      let row = byClass.get(owner.name);
      if (row === undefined) byClass.set(owner.name, row = { ctor: undefined, fields: [] });
      const set = (d.flags & DECL_FLAG_DEFINITELY_INIT) !== 0;
      if (d.kind === DECL_CTOR) row.ctor = set;
      if (d.kind === DECL_FIELD && set) row.fields.push(d.name);
    }
  }
  for (const row of byClass.values()) row.fields.sort();
  return byClass;
}

describe("t6 constructor definite initialization (source)", () => {
  for (const end of ["return", "throw 1"]) {
    it(`BC-1 #01: only writes before escape count even on ${end}`, async () => {
      const out = await compileSource(`
        let leaked: C | undefined;
        export class C {
          before: number;
          after?: number;
          constructor(fail: boolean) {
            this.before = 7;
            if (fail) { leaked = this; ${end}; }
            this.after = 42;
          }
        }
        export function observe() { return leaked; }`);
      assert.deepEqual(flagsByClass(out).get("C"), { ctor: false, fields: ["before"] });
    });
  }

  it("treats an inherited field implemented by accessors as a constructor escape", async () => {
    const fixture = new URL("../../../tests/trace/own/derived-accessor-init.ts", import.meta.url);
    const out = await compileSource(readFileSync(fixture, "utf8"));
    assert.deepEqual(flagsByClass(out).get("Derived"), { ctor: false, fields: [] });
  });

  it("marks fields written on every path before `this` escapes, and constructors where `this` never escapes", async () => {
    const out = await compileSource(SOURCE);
    const got = flagsByClass(out);
    const want = {
      Root1: { ctor: true, fields: ["a"] },
      Root2: { ctor: true, fields: ["a", "b"] },
      Root4: { ctor: true, fields: ["items", "n"] },
      Root5: { ctor: true, fields: ["flag"] },
      Root6: { ctor: true, fields: ["a", "b"] },
      Ball: { ctor: true, fields: ["x", "y"] },
      Sub1: { ctor: true, fields: ["b"] },
      Sub2: { ctor: true, fields: ["b"] },
      Branch: { ctor: true, fields: ["a"] },
      OneArm: { ctor: true, fields: ["b"] },
      Escapes: { ctor: false, fields: ["a"] },
      Captures: { ctor: false, fields: ["a"] },
      ReadFirst: { ctor: true, fields: ["y"] },
      Early: { ctor: true, fields: ["a"] },
      // its own field is written before any escape in its own constructor; the consumer also needs Escapes' ctor bit, which is clear
      FromEscaper: { ctor: true, fields: ["z"] },
    };
    for (const [name, row] of Object.entries(want)) assert.deepEqual(got.get(name), row, name);
  });
});

for (const body of [
  "for(let i=0;i<1;i++,leak(this)){continue}",
  "for(let i=0;i<1;i++,leak(this)){if(k) continue; while(k){} break}",
  "for(; (leak(this),false);) { this.x=1 }",
  "do {leak(this)} while((this.x=1,false))",
  "switch(k){case 0:console.log(k);case (this.x=1):leak(this);break}",
  "outer: for(let i=0;i<1;i++,leak(this)){while(k){try {break outer} finally {continue outer}} break}",
]) it("no definite write before escape in " + body, async () => {
  const out = await compileSource(`
    function leak(o: object) {}
    export class C { x: number; constructor(k:number) { ${body} this.x=2; } }
  `);
  assert.deepEqual(flagsByClass(out).get("C"), { ctor: false, fields: [] });
});

it("finally writes before returning and overrides an earlier return", async () => {
  const out = await compileSource(`
    export class C { x?: number; constructor() { try { return } finally { this.x=2 } } }
    export class D { x?: number; constructor() { do { try { return } finally { break } } while(false); this.x=2; } }
  `);
  for (const name of ["C","D"]) assert.deepEqual(flagsByClass(out).get(name), { ctor: true, fields: ["x"] });
});

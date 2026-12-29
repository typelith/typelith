// Class structural expansion, capture hash identity, `declare` fields.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LocalProgramTypeContext } from "../src/fe/assemble/type-import.ts";
import { MEM_METHOD, MEM_READONLY, TY_OBJECT } from "../src/hir/types/types.ts";
import { compileSource } from "./support/front-end.mjs";

/** The structural members of class `def` ("name" -> flags), expanded the way t2-macro and tv-verify-tir see it. */
function structureOf(out, def, typeArgs = []) {
  const program = out.program;
  const mod = "demo:main.ts";
  const types = out.hirModules.get(mod).types.clone();
  const source = { decls: program.decls, classes: program.classes, typesOf: (m) => out.hirModules.get(m)?.types };
  const ctx = new LocalProgramTypeContext(source, types);
  const id = ctx.expandNominalStructure(`${mod}#${def}`, typeArgs);
  assert.ok(id !== undefined, `${def} expands`);
  const entry = types.getType(id);
  assert.equal(entry.tag, TY_OBJECT);
  return new Map(entry.members.map((m) => [m.name, { flags: m.flags, type: types.getType(m.type) }]));
}

const captureHashes = (out) => {
  const seg = out.hirModules.get("demo:main.ts");
  const m = new Map();
  for (let i = 0; i < seg.declCount; i++) {
    const d = seg.getDecl(i);
    if (d.captureHash !== 0) m.set(d.declPath, d.captureHash);
  }
  return m;
};

describe("class structure, capture hashes and declare fields", () => {
  it("a class expands to its public data, accessor and method members only", async () => {
    const out = await compileSource(`
      export class Store {
        #h = 1;
        private p = 2;
        protected q = 3;
        pub = 4;
        private store = 10;
        get count(): number { return this.store + this.#h; }
        set count(v: number) { this.store = v + this.p + this.q; }
        get ro(): string { return "r"; }
        set wo(v: boolean) { this.store = v ? 1 : 0; }
        visible(): number { return 3; }
        private hidden(): number { return 2; }
        protected prot(): number { return 1; }
      }
      export const s = new Store();
    `, { stdClosure: true });
    const members = structureOf(out, "Store");
    assert.deepEqual([...members.keys()].sort(), ["count", "pub", "ro", "visible", "wo"]);
    assert.equal(members.get("count").flags & MEM_METHOD, 0, "a getter / setter pair is a data property");
    assert.equal(members.get("count").flags & MEM_READONLY, 0, "with a setter it is writable");
    assert.notEqual(members.get("ro").flags & MEM_READONLY, 0, "a getter without a setter is readonly");
    assert.equal(members.get("wo").flags & MEM_METHOD, 0);
    assert.notEqual(members.get("visible").flags & MEM_METHOD, 0);
  });

  it("the captureHash names the captured binding, not only its type", async () => {
    const mk = (name) => compileSource(`
      export function make() {
        const a: number = 1, b: number = 2;
        return () => ${name} + 1;
      }
    `, { stdClosure: true });
    const [ha, hb, ha2] = (await Promise.all([mk("a"), mk("b"), mk("a")])).map(captureHashes);
    assert.equal(ha.size, 1);
    assert.equal(hb.size, 1);
    assert.notEqual([...ha.values()][0], [...hb.values()][0], "log(a) -> log(b) of the same type changes the hash");
    assert.equal([...ha.values()][0], [...ha2.values()][0], "the hash is deterministic");
  });

  it("REV2-7: the captureHash carries a lexical coordinate: an inner shadowing binding of the same name and type differs", async () => {
    const outer = await compileSource(`
      export function start(x: number) { return () => x + 1; }
    `, { stdClosure: true });
    const shadow = await compileSource(`
      export function start(x: number) { { const x: number = 2; return () => x + 1; } }
    `, { stdClosure: true });
    const unrelated = await compileSource(`
      export function other(a: number, b: number) { return a + b; }
      export function start(x: number) { return () => x + 1; }
    `, { stdClosure: true });
    const only = (out) => [...captureHashes(out).values()][0];
    assert.notEqual(only(outer), only(shadow), "param x vs inner const x");
    assert.equal(only(outer), only(unrelated), "an edit in another function does not move the hash");
  });

  it("a `declare` field keeps its structural type and no class is special-cased", async () => {
    const out = await compileSource(`
      export class C { a = 1; declare z: number; b = 2; }
      export class E extends Error { declare code: string; }
      export const c = new C();
      export const e = new E("m");
    `, { stdClosure: true });
    const c = structureOf(out, "C");
    assert.deepEqual([...c.keys()].sort(), ["a", "b", "z"], "declare z is a member of C's structure");
    const e = structureOf(out, "E");
    assert.ok(e.has("code"), "a declare field on an Error subclass is a structural member");
    assert.ok(e.has("message") && e.has("name"), "Error's own declare fields are ordinary structural members");
  });
});

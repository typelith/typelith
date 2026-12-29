// Regression tests: Array subclass (TSS1065), spread and `this` in methods, and `declare` fields.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AssembledProgram } from "../src/fe/assemble/program.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";

describe("frontend regressions", () => {
  it("ordinary string literals like console.log('unusedMethod') do not keep unrelated class methods alive", async () => {
    const out = await compileSource(`
      class C {
        unusedMethod(): number { return 42; }
        inChecked(): number { return 7; }
        reflected(): number { return 9; }
      }
      export const c = new C();
      console.log("unusedMethod");
      export const hasIt = "inChecked" in c;
      export const gotIt = Reflect.get<unknown>(c, "reflected");
    `, { stdClosure: true });
    assert.ok(!out.program.reachableDefs.has("demo:main.ts#C.unusedMethod"), "console.log('unusedMethod') must not retain C.unusedMethod");
    assert.ok(out.program.reachableDefs.has("demo:main.ts#C.inChecked"), "'inChecked' in c must retain C.inChecked");
    assert.ok(out.program.reachableDefs.has("demo:main.ts#C.reflected"), "Reflect.get(c, 'reflected') must retain C.reflected");
  });

  it("StdIndex discovers methodValueLang and @lang reflectHasMember from std exports", async () => {
    const out = await compileSource(`
      type J = { join(): string };
      export function read(x: J): (this: J) => string { return x.join; }
      export function setIt(o: { a: number }) { return Reflect.set(o, "a", 2); }
    `, { stdClosure: true });
    assert.ok(out.std.index.methodValueLang.has("Array.prototype.join"));
    assert.ok(out.std.index.lang.has("reflectHasMember"));
    assert.ok(out.program.reachableDefs.has(out.std.index.methodValueLang.get("Array.prototype.join").def));
    assert.ok(out.program.reachableDefs.has(out.std.index.lang.get("reflectHasMember").def));
  });

  it("t6-closures records captureHash in SEC_DECLS and session exposes zero-copy reachableRoots", async () => {
    const out1 = await compileSource(`
      export function make(x: number) {
        const plain = (a: number) => a + 1;
        const cap = (a: number) => a + x;
        return [plain, cap] as const;
      }
    `, { stdClosure: true });
    const out2 = await compileSource(`
      export function make(x: string) {
        const plain = (a: number) => a + 1;
        const cap = (a: number) => a + x.length;
        return [plain, cap] as const;
      }
    `, { stdClosure: true });
    const hashes = (out) => {
      const seg = out.hirModules.get("demo:main.ts");
      const m = new Map();
      for (let i = 0; i < seg.declCount; i++) {
        const d = seg.getDecl(i);
        m.set(d.declPath, d.captureHash);
      }
      return m;
    };
    const h1 = hashes(out1);
    const h2 = hashes(out2);
    const nonzero1 = [...h1.values()].filter((v) => v !== 0);
    const nonzero2 = [...h2.values()].filter((v) => v !== 0);
    assert.equal(nonzero1.length, 1, "exactly one capturing closure has non-zero captureHash");
    assert.equal(nonzero2.length, 1);
    assert.notEqual(nonzero1[0], nonzero2[0], "changing captured type changes captureHash");

    // Zero-copy TreeSeg.withRoots + LPRG round-trip of reachableRoots
    assert.ok(out1.program.reachableRoots !== undefined && out1.program.reachableRoots.size > 0);
    const roundTrip = AssembledProgram.fromBacking(out1.program.sharedBacking(false));
    assert.equal(roundTrip.reachableRoots?.size, out1.program.reachableRoots.size);
    for (const [mod, roots] of out1.program.reachableRoots) {
      assert.deepEqual(roundTrip.reachableRoots?.get(mod), roots);
    }
    const stdMod = out1.std.modules[0];
    if (stdMod !== undefined) {
      const seg = out1.hirModules.get(stdMod);
      const filtered = seg.withRoots([]);
      assert.equal(filtered.nodes, seg.nodes, "withRoots shares nodes zero-copy");
      assert.equal(filtered.strings, seg.strings, "withRoots shares strings zero-copy");
      assert.equal(filtered.roots.length, 0);
    }
  });

  it("class X extends Array is rejected with TSS1065", async () => {
    await assert.rejects(
      () => compileSource(`
        class AA extends Array<number> {
          sum(): number { return this.length; }
        }
        export const x = new AA();
      `),
      /TSS1065/,
    );
  });

  it("FUZZ2: spreading an intersection/alias method signature is rejected with TSS1057", async () => {
    await assert.rejects(
      () => compileSource(`
        type N = { name: string } & { id: number } & { get(): number };
        const o: N = { name: "n", id: 1, get(): number { return this.id * 2; } };
        export const p = { ...o };
      `),
      /TSS1057/,
    );
  });

  it("declare class fields are structural members without a physical slot (Error's defaults keep theirs)", async () => {
    const out = await compileSource(`
      export class C { a = 1; x?: number; y: number | undefined; declare z: number; b = 2; }
      export class A { v: number | string = 1; }
      export class B extends A { declare v: number; }
      export class E extends Error { declare code: string; }
    `, { stdClosure: true });
    const c = out.program.classes.getClass("demo:main.ts#C");
    assert.deepEqual(c.fields.map((f) => [f.name, f.typeOnly]), [["a", false], ["x", false], ["y", false], ["z", true], ["b", false]]);
    const b = out.program.classes.getClass("demo:main.ts#B");
    assert.deepEqual(b.fields.map((f) => f.name), ["v"]);
    assert.equal(b.fields[0].ownerDef, "demo:main.ts#A");
    // physical slots come from the object layout: a type-only field of an ordinary class has none, Error's prototype
    // defaults (declared the standard way in std) and what a subclass inherits do
    const view = programViewOf(out.program, out.std?.index.lang, out.hirModules, out.std?.index.lib);
    const physical = (def) => view.classInfo(def).fields.map((f) => f.name);
    assert.deepEqual(physical("demo:main.ts#C"), ["a", "x", "y", "b"]);
    assert.deepEqual(physical("demo:main.ts#B"), ["v"]);
    const errorFields = physical(out.std.index.lib.get("Error").def);
    assert.ok(errorFields.includes("name") && errorFields.includes("message"), `Error keeps name / message slots: ${errorFields}`);
    assert.deepEqual(physical("demo:main.ts#E"), errorFields, "code is type-only: the subclass adds no slot");
  });
});

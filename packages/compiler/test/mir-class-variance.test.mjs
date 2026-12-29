// Type-parameter variance (declared `in` / `out`, else the checker's measured variance) (checker/tir/classes.ts -> SEC_DECLS variance words ->
// classes.getTypeParamVariance): an `out T` class widens `Src<Dog>` to `Src<Animal>` and an `in T` class narrows
// `Sink<Animal>` to `Sink<Dog>` with no runtime check, and so do unannotated parameters the checker measures
// (`readonly v: T` is covariant, a callback parameter contravariant); before the variance words existed every type parameter was
// invariant and each of these conversions was an OP_CONVERT_CHECK. Input is the real checker front end.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { OP_CONVERT_CHECK } from "../src/mir/ir/ops.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";

const SOURCE = `
class Animal { name = "a"; }
class Dog extends Animal { bark(): string { return "woof"; } }
class Src<out T> { readonly v: T; constructor(v: T) { this.v = v; } get(): T { return this.v; } }
class Sink<in T> { put(x: T): void {} }
class Ro<T> { readonly v: T; constructor(v: T) { this.v = v; } }
class Cb<T> { constructor(readonly f: (x: T) => void) {} }
interface Reader<out T> { get(): T; }
interface Pipe<in out T> { get(): T; put(x: T): void; }
export function widenClass(s: Src<Dog>): Src<Animal> { return s as Src<Animal>; }
export function narrowClass(s: Sink<Animal>): Sink<Dog> { return s as Sink<Dog>; }
export function widenIface(s: Src<Dog>): Reader<Animal> { return s as Reader<Animal>; }
export function sameClass(s: Src<Dog>): Src<Dog> { return s as Src<Dog>; }
export function pipeId(p: Pipe<Dog>): Pipe<Dog> { return p as Pipe<Dog>; }
export function widenInferred(s: Ro<Dog>): Ro<Animal> { return s as Ro<Animal>; }
export function narrowInferred(s: Cb<Animal>): Cb<Dog> { return s as Cb<Dog>; }
export function downInferred(s: Ro<Animal>): Ro<Dog> { return s as Ro<Dog>; }
export function downClass(s: Src<Animal>): Src<Dog> { return s as Src<Dog>; }
export function upSink(s: Sink<Dog>): Sink<Animal> { return s as Sink<Animal>; }
export function downIface(s: Reader<Animal>): Reader<Dog> { return s as Reader<Dog>; }
`;

describe("declared type-parameter variance reaches MIR", () => {
  it("out T widens and in T narrows without a convert.check; the opposite directions still check", async () => {
    const out = await compileSource(SOURCE);
    const mod = lowerModuleMir1([...out.hirModules.values()][0], programViewOf(out.program));
    const checks = (name) => {
      const fn = mod.funcs.find((f) => mod.def(f.defIdx).endsWith(`#${name}`));
      assert.ok(fn, `no function ${name}`);
      const { body } = fn;
      return { n: body.blockOrder().flatMap((b) => body.instsOf(b)).filter((i) => body.op(i) === OP_CONVERT_CHECK).length, text: printFunc(mod, fn) };
    };
    for (const name of ["widenClass", "narrowClass", "widenIface", "sameClass", "pipeId", "widenInferred", "narrowInferred"]) {
      const { n, text } = checks(name);
      assert.equal(n, 0, `${name}: expected no convert.check\n${text}`);
    }
    for (const name of ["downClass", "upSink", "downIface", "downInferred"]) {
      const { n, text } = checks(name);
      assert.equal(n, 1, `${name}: expected one convert.check\n${text}`);
    }
  });

  it("variance reaches through a generic base class, and lib generics use the checker's measured variance", async () => {
    const out = await compileSource(`
class Animal { name = "a"; }
class Dog extends Animal { bark(): string { return "woof"; } }
class Pair<A, B> { readonly a: A; readonly b: B; constructor(a: A, b: B) { this.a = a; this.b = b; } }
class Tagged<out B> extends Pair<string, B> {}
export function viaBase(s: Tagged<Dog>): Pair<string, Animal> { return s; }
export function promise(p: Promise<Dog>): Promise<Animal> { return p; }
export function readonlyMap(m: ReadonlyMap<string, Dog>): ReadonlyMap<string, Animal> { return m; }
export function callback(f: (x: Animal) => Dog): (x: Dog) => Animal { return f; }
export function downBase(s: Pair<string, Animal>): Tagged<Dog> { return s as Tagged<Dog>; }
`);
    const mod = lowerModuleMir1([...out.hirModules.values()][0], programViewOf(out.program));
    const count = (name) => {
      const fn = mod.funcs.find((f) => mod.def(f.defIdx).endsWith(`#${name}`));
      assert.ok(fn, `no function ${name}`);
      const { body } = fn;
      return [body.blockOrder().flatMap((b) => body.instsOf(b)).filter((i) => body.op(i) === OP_CONVERT_CHECK).length, printFunc(mod, fn)];
    };
    for (const name of ["viaBase", "promise", "readonlyMap", "callback"]) {
      const [n, text] = count(name);
      assert.equal(n, 0, `${name}: expected no convert.check\n${text}`);
    }
    const [n, text] = count("downBase");
    assert.equal(n, 1, `downBase: expected one convert.check\n${text}`);
  });

  it("a declared `out` does not let a mutable container widen (TSS1035 is the subset rule, not the variance words)", async () => {
    // the checker accepts all three (`out` is consistent with TypeScript's covariant properties and bivariant method parameters);
    // widening would let `put` / `v =` store an Animal where a Dog is read back, so the subset still rejects them
    for (const [decl, use] of [
      ["class Cell<out T> { v: T; constructor(v: T) { this.v = v; } }", "Cell"],
      ["class Box<out T> { put(x: T): void {} }", "Box"],
      ["interface Port<out T> { put(x: T): void; }", "Port"],
    ]) {
      const source = `class Animal { name = "a"; }\nclass Dog extends Animal { bark(): string { return "woof"; } }\n${decl}\n` +
        `export function widen(c: ${use}<Dog>): ${use}<Animal> { return c; }\n`;
      await assert.rejects(compileSource(source), (e) => /"code":"TSS1035"/.test(e.message) && new RegExp(`${use}<Dog> → ${use}<Animal>`).test(e.message), decl);
    }
  });
});

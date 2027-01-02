// (fe/assemble/pure-init.ts): top-level initializers of a "sideEffects": false module are pulled in lazily only when
// they write exactly one binding of their own; the writes of one binding (global or t6-lowered module-body local) are one group.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compileSource } from "./support/front-end.mjs";

const PURE = { "lib/package.json": JSON.stringify({ name: "lib", type: "module", sideEffects: false }) };
const compile = (main, lib) => compileSource(main, { stdClosure: true }, lib, undefined, undefined, undefined, PURE);
const compileRaw = (main, lib) => compileSource(main, { stdClosure: true }, {}, undefined, undefined, undefined, { ...PURE, ...lib });

describe("pure-module initializers", () => {
  it("keeps assignments to a function with the function, including when it escapes", async () => {
    const out = await compileRaw('import { live } from "./lib/index.js"; const alias = live; console.log(alias.part());', {
      "lib/index.ts": 'export * from "./controls.js";',
      "lib/controls.ts": `
        export function live() {}
        function used() { return 1; }
        live.part = used;
        export function dead() {}
        function unused() { return 2; }
        dead.part = unused;
        export function copy() {}
        copy.part = dead.part;
      `,
    });
    assert.ok(out.ok);
    const defs = out.program.reachableDefs;
    for (const name of ["live", "used"]) assert.ok(defs.has("lib:controls.ts#" + name), name);
    for (const name of ["copy", "dead", "unused"]) assert.ok(!defs.has("lib:controls.ts#" + name), name);
  });

  it("an initializer that assigns another binding stays a root even when its own binding is unused", async () => {
    const out = await compile(`import { size } from "./lib/table.js"; export const n = size();`, {
      "lib/table.ts": `
        let table: number[] | null = null;
        function build(): number[] { return [1, 2, 3]; }
        export const init = (table = build());
        export function size(): number { return table === null ? -1 : table.length; }
      `,
    });
    assert.ok(out.program.reachableDefs.has("lib:table.ts#init"), "the statement writing `table` is kept");
    assert.ok(out.program.reachableDefs.has("lib:table.ts#build"));
  });

  it("a lowered module-body let nobody reads is not initialized", async () => {
    const out = await compile(`import { one } from "./lib/cache.js"; export const n = one();`, {
      "lib/cache.ts": `
        function heavy(): number { return 41; }
        let cache = heavy();
        cache = cache + 1;
        export function one(): number { return 1; }
      `,
    });
    assert.ok(!out.program.reachableDefs.has("lib:cache.ts#heavy"), "`let cache = heavy()` is dropped with its second write");
  });

  it("an unread initializer of operators on numbers, strings and booleans is dropped; one that can throw or run code stays", async () => {
    const roots = async (init) => {
      const out = await compile(`import { one } from "./lib/ops.js"; export const n = one();`, {
        "lib/ops.ts": `
          const k: number = 3, s: string = "q", b = k > 2, big: bigint = 0n;
          const box = { toString(): string { console.log("ran"); return "x"; } };
          const unused = ${init};
          export function one(): number { return 1; }
        `,
      });
      assert.ok(out.ok, init);
      return out.program.reachableRoots.get("lib:ops.ts") ?? [];
    };
    for (const init of ["-3", "60 * 60 * 24", "k * 2 - 1", "-k", "!b", "k < 2", '"a" + s', "`a${s}${k}`", "typeof k", "b ? 1 : 2", "b && k > 1", "new Map<string, number>()", "new Set()"]) {
      assert.deepEqual(await roots(init), [], init);
    }
    for (const init of ["1n / big", "`${box}`", "new Map([[box, 1]])"]) assert.notDeepEqual(await roots(init), [], init);
  });

  it("a program that uses one lith:crypto algorithm reaches none of the others", async () => {
    const out = await compileSource('import { sha256 } from "lith:crypto";\nconsole.log(sha256.hash(new Uint8Array(1)).length);\n', { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
    const defs = [...out.program.reachableDefs].filter((d) => d.startsWith("lith:crypto#"));
    assert.ok(defs.includes("lith:crypto#sha256"), defs.join(" "));
    assert.deepEqual(defs.filter((d) => /sha1|sha384|sha512|aes|chacha|ed25519|p256|x25519/i.test(d)), []);
  });

  it("a lowered let read by a kept statement keeps every write in source order", async () => {
    const out = await compile(`import { one } from "./lib/group.js"; export const n = one();`, {
      "lib/group.ts": `
        function mk(): number { return 7; }
        let n = mk();
        n = n + 1;
        if (n > 0) console.log(n);
        export function one(): number { return 1; }
      `,
    });
    assert.ok(out.program.reachableDefs.has("lib:group.ts#mk"));
    const seg = out.hirModules.get("lib:group.ts");
    const roots = out.program.reachableRoots.get("lib:group.ts");
    assert.equal(roots.length, 3, "let, second write, if");
    assert.ok(roots.every((n, i) => i === 0 || roots[i - 1] < n), "source order");
    assert.ok(seg !== undefined);
  });

  // (3.1-2): a binding reached only by code that is compiled, not run (a member of a class named in a type), is a compile
  // reference; its initializer group roots, and runs its module, only once code that runs references it. The lib modules are
  // raw files (not tsconfig roots), so only main.ts is an entry, as in a program build.
  it("a class named only in a type does not run its module through the initializer of its static field", async () => {
    const out = await compileRaw(`
      import type { Shape } from "./lib/shape.js";
      function isNull(s: Shape | null): boolean { return s === null; }
      console.log(isNull(null));
    `, {
      "lib/shape.ts": `
        console.log("shape evaluated");
        function base(): number { return 2; }
        export const BASE = base();
        export class Shape { static count = 0; static label: string = "s" + BASE; }
        Shape.count = 3;
      `,
    });
    assert.ok(out.program.reachableDefs.has("lib:shape.ts#Shape.@static.count"), "the static field is compiled with its class");
    assert.ok(!out.program.reachableDefs.has("lib:shape.ts#base"), "no initializer group of shape.ts is walked");
    assert.deepEqual(out.program.reachableRoots.get("lib:shape.ts") ?? [], [], "no top-level statement of shape.ts runs");
  });

  it("a binding a compiled-only member read roots its initializer once its module runs", async () => {
    const out = await compileRaw(`
      import type { Box } from "./lib/box.js";
      import { mk } from "./lib/box.js";
      function use(b: Box): number { return b.get(); }
      console.log(use(mk()));
    `, {
      "lib/box.ts": `
        function three(): number { return 3; }
        export const K = three();
        export class Box { get(): number { return K; } }
        export function mk(): Box { return new Box(); }
      `,
    });
    assert.ok(out.program.reachableDefs.has("lib:box.ts#three"), "the initializer `K = three()` is walked");
    assert.equal((out.program.reachableRoots.get("lib:box.ts") ?? []).length, 2, "and is a root of box.ts, beside the class, which says that it is declared");
  });

  // A re-export-only index of a sideEffects:false
  // package is not compiled (main's `show` resolves to control.ts), but it still requests control.ts in ES: control.ts evaluates
  // before main, not after it.
  it("a module requested only through a re-export-only pure index evaluates before its importer", async () => {
    const out = await compileRaw(`import { show } from "./lib/index.js"; console.log(show(1));`, {
      "lib/index.ts": `export { show } from "./control.js";`,
      "lib/control.ts": `function mk(): (x: number) => string { return (x: number): string => "show " + x; } export const show = mk();`,
    });
    const order = out.program.initOrder.filter((m) => m === "demo:main.ts" || m.startsWith("lib:"));
    assert.deepEqual(order.filter((m) => m !== "lib:index.ts"), ["lib:control.ts", "demo:main.ts"]);
  });
});

for (const raw of [true, false]) for (const expr of ["bump()", "new Throws()", "obj.x", "(obj.y = 1)"]) {
  it((raw ? "dependency" : "entry") + " sideEffects false retains " + expr, async () => {
    const build = raw ? compileRaw : compile;
    const out = await build('import {read} from "./lib/a.js"; console.log(read());', {
      "lib/a.ts": `
        let n=0;
        function bump(){n++;return 1}
        class Throws { constructor(){throw new Error("boom")} }
        class Obj { y=0; get x(){return bump()} }
        const obj=new Obj();
        export const unused=${expr};
        export function read(){return n+obj.y}
      `,
    });
    assert.ok(out.program.reachableDefs.has("lib:a.ts#unused"));
  });
}

for (const raw of [true, false]) it((raw ? "dependency" : "entry") + " drops an empty base allocation only for an unused binding", async () => {
  const out = await (raw ? compileRaw : compile)('import {read} from "./lib/a.js"; console.log(read());', {
    "lib/a.ts": `
      let n = 0;
      function bump() { return ++n; }
      class Empty {}
      class Argument { constructor(_x: number) {} }
      class Default { constructor(_x = bump()) {} }
      class Field { x = bump(); }
      class Parent { constructor() { bump(); } }
      class Derived extends Parent {}
      export const empty = new Empty();
      export const argument = new Argument(bump());
      export const omitted = new Default();
      export const field = new Field();
      export const inherited = new Derived();
      export function read() { return n; }
    `,
  });
  for (const name of ["argument", "omitted", "field", "inherited"]) {
    assert.ok(out.program.reachableDefs.has("lib:a.ts#" + name), name);
  }
  assert.equal(out.program.reachableDefs.has("lib:a.ts#empty"), !raw, "entry exports are roots");
});

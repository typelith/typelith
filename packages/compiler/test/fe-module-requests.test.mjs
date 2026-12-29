// Under verbatimModuleSyntax an import declaration that binds nothing at run time (`import {}`, `import { type T }`, an enum
// whose members are inlined as constants) is still a module request, so the checker records the evaluation edge and the module runs in source order.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { HK_GLOBAL_GET, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY } from "../src/hir/schema.ts";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { InProcessMacroExpander } from "../src/fe/macro-worker.ts";
import { compileSource } from "./support/front-end.mjs";

describe("module requests", () => {
  it("guards direct, namespace and materialized reads of a lexical export in a cycle", async () => {
    const out = await compileSource(`
      import { value } from "./a.js";
      import * as ns from "./a.js";
      export function read() { console.log(value, ns.value, ns); }
    `, { stdClosure: true }, {
      "a.ts": 'import { read } from "./main.js"; read(); export const value = make(); function make(): number { return 1; }',
    });
    const hir = out.hirModules.get("demo:main.ts");
    const flags = [];
    for (let n = 1; n < hir.nodeCount; n++) {
      if (hir.kindOf(n) === HK_GLOBAL_GET && hir.resolveDefKey(hir.slotA(n)) === "demo:a.ts#value") {
        flags.push(hir.flagsOf(n) & (FLAG_TDZ_CHECK | FLAG_TDZ_EARLY));
      }
    }
    // value, ns.value, and the namespace object built two ways: from the values, or (some export not initialized yet) from getters
    assert.deepEqual(flags, Array(4).fill(FLAG_TDZ_CHECK | FLAG_TDZ_EARLY));
  });

  it("empty, type-only and enum-only imports evaluate their module in import order", async () => {
    const out = await compileSource(`
      import { Mode } from "./z_enum.js";
      import {} from "./y_empty.js";
      import { type T } from "./x_type.js";
      import "./a_side.js";
      export const m: T = Mode.B;
    `, { stdClosure: true }, {
      "z_enum.ts": `console.log("z_enum"); export enum Mode { A, B }`,
      "y_empty.ts": `console.log("y_empty"); export const y = 1;`,
      "x_type.ts": `console.log("x_type"); export type T = number;`,
      "a_side.ts": `console.log("a_side");`,
    });
    const user = out.program.initOrder.filter((m) => /^demo:(main|z_enum|y_empty|x_type|a_side)\.ts$/.test(m));
    assert.deepEqual(user, ["demo:z_enum.ts", "demo:y_empty.ts", "demo:x_type.ts", "demo:a_side.ts", "demo:main.ts"]);
  });

  // The evaluation order of program modules comes only from source module requests (the checker's TIR), in source order.
  const userOrder = (out, names) => out.program.initOrder.filter((m) => names.some((n) => m === `demo:${n}.ts`));
  // a finalize prelude makes the session re-assemble the index from the HIR segments, whose SEC_IMPORTS carry t5's
  // synthetic imports; without a std closure that index's initOrder is the program's order.
  // (an empty block keeps the synthetic module `probe:$finalize`, which only exists when it has a root or a declaration)
  const prelude = {};
  const finalizing = () => new DriverFrontendPool(undefined, InProcessMacroExpander.of(
    [{ name: "probe", triggers: [], macro: () => {}, finalize: (ctx) => ctx.editor.appendModuleStmt(ctx.editor.block([])) }]));
  const compileWith = (opts, source, files) => compileSource(source, opts, files, opts === prelude ? finalizing() : undefined);

  it("a namespace re-exported by a barrel is requested at the barrel, after the barrel's own earlier requests", async () => {
    const out = await compileSource(`
      import { N } from "./barrel.js";
      console.log("main", N.v);
    `, { stdClosure: true }, {
      "barrel.ts": `import "./log.js"; import * as N from "./target.js"; console.log("barrel"); export { N };`,
      "log.ts": `console.log("log"); export const LOG = 1;`,
      "target.ts": `console.log("target"); export const v = 1;`,
    });
    assert.deepEqual(userOrder(out, ["main", "barrel", "log", "target"]), ["demo:log.ts", "demo:target.ts", "demo:barrel.ts", "demo:main.ts"]);
    const imports = out.tirModules.get("demo:main.ts");
    assert.equal(imports.getImport(0).moduleKey, "demo:barrel.ts", "main's first module request is the barrel it names");
  });

  const cycle = {
    "b.ts": `import { later } from "./a.js"; export { f } from "./c.js"; console.log("b"); export function run(): string { return later(); }`,
    "a.ts": `import { f } from "./b.js"; console.log("a"); export const x = "x"; export function later(): string { return "later:" + f(); }`,
    "c.ts": `import { x } from "./a.js"; console.log("c", x); const C_TAG = "c" + x; export function f(): string { return "f:" + C_TAG; }`,
  };
  const typeCall = {
    "a.ts": `import type { Foo } from "./foo.js"; console.log("a"); export function f(x: Foo): string { return x.bar(); }`,
    "foo.ts": `console.log("foo"); export class Foo { bar(): string { return "bar"; } }`,
  };
  // own/eval-order-synthetic-import: x.ts reads A.prefix through re.ts, and t5 adds the synthetic import a.ts#A.@static.prefix to x.ts
  const synthetic = {
    "re.ts": `export { describe } from "./x.js"; export { A } from "./a.js";`,
    "x.ts": `import { A } from "./re.js"; console.log("x"); export const X_TAG = "x"; export function describe(): string { return A.prefix + new A().tag; }`,
    "a.ts": `import { X_TAG } from "./x.js"; console.log("a", X_TAG); export class A { static prefix = "A<" + X_TAG + ">"; readonly tag: string = X_TAG + "a"; }`,
  };
  for (const [label, opts] of [["the std closure's reachability", { stdClosure: true }], ["a re-assembled index without std", prelude]]) {
    it(`a static field read through a re-export keeps the ES order x, a, re under ${label}`, async () => {
      const out = await compileWith(opts, `import { A, describe } from "./re.js"; console.log(describe(), new A().tag);`, synthetic);
      if (opts === prelude) assert.ok(out.program.initOrder.includes("probe:$finalize"), "the finalize prelude is in the program");
      const x = out.hirModules.get("demo:x.ts");
      assert.ok(Array.from({ length: x.importCount }, (_, i) => x.getImport(i).moduleKey).includes("demo:a.ts"), "x.ts's HIR has t5's synthetic import of a.ts");
      assert.deepEqual(userOrder(out, ["main", "re", "x", "a"]), ["demo:x.ts", "demo:a.ts", "demo:re.ts", "demo:main.ts"]);
    });
    it(`a barrel cycle keeps the ES order a, c, b under ${label}`, async () => {
      const out = await compileWith(opts, `import { run } from "./b.js"; console.log("main", run());`, cycle);
      assert.deepEqual(userOrder(out, ["main", "a", "b", "c"]), ["demo:a.ts", "demo:c.ts", "demo:b.ts", "demo:main.ts"]);
    });
    it(`a method called through \`import type\` does not order its module under ${label}`, async () => {
      const out = await compileWith(opts, `import { f } from "./a.js"; import { Foo } from "./foo.js"; console.log(f(new Foo()));`, typeCall);
      assert.deepEqual(userOrder(out, ["main", "a", "foo"]), ["demo:a.ts", "demo:foo.ts", "demo:main.ts"]);
    });
  }
});

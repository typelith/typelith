// Front-end rejections lifted by the FEREJECT lane, against the real checker:
// inferred bigint literal types, `super[k]` with a well-known symbol or string-literal key, and a base
// class named through a namespace (`AsyncContext.Variable`), and class `static {}` blocks (members in source order with
// the static field initializers). A base class that is computed at run time stays rejected.
// Without the binary the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dumpTreeSeg } from "../src/hir/index.ts";
import { DELAYED_AWAITED, TY_DELAYED, TY_TPARAM } from "../src/hir/types/types.ts";
import { compileSource } from "./support/front-end.mjs";

function userDump(out, which) {
  const segs = which === "tir" ? out.tirModules : out.hirModules;
  return [...segs].filter(([mod]) => mod.startsWith("demo:")).map(([, seg]) => dumpTreeSeg(seg)).join("\n");
}

async function diagnosticsOf(source) {
  try {
    await compileSource(source, ({ stdClosure: true }));
  } catch (e) {
    return String(e.message);
  }
  return "";
}

describe("FEREJECT: front-end shapes that were rejected", () => {
  it("preserves the operand of a deferred global Awaited and reduces concrete thenables", async () => {
    const out = await compileSource(`
      export async function unwrap<T>(value: T): Promise<Awaited<T>> { return await value; }
      type Thenable = { then(done: (value: Promise<number>) => void): void };
      export function plusOne(value: Awaited<Thenable>): number { return value + 1; }
    `, ({ stdClosure: true }));
    const seg = [...out.tirModules].find(([mod]) => mod.endsWith("main.ts"))[1];
    const entries = Array.from({ length: seg.types.size }, (_, i) => seg.types.getType(i + 1));
    assert.ok(entries.some(e => e.tag === TY_DELAYED && e.spec.op === DELAYED_AWAITED &&
      seg.types.getType(e.spec.target)?.tag === TY_TPARAM));
  });

  it("keeps a module-local conditional alias named Awaited outside the subset", async () => {
    assert.match(await diagnosticsOf(`
      type Awaited<T> = T extends string ? number : boolean;
      export function identity<T>(x: Awaited<T>): Awaited<T> { return x; }
    `), /TSS8001[^}]*conditional/);
  });

  it("uses the library prototype for narrowing and rejects value reads", async () => {
    await compileSource("function size(x: unknown): number { return x instanceof Array ? x.length : 0; } console.log(size([]));", ({ stdClosure: true }));
    for (const read of ["Array.prototype", 'Array["prototype"]', "Array[key]"]) {
      assert.match(await diagnosticsOf('const key = "prototype"; console.log(' + read + ');'), /type-only library constructor prototype/);
    }
    assert.match(await diagnosticsOf("const { prototype: p } = Array; console.log(p);"), /type-only library constructor prototype/);
    await compileSource("const o = { prototype: 3 }; console.log(o.prototype);", ({ stdClosure: true }));
  });

  it("keeps inferred bigint literal types as refinements of bigint", async () => {
    const out = await compileSource(
      "const big = 18446744073709551616n;\nconst pair = [7n, -7n];\nfunction pick(c: boolean): number | bigint { return c ? 5n : 7; }\n" +
        "console.log(big, pair[1], pick(true));\n",
      ({ stdClosure: true }),
    );
    const tir = userDump(out, "tir");
    assert.match(tir, /HK_LIT_BIGINT :t\d+ flags=1 18446744073709551616n/);
    assert.match(tir, /HK_LIT_BIGINT :t\d+ 5n/);
  });

  it("writes super[Symbol.iterator] / super[\"m\"] as TK_SUPER_PROP with the member name", async () => {
    const out = await compileSource(
      "class A { *[Symbol.iterator](): Generator<number, void, unknown> { yield 1; } m(): number { return 2; } }\n" +
        "class B extends A {\n  override *[Symbol.iterator](): Generator<number, void, unknown> { yield* super[Symbol.iterator](); }\n" +
        "  override m(): number { return super[\"m\"]() + 1; }\n}\nconsole.log([...new B()].length, new B().m());\n",
      ({ stdClosure: true }),
    );
    const tir = userDump(out, "tir");
    assert.match(tir, /TK_CALL :t\d+ \(TK_SUPER_PROP :t\d+ "@\\x01iterator" \(HK_THIS :t\d+\)\)/);
    assert.match(tir, /TK_CALL :t\d+ \(TK_SUPER_PROP :t\d+ "m" \(HK_THIS :t\d+\)\)/);
  });

  it("accepts a base class named through a namespace and still rejects a computed one", async () => {
    await compileSource(
      "class Tagged extends AsyncContext.Variable<string> { tagged(): string { return \"<\" + String(this.get()) + \">\"; } }\n" +
        "console.log(new Tagged().tagged());\n",
      ({ stdClosure: true }),
    );
    const diags = await diagnosticsOf("class A {}\nfunction mk(): typeof A { return A; }\nclass B extends mk() {}\nconsole.log(new B());\n");
    assert.match(diags, /computed base class/);
  });

  it("writes static {} blocks and static field initializers as class members in source order", async () => {
    const out = await compileSource(
      "const log: string[] = [];\nclass A {\n  static x = 1;\n  static { A.x += 10; log.push(\"b1 \" + this.x); }\n  static y = A.x * 2;\n" +
        "  static { log.push(\"b2 \" + this.y); }\n}\nconsole.log(log.join(\",\"), A.y);\n",
      ({ stdClosure: true }),
    );
    const tir = userDump(out, "tir");
    // x, block 1, y, block 2: the slice keeps the source order for t6-classes' @static_init
    const order = [...tir.matchAll(/HK_OBJ_PROP :t\d+ flags=4 "(x|y)"|(HK_BLOCK)/g)].map((m) => m[1] ?? "block");
    assert.deepEqual(order.slice(0, 4), ["x", "block", "y", "block"], tir);
  });

  it("writes non-constant computed keys as TK_OBJ_COMPUTED before subsequent named properties", async () => {
    const out = await compileSource(
      "function tag(k: string, v: number): Record<string, number> { return { [k]: v, [\"x\" + k]: v * 2 }; }\nconsole.log(tag(\"a\", 1));\n",
      ({ stdClosure: true }),
    );
    const tir = userDump(out, "tir");
    assert.match(tir, /TK_OBJ_COMPUTED :t\d+ \(TK_IDENT :t\d+ b\d+\("k"\)\) \(TK_IDENT :t\d+ b\d+\("v"\)\)/);
    const mixed = await compileSource("function f(k: string): Record<string, number> { return { [k]: 1, a: 2 }; }\nconsole.log(f(\"z\"));\n", ({ stdClosure: true }));
    assert.match(userDump(mixed, "tir"), /TK_OBJ_COMPUTED[^]*HK_OBJ_PROP :t\d+ "a"/);
  });

  it("reads constant computed keys in destructuring patterns by property name", async () => {
    const out = await compileSource(
      "const r: Record<string, number> = { a: 1, b: 2 };\nconst key = \"b\";\nconst { [key]: kv, [`${\"a\"}`]: kw = 5 } = r;\nconsole.log(kv, kw);\n",
      ({ stdClosure: true }),
    );
    const hir = userDump(out, "hir");
    // Dictionary reads use @lang getProperty and a checked result (CW3), with FLAG_SELECTOR_KEY (flags=1).
    assert.match(hir, /HK_LET var=const b\d+\("kv"\) \(HK_CONVERT :t\d+ conv=CHECK \(HK_CALL_DIRECT[^\n]+\(HK_LIT_STR :t\d+ flags=1 "b"\)/, hir);
    assert.match(hir, /HK_CONVERT :t\d+ conv=CHECK \(HK_CALL_DIRECT[^\n]+\(HK_LIT_STR :t\d+ flags=1 "a"\)/, hir);
  });
});

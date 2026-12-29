// (mir/ir/object-layout.ts fieldDeletable): a class field `delete` can remove = Value storage, visible, and of a type containing undefined (optional field,
// `T | undefined`, unknown, unconstrained type parameter) or a slot shared across overrides (mixed) or with a builtin Error default; a required `T | null` cannot be deleted (reading it after deletion
// would give undefined outside the declared type), its member row carries MEMBER_NON_CONFIGURABLE and writes use the fixed-slot DRC level. End to end behavior is in
// tests/trace/own/field-delete-nullable.ts and own/dev-field-delete-release.ts. Runs the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { fieldDeletable } from "../src/mir/ir/object-layout.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";

const SOURCE = `
class Box { constructor(public id: number) {} }
export class C<T> {
  s: string = "s";
  n: string | null = null;
  u: string | undefined = undefined;
  o?: string;
  un: unknown = 1;
  t: T;
  bn: Box | null = null;
  bu: Box | undefined = undefined;
  num: number = 1;
  numN: number | null = null;
  #h: string | undefined = undefined;
  constructor(t: T) { this.t = t; }
  h(): string | undefined { return this.#h; }
}
export class E extends Error { code: string | null = null; }
const c = new C<number>(1);
console.log(c.s, c.n, c.u, c.o, c.un, c.t, c.bn, c.bu, c.num, c.numN, c.h(), new E("x").code);
`;

describe("fieldDeletable", () => {
  it("only fields whose type admits undefined (or mixed / Error-default slots) may be deleted; required T | null may not", async () => {
    const fe = await compileSource(SOURCE, { stdClosure: true });
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules);
    const byName = (cls) => {
      const info = view.allClasses().find((x) => x.name === cls && x.moduleKey === "demo:main.ts");
      assert.ok(info, `class ${cls}`);
      for (const f of info.fields) if (f.hidden) assert.equal(fieldDeletable(view, f), false, `hidden ${f.name}`);
      return { info, del: new Map(info.fields.filter((f) => !f.hidden).map((f) => [f.name, fieldDeletable(view, f)])) };
    };
    assert.deepEqual(Object.fromEntries(byName("C").del), {
      s: false, n: false, u: true, o: true, un: true, t: true, bn: false, bu: true, num: false, numN: false,
    });
    // a required `T | null` field of an Error subclass is not deletable either; the inherited Error default slots are
    const e = byName("E");
    assert.equal(e.del.get("code"), false);
    const inherited = e.info.fields.filter((f) => !f.hidden && f.inherited !== undefined);
    for (const f of inherited) assert.equal(e.del.get(f.name), true, f.name);
  });
});

// The real checker: every user interface has a DECL_IFACE whose type is its structural body (`extends`
// included), so the program's class table answers getIface.
// Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MEM_OPTIONAL, TY_FUNC, TY_OBJECT, TypeTable } from "../src/hir/types/types.ts";
import { DECL_FUNC, DECL_IFACE } from "../src/hir/tree/segment.ts";
import { compileSource } from "./support/front-end.mjs";

describe("real checker: user interfaces in the class table", () => {
  it("getIface answers for a user interface; the body has the inherited members (declaration merging is TSS1018)", async () => {
    const out = await compileSource(
      "interface Tagged { tag: string; }\n" +
        "export interface Shape extends Tagged { readonly id: number; label?: string; area(): number; }\n" +
        "interface Circle extends Shape { r: number; }\n" +
        "interface Fn { (x: number): number; }\n" +
        "const c: Circle = { id: 1, tag: \"c\", r: 2, area: () => 0 };\n" +
        "const g: Fn = (x: number) => x;\n" +
        "console.log(c.r, c.label ?? \"-\", g(1));\n",
    );
    const hir = out.hirModules.get("demo:main.ts");
    const types = TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s));
    const expect = { Shape: ["area", "id", "label", "tag"], Circle: ["area", "id", "label", "r", "tag"] };
    for (const [name, members] of Object.entries(expect)) {
      const info = out.program.classes.getIface(`demo:main.ts#${name}`);
      assert.ok(info !== undefined, `getIface(${name})`);
      const body = types.getType(info.bodyLocalTypeId);
      assert.equal(body?.tag, TY_OBJECT, name);
      assert.deepEqual(body.members.map((m) => m.name).sort(), members, name);
      const label = body.members.find((m) => m.name === "label");
      assert.ok((label.flags & MEM_OPTIONAL) !== 0, `${name}.label is optional`);
    }
    const fn = out.program.classes.getIface("demo:main.ts#Fn");
    assert.ok(fn !== undefined);
    assert.equal(types.getType(fn.bodyLocalTypeId)?.tag, TY_FUNC);
  });

  it("an interface beside a value of the same name (companion object) still has its body", async () => {
    const out = await compileSource(
      "export interface Foo { a: number; b?: string }\n" +
        "export const Foo = { make(): Foo { return { a: 1 }; } };\n" +
        "const p: Foo = Foo.make();\n" +
        "p.b = \"x\";\n" +
        "console.log(p.a, p.b, Object.keys({ ...p }));\n",
      ({ stdClosure: true }), // an interface-typed spread copies through std's @lang copyDataProperties
    );
    const hir = out.hirModules.get("demo:main.ts");
    const types = TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s));
    const info = out.program.classes.getIface("demo:main.ts#Foo");
    assert.ok(info !== undefined, "getIface(Foo) beside const Foo");
    assert.deepEqual(types.getType(info.bodyLocalTypeId).members.map((m) => m.name).sort(), ["a", "b"]);
    assert.ok(out.program.decls.resolveAndGet("demo:main.ts#Foo") !== undefined, "the value Foo is declared under its own key");
  });

  // DECL_IFACE's path is the plain type path; the declaration kind is the namespace. The value space
  // (resolveDef) never answers the interface and the type space (resolveIface) never answers the value.
  it("an interface and a value of the same name exported from one module and used from another", async () => {
    const out = await compileSource(
      "import { Foo } from \"./foo.js\";\n" +
        "const p: Foo = Foo.make(2);\n" +
        "console.log(p.a, p.b ?? \"-\", Foo.make(5).a);\n",
      {},
      {
        "foo.ts": "export interface Foo { a: number; b?: string }\n" +
          "export const Foo = { make(n: number): Foo { return { a: n }; } };\n",
      },
    );
    const key = "demo:foo.ts#Foo";
    const value = out.program.decls.resolveAndGet(key);
    assert.ok(value !== undefined && value.kind !== DECL_IFACE, "value space: const Foo");
    const ifaceId = out.program.decls.resolveIface(key);
    assert.ok(ifaceId !== undefined, "type space: interface Foo");
    const iface = out.program.decls.getDecl(ifaceId);
    assert.equal(iface.kind, DECL_IFACE);
    assert.equal(iface.declPath, "Foo");
    assert.equal(value.declPath, "Foo");
    const info = out.program.classes.getIface(key);
    assert.ok(info !== undefined, "getIface(Foo) across modules");
    const hir = out.hirModules.get("demo:foo.ts");
    const types = TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s));
    assert.deepEqual(types.getType(info.bodyLocalTypeId).members.map((m) => m.name).sort(), ["a", "b"]);
  });

  it("a local interface Foo next to a local function Foo: one declaration in each namespace", async () => {
    const out = await compileSource(
      "function f(): number {\n" +
        "  interface Foo { v: number }\n" +
        "  function Foo(): number { return 7; }\n" +
        "  const x: Foo = { v: Foo() };\n" +
        "  return x.v;\n" +
        "}\n" +
        "console.log(f());\n",
    );
    const decls = out.program.decls;
    const named = decls.declsOfModule("demo:main.ts").map((id) => decls.getDecl(id)).filter((d) => d.name === "Foo");
    const iface = named.find((d) => d.kind === DECL_IFACE);
    const fn = named.find((d) => d.kind === DECL_FUNC);
    assert.ok(iface !== undefined && fn !== undefined, named.map((d) => `${d.declPath}:${d.kind}`).join(", "));
    assert.equal(decls.resolveIface(iface.defKey), iface.id, "type space");
    assert.equal(decls.resolveDef(fn.defKey), fn.id, "value space");
    assert.ok(out.program.classes.getIface(iface.defKey) !== undefined, "getIface");
  });

  it("class + interface declaration merging stays rejected (TSS1018)", async () => {
    await assert.rejects(
      compileSource("class C { y = 1; }\ninterface C { x: number }\nconst c = new C();\nconsole.log(c.y);\n"),
      /TSS1018/,
    );
  });
});

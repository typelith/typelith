import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProgram } from "./support/build-program.mjs";
import { lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileSource } from "./support/front-end.mjs";
import { INTERNAL_KEY_PREFIX } from "../src/hir/ids.ts";
import { TypeTable } from "../src/hir/types/types.ts";
import { fieldDeletable } from "../src/mir/ir/object-layout.ts";

test("widening through an identity call or readonly link retains the write obligation", async () => {
  for (const type of ["Cell", "View"]) {
    await assert.rejects(compileSource(`
      interface Cell<T> { value: T }
      interface View<T> { readonly cell: Cell<T> }
      function id<S>(x: S): S { return x; }
      export function widen(x: ${type}<number>): ${type}<string | number> { return id(x); }
    `), /TSS1035/);
  }
});

test("a generic overload of a readonly view does not make the same elements a widening", async () => {
  const list = `
    interface View<T> {
      fold(fn: (previous: T, value: T) => T): T;
      fold<U>(fn: (previous: U, value: T) => U, initial: U): U;
      put(at: number): void;
      put<U extends T>(at: string, value: U): void;
    }
    interface List<T> {
      fold(fn: (previous: T, value: T) => T): T;
      fold<U>(fn: (previous: U, value: T) => U, initial: U): U;
      put(at: number): void;
      put<U extends T>(at: string, value: U): void;
    }
  `;
  await compileSource(list + "export function view(x: List<number>): View<number> { return x; }");
  await assert.rejects(compileSource(list.replaceAll("put<U extends T>(at: string, value: U)", "put(at: string, value: T)")
    + "export function view(x: List<number>): View<number | string> { return x; }"), /TSS1035/);
});

test("an explicit assertion is the escape for its own conversion, not for a later widening", async () => {
  // The Lapis runtime shape (renderHost / MountedApp): a host whose optional method writes N, asserted to unknown.
  const host = `
    interface MountHost<N> { createText(text: string): N; themeContainer?(parent: N, before: N | null): N }
    class Renderer<N> { private nodes: N[] = []; constructor(readonly host: MountHost<N>) {} }
    class App { constructor(readonly host: MountHost<unknown>, readonly renderer: Renderer<unknown>) {} }
  `;
  await compileSource(host + `
    const bindings = new Map<string, { host: MountHost<unknown> }>();
    export function mount<N>(host: MountHost<N>, renderer: Renderer<N>): App {
      bindings.set("root", { host: host as MountHost<unknown> });
      return new App(host as MountHost<unknown>, renderer as Renderer<unknown>);
    }
  `);
  await assert.rejects(compileSource(host + `
    export function widen<N>(host: MountHost<N>): MountHost<unknown> { return host as MountHost<N>; }
  `), /TSS1035/);
});

test("a field admits deletion only if every intersection member admits undefined", () => {
  const types = new TypeTable();
  const u = types.internUndefined(), n = types.internNumber(), s = types.internString();
  const canDelete = (a, b, name = "field") => fieldDeletable({ types }, { name, type: types.internIntersection([a, b]),
    hidden: false, mixed: false, mayBeUninitialized: true });
  assert.equal(canDelete(types.internUnion([n,u]), types.internUnion([s,u])), true);
  assert.equal(canDelete(types.internUnion([n,u]), types.internUnion([s,types.internNull()])), false);
  assert.equal(canDelete(types.internUnion([n,u]), types.internUnion([s,u]), INTERNAL_KEY_PREFIX + "field"), false, "no key of a program names it");
});

test("mixed constraints and throwing operands lower through the real dev pipeline", async () => {
  const source = readFileSync(new URL("../../../tests/trace/own/dispatch/relational-constraints.ts", import.meta.url), "utf8");
  const out = await compileSource(source, { stdClosure: true });
  const mod = lowerModuleMir1(out.hirModules.get("demo:main.ts"), programViewOf(out.program));
  for (const name of ["less", "numeric"]) assert.ok(mod.funcs.some(f => mod.def(f.defIdx).endsWith("#" + name)));
});

test("both build profiles reject a write through an indirectly widened cell", t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-cell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  writeFileSync(file, `
    interface Cell<T> { value: T }
    interface Link<T> { readonly cell: Cell<T> }
    function id<S>(x: S): S { return x; }
    const link: Link<number> = { cell: { value: 42 } };
    const alias: Link<number | string> = id(link);
    alias.cell.value = "bad";
    console.log(link.cell.value + 1);
  `);
  for (const mode of ["--dev", "--release"]) {
    assert.throws(() => buildProgram([file, mode, "-o", join(dir, "main")]), { status: 1, stderr: /TSS1035.*cell.value/ });
  }
});

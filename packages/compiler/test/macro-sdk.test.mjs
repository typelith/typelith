import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { writeMacroWorkerProject } from "../src/driver/workers/macro-worker-program.ts";

test("both macro entry points resolve only definitions, without the compiler runtime", async () => {
  const files = new Set();
  const hooks = registerHooks({
    resolve(name, context, next) {
      const result = next(name, context);
      files.add(result.url);
      return result;
    },
  });
  try {
    const sdk = await import("@typelith/compiler/macro-sdk");
    assert.equal(await import("@typelith/compiler/hir"), sdk);
    assert.equal(sdk.makeDefKey(sdk.makeModuleKey("a", "b.ts"), "c"), "a:b.ts#c");
    for (const name of ["TypeTable", "WorkSeg", "createTirMacroCtx", "verifyTirSeg", "encodeTreeSeg"]) {
      assert.equal(name in sdk, false, name);
    }
    for (const file of files) assert.match(file, /\/hir\/(macro-sdk|macro\/define|ids|schema|types\/type-tags|shared\/bind-kinds|tree\/logical-path)\.ts$/);
  } finally {
    hooks.deregister();
  }
});

test("the native worker binds both aliases to the same toolchain definitions", () => {
  const files = new Map();
  const host = { join: (...parts) => parts.join("/"), writeFile: (path, value) => files.set(path, value) };
  const { tsconfig } = writeMacroWorkerProject(host, "/worker", "/base", "/compiler/src", []);
  const paths = JSON.parse(files.get(tsconfig)).compilerOptions.paths;
  assert.deepEqual(paths["@typelith/compiler/hir"], ["/compiler/src/hir/macro-sdk.ts"]);
  assert.deepEqual(paths["@typelith/compiler/macro-sdk"], paths["@typelith/compiler/hir"]);
});

test("internal segment and verifier modules cannot be imported via public HIR subpaths", () => {
  for (const name of ["segment", "verify", "index", "macro-api"]) {
    assert.throws(() => import.meta.resolve("@typelith/compiler/hir/" + name), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
  }
});

test("the reader distinguishes imported values from local bindings with the same name", async () => {
  const { segment, T } = await import("./support/macro-segment.mjs");
  const { w, n, fn, input, call, run } = segment();
  const value = input("count", n);
  const site = call("app:src/macros.ts#use", n, [value]);
  const local = w.addBind("count", fn(n), T.BIND_FUNC, w.addDecl("count", "count", T.DECL_FUNC, fn(n)));
  const { diagnostics } = run(ctx => {
    const index = ctx.reader.importIndexOf(ctx.reader.readIdent(value).binding);
    assert.equal(ctx.reader.getImport(index).defKey, "app:src/values.ts#count");
    assert.equal(ctx.reader.importIndexOf(local), -1);
    ctx.editor.replaceSiteWith(ctx.editor.litNum(n, 1));
  }, site);
  assert.deepEqual(diagnostics, []);
});

test("a literal built in a factory evaluates its data values outside the factory", async () => {
  const { segment, T } = await import("./support/macro-segment.mjs");
  const { w, tt, n, b, input, call, run, arg } = segment();
  const type = tt.internObject({ members: [{ name: "a", type: n }, { name: "g", type: n }] });
  const site = call("app:src/macros.ts#use", type, [input("x", n)]);
  const data = input("y", n);
  let built;
  run(ctx => {
    built = ctx.editor.object(type, [{ name: "a", value: data }, { name: "g", get: b.thisExpr(n) }]);
    ctx.editor.replaceSiteWith(built);
  }, site);
  assert.equal(T.readCallArgCount(w, site), 2);
  assert.equal(arg(site, 0), data);
});

test("macro queries and edits keep to what the module may hold", async () => {
  const { segment, T } = await import("./support/macro-segment.mjs");
  const { w, tt, n, fn, input, imported, call, run, resolver } = segment();
  const site = call("app:src/macros.ts#use", n, [input("x", n)]);
  imported("app:src/lib.ts#f", fn(n));
  const param = tt.internTParam("app:src/lib.ts#g", 0);
  const generic = tt.internFunc([{ typeParams: [{ paramId: param, constraint: T.NO_TYPE, defaultType: T.NO_TYPE }], params: [], returnType: param }]);
  imported("app:src/lib.ts#g", generic);
  resolver.importNames = (_, key) => key !== "app:src/lib.ts#f";
  run(ctx => {
    assert.equal(ctx.reader.findImportDefRef("app:src/lib.ts#f"), undefined);
    assert.equal(ctx.types.lookupDecl("app:src/lib.ts#f").kind, T.DECL_FUNC);
    assert.equal(w.typeOf(ctx.editor.callDef("app:src/lib.ts#g", [], [n])), n);
    const list = ctx.editor.arrayLit(tt.internArray(n), [ctx.editor.litNum(n, 1)]);
    assert.throws(() => ctx.editor.replaceSliceNodes(list, [T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, w.addDecl("C", "C", T.DECL_CLASS), [T.NO_NODE])]), /class node/);
    ctx.editor.replaceSiteWith(ctx.editor.litNum(n, 1));
  }, site);
});

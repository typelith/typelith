// Test-only construction of rooted TIR. The host supplies the real reader, editor and type queries.
import assert from "node:assert/strict";
import * as T from "../../src/hir/index.ts";
export { T };

export function segment(moduleKey = "app:src/main.tsx") {
  const w = T.WorkSeg.createEmpty(moduleKey, "tir");
  const b = T.createTirBuilder(w), tt = w.types;
  const n = tt.internNumber(), s = tt.internString(), u = tt.internUnknown(), v = tt.internPrimitive(T.TY_VOID);
  const fn = (returnType, ...args) => tt.internFunc([{ params: args.map((type, i) => ({ name: "a" + i, type })), returnType }]);
  const str = value => b.litStr(s, value);
  const num = value => b.litNum(n, value);
  const id = binding => b.ident(w.getBind(binding).typeId, binding, w.internStr(w.getBind(binding).name));
  const input = (name, type) => {
    const ref = w.addImport("app:src/values.ts", name, T.IMP_VALUE, type);
    return id(w.addBind(name, type, T.BIND_IMPORT, ref));
  };
  const imported = (key, type) => {
    const { moduleKey, declPath } = T.splitDefKey(key);
    return id(w.addBind(declPath, type, T.BIND_IMPORT, w.addImport(moduleKey, declPath, T.IMP_FUNC, type)));
  };
  const call = (key, result, args) => b.call(result, imported(key, fn(result, ...args.map(a => w.typeOf(a)))), args);
  const object = props => {
    const members = Object.entries(props).map(([name, value]) => ({ name, type: w.typeOf(value) }));
    return b.objectLit(tt.internObject({ members }), members.map(({name, type}) => b.objProp(w.internStr(name), props[name], type)));
  };
  const jsx = (key, attrs, children = []) => {
    const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
    const items = Object.entries(attrs).map(([name, value]) => T.emitUnary(w, T.TK_JSX_ATTR, T.NO_TYPE, value, w.internStr(name)));
    return T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported(key, fn(u, u)), factory, [...items, ...children]);
  };
  const externals = new Map();
  const declare = (mod, signatures) => {
    for (const [name, sig] of Object.entries(signatures)) externals.set(T.makeDefKey(mod, name), fn(...sig));
  };
  const resolver = {
    canImportModule: mod => [...externals.keys()].some(key => T.splitDefKey(key).moduleKey === mod),
    resolveExternalDecl(defKey) {
      const localTypeId = externals.get(defKey);
      if (localTypeId) return { defKey, ...T.splitDefKey(defKey), kind: T.DECL_FUNC, localTypeId };
    },
  };
  let expansionId = 0;
  const project = { dir: "", dev: true, locales: ["en"], readText: () => undefined };
  /** `root` is the expression that holds `site`, when it is not a statement of its own. */
  function run(handler, site, { root = site, ...options } = {}) {
    if (site && !w.is(site, T.TK_DECORATOR)) w.addRoot(b.exprStmt(root));
    const args = { work: w, resolver, project, ...options };
    const ctx = site ? T.createTirMacroCtx({ ...args, site, expansionId: ++expansionId }) : T.createTirFinalizeCtx(args);
    handler(ctx);
    const checked = T.verifyTirSeg(w, { typeTable: tt, verifyFull: true });
    assert.deepEqual(checked.diagnostics, []);
    assert.deepEqual(checked.divergences, []);
    return ctx;
  }
  const arg = (site, index) => T.readCallArgAt(w, site, index);
  const target = site => {
    assert.equal(w.kindOf(site), T.TK_CALL);
    const callee = w.slotA(site);
    assert.equal(w.kindOf(callee), T.TK_IDENT);
    return w.getImport(T.defRefIndex(w.getBind(w.slotA(callee)).ownerOrDef)).defKey;
  };
  const calls = () => Array.from({length: w.rootCount()}, (_, i) => w.slotA(w.rootAt(i)));
  return { w, tt, b, n, s, u, v, fn, id, input, imported, str, num, call, object, jsx, declare, run, arg, target, calls, resolver };
}

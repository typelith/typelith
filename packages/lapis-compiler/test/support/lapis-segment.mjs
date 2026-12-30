// Lapis declarations for tests that exercise the native TIR macro.
import { segment, T } from "../../../compiler/test/support/macro-segment.mjs";
export { T };
export { macro } from "../../dist/lapis-compiler/src/lith-macro.js";

export function contributions(w) {
  return w.collections().filter(c => c.namespace === "lapis").map(c => JSON.parse(c.payload));
}

export function lapis(moduleKey) {
  const f = segment(moduleKey);
  const { tt, declare, fn, n, s, v, u } = f;
  const ns = tt.internArray(n), ss = tt.internArray(s);
  const core = "@lapisui/core:src/signals/core.ts";
  const prevResolve = f.resolver.resolveExternalDecl.bind(f.resolver);
  const sigKey = T.makeDefKey(core, "signal"), compKey = T.makeDefKey(core, "computed");
  const batchKey = T.makeDefKey(core, "batch"), untrackKey = T.makeDefKey(core, "untracked");
  const sigTp = tt.internTParam(sigKey, 0, "T");
  const compTp = tt.internTParam(compKey, 0, "T");
  const batchTp = tt.internTParam(batchKey, 0, "T");
  const untrackTp = tt.internTParam(untrackKey, 0, "T");
  const sigTy = tt.internFunc([{
    typeParams: [{ name: "T", paramId: sigTp }],
    params: [{ name: "a0", type: sigTp }, { name: "a1", type: u, optional: true }],
    returnType: tt.internIface(T.makeDefKey(core, "Signal"), [sigTp]),
  }]);
  const compTy = tt.internFunc([{
    typeParams: [{ name: "T", paramId: compTp }],
    params: [{ name: "a0", type: fn(compTp) }, { name: "a1", type: u, optional: true }],
    returnType: tt.internIface(T.makeDefKey(core, "ReadonlySignal"), [compTp]),
  }]);
  const batchTy = tt.internFunc([{
    typeParams: [{ name: "T", paramId: batchTp }],
    params: [{ name: "a0", type: fn(batchTp) }],
    returnType: batchTp,
  }]);
  const untrackTy = tt.internFunc([{
    typeParams: [{ name: "T", paramId: untrackTp }],
    params: [{ name: "a0", type: fn(untrackTp) }],
    returnType: untrackTp,
  }]);
  const prevCanImport = f.resolver.canImportModule.bind(f.resolver);
  f.resolver.canImportModule = (mod) => mod === core || prevCanImport(mod);
  f.resolver.resolveExternalDecl = (defKey) => {
    if (defKey === sigKey) return { defKey, ...T.splitDefKey(defKey), kind: T.DECL_FUNC, localTypeId: sigTy };
    if (defKey === compKey) return { defKey, ...T.splitDefKey(defKey), kind: T.DECL_FUNC, localTypeId: compTy };
    if (defKey === batchKey) return { defKey, ...T.splitDefKey(defKey), kind: T.DECL_FUNC, localTypeId: batchTy };
    if (defKey === untrackKey) return { defKey, ...T.splitDefKey(defKey), kind: T.DECL_FUNC, localTypeId: untrackTy };
    return prevResolve(defKey);
  };
  declare("@lapisui/core:src/jsx-runtime.ts", { Fragment: [u, u] });
  // Host commands (lapis/src/commands.ts): HostNode and the value types are unknown here; readers are () => unknown
  const read = fn(u);
  declare("@lapisui/core:src/dom/commands.ts", {
    hostElement: [u, n, fn(v, u)], hostElementAt: [u, n, fn(v, u), u, u],
    setAttr: [v, u, n, u], attrEffect: [v, u, n, read], attrNamed: [v, u, s, read], attrList: [v, u, u],
    filterEffect: [v, u, read], clipEffect: [v, u, read], srcEffect: [v, u, read],
    setClass: [v, u, s], classEffect: [v, u, read], styleEffect: [v, u, n, read], setStyleProp: [v, u, n, u], styleObject: [v, u, read],
    listen: [v, u, n, u], scrollAxis: [v, u, n, read, tt.internPrimitive(T.TY_BOOLEAN)], behaviors: [v, u], ref: [v, u, u], attach: [v, u, read], autofocus: [v, u, u], children: [v, u, u],
    setClassStyle: [v, u, s, n],
    // Component sites: Child is unknown here
    component: [u, s, fn(u)], componentKeyed: [u, s, u, fn(u, s)],
  });
  declare("@lapisui/core:src/runtime/runtime.ts", { expression: [u, fn(u)], onMount: [v, u] });
  declare("@lapisui/core:src/a11y/attach.ts", { a11y: [u, u] });
  declare(core, { effect: [u, u] });
  declare("@lapisui/core:src/dom/attr-ids.ts", { attrId: [n, s] });
  declare("@lapisui/core:src/host/native/session.ts", {
    classStyle: [n, s], registerStyles: [v, ns], registerStyleSession: [v, u, fn(s)],
    registerClasses: [v, s, ns], registerClassMode: [v, tt.internPrimitive(T.TY_BOOLEAN)],
    registerClassLiterals: [v, ss, ns], registerFocusRing: [v, n, n], registerIcons: [v, s],
    registerFont: [v, s], registerFontFamilies: [v, s], registerAttrVariants: [v, ss], registerGroupVariants: [v, ns],
    registerSurfaceProgram: [v, fn(v)],
  });
  declare("@lapisui/core:src/host/native/adapter.ts", {
    iconIdOf: [n, s], keyframeIdOf: [n, s], registerRefresh: [v, s], iconNames: [v, s, ns], keyframeNames: [v, s, ns],
  });
  declare("@lapisui/core:src/styling/native-style.ts", { styleTable: [v, s, ns, s, ns] });
  declare("@lapisui/compiler:src/style.ts", { createStyleSession: [u, s, s] });
  return f;
}

/** The host commands of a lowered built-in element: `hostElement(kind, (n) => (c1, c2, …))` → [{ name, args }] in order (a command a
 *  later spread can shadow, `"k" in sp ? undefined : c`, is listed with `guarded: true`). */
export function commands(f, reader, site) {
  const build = reader.readArrowFn(f.arg(site, 1));
  const stmts = reader.readBlockStmts(build.body);
  let body = stmts.length === 1 && f.w.is(stmts[0], T.HK_RETURN) ? reader.readReturn(stmts[0]) : f.w.slotA(stmts[0]);
  const out = [];
  const walk = (e, guarded) => {
    if (f.w.is(e, T.HK_SEQ)) { walk(f.w.slotA(e), guarded); walk(f.w.slotB(e), guarded); return; }
    // a spread-only key's command: `'k' in src ? command : undefined`
    if (f.w.is(e, T.HK_COND)) { const c = reader.readCond(e); walk(f.w.is(c.whenFalse, T.HK_LIT_UNDEF) ? c.whenTrue : c.whenFalse, true); return; }
    if (f.w.is(e, T.HK_LIT_UNDEF)) return;
    const args = reader.readCallArgs(e);
    out.push({ name: T.splitDefKey(f.target(e)).declPath, args: args.slice(1), guarded, call: e });
  };
  walk(body, false);
  return out;
}
/** The value inside a command argument: a type assertion's operand, or what a reader closure returns. */
export function valueOf(f, reader, arg) {
  if (f.w.is(arg, T.TK_TYPE_ASSERT)) return reader.readTypeAssert(arg);
  const fn = reader.readArrowFn(arg);
  const stmts = reader.readBlockStmts(fn.body);
  const ret = reader.readReturn(stmts[0]);
  return f.w.is(ret, T.TK_TYPE_ASSERT) ? reader.readTypeAssert(ret) : ret;
}

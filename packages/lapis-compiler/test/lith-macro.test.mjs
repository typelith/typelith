// Unit tests for packages/lapis-compiler/src/lith-macro.ts (decorators, JSX, cls/styleOf/iconOf/keyframes, cfn, finalize).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { macro, finalize } from "../dist/lapis-compiler/src/lith-macro.js";
import { lapis, T, commands, valueOf } from "./support/lapis-segment.mjs";
import { NAMES } from "../dist/lapis-compiler/src/style-props.js";

import { buildFont, woff2Of, APP_SANS } from "../../../tests/lapis/assets-app/gen-fonts.mjs";
import { TRANSFORMS } from "../../lapis/test/fixtures/transforms.mjs";
import { compactWorkSeg, decodeTreeSeg, encodeTreeSeg } from "../../compiler/src/hir/wire/wire.ts";
import { gatherCollections } from "../../compiler/src/fe/assemble/collections.ts";

import { OP } from "../dist/lapis-compiler/src/cfn/ops.js";

const { evalIr, loadIr } = await import(new URL("../../lapis/dist/motion/vm.js", import.meta.url).href);

const DIR = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = join(DIR, "..");

function decorate(mark, name, async = false) {
  const f = lapis();
  const { w, tt, b, n, u, v, fn, imported, num, run } = f;
  const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Store"));
  const ref = w.addDecl("Store", "Store", T.DECL_CLASS, cls);
  const owner = T.defRefIndex(ref);
  const field = T.storageFieldName(name);
  const members = [T.NO_NODE];
  const batched = mark === "batched";
  const flags = async ? T.DECL_FLAG_ASYNC : mark === "tracked" ? T.DECL_FLAG_AUTO_ACCESSOR : 0;
  const type = fn(batched ? v : n);
  const member = w.addDecl("Store." + name, name, batched ? T.DECL_METHOD : T.DECL_GETTER, type, flags, T.NO_NODE, owner);
  const literal = num(batched ? 1 : 42);
  const body = b.block([batched ? b.exprStmt(literal) : b.returnStmt(literal)]);
  const func = b.fnExpr(type, member, body, [], async ? T.FLAG_FN_ASYNC : 0);
  w.setDeclBody(member, func);
  let init, setterBody, param;
  if (batched) {
    members.push(b.objMethod(w.internStr(name), func));
  } else {
    w.addDecl("Store." + field, field, T.DECL_FIELD, u, T.DECL_FLAG_HIDDEN, T.NO_NODE, owner);
    init = mark === "tracked" ? num(10) : b.litUndef(tt.internPrimitive(T.TY_UNDEFINED));
    members.push(b.objProp(w.internStr(field), init, u));
    let setter = T.NO_NODE;
    if (mark === "tracked") {
      const sig = fn(v, n);
      const set = w.addDecl("Store.set$" + name, name, T.DECL_SETTER, sig, T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
      param = w.addBind("v", n, T.BIND_PARAM, set);
      setterBody = b.block([]);
      setter = b.fnExpr(sig, set, setterBody, [f.id(param)]);
      w.setDeclBody(set, setter);
    }
    members.push(b.objAccessor(w.internStr(name), func, setter));
  }
  w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, members));
  const dec = imported("@lapisui/core:src/signals/tracked.ts#" + mark, fn(v));
  const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, dec, member);
  w.addRoot(site);
  const { reader, diagnostics } = run(macro, site);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(reader.readBlockStmts(site), []);
  function only(block) {
    const stmts = reader.readBlockStmts(block);
    assert.equal(stmts.length, 1);
    return stmts[0];
  }
  const returned = block => reader.readReturn(only(block));
  return { ...f, init, body, literal, setterBody, param, reader, only, returned };
}

function checkStorage(reader, value, name) {
  const prop = reader.readProp(value);
  assert.equal(prop.name, "value");
  const storage = reader.readProp(reader.readTypeAssert(prop.object));
  assert.equal(storage.name, name);
  assert.ok(reader.is(storage.object, T.HK_THIS));
}

test("@tracked accessor rewrites only the declaring storage, getter and setter", () => {
  const { reader, init, target, arg, body, returned, only, setterBody, param, w } = decorate("tracked", "count");
  assert.equal(target(init), "@lapisui/core:src/signals/core.ts#signal");
  assert.equal(reader.readNum(arg(init, 0)), 10);
  checkStorage(reader, returned(body), "count$storage");
  const assign = w.slotA(only(setterBody));
  assert.ok(w.is(assign, T.TK_ASSIGN));
  checkStorage(reader, w.slotA(assign), "count$storage");
  assert.equal(reader.readIdent(w.slotB(assign)).binding, param);
});

test("@cached moves the original getter into computed()", () => {
  const { reader, init, target, arg, body, returned, literal } = decorate("cached", "doubled");
  assert.equal(target(init), "@lapisui/core:src/signals/core.ts#computed");
  assert.ok(reader.is(arg(init, 0), T.TK_ARROW_FN));
  assert.equal(returned(reader.readArrowFn(arg(init, 0)).body), literal);
  checkStorage(reader, returned(body), "doubled$storage");
});

test("@batched wraps sync and async method bodies in batch(() => untracked(...))", () => {
  for (const async of [false, true]) {
    const { reader, w, target, arg, body, returned, only, literal } = decorate("batched", "update", async);
    const batch = returned(body);
    assert.equal(target(batch), "@lapisui/core:src/signals/core.ts#batch");
    const untracked = returned(reader.readArrowFn(arg(batch, 0)).body);
    assert.equal(target(untracked), "@lapisui/core:src/signals/core.ts#untracked");
    const inner = reader.readArrowFn(arg(untracked, 0));
    assert.equal(inner.isAsync, async);
    assert.equal(w.slotA(only(inner.body)), literal);
  }
});

test("@tracked supports constructor-initialized accessors (HK_LIT_UNDEF) and @tracked/@cached({ equals }) factory calls", () => {
  // 1. Constructor-initialized @tracked accessor: storageInit is HK_LIT_UNDEF (TY_UNDEFINED) while member valueType is number
  {
    const f = lapis();
    const { w, tt, b, n, u, v, fn, imported, run, target, arg } = f;
    const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Model"));
    const ref = w.addDecl("Model", "Model", T.DECL_CLASS, cls);
    const owner = T.defRefIndex(ref);
    const field = T.storageFieldName("rot");
    w.addDecl("Model." + field, field, T.DECL_FIELD, u, T.DECL_FLAG_HIDDEN, T.NO_NODE, owner);
    const getRef = w.addDecl("Model.rot", "rot", T.DECL_GETTER, fn(n), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const gBody = b.block([b.returnStmt(b.litNum(n, 0))]);
    const gFn = b.fnExpr(fn(n), getRef, gBody, []);
    w.setDeclBody(getRef, gFn);
    const setRef = w.addDecl("Model.set$rot", "rot", T.DECL_SETTER, fn(v, n), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const param = w.addBind("v", n, T.BIND_PARAM, setRef);
    const sBody = b.block([]);
    const sFn = b.fnExpr(fn(v, n), setRef, sBody, [f.id(param)]);
    w.setDeclBody(setRef, sFn);
    const undefInit = b.litUndef(tt.internPrimitive(T.TY_UNDEFINED));
    w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, [
      T.NO_NODE,
      b.objProp(w.internStr(field), undefInit, u),
      b.objAccessor(w.internStr("rot"), gFn, sFn),
    ]));
    const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, imported("@lapisui/core:src/signals/tracked.ts#tracked", fn(v)), getRef);
    w.addRoot(site);
    const { reader, diagnostics } = run(macro, site);
    assert.deepEqual(diagnostics, []);
    assert.equal(target(undefInit), "@lapisui/core:src/signals/core.ts#signal");
    // The cell is Signal<number | undefined>: undefined goes in as itself (no `undefined as unknown as number`, a checked
    // conversion natively), and the getter narrows the cell's value to number.
    assert.ok(reader.is(arg(undefInit, 0), T.HK_LIT_UNDEF));
    const getterBody = reader.readBlockStmts(reader.readArrowFn(gFn).body);
    assert.ok(reader.is(reader.readReturn(getterBody[0]), T.TK_TYPE_ASSERT));
  }

  // 2. @tracked({ equals }) and @cached({ equals }) factory calls pass options to signal()/computed()
  for (const mark of ["tracked", "cached"]) {
    const f = lapis();
    const { w, tt, b, n, u, v, fn, imported, input, run, target, arg } = f;
    const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Store"));
    const ref = w.addDecl("Store", "Store", T.DECL_CLASS, cls);
    const owner = T.defRefIndex(ref);
    const field = T.storageFieldName("val");
    w.addDecl("Store." + field, field, T.DECL_FIELD, u, T.DECL_FLAG_HIDDEN, T.NO_NODE, owner);
    const getRef = w.addDecl("Store.val", "val", T.DECL_GETTER, fn(n), mark === "tracked" ? T.DECL_FLAG_AUTO_ACCESSOR : 0, T.NO_NODE, owner);
    const gBody = b.block([b.returnStmt(b.litNum(n, 7))]);
    const gFn = b.fnExpr(fn(n), getRef, gBody, []);
    w.setDeclBody(getRef, gFn);
    let sFn = T.NO_NODE;
    if (mark === "tracked") {
      const setRef = w.addDecl("Store.set$val", "val", T.DECL_SETTER, fn(v, n), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
      const param = w.addBind("v", n, T.BIND_PARAM, setRef);
      sFn = b.fnExpr(fn(v, n), setRef, b.block([]), [f.id(param)]);
      w.setDeclBody(setRef, sFn);
    }
    const init = mark === "tracked" ? b.litNum(n, 1) : b.litUndef(tt.internPrimitive(T.TY_UNDEFINED));
    w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, [
      T.NO_NODE,
      b.objProp(w.internStr(field), init, u),
      b.objAccessor(w.internStr("val"), gFn, sFn),
    ]));
    const boolTy = tt.internPrimitive(T.TY_BOOLEAN);
    const eqFn = input("eq", fn(boolTy, n, n));
    const opts = f.object({ equals: eqFn });
    const decCall = b.call(fn(v), imported("@lapisui/core:src/signals/tracked.ts#" + mark, fn(fn(v), u)), [opts]);
    const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, decCall, getRef);
    w.addRoot(site);
    const { reader, diagnostics } = run(macro, site);
    assert.deepEqual(diagnostics, []);
    assert.equal(target(init), mark === "tracked" ? "@lapisui/core:src/signals/core.ts#signal" : "@lapisui/core:src/signals/core.ts#computed");
    assert.equal(reader.readCallArgs(init).length, 2);
  }
});

test("@tracked DX warnings: shallow mutable array/object, pure @batched, destructuring @tracked, and Signal-as-boolean", () => {
  // DX-1: mutable number[] warns; readonly number[] does not
  for (const readonly of [false, true]) {
    const f = lapis();
    const { w, tt, b, n, u, v, fn, imported, run } = f;
    const arrTy = tt.internArray(n, readonly);
    const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Box"));
    const ref = w.addDecl("Box", "Box", T.DECL_CLASS, cls);
    const owner = T.defRefIndex(ref);
    const field = T.storageFieldName("items");
    w.addDecl("Box." + field, field, T.DECL_FIELD, u, T.DECL_FLAG_HIDDEN, T.NO_NODE, owner);
    const getRef = w.addDecl("Box.items", "items", T.DECL_GETTER, fn(arrTy), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const gFn = b.fnExpr(fn(arrTy), getRef, b.block([b.returnStmt(b.arrayLit(arrTy, []))]), []);
    w.setDeclBody(getRef, gFn);
    const setRef = w.addDecl("Box.set$items", "items", T.DECL_SETTER, fn(v, arrTy), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const param = w.addBind("v", arrTy, T.BIND_PARAM, setRef);
    const sFn = b.fnExpr(fn(v, arrTy), setRef, b.block([]), [f.id(param)]);
    w.setDeclBody(setRef, sFn);
    w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, [
      T.NO_NODE,
      b.objProp(w.internStr(field), b.arrayLit(arrTy, []), u),
      b.objAccessor(w.internStr("items"), gFn, sFn),
    ]));
    const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, imported("@lapisui/core:src/signals/tracked.ts#tracked", fn(v)), getRef);
    w.addRoot(site);
    const { diagnostics } = run(macro, site);
    if (readonly) assert.deepEqual(diagnostics, []);
    else {
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0].severity, "warning");
      assert.match(diagnostics[0].message, /@tracked is shallow.*array/);
    }
  }

  // DX-2: pure non-void @batched warns
  {
    const f = lapis();
    const { w, tt, b, n, v, fn, imported, run } = f;
    const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Store"));
    const ref = w.addDecl("Store", "Store", T.DECL_CLASS, cls);
    const owner = T.defRefIndex(ref);
    const mRef = w.addDecl("Store.readOnly", "readOnly", T.DECL_METHOD, fn(n), 0, T.NO_NODE, owner);
    const mFn = b.fnExpr(fn(n), mRef, b.block([b.returnStmt(b.litNum(n, 42))]), []);
    w.setDeclBody(mRef, mFn);
    w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, [T.NO_NODE, b.objMethod(w.internStr("readOnly"), mFn)]));
    const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, imported("@lapisui/core:src/signals/tracked.ts#batched", fn(v)), mRef);
    w.addRoot(site);
    const { diagnostics } = run(macro, site);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].severity, "warning");
    assert.match(diagnostics[0].message, /@batched runs untracked/);
  }

  // DX-3: destructuring a @tracked property `const { items } = box` warns
  {
    const f = lapis();
    const { w, tt, b, n, u, v, fn, imported, input, run } = f;
    const arrTy = tt.internArray(n, true);
    const cls = tt.internClass(T.makeDefKey(w.moduleKey, "Box"));
    const ref = w.addDecl("Box", "Box", T.DECL_CLASS, cls);
    const owner = T.defRefIndex(ref);
    const field = T.storageFieldName("items");
    w.addDecl("Box." + field, field, T.DECL_FIELD, u, T.DECL_FLAG_HIDDEN, T.NO_NODE, owner);
    const getRef = w.addDecl("Box.items", "items", T.DECL_GETTER, fn(arrTy), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const gFn = b.fnExpr(fn(arrTy), getRef, b.block([b.returnStmt(b.arrayLit(arrTy, []))]), []);
    w.setDeclBody(getRef, gFn);
    const setRef = w.addDecl("Box.set$items", "items", T.DECL_SETTER, fn(v, arrTy), T.DECL_FLAG_AUTO_ACCESSOR, T.NO_NODE, owner);
    const param = w.addBind("v", arrTy, T.BIND_PARAM, setRef);
    const sFn = b.fnExpr(fn(v, arrTy), setRef, b.block([]), [f.id(param)]);
    w.setDeclBody(setRef, sFn);
    w.addRoot(T.emitHeadSlice(w, T.TK_CLASS_DECL, T.NO_TYPE, ref, [
      T.NO_NODE,
      b.objProp(w.internStr(field), b.arrayLit(arrTy, []), u),
      b.objAccessor(w.internStr("items"), gFn, sFn),
    ]));
    const site = w.allocNode(T.TK_DECORATOR, 0, T.NO_TYPE, imported("@lapisui/core:src/signals/tracked.ts#tracked", fn(v)), getRef);
    w.addRoot(site);
    const localBind = w.addBind("items", arrTy, T.BIND_CONST, T.NO_DEF);
    const patProp = T.emitStruct(w, T.TK_PAT_PROP, T.NO_TYPE, w.internStr("items"), [f.id(localBind), T.NO_NODE, T.NO_NODE]);
    const patObj = T.emitSlice(w, T.TK_PAT_OBJECT, cls, [patProp]);
    w.addRoot(b.varStmt(T.VAR_CONST, patObj, input("box", cls)));
    const { diagnostics } = run(macro, site);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].severity, "warning");
    assert.match(diagnostics[0].message, /Destructuring '@tracked'\/'@cached' property 'items'/);
  }

  // DX-4: non-nullable Signal in `if (sig)` warns; nullable `Signal | undefined` does NOT warn
  for (const nullable of [false, true]) {
    const f = lapis();
    const { w, tt, b, n, u, fn, input } = f;
    const sigIface = tt.internIface(T.makeDefKey("@lapisui/core:src/signals/core.ts", "Signal"), [n]);
    const ty = nullable ? tt.internUnion([sigIface, tt.internPrimitive(T.TY_UNDEFINED)]) : sigIface;
    const sigVal = input("flag", ty);
    const impRef = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
    w.addRoot(b.ifStmt(sigVal, b.block([]), T.NO_NODE));
    const ctx = T.createTirMacroCtx({ work: w, importIndex: T.defRefIndex(impRef), expansionId: 1, typeTable: tt });
    macro(ctx);
    if (nullable) assert.deepEqual(ctx.diagnostics, []);
    else {
      assert.equal(ctx.diagnostics.length, 1);
      assert.equal(ctx.diagnostics[0].severity, "warning");
      assert.match(ctx.diagnostics[0].message, /Signal object is always truthy/);
    }
  }
});

test("dev signal<State<string>> keeps the checked value type through signalAt, with or without the optional field", () => {
  for (const kind of ["omitted", "written", "instance", "concrete"]) {
    const { w, tt, b, s, u, fn, input, imported, object, resolver, declare, run, target, arg } = lapis();
    const core = "@lapisui/core:src/signals/core.ts", signal = T.makeDefKey(core, "signal");
    declare(core, { signalAt: [resolver.resolveExternalDecl(signal).localTypeId, s, s] });
    const undef = tt.internPrimitive(T.TY_UNDEFINED), loading = tt.internLitString("loading");
    const state = T.makeDefKey(w.moduleKey, "State"), instance = T.makeDefKey(w.moduleKey, "Loading");
    const row = tt.internObject({ members: [
      { name: "status", type: tt.internUnion([loading, tt.internLitString("value"), tt.internLitString("error")]) },
      { name: "value", type: tt.internUnion([s, undef]) }, { name: "error", type: u, flags: T.MEM_OPTIONAL },
    ] });
    const cls = tt.internClass(instance);
    const fields = tt.internObject({ members: [{ name: "status", type: loading }, { name: "value", type: undef }] });
    resolver.typeCtx = T.createTableContext(tt, {
      expandIface: def => def === state ? row : undefined,
      expandNominalStructure: def => def === instance ? fields : undefined,
    });
    const initial = kind === "instance" || kind === "concrete"
      ? b.newExpr(cls, input("Loading", tt.internObject({ members: [], constructSignatures: [{ params: [], returnType: cls }] })), [])
      : object({ status: b.litStr(loading, "loading"), value: b.litUndef(undef), ...(kind === "written" ? { error: b.litUndef(undef) } : {}) });
    const own = w.typeOf(initial);
    const value = kind === "concrete" ? cls : tt.internIface(state, [s]);
    const result = tt.internIface(T.makeDefKey(core, "Signal"), [value]);
    const site = b.call(result, imported(signal, fn(result, value)), [initial], [value]);
    const declaration = { moduleKey: w.moduleKey, parent: "App", name: "cell", target: signal,
      inFunction: true, ordinal: 0, ambiguous: false, typeKey: "cell" };
    const { reader, diagnostics } = run(macro, site, { declaration });
    assert.deepEqual(diagnostics, []);
    assert.equal(target(reader.readCallee(site)), T.makeDefKey(core, "signalAt"));
    assert.deepEqual(reader.readCallTypeArgs(site), [value]);
    assert.equal(w.typeOf(arg(site, 0)), value);
    const source = kind === "concrete" ? arg(site, 0) : reader.readTypeAssert(arg(site, 0));
    assert.equal(w.typeOf(source), own);
    assert.ok(w.is(source, own === cls ? T.TK_NEW : T.HK_OBJECT_LIT));
  }
});

test("JSX binds NavigationStack's generic call signature alongside static members, overloads and intersections", () => {
  for (const shape of ["object", "overloaded", "intersection"]) {
    const { w, tt, b, s, u, fn, id, imported, input, run, target, arg } = lapis();
    const stack = "@lapisui/core:src/window/navigation.ts#NavigationStack";
    const e = tt.internTParam(stack, 0, "E");
    const scene = t => fn(u, tt.internArray(t));
    const props = t => tt.internObject({ members: [
      { name: "entries", type: tt.internArray(t) }, { name: "scene", type: scene(t) },
      { name: "children", type: fn(u, t) },
    ] });
    const generic = { typeParams: [{ name: "E", paramId: e }], params: [{ type: props(e) }], returnType: u };
    const signatures = shape === "object" ? [generic] : [{ params: [], returnType: u }, generic];
    const t = tt.internTParam("@lapisui/core:src/window/navigation.ts#Single", 0, "E");
    const single = tt.internFunc([{ typeParams: [{ name: "E", paramId: t }], params: [{ type: tt.internArray(t) }], returnType: u }]);
    const members = [{ name: "Single", type: single }];
    const tagTy = shape === "intersection" ? tt.internIntersection([tt.internObject({ members }), tt.internFunc(signatures)])
      : tt.internObject({ members, callSignatures: signatures });
    const tag = imported(stack, tagTy);
    const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
    const attr = (key, value) => T.emitUnary(w, T.TK_JSX_ATTR, T.NO_TYPE, value, w.internStr(key));
    const route = w.addBind("route", s, T.BIND_PARAM);
    const child = b.arrowFn(fn(u, s), T.NO_DEF, b.block([b.returnStmt(id(route))]), [id(route)]);
    const site = T.emitCallRecv(w, T.TK_JSX_ELEM, u, tag, factory, [
      attr("entries", input("list", tt.internArray(s))),
      attr("scene", b.prop(single, id(w.slotA(tag)), w.internStr("Single"))), child,
    ], [s]);
    const { reader, diagnostics } = run(macro, site);
    assert.deepEqual(diagnostics, []);
    const build = reader.readArrowFn(arg(site, 1));
    const call = reader.readReturn(reader.readBlockStmts(build.body)[0]);
    assert.equal(target(call), stack);
    assert.deepEqual(reader.readCallTypeArgs(call), [s]);
    assert.equal(w.typeOf(arg(call, 0)), props(s));
    const getter = Array.from({ length: w.declCount }, (_, i) => w.getDecl(i)).find(d => d.name === "scene" && d.kind === T.DECL_GETTER);
    assert.equal(tt.getType(getter.typeId).signatures[0].returnType, scene(s));
    const literal = reader.readTypeAssert(arg(call, 0));
    assert.equal(arg(literal, 0), child, "the contextually typed child stays a data property");
  }
});

test("component children forward render expressions through getters and wrap only dynamic Child values", () => {
  for (const shape of ["property", "call", "conditional", "optional", "branch", "asserted", "constraint", "callable", "plain", "mixed"]) {
    const f = lapis();
    const { w, tt, b, s, n, u, fn, input, jsx, run, target } = f;
    const undef = tt.internPrimitive(T.TY_UNDEFINED);
    const child = tt.internUnion([s, n, undef]);
    const render = fn(child, n);
    const prop = (name, type) => b.prop(type, input(name, tt.internObject({ members: [{ name: "children", type }] })), w.internStr("children"));
    const read = (type = render) => prop("p", type);
    const value = shape === "call" ? f.call("app:src/rows.ts#renderer", render, [])
      : shape === "conditional" ? b.cond(render, input("on", tt.internPrimitive(T.TY_BOOLEAN)), read(), prop("q", render))
      : shape === "optional" ? read(tt.internUnion([render, undef]))
      : shape === "branch" ? read(tt.internUnion([child, render]))
      : shape === "asserted" ? b.typeAssert(u, T.ASSERT_AS, read())
      : shape === "constraint" ? read(tt.internTParam("app:src/rows.ts#Rows", 0, "F",
          tt.internIntersection([render, tt.internObject({ members: [{ name: "id", type: s }] })])))
      : shape === "callable" ? read(tt.internObject({ members: [{ name: "id", type: s }], callSignatures: tt.getType(render).signatures }))
      : shape === "plain" ? read(child) : read();
    const plain = shape === "mixed" ? prop("other", child) : value;
    const site = jsx("@lapisui/core:src/runtime/control.ts#Show", {}, shape === "mixed" ? [value, plain] : [value]);
    const { reader, diagnostics } = run(macro, site);
    assert.deepEqual(diagnostics, [], shape);
    const getter = Array.from({ length: w.declCount }, (_, i) => w.getDecl(i)).find(d => d.name === "children" && d.kind === T.DECL_GETTER);
    assert.ok(getter, shape);
    const returned = id => reader.readReturn(reader.readBlockStmts(reader.readArrowFn(id).body)[0]);
    const result = returned(getter.bodyNode);
    if (shape === "mixed") assert.equal(tt.getType(w.typeOf(result)).elements[0].type, render);
    const items = shape === "mixed" ? reader.readArrayElems(result) : [result];
    if (shape !== "plain") assert.equal(items[0], value, shape);
    if (shape === "plain" || shape === "mixed") {
      const region = items.at(-1);
      assert.equal(target(region), "@lapisui/core:src/dom/commands.ts#component");
      const view = returned(f.arg(region, 1));
      assert.equal(target(view), "@lapisui/core:src/runtime/runtime.ts#expression");
      assert.equal(returned(f.arg(view, 0)), plain);
    }
  }
});

test("a built-in element's dynamic attribute reads the outer this inside its reader closure", () => {
  const f = lapis();
  const { w, tt, b, s, jsx, run, target } = f;
  const receiver = tt.internClass(T.makeDefKey(w.moduleKey, "Card"));
  const id = b.prop(s, b.thisExpr(receiver), w.internStr("name"));
  const site = jsx("@lapisui/core:src/dom/elements.ts#View", { id });
  const { reader, diagnostics } = run(macro, site);
  assert.deepEqual(diagnostics, []);
  assert.equal(target(site), "@lapisui/core:src/dom/commands.ts#hostElement");
  const [only] = commands(f, reader, site);
  assert.equal(only.name, "attrEffect");
  assert.equal(reader.readNum(only.args[0]), 1, "id is fixed attribute 1");
  const read = reader.readProp(valueOf(f, reader, only.args[1]));
  assert.equal(read.name, "name");
  assert.ok(reader.is(read.object, T.HK_THIS));
});

test("a built-in element lowers to host commands (no props object, no ElementView)", () => {
  const f = lapis();
  const { w, tt, b, n, v, fn, input, str, object, jsx, run, target } = f;
  const click = b.arrowFn(fn(v), T.NO_DEF, b.block([]));
  const count = input("count", tt.internObject({ members: [{ name: "value", type: n }] }));
  const width = b.litNum(tt.internLitNumber(120), 120);
  const opacity = b.prop(n, input("fade", tt.internObject({ members: [{ name: "value", type: n }] })), w.internStr("value"));
  const site = jsx("@lapisui/core:src/dom/elements.ts#View", {
    class: b.litStr(tt.internLitString("p-4 flex"), "p-4 flex"), onClick: click,
    style: object({ width, opacity }), "data-id": str("card-1"), id: str("note"), "data-state": b.prop(n, count, w.internStr("value")),
  }, [str("Hello Lapis"), b.prop(n, input("count2", tt.internObject({ members: [{ name: "value", type: n }] })), w.internStr("value"))]);
  const { reader, diagnostics } = run(macro, site);
  assert.deepEqual(diagnostics, []);
  assert.equal(target(site), "@lapisui/core:src/dom/commands.ts#hostElement");
  assert.equal(reader.readNum(f.arg(site, 0)), 0, "view is kind 0");
  const list = commands(f, reader, site);
  // ElementView's order: style properties (style table order), attributes, handlers, a link's action, data-*, children
  const keysOrder = [...NAMES.keys()];
  const widthFirst = keysOrder.indexOf("width") < keysOrder.indexOf("opacity");
  assert.deepEqual(list.map(c => c.name), [...(widthFirst ? ["setStyleProp", "styleEffect"] : ["styleEffect", "setStyleProp"]),
    "setClass", "setAttr", "listen", "attrNamed", "attrEffect", "children"]);
  const byName = name => list.find(c => c.name === name);
  const w1 = byName("setStyleProp"), op = byName("styleEffect"), role = byName("setAttr"), on = byName("listen");
  assert.equal(reader.readStr(valueOf(f, reader, byName("setClass").args[0])), "p-4 flex");
  assert.equal(reader.readNum(on.args[0]), 0, "click is event 0");
  assert.equal(valueOf(f, reader, on.args[1]), click);
  assert.equal(valueOf(f, reader, w1.args[1]), width, "a literal style value is set once");
  assert.equal(valueOf(f, reader, op.args[1]), opacity, "a reactive one gets a reader");
  assert.equal(reader.readNum(w1.args[0]), keysOrder.indexOf("width"), "style property ids are the style table order");
  assert.equal(reader.readStr(byName("attrNamed").args[0]), "data-id");
  assert.equal(reader.readNum(role.args[0]), 1, "id is fixed attribute 1");
  assert.equal(reader.readNum(byName("attrEffect").args[0]), 31, "data-state is fixed attribute 31");
  const children = reader.readArrayElems(valueOf(f, reader, byName("children").args[0]));
  assert.equal(reader.readStr(children[0]), "Hello Lapis");
  // A dynamic child is a reactive region in a component boundary of its own, not jsx(Fragment, …)
  assert.equal(target(children[1]), "@lapisui/core:src/dom/commands.ts#component", "a dynamic child is component(\"\", () => expression(…))");
  assert.equal(reader.readStr(f.arg(children[1], 0)), "");
  const keys = w.collections().map(c => c.namespace + ":" + c.key);
  assert.ok(keys.includes("lapis:use:dynClass"));
  assert.ok(keys.includes("lapis:class:p-4 flex"));
  assert.ok(keys.includes("lapis:use:styleTable"));
});

// finalize emits the per-surface registrations inside one trailing registerSurfaceProgram(() => { ... }) (every
// compositor of the isolate re-runs the same setup), so the prelude's calls are the top-level ones with that closure's
// statements spliced in place of it.
const SURFACE_PROGRAM = "@lapisui/core:src/host/native/session.ts#registerSurfaceProgram";

function prelude(collections, dev = true, project = { dev, dir: "", locales: ["en"], readText: () => undefined }) {
  const f = lapis("@lapisui/compiler:$finalize");
  const ctx = f.run(finalize, T.NO_NODE, { collections, options: { unknownClass: "warn" }, project });
  assert.deepEqual(ctx.diagnostics, []);
  const roots = f.calls();
  const surface = roots.filter(c => f.target(c) === SURFACE_PROGRAM);
  assert.equal(surface.length, 1, "exactly one registerSurfaceProgram");
  assert.equal(roots.at(-1), surface[0], "registerSurfaceProgram is the last prelude statement");
  const setup = ctx.reader.readArrowFn(f.arg(surface[0], 0));
  assert.equal(setup.params.length, 0);
  const calls = () => roots.flatMap(c => c === surface[0] ? ctx.reader.readBlockStmts(setup.body).map(st => f.w.slotA(st)) : [c]);
  return { ...f, calls, reader: ctx.reader, emitted: calls().map(f.target) };
}

test("a program without any interface builds in a package that has a theme", () => {
  const files = new Map([["/virtual/app/package.json", "{\"name\":\"app\"}"], ["/virtual/app/lith.theme.ts", "export default { colors: { brand: \"#112233\" } };"]]);
  const f = lapis("@lapisui/compiler:$finalize"), known = f.resolver.resolveExternalDecl;
  f.resolver.resolveExternalDecl = key => key.startsWith("@lapisui/core:src/host/") ? undefined : known(key);
  const project = { dir: "/virtual/app", dev: true, locales: ["en"], readText: p => files.get(p) };
  assert.deepEqual(f.run(finalize, T.NO_NODE, { collections: [], options: {}, project }).diagnostics, []);
  assert.equal(f.calls().length, 0);
});

function patch(fin) {
  const call = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/session.ts#registerStyleSession")];
  const block = fin.reader.readArrowFn(fin.arg(call, 1)).body;
  return JSON.parse(fin.reader.readStr(fin.reader.readReturn(fin.reader.readBlockStmts(block)[0])));
}

test("a literal class given to a component is known word by word: the component joins it to its own", () => {
  const { w, b, tt, jsx, run } = lapis();
  const text = "max-w-[560px] flex";
  const project = { dir: "", dev: false, locales: ["en"], readText: () => undefined };
  const { diagnostics } = run(macro, jsx("app:src/rows.ts#Row", { class: b.litStr(tt.internLitString(text), text) }), { project });
  assert.deepEqual(diagnostics, []);
  const fin = prelude(w.collections(), false, project);
  const call = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/session.ts#registerClasses")];
  const names = fin.reader.readStr(fin.arg(call, 0)).split(" ");
  assert.deepEqual(names.filter(n => text.split(" ").includes(n)).sort(), ["flex", "max-w-[560px]"]);
});

test("dev and release assign keyframe IDs in first-use order across classes and styles", () => {
  const dir = "/virtual/app";
  const theme = `export default {
    keyframes: {
      fadeUp: { from: { opacity: "0" }, to: { opacity: "1" } },
      wiggle: { from: { transform: "rotate(-3deg)" }, to: { transform: "rotate(3deg)" } },
    },
    animation: { wiggle: "wiggle 1s linear infinite" },
  };`;
  const files = new Map([[`${dir}/package.json`, '{"name":"app"}'], [`${dir}/lith.theme.ts`, theme]]);
  const collections = [
    { kind: "class", literal: "animate-wiggle" },
    { kind: "keyframes", name: "K_A", value: "fadeUp" },
    { kind: "keyframes", name: "K_B", value: "wiggle" },
  ].map(c => ({ namespace: "lapis", key: c.name ?? c.literal, payload: JSON.stringify(c) }));
  for (const dev of [false, true]) {
    const fin = prelude(collections, dev, { dir, dev, locales: ["en"], readText: p => files.get(p) });
    const call = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/adapter.ts#keyframeNames")];
    assert.equal(fin.reader.readStr(fin.arg(call, 0)), "K_A K_B");
    const ids = fin.reader.readArrayElems(fin.arg(call, 1)).map(e => fin.reader.readNum(e));
    assert.deepEqual(ids, [17, 16], `dev=${dev}`);
  }
});

test("the refresh registration changes with startup data only, not with classes or icons", () => {
  const dir = "/virtual/app";
  const digest = (spacing, literals) => {
    const files = new Map([[`${dir}/package.json`, '{"name":"app"}'],
      [`${dir}/lith.theme.ts`, `export default { spacing: { panel: ${spacing} }, colors: { focusRing: "#ff0000" } };`]]);
    const collections = literals.map(literal => ({ kind: "class", literal }))
      .map(c => ({ namespace: "lapis", key: c.literal, payload: JSON.stringify(c) }));
    const fin = prelude(collections, true, { dir, dev: true, locales: ["en"], readText: p => files.get(p) });
    return fin.reader.readStr(fin.arg(fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/adapter.ts#registerRefresh")], 0));
  };
  const first = digest(100, ["p-2 w-panel"]);
  assert.equal(digest(100, ["p-4", "animate-spin"]), first);
  assert.notEqual(digest(200, ["p-2 w-panel"]), first);
});

test("styleOf, iconOf, keyframes, derive and dev/release finalize", () => {
  const { w, b, tt, n, u, fn, input, imported, str, num, object, call, run, target, id } = lapis();
  const style = call("@lapisui/core:src/host/native/session.ts#styleOf", n, [str("p-4")]);
  assert.deepEqual(run(macro, style).diagnostics, []);
  assert.equal(target(style), "@lapisui/core:src/host/native/session.ts#classStyle");
  const icon = call("@lapisui/core:src/host/native/session.ts#iconOf", n, [str("check")]);
  assert.deepEqual(run(macro, icon).diagnostics, []);
  assert.equal(target(icon), "@lapisui/core:src/host/native/adapter.ts#iconIdOf");
  const frames = object({ from: object({ opacity: num(0) }), to: object({ opacity: num(1) }) });
  const keyframes = call("@lapisui/core:src/motion/keyframes.d.ts#keyframes", n, [frames]);
  assert.deepEqual(run(macro, keyframes).diagnostics, []);
  assert.equal(target(keyframes), "@lapisui/core:src/host/native/adapter.ts#keyframeIdOf");

  const y = w.addBind("y", n, T.BIND_PARAM);
  const mul = b.binary(n, T.BOP_MUL, id(y), num(2));
  const clamp = call("@lapisui/core:src/motion/values.ts#clamp", n, [mul, num(0), num(1)]);
  const arrow = b.arrowFn(fn(n, n), T.NO_DEF, clamp, [id(y)]);
  const values = b.arrayLit(tt.internArray(u), [input("scrollY", u)]);
  const derive = b.call(u, imported("@lapisui/core:src/motion/values.ts#derive", fn(u, w.typeOf(values), u)), [values, arrow]);
  const { reader, diagnostics } = run(macro, derive);
  assert.deepEqual(diagnostics, []);
  assert.ok(w.is(arrow, T.HK_OBJECT_LIT));
  const entries = reader.readObjectProps(arrow).map(p => reader.readObjProp(p));
  const ir = reader.readArrayElems(entries.find(p => p.key === "ir").value);
  assert.equal(reader.readNum(ir[0]), 0x4c560001);
  const value = entries.find(p => p.key === "fn").value;
  assert.ok(w.is(w.is(value, T.TK_TYPE_ASSERT) ? reader.readTypeAssert(value) : value, T.TK_ARROW_FN));

  const cached = decodeTreeSeg(encodeTreeSeg(compactWorkSeg(w, "tir")));
  const gathered = gatherCollections([w.moduleKey], new Map([[w.moduleKey, cached]]));
  assert.deepEqual(gathered, w.collections());
  const fin = prelude(gathered);
  const emittedCalls = fin.emitted;
  assert.equal(emittedCalls.filter(key => key === "@lapisui/core:src/host/native/adapter.ts#registerRefresh").length, 1);
  const session = emittedCalls.indexOf("@lapisui/core:src/host/native/session.ts#registerStyleSession");
  assert.ok(session >= 0);
  const registration = fin.calls()[session];
  assert.equal(fin.target(fin.arg(registration, 0)), "@lapisui/compiler:src/style.ts#createStyleSession");
  assert.ok(fin.w.is(fin.arg(registration, 1), T.TK_ARROW_FN));
  assert.ok(emittedCalls.includes("@lapisui/core:src/host/native/session.ts#registerClassMode"));
  const staticCalls = prelude(w.collections(), false).emitted;
  assert.ok(!staticCalls.includes("@lapisui/core:src/host/native/adapter.ts#registerRefresh"));
  assert.ok(!staticCalls.includes("@lapisui/core:src/host/native/session.ts#registerStyleSession"));
  for (const name of ["registerStyles", "registerClasses", "registerClassLiterals"]) {
    assert.ok(!emittedCalls.includes("@lapisui/core:src/host/native/session.ts#" + name));
    assert.ok(staticCalls.includes("@lapisui/core:src/host/native/session.ts#" + name));
  }
  assert.ok(patch(fin).icons.length > 0);
  assert.ok(patch(fin).names.length > 0);
  for (const key of ["@lapisui/core:src/host/native/session.ts#registerIcons", "@lapisui/core:src/host/native/adapter.ts#iconNames"]) {
    assert.ok(!emittedCalls.includes(key));
    assert.ok(staticCalls.includes(key));
  }
  assert.ok(emittedCalls.includes("@lapisui/core:src/host/native/adapter.ts#keyframeNames"));
});

// The R1-R11 rules of the derive / compositorFn lowering (cfn/tir-lower.ts) on TIR. These replace the source-text cases of the
// retired v1 cfn.test.mjs (it expanded through the deleted v1 transform); one case per rule family, the diagnostic message
// is the contract.
function derived(build, withParam = true) {
  const { w, b, tt, n, u, fn, input, imported, str, num, run, id } = lapis();
  const y = w.addBind("y", n, T.BIND_PARAM);
  const arrow = b.arrowFn(fn(u, n), T.NO_DEF, build({ w, b, n, str, num, id, y }), withParam ? [id(y)] : []);
  const values = b.arrayLit(tt.internArray(u), [input("scrollY", u)]);
  const site = b.call(u, imported("@lapisui/core:src/motion/values.ts#derive", fn(u, w.typeOf(values), u)), [values, arrow]);
  return run(macro, site).diagnostics.map(d => d.message);
}

test("cfn rules on TIR: a valid body lowers; strings, a missing input and operators outside the subset are errors", () => {
  assert.deepEqual(derived(({ b, n, num, id, y }) => b.binary(n, T.BOP_MUL, id(y), num(2))), []);
  assert.match(derived(({ str }) => str("x")).join("\n"), /compositor function: strings are not allowed/);
  assert.match(derived(({ b, n, num, id, y }) => b.binary(n, T.BOP_IN, num(1), id(y))).join("\n"), /'in' is not allowed/);
  const none = derived(({ num }) => num(1), false);
  assert.match(none.join("\n"), /derive: 1 input but the function takes 0 parameters/);
});

test("lapis-compiler package.json macro config (NO storage field) and zero node:* deps in lith-macro.ts", () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8"));
  assert.equal(pkg.lith.macro.entry, "./src/lith-macro.ts");
  assert.equal(pkg.lith.macro.finalize, true);
  assert.ok(pkg.lith.macro.triggers.includes("@lapisui/core:src/signals/core.ts#signal"));
  assert.ok(Array.isArray(pkg.lith.macro.decorators));
  assert.ok(pkg.lith.macro.decorators.includes("@lapisui/core:src/signals/tracked.ts#tracked"));
  assert.equal("storage" in pkg.lith.macro, false);

  for (const rel of ["src/lith-macro.ts", "src/cfn/tir-lower.ts"]) {
    const src = readFileSync(join(PKG_DIR, rel), "utf8");
    assert.doesNotMatch(src, /from\s+["']node:/, `${rel} must not import node:*`);
    assert.doesNotMatch(src, /from\s+["'][^"']*(?:compiler-frontend)/, `${rel} must not import compiler-frontend`);
  }
});

test("follow-up: the theme lookup reads every file through the project (recorded as build inputs), never the host fs", () => {
  const dir = "/virtual/app";
  const files = new Map([
    [`${dir}/package.json`, '{"name":"app"}'],
    [`${dir}/lith.theme.ts`, 'export default { colors: { brandx: "#4f46e5" } };'],
  ]);
  const read = [];
  const project = { dir, dev: true, locales: ["en"], readText: (p) => { read.push(p); return files.get(p); } };
  const styleOfCall = (cls) => {
    const { run, call, n, str } = lapis();
    return run(macro, call("@lapisui/core:src/host/native/session.ts#styleOf", n, [str(cls)]), { project }).diagnostics;
  };
  // `bg-brandx` exists only in the theme the project reader returned (the host fs has no /virtual/app)
  assert.deepEqual(styleOfCall("bg-brandx"), []);
  assert.ok(read.includes(`${dir}/lith.theme.ts`), `the theme file is read through the project: ${read.join(", ")}`);
  assert.ok(read.includes(`${dir}/package.json`), "the package.json probe is read through the project");
  // the file the lookup probed and found absent is an input too: creating it later must invalidate the build
  files.delete(`${dir}/lith.theme.ts`);
  read.length = 0;
  assert.notDeepEqual(styleOfCall("bg-brandx"), []);
  assert.ok(read.includes(`${dir}/lith.theme.ts`), "an absent theme file is still probed through the project");
});

test("the native style session receives only the selected build target's scale and color", () => {
  const files = new Map([
    ["/@app/package.json", '{"name":"app"}'],
    ["/@app/lith.theme.ts", `export default {
      spacing: { row: { macos:28, windows:32, linux:34, ios:44, android:48, web:36 } },
      colors: { success: { ios:"#123", default:"#abc" } }, fontSize: { body:"1rem" }
    }`],
  ]);
  for (const [targetOs, height] of Object.entries({macos:28, windows:32, linux:34, ios:44, android:48})) {
    const fin = prelude([], true, { dir:"/@app", dev:true, locales:["en"], targetOs, readText:p => files.get(p) });
    const call = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/session.ts#registerStyleSession")];
    const config = JSON.parse(T.readLitStr(fin.w, fin.arg(fin.arg(call, 0), 0)));
    assert.deepEqual(config.spacing, [["row", height]]);
    assert.deepEqual(config.colors, [["success", {light:targetOs === "ios" ? 0x112233ff : 0xaabbccff}]]);
    assert.deepEqual(config.fontSize, [["body", [{px:16, unit:"rem"}, 16]]]);
  }
});

test("fix: native theme fonts resolve through the project's asset model (asset:// URIs), never the host fs or a VFS path", () => {
  const dir = "/@app";
  const fonts = new Map([
    [`${dir}/fonts/AppSans-Regular.ttf`, buildFont(APP_SANS.regular)],
    [`${dir}/fonts/AppSans-Bold.woff2`, woff2Of(buildFont(APP_SANS.bold))],
  ]);
  const files = new Map([
    [`${dir}/package.json`, '{"name":"app"}'],
    [`${dir}/lith.theme.ts`, [
      'import regular from "./fonts/AppSans-Regular.ttf";',
      'import bold from "./fonts/AppSans-Bold.woff2";',
      'export default { fonts: { sans: [regular, bold] } };'].join("\n")],
  ]);
  const uriOf = p => "asset://" + p.slice(dir.length + 1).replace(/[^a-z]/gi, "");
  const registered = [];
  const project = {
    dir, dev: true, locales: ["en"], readText: p => files.get(p),
    readAsset: p => { const bytes = fonts.get(p); if (bytes === undefined) return undefined; registered.push(p); return { uri: uriOf(p), bytes }; },
  };
  const fin = prelude([], true, project);
  const call = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/session.ts#registerFontFamilies")];
  const families = JSON.parse(T.readLitStr(fin.w, fin.arg(call, 0)));
  assert.deepEqual(families.map(f => f.faces.map(x => [x.path, x.weight[0]])), [[[uriOf(`${dir}/fonts/AppSans-Regular.ttf`), 400], [uriOf(`${dir}/fonts/AppSans-Bold.woff2`), 700]]]);
  assert.ok(registered.includes(`${dir}/fonts/AppSans-Bold.woff2`), "every font is registered as an asset through the project");
});

// ---- UI gaps ----

function element(tag, name, value) {
  const { w, run, jsx, str } = lapis();
  const ctx = run(macro, jsx("@lapisui/core:src/dom/elements.ts#" + tag, { [name]: str(value) }));
  return { errors: ctx.diagnostics.map(d => d.message), keys: w.collections().map(c => c.key) };
}

test("LAPIS-V2-1: dynamic <Icon name> registers literal types, rejects strings and unknown names", () => {
  function icon(words) {
    const { w, tt, jsx, run, input, s, fn, b } = lapis();
    const type = words ? tt.internUnion(words.map(word => tt.internLitString(word))) : s;
    const name = b.call(type, input("filterIcon", fn(type)), []);
    const ctx = run(macro, jsx("@lapisui/core:src/dom/elements.ts#Icon", { name }));
    const entries = w.collections();
    const names = entries.filter(c => c.key.startsWith("icons:")).flatMap(c => JSON.parse(c.payload).words);
    return { entries, names, errors: ctx.diagnostics };
  }
  const good = icon(["star", "text"]);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.names.sort(), ["star", "text"]);
  assert.ok(good.entries.some(c => c.key === "use:dynIcons"));
  assert.deepEqual(patch(prelude(good.entries)).names.sort(), ["star", "text"]);
  const fin = prelude(good.entries, false);
  const names = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/adapter.ts#iconNames")];
  assert.deepEqual(T.readLitStr(fin.w, fin.arg(names, 0)).split(" ").sort(), ["star", "text"]);
  const bad = icon();
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0].message, /dynamic <Icon name> must have a literal type/);
  assert.equal(bad.entries.filter(c => c.key.startsWith("icons:")).length, 0);
  assert.match(icon(["star", "no-such-icon-xyz"]).errors[0].message, /unknown icon 'no-such-icon-xyz'/);
});

test("a literal transform is refused where a variable is (lapis/test/host/lazy-native.test.mjs runs the same list)", () => {
  for (const [value, same] of TRANSFORMS) {
    const { w, run, jsx, object, str } = lapis();
    const { diagnostics } = run(macro, jsx("@lapisui/core:src/dom/elements.ts#View", { style: object({ transform: str(value) }) }));
    assert.equal(diagnostics.length, same === null ? 1 : 0, value + ": " + diagnostics.map(d => d.message));
  }
});

test("a spread registers the icons and the classes it can bring, as the written attribute does", () => {
  const icon = (types, later) => {
    const { w, tt, u, fn, input, imported, run, str } = lapis();
    const member = type => tt.internObject({ members: [{ name: "name", type, flags: T.MEM_NONE }] });
    const lit = word => tt.internLitString(word);
    const items = types.map((words, i) => T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE,
      input("p" + i, words === undefined ? member(tt.internPrimitive(T.TY_STRING)) : tt.internUnion(words.map(word => member(lit(word)))))));
    if (later !== undefined) items.push(T.emitUnary(w, T.TK_JSX_ATTR, T.NO_TYPE, str(later), w.internStr("name")));
    const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
    const site = T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported("@lapisui/core:src/dom/elements.ts#Icon", fn(u, u)), factory, items);
    const { diagnostics } = run(macro, site), entries = w.collections();
    return { errors: diagnostics.map(d => d.message), entries, names: diagnostics.length ? [] : patch(prelude(entries)).names.sort() };
  };
  const one = icon([["star"]]);
  assert.deepEqual([one.errors, one.names], [[], ["star"]]);
  assert.deepEqual(icon([["star", "text"], ["check"]]).names, ["check", "star", "text"]);
  assert.deepEqual(icon([["star"]], "check").names, ["check"]);
  assert.deepEqual(icon([undefined], "check").names, ["check"]);
  assert.match(icon([undefined]).errors[0], /dynamic <Icon name> must have a literal type/);
  assert.match(icon([["no-such-icon-xyz"]]).errors[0], /unknown icon/);

  const { w, tt, u, s, fn, input, imported, run, str } = lapis();
  const words = str("w-[137px]");
  w.addRoot(T.emitUnary(w, T.HK_EXPR_STMT, T.NO_TYPE, words));
  const spread = T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE, input("p", tt.internObject({ members: [{ name: "class", type: s, flags: T.MEM_NONE }] })));
  const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
  const site = T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported("@lapisui/core:src/dom/elements.ts#View", fn(u, u)), factory, [spread]);
  assert.deepEqual(run(macro, site, { project: { dev: false, dir: "", locales: ["en"], readText: () => undefined } }).diagnostics, []);
  const fin = prelude(w.collections(), false);
  const table = fin.calls()[fin.emitted.indexOf("@lapisui/core:src/host/native/session.ts#registerClasses")];
  assert.deepEqual(T.readLitStr(fin.w, fin.arg(table, 0)).split(/\s+/), ["w-[137px]"]);
});

test("flex-only utilities without flex on the same element are a compile-time error; with flex, on a <Scroll>, or as plain utilities they are fine", () => {
  const run = (tag, cls) => element(tag, "class", cls).errors;
  assert.match(run("View", "flex-row gap-2")[0], /class 'flex-row' only applies to a flex container/);
  assert.match(run("View", "md:flex-col p-2")[0], /class 'md:flex-col' only applies/);
  assert.match(run("View", "items-center")[0], /class 'items-center' only applies/);
  assert.deepEqual(run("View", "flex flex-row items-center justify-between"), []);
  assert.deepEqual(run("View", "md:flex flex-col"), []);
  assert.deepEqual(run("Scroll", "flex-col"), []);
  assert.deepEqual(run("View", "flex-1 gap-2 p-4"), []);
});

test("placeholder:<utility> is accepted on <Input> / <TextArea> only, and registers the utilities as run-time classes", () => {
  const { errors, keys } = element("Input", "class", "h-10 border placeholder:text-gray-400");
  assert.deepEqual(errors, []);
  assert.ok(keys.includes("class:h-10 border"));
  assert.ok(keys.includes("class:text-gray-400"));
  assert.match(element("View", "class", "placeholder:text-gray-400").errors[0], /placeholder: styles an <Input> or <TextArea> placeholder, not a <view>/);
  assert.match(element("Input", "class", "dark:placeholder:text-gray-400").errors[0], /cannot be combined with other variants/);
});

test("G-RENDER-007: a literal <Image src='https://…'> is a compile-time error; a VFS path and a data: URL are fine", () => {
  const run = src => element("Image", "src", src).errors;
  assert.match(run("https://example.com/a.png")[0], /network URL.*does not load network URLs/);
  assert.match(run("http://example.com/a.png")[0], /network URL/);
  assert.deepEqual(run("/assets/a.png"), []);
  assert.deepEqual(run("data:image/png;base64,AAAA"), []);
});

test("inspect anchors a dynamic class at the attribute and a literal at its quote", () => {
  for (const dynamic of [true, false]) {
    const { w, s, input, jsx, str, run, target, arg } = lapis();
    const value = w.withPosOrigin(21, T.NO_NODE, () => dynamic ? input("theme", s) : str("w-12"));
    const site = w.withPosOrigin(15, T.NO_NODE, () => jsx("@lapisui/core:src/dom/elements.ts#View", { class: value }));
    const project = { dir: "", dev: true, inspect: true, locales: ["en"], readText: () => undefined };
    assert.deepEqual(run(macro, site, { project }).diagnostics, []);
    assert.equal(target(site), "@lapisui/core:src/dom/commands.ts#hostElementAt");
    assert.equal(w.posOf(arg(site, 3)), dynamic ? 15 : 21);
  }
});

test("a dev component site's identity uses local ordinals only without key; a key joins it at run time", () => {
  function anchor(ordinal, keyed) {
    const { w, jsx, str, run, target, arg } = lapis();
    const def = "app:src/rows.ts#Row";
    const site = jsx(def, keyed ? { key: str("stable") } : {});
    const declaration = { moduleKey: w.moduleKey, parent: "parent", name: "Row", target: def,
      inFunction: true, ordinal, jsxKeyed: keyed, ambiguous: false, typeKey: "row" };
    const { reader, diagnostics } = run(macro, site, { declaration });
    assert.deepEqual(diagnostics, []);
    assert.equal(target(site), keyed ? "@lapisui/core:src/dom/commands.ts#componentKeyed" : "@lapisui/core:src/dom/commands.ts#component");
    if (keyed) {
      // the key is evaluated once, passed to the build closure, which passes it on as a prop
      assert.equal(reader.readStr(arg(site, 1)), "stable");
      const build = reader.readArrowFn(arg(site, 2));
      assert.equal(build.params.length, 1);
    }
    return reader.readStr(arg(site, 0));
  }
  assert.notEqual(anchor(0, false), anchor(1, false));
  assert.equal(anchor(0, true), anchor(1, true));
  assert.notEqual(anchor(0, true), anchor(0, false));
});

test("a dev literal-class props object is named by its site identity, not by the positional expansion ordinal", () => {
  // A hot edit that adds a reactive child earlier in the module renumbered the expansions, so another element's
  // props literal took over the class name `$obj$macro<n>` and hot reload saw changed accessors (restart, code "methods").
  // Built-in elements lower to host commands (no props object), so the props literal here is a component's.
  function literal(before, ordinal, options = {}) {
    const { w, b, n, tt, input, jsx, run, arg } = lapis();
    const counter = tt.internObject({ members: [{ name: "value", type: n }] });
    const count = name => b.prop(n, input(name, counter), w.internStr("value"));
    for (let i = 0; i < before; i++) run(macro, jsx("@lapisui/core:src/dom/elements.ts#View", {}, [count("before" + i)]));
    const site = jsx("app:src/rows.ts#Row", { class: b.litStr(tt.internLitString("p-4"), "p-4") }, [count("count")]);
    const declaration = { moduleKey: w.moduleKey, parent: "App", name: "", target: "app:src/rows.ts#Row",
      inFunction: true, ordinal, jsxKeyed: false, ambiguous: false, typeKey: "row" };
    const { reader, diagnostics } = run(macro, site, { declaration, ...options });
    assert.deepEqual(diagnostics, []);
    // The site is `component(declaration, () => Row(props))`; the props literal is the call's argument
    const build = reader.readArrowFn(arg(site, 1)), stmts = reader.readBlockStmts(build.body);
    const call = w.is(stmts[0], T.HK_RETURN) ? reader.readReturn(stmts[0]) : w.slotA(stmts[0]);
    const props = reader.readCallArgs(call)[0];
    assert.ok(w.is(props, T.TK_NEW));
    return w.getDecl(T.defRefIndex(w.getBind(reader.readIdent(reader.readCallee(props)).binding).ownerOrDef)).declPath;
  }
  // The member shape is part of the name: the literals a site makes before its props object never shift it to `_<n>`.
  assert.match(literal(0, 0), /^\$obj\$site[0-9a-f]{16}$/);
  assert.equal(literal(0, 0), literal(2, 0));
  assert.notEqual(literal(0, 0), literal(0, 1));
  const release = { dir: "", dev: false, locales: ["en"], readText: () => undefined };
  assert.match(literal(2, 0, { project: release }), /^\$obj\$macro3(_\d+)?$/);
});

// ---- derive / compositorFn rules R1-R11, ported from the old cfn.test.mjs ----
// The old cases ran on source text through the AST path and checked `line:column`; this macro runs on TIR, so a rejection is checked
// as (message, anchor node id) and a program is checked by running its `ir` on the expression-engine reference interpreter.

const VALUES = "@lapisui/core:src/motion/values.ts#";
const CF = "compositor function: ";
const same = (x, y) => x === y || (x !== x && y !== y);

function cfnKit() {
  const f = lapis();
  const { w, tt, b, n, u, fn, id, input, imported, num, call, run } = f;
  const bool = tt.internPrimitive(T.TY_BOOLEAN);
  const nm = text => w.internStr(text);
  // a global is an import from the module of the standard library that declares it (the checker writes it so)
  const global = (name, type = u) => imported("std:lib/lib.es5.d.ts#" + name, type);
  const param = (name, type = n) => {
    const bind = w.addBind(name, type, T.BIND_PARAM);
    let node;
    return { type, bind, use: () => id(bind), decl: () => (node ??= id(bind)) };
  };
  const arrow = (params, body, flags = 0, ret = u) =>
    b.arrowFn(fn(ret, ...params.map(p => p.type)), T.NO_DEF, body, params.map(p => p.decl()), flags);
  const bin = (op, l, r, type = n) => b.binary(type, op, l, r);
  const cmp = (op, l, r) => b.binary(bool, op, l, r);
  const ret = e => b.returnStmt(e);
  const block = (...stmts) => b.block(stmts);
  const local = (name, init, kind = T.VAR_CONST) => {
    const bind = w.addBind(name, n, kind === T.VAR_CONST ? T.BIND_CONST : T.BIND_LET);
    return { stmt: b.varStmt(kind, id(bind), init), use: () => id(bind) };
  };
  const declare = (name, type = n, kind = T.BIND_CONST) => {
    const bind = w.addBind(name, type, kind);
    return { bind, use: () => id(bind) };
  };
  const define = (d, init, kind = T.VAR_CONST) => w.addRoot(b.varStmt(kind, id(d.bind), init));
  const top = (name, init, kind = T.VAR_CONST) => {
    const d = declare(name, w.typeOf(init), kind === T.VAR_CONST ? T.BIND_CONST : T.BIND_LET);
    define(d, init, kind);
    return d;
  };
  const array = (...elems) => b.arrayLit(tt.internArray(n), elems);
  const nums = values => array(...values.map(num));
  const math = (name, ...args) => b.call(n, b.prop(fn(n, ...args.map(() => n)), global("Math"), nm(name)), args);
  const helper = (name, ...args) => call(VALUES + name, n, args);
  // the declared parameter type of derive / compositorFn is unknown: the expansion replaces the arrow by an { ir, fn, src } object
  const cfnOf = arrowNode => {
    const type = w.typeOf(arrowNode);
    return b.call(type, imported(VALUES + "compositorFn", fn(type, u)), [arrowNode]);
  };
  const inputs = count => b.arrayLit(tt.internArray(u), Array.from({ length: count }, (_, i) => input("in" + i, u)));
  const deriveOf = (list, fnNode) => b.call(u, imported(VALUES + "derive", fn(u, w.typeOf(list), u)), [list, fnNode]);
  const derive = (count, fnNode) => deriveOf(inputs(count), fnNode);
  /** the macro rejects `site` with exactly one diagnostic, anchored at `at` */
  const bad = (site, message, at, root = site) => {
    const { diagnostics } = run(macro, site, { root });
    assert.deepEqual(diagnostics.map(d => [d.message, d.nodeId]), [[message, at]]);
  };
  /** the macro accepts `site`; the expanded `{ ir, fn, src }` object is at `node` (the arrow it replaced) */
  let lastReader;
  const ok = (site, node) => {
    const { diagnostics, reader } = run(macro, site);
    lastReader = reader;
    assert.deepEqual(diagnostics, []);
    assert.ok(w.is(node, T.HK_OBJECT_LIT));
    const entries = reader.readObjectProps(node).map(p => reader.readObjProp(p));
    assert.deepEqual(entries.map(e => e.key), ["ir", "fn", "src"]);
    const ir = reader.readArrayElems(entries[0].value).map(e => reader.readNum(e));
    assert.equal(loadIr(ir).error, "");
    return ir;
  };
  return { ...f, bool, nm, global, param, arrow, bin, cmp, ret, block, local, declare, define, top, array, nums, math, helper, cfnOf,
    inputs, derive, deriveOf, bad, ok, reader: () => lastReader };
}

test("R1: an arrow function written at the call, or a top-level compositorFn const", () => {
  {
    const k = cfnKit();
    const f = k.top("scaleOf", k.arrow([k.param("v")], k.num(1)));
    const at = f.use();
    k.bad(k.derive(1, at), "derive: the function must be an arrow function written at the call, or a top-level const defined with compositorFn(...)", at);
  }
  {
    const k = cfnKit();
    const p = k.param("v");
    const at = k.b.fnExpr(k.fn(k.n, k.n), T.NO_DEF, k.block(k.ret(p.use())), [p.decl()]);
    k.bad(k.derive(1, at), "derive: the function must be an arrow function written at the call, or a top-level const defined with compositorFn(...)", at);
  }
  {
    const k = cfnKit();
    const at = k.b.prop(k.fn(k.n, k.n), k.global("Math"), k.nm("abs"));
    k.bad(k.cfnOf(at), "compositorFn: the function must be an arrow function written at the call", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.bin(T.BOP_MUL, v.use(), k.num(2)));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [3]), [6]);
  }
  {
    // a type assertion around the arrow is looked through
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.bin(T.BOP_ADD, v.use(), k.num(1)));
    const site = k.derive(1, k.b.typeAssert(k.w.typeOf(at), T.ASSERT_AS, at));
    assert.deepEqual(evalIr(k.ok(site, at), [1]), [2]);
  }
  {
    // a top-level compositorFn const is passed as the function itself: nothing is rewritten at the derive call
    const k = cfnKit();
    const v = k.param("v");
    const double = k.top("double", k.cfnOf(k.arrow([v], k.bin(T.BOP_MUL, v.use(), k.num(2)), 0, k.n)));
    const at = double.use();
    const { diagnostics } = k.run(macro, k.derive(1, at));
    assert.deepEqual(diagnostics, []);
    assert.ok(k.w.is(at, T.TK_IDENT));
  }
  {
    // a call whose callee is a local `derive` (not the lapis definition) is not a trigger
    const k = cfnKit();
    const local = k.top("derive", k.arrow([k.param("f", k.u)], k.num(1), 0, k.n));
    const p = k.param("v");
    const at = k.arrow([p], p.use());
    const site = k.b.call(k.n, local.use(), [at]);
    assert.deepEqual(k.run(macro, site).diagnostics, []);
    assert.ok(k.w.is(at, T.TK_ARROW_FN));
  }
});

test("R2: plain parameters, number / boolean annotations, one parameter per input", () => {
  {
    const k = cfnKit();
    const a = k.param("a");
    const at = k.arrow([a], a.use());
    k.bad(k.derive(2, at), "derive: 2 inputs but the function takes 1 parameter", at);
  }
  {
    const k = cfnKit();
    const [a, c] = [k.param("a"), k.param("b")];
    const at = k.arrow([a, c], k.bin(T.BOP_ADD, a.use(), c.use()));
    k.bad(k.derive(1, at), "derive: 1 input but the function takes 2 parameters", at);
  }
  {
    const k = cfnKit();
    const pattern = k.b.patObject([]);
    const at = k.arrow([{ type: k.u, decl: () => pattern }], k.num(1));
    k.bad(k.derive(1, at), "derive: parameters must be plain names (no destructuring, defaults, optional or rest parameters)", pattern);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const withDefault = k.b.patAssign(v.decl(), k.num(1));
    const at = k.arrow([{ type: k.n, decl: () => withDefault }], k.num(1));
    k.bad(k.derive(1, at), "derive: parameters must be plain names (no destructuring, defaults, optional or rest parameters)", withDefault);
  }
  {
    const k = cfnKit();
    const v = k.param("v", k.s);
    const at = k.arrow([v], k.num(1));
    k.bad(k.derive(1, at), "derive: parameter 'v' must be number or boolean (inputs are MotionValues)", v.decl());
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], v.use(), T.FLAG_FN_ASYNC);
    k.bad(k.derive(1, at), "derive: async functions are not allowed", at);
  }
  {
    const k = cfnKit();
    const at = k.inputs(0);
    k.bad(k.deriveOf(at, k.arrow([k.param("v")], k.num(1))), "derive: needs at least one input", at);
  }
  {
    const k = cfnKit();
    const at = k.arrow([], k.num(1));
    k.bad(k.cfnOf(at), "compositorFn: the function needs at least one parameter (an input)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v", k.n);
    const at = k.arrow([v], k.bin(T.BOP_ADD, v.use(), k.num(1)));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [1]), [2]);
  }
  {
    const k = cfnKit();
    const [on, v] = [k.param("on", k.bool), k.param("v")];
    const at = k.arrow([on, v], k.b.cond(k.n, on.use(), v.use(), k.num(0)));
    const ir = k.ok(k.derive(2, at), at);
    assert.deepEqual([evalIr(ir, [1, 5]), evalIr(ir, [0, 5])], [[5], [0]]);
  }
});

test("R3: expression bodies, or blocks of const / if / return where every path returns", () => {
  /** a one-parameter derive whose body is the block of `build(k, v)`; returns what the case needs to anchor on */
  const withBody = build => {
    const k = cfnKit();
    const v = k.param("v");
    const made = build(k, v);
    const stmts = Array.isArray(made) ? made : made.stmts;
    const body = k.block(...stmts);
    const at = k.arrow([v], body);
    return { k, at, body, made, site: k.derive(1, at) };
  };
  {
    const { k, made, site } = withBody(k => {
      const s = k.local("s", k.num(1), T.VAR_LET);
      return { stmts: [s.stmt, k.ret(s.use())], s };
    });
    k.bad(site, CF + "only 'const' declarations are allowed", made.s.stmt);
  }
  {
    const { k, body, site } = withBody((k, v) => [k.b.ifStmt(k.cmp(T.BOP_GT, v.use(), k.num(0)), k.ret(k.num(1)))]);
    k.bad(site, CF + "not every path returns a value", body);
  }
  {
    const { k, made, site } = withBody((k, v) => {
      const stmt = k.b.exprStmt(v.use());
      return { stmts: [stmt, k.ret(k.num(1))], stmt };
    });
    k.bad(site, CF + "expression statements are not allowed (compositor functions are pure); use const or return", made.stmt);
  }
  {
    const { k, made, site } = withBody(k => {
      const second = k.ret(k.num(2));
      return { stmts: [k.ret(k.num(1)), second], second };
    });
    k.bad(site, CF + "unreachable statement after return", made.second);
  }
  {
    const { k, made, site } = withBody((k, v) => {
      const sw = k.b.switchStmt(v.use(), [k.b.caseClause(T.NO_NODE, [k.ret(k.num(1))])]);
      return { stmts: [sw], sw };
    });
    k.bad(site, CF + "'switch' is not allowed; use if or a conditional expression", made.sw);
  }
  {
    const { k, made, site } = withBody((k, v) => {
      const bind = k.w.addBind("a", k.n, T.BIND_CONST);
      const stmt = k.b.varStmt(T.VAR_CONST, k.b.patArray([k.b.patElem(k.id(bind))]), k.array(v.use()));
      return { stmts: [stmt, k.ret(k.id(bind))], stmt };
    });
    k.bad(site, CF + "destructuring is not allowed; declare one const per value", made.stmt);
  }
  {
    const { k, made, site } = withBody((k, v) => {
      const stmt = k.b.throwStmt(v.use());
      return { stmts: [stmt], stmt };
    });
    k.bad(site, CF + "'throw' / 'try' are not allowed (compositor functions cannot fail)", made.stmt);
  }
  {
    // consts, nested ifs, else-if chains and bare blocks: every path returns; only if-conversion, so the program has SELECT and no jumps
    const { k, at, site } = withBody((k, v) => {
      const a = k.local("a", k.bin(T.BOP_MUL, v.use(), k.num(2)));
      const bConst = k.local("b", k.bin(T.BOP_SUB, a.use(), k.num(10)));
      const c = k.local("c", k.bin(T.BOP_ADD, a.use(), k.num(1)));
      const inner = k.block(bConst.stmt,
        k.b.ifStmt(k.cmp(T.BOP_GT, bConst.use(), k.num(5)), k.ret(k.num(3))), k.ret(bConst.use()));
      const elseIf = k.b.ifStmt(k.cmp(T.BOP_LT, a.use(), k.num(0)), k.ret(k.num(-1)));
      const bare = k.block(c.stmt, k.b.ifStmt(k.cmp(T.BOP_EQ, c.use(), k.num(2)), k.block(k.ret(k.num(100)))));
      return [a.stmt, k.b.ifStmt(k.cmp(T.BOP_GT, a.use(), k.num(10)), inner, elseIf), bare, k.ret(a.use())];
    });
    const ir = k.ok(site, at);
    assert.deepEqual([12, 7, 6, -3, 0.5, 1, NaN].map(v => evalIr(ir, [v])[0]), [3, 4, 2, -1, 100, 2, NaN]);
    const code = ir.slice(6 + ir[4]).filter((_, i) => i % 2 === 0).map(word => word % 256);
    assert.ok(code.includes(OP.Select));
  }
});

test("R4: numbers, booleans, arithmetic, comparisons, logic, conditionals, unary, bitwise, ** and parentheses only", () => {
  /** a one-parameter derive whose expression body is `build(k, v)`; rejected at the node `build` returns as `at` */
  const rejected = (message, build) => {
    const k = cfnKit();
    const v = k.param("v");
    const { body, at } = build(k, v);
    k.bad(k.derive(1, k.arrow([v], body)), CF + message, at);
  };
  const itself = node => ({ body: node, at: node });
  rejected("strings are not allowed (values are numbers or booleans)", (k, v) => {
    const at = k.str("");
    return { body: k.bin(T.BOP_ADD, at, v.use()), at };
  });
  rejected("strings are not allowed (values are numbers or booleans)", k => itself(k.b.noSubTemplate(k.s, k.nm("x"))));
  rejected("objects are not allowed (values are numbers or booleans)", (k, v) => itself(k.object({ a: v.use() })));
  rejected("'typeof' is not allowed", (k, v) => itself(k.b.unary(k.s, T.UOP_TYPEOF, v.use())));
  rejected("'??' is not allowed (values are never null)", (k, v) => itself(k.b.logical(k.n, T.LOP_NULLISH, v.use(), k.num(0))));
  rejected("the comma operator is not allowed", (k, v) => itself(k.b.seq(k.n, v.use(), k.num(1))));
  rejected("'new' is not allowed", (k, v) => itself(k.b.newExpr(k.n, k.global("Number", k.fn(k.n, k.n)), [v.use()])));
  rejected("assignment is not allowed (compositor functions are pure)", (k, v) => itself(k.b.assign(k.n, T.AOP_ASSIGN, v.use(), k.num(2))));
  rejected("assignment is not allowed (compositor functions are pure)", (k, v) => itself(k.b.update(k.n, T.UPD_INC, v.use(), false)));
  rejected("'this' is not allowed", k => itself(k.b.thisExpr(k.u)));
  rejected("method call '.map()' is not on the allowed list", (k, v) =>
    itself(k.b.call(k.u, k.b.prop(k.fn(k.u, k.n), k.array(v.use(), k.num(1)), k.nm("map")), [k.num(0)])));
  rejected("'null' is not allowed (values are numbers or booleans)", k => itself(k.b.litNull(k.tt.internNull())));
  rejected("'undefined' is not allowed (values are numbers or booleans)", k => itself(k.b.litUndef(k.tt.internUndefined())));
  rejected("bigint is not allowed (values are numbers or booleans)", k => itself(k.b.litBigInt(k.tt.internBigInt(), 1n)));
  // equality between a boolean and a number is false in JS but 1 === 1 in the expression engine: rejected
  rejected("equality compares mismatched types; compare numbers with numbers and booleans with booleans", (k, v) =>
    itself(k.cmp(T.BOP_EQ, k.cmp(T.BOP_GT, v.use(), k.num(0)), k.num(1))));

  // every binary operator, against JS
  const binary = [
    [T.BOP_ADD, (a, b) => a + b], [T.BOP_SUB, (a, b) => a - b], [T.BOP_MUL, (a, b) => a * b], [T.BOP_DIV, (a, b) => a / b],
    [T.BOP_MOD, (a, b) => a % b], [T.BOP_EXP, (a, b) => a ** b], [T.BOP_BIT_AND, (a, b) => a & b], [T.BOP_BIT_OR, (a, b) => a | b],
    [T.BOP_BIT_XOR, (a, b) => a ^ b], [T.BOP_SHL, (a, b) => a << b], [T.BOP_SHR, (a, b) => a >> b], [T.BOP_USHR, (a, b) => a >>> b],
    [T.BOP_LT, (a, b) => +(a < b)], [T.BOP_LE, (a, b) => +(a <= b)], [T.BOP_GT, (a, b) => +(a > b)], [T.BOP_GE, (a, b) => +(a >= b)],
    [T.BOP_EQ, (a, b) => +(a === b)], [T.BOP_NE, (a, b) => +(a !== b)],
  ];
  const pairs = [[3, 5], [-2.5, 7], [0, -0], [1e10, 3], [7, 2]];
  for (const [op, js] of binary) {
    const k = cfnKit();
    const [a, c] = [k.param("a"), k.param("b")];
    const at = k.arrow([a, c], k.bin(op, a.use(), c.use()));
    const ir = k.ok(k.derive(2, at), at);
    for (const [x, y] of pairs) assert.ok(same(evalIr(ir, [x, y])[0], js(x, y)), `op ${op}: ${x}, ${y}`);
  }
  // unary, logic, conditional, constants
  const other = [
    [(k, a, c) => k.b.unary(k.n, T.UOP_POS, a.use()), (a) => +a],
    [(k, a) => k.b.unary(k.n, T.UOP_NEG, a.use()), (a) => -a],
    [(k, a) => k.b.unary(k.n, T.UOP_BIT_NOT, a.use()), (a) => ~a],
    [(k, a) => k.b.cond(k.n, k.b.unary(k.bool, T.UOP_NOT, a.use()), k.num(1), k.num(0)), (a) => (!a ? 1 : 0)],
    [(k, a, c) => k.b.logical(k.n, T.LOP_AND, a.use(), c.use()), (a, b) => a && b],
    [(k, a, c) => k.b.logical(k.n, T.LOP_OR, a.use(), c.use()), (a, b) => a || b],
    [(k, a, c) => k.b.cond(k.n, k.cmp(T.BOP_EQ, a.use(), c.use()), k.num(1), k.num(2)), (a, b) => (a === b ? 1 : 2)],
    [(k, a) => k.b.cond(k.n, k.cmp(T.BOP_GT, k.global("Infinity", k.n), a.use()), k.num(1), k.num(0)), (a) => (Infinity > a ? 1 : 0)],
    [(k) => k.b.cond(k.n, k.b.litBool(k.bool, true), k.num(1), k.num(0)), () => 1],
  ];
  for (const [build, js] of other) {
    const k = cfnKit();
    const [a, c] = [k.param("a"), k.param("b")];
    const at = k.arrow([a, c], build(k, a, c));
    const ir = k.ok(k.derive(2, at), at);
    for (const [x, y] of pairs) assert.ok(same(evalIr(ir, [x, y])[0], js(x, y)), `${build}: ${x}, ${y}`);
  }
  {
    // a boolean result is 0 / 1
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.cmp(T.BOP_GT, v.use(), k.num(120)), 0, k.bool);
    const ir = k.ok(k.derive(1, at), at);
    assert.deepEqual([evalIr(ir, [100]), evalIr(ir, [121])], [[0], [1]]);
  }
});

test("R5: numbers, booleans or tuples of the same length (at most 8)", () => {
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.b.cond(k.u, k.cmp(T.BOP_GT, v.use(), k.num(0)), k.array(v.use(), k.num(0)), k.array(v.use()));
    k.bad(k.derive(1, k.arrow([v], at)), CF + "every return must have the same tuple length (2 vs 1)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.b.ifStmt(k.cmp(T.BOP_GT, v.use(), k.num(0)), k.ret(k.array(v.use(), k.num(1))));
    k.bad(k.derive(1, k.arrow([v], k.block(at, k.ret(v.use())))), CF + "every return must have the same shape (a 2-tuple vs a single value)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.array(...Array.from({ length: 9 }, () => v.use()));
    k.bad(k.derive(1, k.arrow([v], at)), CF + "a tuple has at most 8 elements (got 9)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.array(v.use());
    k.bad(k.derive(1, k.arrow([v], k.array(at))), CF + "nested tuples are not allowed", at);
  }
  {
    const k = cfnKit();
    const [t, r] = [k.param("t"), k.param("r")];
    const x = k.bin(T.BOP_MUL, k.math("cos", t.use()), r.use());
    const y = k.bin(T.BOP_MUL, k.math("sin", t.use()), r.use());
    const at = k.arrow([t, r], k.array(x, y));
    const ir = k.ok(k.derive(2, at), at);
    assert.equal(ir[2], 2);
    assert.deepEqual(evalIr(ir, [0, 2]), [2, 0]);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.array(v.use(), ...[1, 2, 3, 4, 5, 6].map(k.num), k.cmp(T.BOP_GT, v.use(), k.num(3))));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [4]), [4, 1, 2, 3, 4, 5, 6, 1]);
  }
});

test("R6: captures are compile-time constants of this file (parameters, local consts, top-level consts)", () => {
  const capture = (setup, message) => {
    const k = cfnKit();
    const v = k.param("v");
    const used = setup(k);
    k.bad(k.derive(1, k.arrow([v], k.bin(T.BOP_MUL, v.use(), used))), CF + message, used);
  };
  {
    // a value that exists only at run time (a component's props)
    const k = cfnKit();
    const v = k.param("v"), props = k.param("k"), used = props.use();
    const site = k.derive(1, k.arrow([v], k.bin(T.BOP_MUL, v.use(), used)));
    k.bad(site, CF + "captures 'k', which is not a compile-time constant; pass it in as a MotionValue input", used, k.arrow([props], site));
  }
  // a top-level `let`
  capture(k => k.top("K", k.num(2), T.VAR_LET).use(), "captures 'K', which is not a compile-time constant; pass it in as a MotionValue input");
  // a top-level const that is not a constant expression (sin is not folded: the platform libm computes it)
  capture(k => k.top("K", k.math("sin", k.num(1))).use(), "captures 'K', which is not a compile-time constant; pass it in as a MotionValue input");
  {
    // not a name from this file: only a property of a global
    const k = cfnKit();
    const v = k.param("v");
    const at = k.b.prop(k.n, k.global("window"), k.nm("devicePixelRatio"));
    k.bad(k.derive(1, k.arrow([v], k.bin(T.BOP_MUL, v.use(), at))), CF + "property 'devicePixelRatio' is not allowed", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const MIN = k.top("MIN", k.num(0.5));
    const TWICE = k.top("TWICE", k.bin(T.BOP_SUB, k.bin(T.BOP_MUL, MIN.use(), k.num(2)), k.num(3)));
    const STOPS = k.top("STOPS", k.nums([0, 120, 240]));
    const ON = k.top("ON", k.b.litBool(k.bool, true));
    const stop1 = k.b.elem(k.n, STOPS.use(), k.num(1));
    const length = k.b.prop(k.n, STOPS.use(), k.nm("length"));
    const body = k.bin(T.BOP_ADD,
      k.bin(T.BOP_ADD,
        k.math("max", MIN.use(), k.bin(T.BOP_SUB, TWICE.use(), k.bin(T.BOP_DIV, v.use(), stop1)), length, k.b.unary(k.n, T.UOP_NEG, MIN.use())),
        k.b.cond(k.n, ON.use(), k.num(1), k.num(0))),
      k.helper("interpolate", v.use(), STOPS.use(), k.nums([1, 0.5, 0])));
    const at = k.arrow([v], body);
    const ir = k.ok(k.derive(1, at), at);
    const stops = (x) => (x <= 0 ? 1 : x >= 240 ? 0 : x <= 120 ? 1 - (x / 120) * 0.5 : 0.5 - ((x - 120) / 120) * 0.5);
    for (const x of [0, 60, 240, 1000, -5]) {
      const want = Math.max(0.5, -2 - x / 120, 3, -0.5) + 1 + stops(x);
      assert.ok(Math.abs(evalIr(ir, [x])[0] - want) < 1e-12, String(x));
    }
  }
});

test("R7: imported constants and functions are rejected (the typed macro is not implemented)", () => {
  // lith wording: the constant says 'is not supported'; an imported function is simply 'not on the allowed list' (the design doc's
  // 'needs the typed macro (not implemented)' text is gone, the rejection is the same)
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.input("MAX", k.n);
    k.bad(k.derive(1, k.arrow([v], k.math("min", v.use(), at))), CF + "imported constant 'MAX' is not supported; copy the value or pass it in as a MotionValue", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const callee = k.imported("app:src/c.ts#ease", k.fn(k.n, k.n));
    k.bad(k.derive(1, k.arrow([v], k.b.call(k.n, callee, [v.use()]))), CF + "'ease' is not on the allowed list", callee);
  }
  {
    // a local constant is fine
    const k = cfnKit();
    const v = k.param("v");
    const LIMIT = k.top("LIMIT", k.num(3));
    const at = k.arrow([v], k.math("min", v.use(), LIMIT.use()));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [5]), [3]);
  }
});

test("R8: Math.*, the @lapisui/core/motion helpers and other compositor functions", () => {
  const rejected = (message, build) => {
    const k = cfnKit();
    const v = k.param("v");
    const { body, at, around } = build(k, v);
    const site = k.derive(1, k.arrow([v], body));
    k.bad(site, CF + message, at, around && k.arrow([around], site));
  };
  rejected("Math.random is not allowed (must be pure)", (k, v) => {
    const at = k.math("random");
    return { body: k.bin(T.BOP_MUL, v.use(), at), at };
  });
  rejected("method call '.now()' is not on the allowed list", (k, v) => {
    const at = k.b.call(k.n, k.b.prop(k.fn(k.n), k.global("Date"), k.nm("now")), []);
    return { body: k.bin(T.BOP_ADD, v.use(), at), at };
  });
  rejected("'ease' is not on the allowed list", (k, v) => {
    const ease = k.top("ease", k.arrow([k.param("x")], k.num(1), 0, k.n));
    const at = ease.use();
    return { body: k.b.call(k.n, at, [v.use()]), at };
  });
  // what the program calls Math, NaN or Infinity is its own: a parameter around the function, an import
  for (const outer of [true, false]) rejected("method call '.abs()' is not on the allowed list", (k, v) => {
    const around = outer ? k.param("Math", k.u) : undefined;
    const own = around ? around.use() : k.imported("app:src/shift.ts#Math", k.u);
    const at = k.b.call(k.n, k.b.prop(k.fn(k.n, k.n), own, k.nm("abs")), [v.use()]);
    return { body: at, at, around };
  });
  rejected("captures 'Infinity', which is not a compile-time constant; pass it in as a MotionValue input", (k) => {
    const around = k.param("Infinity"), at = around.use();
    return { body: at, at, around };
  });
  rejected("Math.sin takes 1 argument", (k, v) => {
    const at = k.math("sin", v.use(), k.num(1));
    return { body: at, at };
  });
  rejected("clamp takes 3 arguments", (k, v) => {
    const at = k.helper("clamp", v.use(), k.num(0));
    return { body: at, at };
  });
  rejected("interpolate: the input range must be a constant array (literal numbers or a top-level const array)", (k, v) => {
    const at = k.array(k.num(0), v.use());
    return { body: k.helper("interpolate", v.use(), at, k.nums([0, 1])), at };
  });
  rejected("interpolate: input and output must have the same length (2 vs 3)", (k, v) => {
    const at = k.nums([0, 1, 2]);
    return { body: k.helper("interpolate", v.use(), k.nums([0, 1]), at), at };
  });
  rejected("interpolate: the input stops must be strictly increasing numbers", (k, v) => {
    const at = k.nums([1, 0]);
    return { body: k.helper("interpolate", v.use(), at, k.nums([0, 1])), at };
  });
  rejected("'Math.max' must be called", (k) => {
    const at = k.b.prop(k.fn(k.n), k.global("Math"), k.nm("max"));
    return { body: at, at };
  });
  {
    // a compositor function called from another: inlined into the program, called as `g.fn(...)` in the TS function
    const k = cfnKit();
    const [a, h] = [k.param("a"), k.param("h")];
    const [x, d] = [k.param("x"), k.param("d")];
    const rubber = k.top("rubber", k.cfnOf(k.arrow([x, d], k.bin(T.BOP_DIV,
      k.bin(T.BOP_MUL, k.bin(T.BOP_MUL, x.use(), d.use()), k.num(0.55)), k.bin(T.BOP_ADD, d.use(), k.bin(T.BOP_MUL, k.num(0.55), x.use()))), 0, k.n)));
    const t = k.param("t");
    const ease = k.top("ease", k.cfnOf(k.arrow([t], k.bin(T.BOP_EXP, k.helper("clamp", t.use(), k.num(0), k.num(1)), k.num(2)), 0, k.n)));
    const rubberCallee = rubber.use();
    const parts = [
      k.b.call(k.n, rubberCallee, [a.use(), h.use()]),
      k.b.call(k.n, ease.use(), [k.bin(T.BOP_DIV, a.use(), k.num(100))]),
      k.helper("mix", k.num(0), k.num(10), a.use()),
      k.math("hypot", a.use(), h.use()),
      k.math("min", a.use(), h.use(), k.num(3)),
      k.b.prop(k.n, k.global("Math"), k.nm("PI")),
      k.helper("interpolate", a.use(), k.nums([0, 100]), k.nums([0, 1]), k.object({ clamp: k.b.litBool(k.bool, false) })),
    ];
    const at = k.arrow([a, h], parts.reduce((acc, part) => k.bin(T.BOP_ADD, acc, part)));
    const ir = k.ok(k.derive(2, at), at);
    assert.ok(k.w.is(rubberCallee, T.HK_PROP));
    assert.equal(k.reader().readProp(rubberCallee).name, "fn");
    const rub = (x0, d0) => (x0 * d0 * 0.55) / (d0 + 0.55 * x0);
    for (const [x0, y0] of [[50, 200], [-30, 10], [150, 0]]) {
      const want = rub(x0, y0) + Math.min(Math.max(x0 / 100, 0), 1) ** 2 + 10 * x0 + Math.hypot(x0, y0) + Math.min(x0, y0, 3) + Math.PI + x0 / 100;
      assert.ok(Math.abs(evalIr(ir, [x0, y0])[0] - want) <= 1e-9 * Math.max(1, Math.abs(want)), `${x0} ${y0}`);
    }
  }
  {
    // a compositorFn written at a call site expands on its own
    const k = cfnKit();
    const [x, d] = [k.param("x"), k.param("d")];
    const at = k.arrow([x, d], k.bin(T.BOP_DIV, k.bin(T.BOP_MUL, k.bin(T.BOP_MUL, x.use(), d.use()), k.num(0.55)),
      k.bin(T.BOP_ADD, d.use(), k.bin(T.BOP_MUL, k.num(0.55), x.use()))));
    assert.deepEqual(evalIr(k.ok(k.cfnOf(at), at), [10, 100]), [(10 * 100 * 0.55) / (100 + 0.55 * 10)]);
  }
});

test("R9: no loops and no recursion between compositor functions", () => {
  {
    const k = cfnKit();
    const v = k.param("v");
    const loop = k.b.forStmt(T.NO_NODE, T.NO_NODE, T.NO_NODE, k.block());
    k.bad(k.derive(1, k.arrow([v], k.block(loop, k.ret(v.use())))), CF + "loops are not allowed", loop);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const loop = k.b.whileStmt(k.cmp(T.BOP_GT, v.use(), k.num(1)), k.block());
    k.bad(k.derive(1, k.arrow([v], k.block(loop, k.ret(v.use())))), CF + "loops are not allowed", loop);
  }
  {
    // a -> b -> a: reported at the call that closes the cycle, as seen from the first function entered
    const k = cfnKit();
    const [a, c] = [k.declare("a", k.fn(k.n, k.n)), k.declare("b", k.fn(k.n, k.n))];
    const [x, y, v] = [k.param("x"), k.param("x"), k.param("v")];
    const closing = k.b.call(k.n, a.use(), [y.use()]);
    k.define(a, k.cfnOf(k.arrow([x], k.b.call(k.n, c.use(), [x.use()]), 0, k.n)));
    k.define(c, k.cfnOf(k.arrow([y], k.bin(T.BOP_ADD, closing, k.num(1)), 0, k.n)));
    k.bad(k.derive(1, k.arrow([v], k.b.call(k.n, a.use(), [v.use()]))), CF + "recursion is not allowed ('a' -> 'b' -> 'a')", closing);
  }
  {
    const k = cfnKit();
    const f = k.declare("f", k.fn(k.n, k.n));
    const [x, v] = [k.param("x"), k.param("v")];
    const closing = k.b.call(k.n, f.use(), [k.bin(T.BOP_SUB, x.use(), k.num(1))]);
    k.define(f, k.cfnOf(k.arrow([x], closing, 0, k.n)));
    k.bad(k.derive(1, k.arrow([v], k.b.call(k.n, f.use(), [v.use()]))), CF + "recursion is not allowed ('f' -> 'f')", closing);
  }
  {
    // a diamond is not a cycle
    const k = cfnKit();
    const [a, c] = [k.declare("a", k.fn(k.n, k.n)), k.declare("b", k.fn(k.n, k.n))];
    const [x, y, v] = [k.param("x"), k.param("x"), k.param("v")];
    k.define(a, k.cfnOf(k.arrow([x], k.bin(T.BOP_MUL, k.b.call(k.n, c.use(), [x.use()]), k.num(2)), 0, k.n)));
    k.define(c, k.cfnOf(k.arrow([y], k.bin(T.BOP_ADD, y.use(), k.num(1)), 0, k.n)));
    const at = k.arrow([v], k.bin(T.BOP_ADD, k.b.call(k.n, a.use(), [v.use()]), k.b.call(k.n, c.use(), [v.use()])));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [1]), [6]);
  }
});

test("R10: array elements only by literal index", () => {
  {
    const k = cfnKit();
    const [v, i] = [k.param("v"), k.param("i")];
    const T3 = k.top("T", k.nums([1, 2, 3]));
    const at = i.use();
    k.bad(k.derive(2, k.arrow([v, i], k.b.elem(k.n, T3.use(), at))), CF + "array index must be a literal (use interpolate for lookups)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const T3 = k.top("T", k.nums([1, 2, 3]));
    const at = k.num(3);
    k.bad(k.derive(1, k.arrow([v], k.b.elem(k.n, T3.use(), at))), CF + "index 3 is out of range (length 3)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.b.elem(k.n, v.use(), k.num(0));
    k.bad(k.derive(1, k.arrow([v], at)), CF + "only tuples and constant arrays can be indexed", at);
  }
  {
    // a constant array and a constant index, and an index that is a top-level const
    const k = cfnKit();
    const v = k.param("v");
    const T3 = k.top("T", k.nums([1, 2, 3]));
    const I = k.top("I", k.num(2));
    const at = k.arrow([v], k.bin(T.BOP_ADD, k.bin(T.BOP_ADD, k.bin(T.BOP_MUL, k.b.elem(k.n, T3.use(), k.num(1)), v.use()),
      k.b.elem(k.n, T3.use(), I.use())), k.b.elem(k.n, k.array(v.use(), k.num(7)), k.num(1))));
    assert.deepEqual(evalIr(k.ok(k.derive(1, at), at), [5]), [2 * 5 + 3 + 7]);
  }
});

test("R11: at most 256 instructions, 128 registers, 128 constants, 16 parameters", () => {
  const deep = (k, v, depth) => {
    let e = v.use();
    for (let i = 0; i < depth; i++) e = k.math("sin", e);
    return e;
  };
  const stops = (count, scale) => Array.from({ length: count }, (_, i) => i * scale + scale);
  {
    const k = cfnKit();
    const v = k.param("v");
    let e = k.math("sin", k.bin(T.BOP_ADD, v.use(), k.num(1)));
    for (let i = 2; i <= 150; i++) e = k.bin(T.BOP_ADD, e, k.math("sin", k.bin(T.BOP_ADD, v.use(), k.num(i))));
    const at = k.arrow([v], e);
    k.bad(k.derive(1, at), "compositor function is too large: 450 instructions (max 256)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], deep(k, v, 128));
    k.bad(k.derive(1, at), "compositor function is too large: 129 registers (max 128)", at);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.bin(T.BOP_ADD, k.helper("interpolate", v.use(), k.nums(stops(32, 1)), k.nums(stops(32, 2))),
      k.helper("interpolate", v.use(), k.nums(stops(32, 3)), k.nums(stops(32, 4)))));
    k.bad(k.derive(1, at), "compositor function is too large: 132 constants (max 128)", at);
  }
  {
    const k = cfnKit();
    const ps = Array.from({ length: 17 }, (_, i) => k.param("p" + i));
    const at = k.arrow(ps, ps[0].use());
    k.bad(k.derive(17, at), "compositor function is too large: 17 parameters (max 16)", at);
  }
  // exactly on the limits: legal for both validators (this one and the loader of the engine)
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], deep(k, v, 127));
    assert.deepEqual(k.ok(k.derive(1, at), at).slice(1, 6), [1, 1, 128, 0, 128]);
  }
  {
    const k = cfnKit();
    const v = k.param("v");
    const at = k.arrow([v], k.bin(T.BOP_ADD, k.helper("interpolate", v.use(), k.nums(stops(32, 1)), k.nums(stops(32, 2))),
      k.helper("interpolate", v.use(), k.nums(stops(30, 1)), k.nums(stops(30, 1)))));
    assert.equal(k.ok(k.derive(1, at), at)[4], 128);
  }
  {
    const k = cfnKit();
    const ps = Array.from({ length: 16 }, (_, i) => k.param("p" + i));
    const at = k.arrow(ps, ps[15].use());
    assert.deepEqual(evalIr(k.ok(k.derive(16, at), at), Array.from({ length: 16 }, (_, i) => i)), [15]);
  }
});

test("+ Layer-0 unification: BaseProps accepts role/tabIndex/aria-label/aria-hidden while composite props get directed diagnostics", () => {
  const f = lapis();
  const { b, jsx, run, str, num } = f;
  // Layer-0 high-frequency accessibility & focus props compile with zero diagnostics
  {
    const { diagnostics } = run(macro, jsx("@lapisui/core:src/dom/elements.ts#View", {
      role: str("region"),
      tabIndex: num(0),
      "aria-label": str("Toolbar"),
      "aria-hidden": b.litBool(f.tt.internPrimitive(T.TY_BOOLEAN), false),
    }, []));
    assert.equal(diagnostics.length, 0);
  }
  for (const [key, value, message] of [
    ["aria-expanded", str("true"), /aria-expanded is not an element prop: use use=\{\[a11y\(\{ expanded \}\)\]\}/],
    ["aria-disabled", str("true"), /use=\{\[a11y\(\{ disabled: 'focusable' \}\)\]\}/],
    ["onLongPress", b.arrowFn(f.fn(f.v), T.NO_DEF, b.block([])), /use=\{\[press\(\{ onLongPress \}\)\]\}/],
    ["onContextMenu", b.arrowFn(f.fn(f.v), T.NO_DEF, b.block([])), /use=\{\[contextMenu\(\{ onOpen \}\)\]\}/],
    ["keyboardAvoidance", str("dock"), /use=\{\[avoidKeyboard\(mode\)\]\}/],
    ["clipPath", str("M0 0"), /style=\{\{ clipPath \}\}/],
  ]) {
    const { diagnostics } = run(macro, jsx("@lapisui/core:src/dom/elements.ts#View", { [key]: value }, []));
    assert.equal(diagnostics.length, 1, key);
    assert.match(diagnostics[0].message, message, key);
  }
});

test("a11y({...}) auto-lowers dynamic properties to getters and effect/onMount warn on returned cleanup (TSS0018)", () => {
  // 1. a11y({ role: 'switch', checked: sig.value }) lowers dynamic `checked` to an accessor getter while keeping `role` static in release
  {
    const f = lapis();
    const { b, tt, run, str, w, input, object, call } = f;
    const boolTy = tt.internPrimitive(T.TY_BOOLEAN);
    const sigIface = tt.internIface(T.makeDefKey("@lapisui/core:src/signals/core.ts", "Signal"), [boolTy]);
    const sigVar = input("on", sigIface);
    const dynChecked = b.prop(boolTy, sigVar, w.internStr("value"));
    const lit = object({ role: str("switch"), checked: dynChecked });
    const site = call("@lapisui/core:src/a11y/attach.ts#a11y", f.u, [lit]);
    const { reader, diagnostics } = run(macro, site, {
      project: { dir: "", dev: false, locales: ["en"], readText: () => undefined },
    });
    assert.equal(diagnostics.length, 0);
    const rewrittenArg = f.arg(site, 0);
    const rewrittenObj = w.is(rewrittenArg, T.TK_TYPE_ASSERT) ? w.slotA(rewrittenArg) : rewrittenArg;
    assert.equal(w.is(rewrittenObj, T.TK_NEW), true, "dynamic a11y literal lowered to a compact literal class with getter");

    // Static a11y({ role: 'switch' }) in release remains a plain HK_OBJECT_LIT with zero wrapper
    const fs = lapis();
    const staticSite = fs.call("@lapisui/core:src/a11y/attach.ts#a11y", fs.u, [fs.object({ role: fs.str("switch") })]);
    fs.run(macro, staticSite, { project: { dir: "", dev: false, locales: ["en"], readText: () => undefined } });
    assert.equal(fs.w.is(fs.arg(staticSite, 0), T.HK_OBJECT_LIT), true);
  }

  // 2. effect(() => () => cleanup()) and onMount(() => { return () => cleanup(); }) emit TSS0018 warnings, while concise void/number expressions do not
  for (const target of ["@lapisui/core:src/signals/core.ts#effect", "@lapisui/core:src/runtime/runtime.ts#onMount"]) {
    const f1 = lapis();
    const cleanupTy1 = f1.fn(f1.v);
    const cleanupFn = f1.b.arrowFn(cleanupTy1, T.NO_DEF, f1.b.block([]));
    const badConcise = f1.b.arrowFn(f1.fn(cleanupTy1), T.NO_DEF, cleanupFn);
    const res1 = f1.run(macro, f1.call(target, f1.u, [badConcise]));
    assert.equal(res1.diagnostics.length, 1, target + " concise cleanup");
    assert.match(res1.diagnostics[0].message, /ignores its callback's return value/);

    const f2 = lapis();
    const cleanupTy2 = f2.fn(f2.v);
    const cleanupFn2 = f2.b.arrowFn(cleanupTy2, T.NO_DEF, f2.b.block([]));
    const badBlock = f2.b.arrowFn(f2.fn(cleanupTy2), T.NO_DEF, f2.b.block([f2.b.returnStmt(cleanupFn2)]));
    const res2 = f2.run(macro, f2.call(target, f2.u, [badBlock]));
    assert.equal(res2.diagnostics.length, 1, target + " block return");

    // Legitimate concise arrow returning number (e.g. arr.push(x)) and early `return;` produce 0 warnings
    const f3 = lapis();
    const okConcise = f3.b.arrowFn(f3.fn(f3.n), T.NO_DEF, f3.num(1));
    const okEarly = f3.b.arrowFn(f3.fn(f3.v), T.NO_DEF, f3.b.block([f3.b.returnStmt(T.NO_NODE)]));
    assert.equal(f3.run(macro, f3.call(target, f3.u, [okConcise])).diagnostics.length, 0);
    assert.equal(f3.run(macro, f3.call(target, f3.u, [okEarly])).diagnostics.length, 0);
  }
});

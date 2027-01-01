// SEC_COLLECTIONS round-trip, gatherCollections in init order, createTirFinalizeCtx,
// assembleDecls preludeModules, TirEditor builders (importValue, callDef, closure, object with getters/setters,
// setObjPropValue), and DecoratorView / readDecorator.
import { tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_BIND,
  NO_DEF,
  NO_NODE,
  NO_TYPE,
  asExpansionId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  createTirFinalizeCtx,
  createTirMacroCtx,
  MacroContractError,
} from "../src/hir/macro/macro-api.ts";
import { createTirBuilder, emitHeadSlice } from "../src/hir/tree/ops.ts";
import {
  AOP_ASSIGN,
  BOP_ADD,
  TK_CLASS_DECL,
  TK_DECORATOR,
  VAR_LET,
} from "../src/hir/schema.ts";
import {
  BIND_PARAM,
  DECL_CLASS,
  DECL_FIELD,
  DECL_FLAG_AUTO_ACCESSOR,
  DECL_FLAG_HIDDEN,
  DECL_FUNC,
  DECL_GETTER,
  DECL_GLOBAL,
  DECL_SETTER,
  IMP_FUNC,
  WorkSeg,
  defRefIndex,
  storageFieldName,
  IMP_VALUE,
} from "../src/hir/tree/segment.ts";
import { TY_VOID } from "../src/hir/types/types.ts";
import { verifyTirSeg } from "../src/hir/verify/verify.ts";
import { compactWorkSeg, decodeTreeSeg, encodeTreeSeg } from "../src/hir/wire/wire.ts";
import { assembleClassHierarchy } from "../src/fe/assemble/classes.ts";
import { gatherCollections } from "../src/fe/assemble/collections.ts";
import { assembleDecls } from "../src/fe/assemble/decls.ts";
import { LocalProgramTypeContext } from "../src/fe/assemble/type-import.ts";

describe("SEC_COLLECTIONS (ctx.emitCollection + gatherCollections)", () => {
  it("round-trips through compaction, LTRE wire, and WorkSeg.fromTir in registration order", () => {
    const { work, tt, num, tb } = tirFixture(makeModuleKey("app", "src/view.tsx"));
    const callee = tb.litNum(num, 0);
    const site = tb.call(num, callee, []);
    work.addRoot(tb.exprStmt(site));
    work.setTypeWords(tt.toWords(work.strings));
    assert.equal(work.collectionWords, undefined);

    const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(1), typeTable: tt });
    ctx.emitCollection("style.rules", "p-4", "padding:16");
    ctx.emitCollection("icon.paths", "close", "M0 0L1 1");
    ctx.emitCollection("style.rules", "p-4", "padding:16");
    assert.throws(() => ctx.emitCollection("", "k", "v"), MacroContractError);

    const expected = [
      { namespace: "style.rules", key: "p-4", payload: "padding:16" },
      { namespace: "icon.paths", key: "close", payload: "M0 0L1 1" },
      { namespace: "style.rules", key: "p-4", payload: "padding:16" },
    ];
    assert.deepEqual(work.collections(), expected);
    const sealed = compactWorkSeg(work, "tir");
    assert.deepEqual(sealed.collections(), expected);
    const decoded = decodeTreeSeg(encodeTreeSeg(sealed));
    assert.deepEqual(decoded.collections(), expected);
    assert.deepEqual(WorkSeg.fromTir(decoded).collections(), expected);
    const bytes = (b) => new Uint8Array(b.buffer, 0, b.byteLength);
    assert.deepEqual(bytes(encodeTreeSeg(decoded)), bytes(encodeTreeSeg(sealed)));
  });

  it("writes no SEC_COLLECTIONS section when empty", () => {
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/plain.ts"), "tir");
    const decoded = decodeTreeSeg(encodeTreeSeg(work));
    assert.equal(decoded.collectionWords, undefined);
    assert.deepEqual(decoded.collections(), []);
  });

  it("gathers entries in module init order with first namespace + key winning", () => {
    const makeSeg = (file, entries) => {
      const work = WorkSeg.createEmpty(makeModuleKey("app", file), "hir");
      for (const [ns, key, payload] of entries) work.addCollection(ns, key, payload);
      return decodeTreeSeg(encodeTreeSeg(work));
    };
    const a = makeSeg("a.ts", [["style", "p-4", "from a"], ["icon", "x", "a-x"]]);
    const b = makeSeg("b.ts", [["style", "p-4", "from b"], ["style", "m-2", "b-m"], ["icon", "p-4", "b-icon"]]);
    const c = makeSeg("c.ts", []);
    const hir = new Map([[a.moduleKey, a], [b.moduleKey, b], [c.moduleKey, c]]);
    assert.deepEqual(gatherCollections([b.moduleKey, c.moduleKey, a.moduleKey], hir), [
      { namespace: "style", key: "p-4", payload: "from b" },
      { namespace: "style", key: "m-2", payload: "b-m" },
      { namespace: "icon", key: "p-4", payload: "b-icon" },
      { namespace: "icon", key: "x", payload: "a-x" },
    ]);
  });
});

describe("createTirFinalizeCtx + preludeModules", () => {
  it("builds a synthetic prelude module and puts its dependency closure first in initOrder", () => {
    const regMod = makeModuleKey("app", "rt/reg.ts");
    const mainMod = makeModuleKey("app", "main.ts");
    const finMod = makeModuleKey("pkg", "$finalize");

    const { work: regWork, tt: regTt, str: strTy } = tirFixture(regMod);
    const voidTy = regTt.internPrimitive(TY_VOID);
    const fnTy = regTt.internFunc([{ params: [{ name: "k", type: strTy }, { name: "v", type: strTy }], returnType: voidTy }]);
    regWork.addDecl("register", "register", DECL_FUNC, fnTy, 0);
    regWork.setTypeWords(regTt.toWords(regWork.strings));
    const regSeg = compactWorkSeg(regWork, "tir");

    const mainWork = WorkSeg.createEmpty(mainMod, "tir");
    const mainSeg = compactWorkSeg(mainWork, "tir");

    const { work: finWork, tt: finTt, str: fStr } = tirFixture(finMod);
    const fVoid = finTt.internPrimitive(TY_VOID);
    const fFn = finTt.internFunc([{ params: [{ name: "k", type: fStr }, { name: "v", type: fStr }], returnType: fVoid }]);
    const regDef = makeDefKey(regMod, "register");
    const finCtx = createTirFinalizeCtx({
      work: finWork,
      collections: [{ namespace: "style", key: "p-4", payload: "padding:16" }],
      options: { prefix: "u" },
      typeTable: finTt,
      resolver: {
        resolveExternalDecl: (defKey) =>
          defKey === regDef ? { defKey, moduleKey: regMod, declPath: "register", kind: DECL_FUNC, localTypeId: fFn } : undefined,
      },
    });
    assert.deepEqual(finCtx.options, { prefix: "u" });
    assert.throws(() => finCtx.editor.replaceSiteWith(finCtx.editor.litStr(fStr, "x")), MacroContractError);
    assert.throws(() => finCtx.editor.callDef(makeDefKey(finMod, "self"), []), MacroContractError);
    for (const c of finCtx.collections) {
      const call = finCtx.editor.callDef(regDef, [finCtx.editor.litStr(fStr, c.key), finCtx.editor.litStr(fStr, c.payload)]);
      finCtx.editor.appendModuleStmt(finCtx.editor.exprStmt(call));
    }
    finWork.setTypeWords(finTt.toWords(finWork.strings));
    const vRes = verifyTirSeg(finWork, { typeTable: finTt });
    assert.equal(vRes.ok, true, JSON.stringify(vRes.diagnostics));
    const finSeg = compactWorkSeg(finWork, "tir");

    const assembled = assembleDecls(new Map([[mainMod, mainSeg], [regMod, regSeg], [finMod, finSeg]]), {
      entryModules: [mainMod],
      preludeModules: [finMod],
    });
    assert.deepEqual(assembled.initOrder, [regMod, finMod, mainMod]);
    assert.deepEqual(assembled.entryInitOrders[0], [regMod, finMod, mainMod]);
  });

  it("runs the prelude in the Workers that use what it sets up, and leaves the others alone", () => {
    const [main, reg, lib, ui, plain, fin] = ["main.ts", "reg.ts", "lib.ts", "ui.ts", "plain.ts", "finalize.ts"].map(path => makeModuleKey("app", path));
    const seg = (mod, ...imports) => {
      const { work, tt } = tirFixture(mod);
      for (const from of imports) work.addImport(from, "value", IMP_VALUE);
      work.setTypeWords(tt.toWords(work.strings));
      return [mod, compactWorkSeg(work, "tir")];
    };
    const assembled = assembleDecls(new Map([seg(main), seg(reg), seg(lib, reg), seg(ui, lib), seg(plain), seg(fin, reg)]), {
      entryModules: [main], workerModules: [ui, plain], preludeModules: [fin],
    });
    assert.deepEqual(assembled.entryModules, [main, ui, plain]);
    assert.deepEqual(assembled.entryInitOrders, [[reg, fin, main], [reg, fin, lib, ui], [plain]]);
  });
});

describe("TirEditor builders (importValue, callDef, closure, object with getter/setter, setObjPropValue) + DecoratorView", () => {
  it("keeps labeled continues in both current and legacy macro forInStmt calls", () => {
    const { work, tt, str } = tirFixture(makeModuleKey("app", "loops.ts"));
    const { editor: ed } = createTirFinalizeCtx({ work, typeTable: tt, collections: [] });
    const label = ed.internStr("outer");
    for (const args of [[label], [false, label], [true, label], [undefined, label]]) {
      const left = ed.varStmt(VAR_LET, ed.ident(str, ed.addLocalBind("k", str)));
      const body = ed.block([ed.continueStmt(label)]);
      const loop = ed.forInStmt(left, ed.litStr(str, "a"), body, ...args);
      assert.equal(work.slotA(loop), label);
      assert.equal(work.flagsOf(loop), 0);
      ed.appendModuleStmt(loop);
    }
    work.setTypeWords(tt.toWords(work.strings));
    const result = verifyTirSeg(work, { typeTable: tt });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("builds object literals with getter and setter members and expands them via LocalProgramTypeContext", () => {
    const mod = makeModuleKey("app", "view.ts");
    const rtMod = makeModuleKey("app", "rt.ts");
    const { work, tt, num: numTy } = tirFixture(mod);
    const objTy = tt.internObject({
      members: [
        { name: "id", type: numTy, flags: 0 },
        { name: "val", type: numTy, flags: 0 },
        { name: "ro", type: numTy, flags: 2 },
      ],
      flags: 0,
    });
    const fnTy = tt.internFunc([{ params: [{ name: "x", type: numTy }], returnType: numTy }]);
    const helperDef = makeDefKey(rtMod, "id");
    work.addImport(rtMod, "id", IMP_FUNC, fnTy);
    const tb = createTirBuilder(work);
    const site = tb.call(objTy, tb.ident(fnTy, work.addBind("id", fnTy, 6, 3), work.internStr("id")), []);
    work.addRoot(tb.exprStmt(site));
    work.setTypeWords(tt.toWords(work.strings));

    const ctx = createTirMacroCtx({
      work,
      site,
      expansionId: asExpansionId(1),
      typeTable: tt,
    });

    const addOne = ctx.editor.closure(fnTy, ["x"], (param) =>
      ctx.editor.binary(numTy, BOP_ADD, param(0), ctx.editor.litNum(numTy, 1)),
    );
    assert.ok(addOne !== NO_NODE);

    const backingRef = work.addDecl("box", "box", DECL_GLOBAL, numTy, 0);
    const backingBind = ctx.editor.addLocalBind("box", numTy);
    const built = ctx.editor.object(objTy, [
      { name: "id", value: ctx.editor.litNum(numTy, 7) },
      {
        name: "val",
        get: ctx.editor.ident(numTy, backingBind, ctx.editor.internStr("box")),
        set: (v) => ctx.editor.assign(numTy, AOP_ASSIGN, ctx.editor.ident(numTy, backingBind, ctx.editor.internStr("box")), v()),
      },
      { name: "ro", get: ctx.editor.callDef(helperDef, [ctx.editor.litNum(numTy, 42)]) },
    ]);
    assert.ok(backingRef !== NO_DEF);
    ctx.editor.replaceSiteWith(built);

    // LocalProgramTypeContext expands the macro-created literal class (getter+setter => writable, getter-only => readonly)
    const emptyDecls = assembleDecls(new Map());
    const emptyClasses = assembleClassHierarchy(new Map(), emptyDecls.decls);
    const typeCtx = new LocalProgramTypeContext(
      { decls: emptyDecls.decls, classes: emptyClasses, typesOf: () => tt },
      tt,
      undefined,
      work,
    );
    const litClassEntry = tt.getType(work.typeOf(site));
    assert.equal(litClassEntry?.tag, 15 /* TY_CLASS */);
    const expanded = typeCtx.expandNominalStructure(litClassEntry.def, []);
    assert.ok(expanded !== undefined);
    const expEntry = tt.getType(expanded);
    assert.equal(expEntry?.tag, 16 /* TY_OBJECT */);
    assert.deepEqual(
      expEntry.members.map((m) => [m.name, m.flags]),
      [["id", 0], ["val", 0], ["ro", 2]],
    );
  });

  it("readDecorator exposes storageField, storageProp, storageInit, getter, setter, setterParam and setObjPropValue updates without cycles", () => {
    const mod = makeModuleKey("app", "store.ts");
    const { work, tt, num: numTy } = tirFixture(mod);
    const unkTy = tt.internUnknown();
    const voidTy = tt.internPrimitive(TY_VOID);
    const clsTy = tt.internClass(makeDefKey(mod, "Store"));
    const getterTy = tt.internFunc([{ params: [], returnType: numTy }]);
    const setterTy = tt.internFunc([{ params: [{ name: "v", type: numTy }], returnType: voidTy }]);

    const clsRef = work.addDecl("Store", "Store", DECL_CLASS, clsTy, 0);
    const clsIdx = defRefIndex(clsRef);
    const sName = storageFieldName("count");
    const storageRef = work.addDecl(`Store.${sName}`, sName, DECL_FIELD, unkTy, DECL_FLAG_HIDDEN, NO_NODE, clsIdx);
    const gRef = work.addDecl("Store.get$count", "count", DECL_GETTER, getterTy, DECL_FLAG_AUTO_ACCESSOR, NO_NODE, clsIdx);
    const sRef = work.addDecl("Store.set$count", "count", DECL_SETTER, setterTy, DECL_FLAG_AUTO_ACCESSOR, NO_NODE, clsIdx);

    const tb = createTirBuilder(work);
    const origInit = tb.litNum(numTy, 10);
    const storageProp = tb.objProp(work.internStr(sName), origInit, unkTy);

    const gBody = tb.block([tb.returnStmt(tb.prop(numTy, tb.thisExpr(clsTy), work.internStr(sName)))]);
    const gFn = tb.fnExpr(getterTy, gRef, gBody);
    work.setDeclBody(gRef, gFn);

    const vBind = work.addBind("v", numTy, BIND_PARAM, sRef);
    const sBody = tb.block([
      tb.exprStmt(tb.assign(unkTy, AOP_ASSIGN, tb.prop(unkTy, tb.thisExpr(clsTy), work.internStr(sName)), tb.ident(numTy, vBind, work.internStr("v")))),
    ]);
    const sFn = tb.fnExpr(setterTy, sRef, sBody, [tb.ident(numTy, vBind, work.internStr("v"))]);
    work.setDeclBody(sRef, sFn);

    const acc = tb.objAccessor(work.internStr("count"), gFn, sFn);
    work.addRoot(emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, clsRef, [NO_NODE, storageProp, acc]));
    const decSite = work.allocNode(TK_DECORATOR, 0, NO_TYPE, tb.litStr(tt.internString(), "tracked"), gRef);
    work.addRoot(decSite);
    work.setTypeWords(tt.toWords(work.strings));

    const ctx = createTirMacroCtx({ work, site: decSite, expansionId: asExpansionId(1), typeTable: tt });
    const d = ctx.reader.readDecorator(decSite);
    assert.equal(d.member, gRef);
    assert.equal(d.memberName, "count");
    assert.equal(d.memberKind, "accessor");
    assert.equal(d.isStatic, false);
    assert.equal(d.isAsync, false);
    assert.equal(d.isGenerator, false);
    assert.equal(d.classRef, clsRef);
    assert.equal(d.classType, clsTy);
    assert.equal(d.valueType, numTy);
    assert.equal(d.storageField, storageRef);
    assert.equal(d.storageName, "count$storage");
    assert.equal(d.storageProp, storageProp);
    assert.equal(d.storageInit, origInit);
    assert.equal(d.getter, gRef);
    assert.equal(d.getterFn, gFn);
    assert.equal(d.getterBody, gBody);
    assert.equal(d.setter, sRef);
    assert.equal(d.setterFn, sFn);
    assert.equal(d.setterBody, sBody);
    assert.equal(d.setterParam, vBind);
    assert.equal(d.methodBody, NO_NODE);
    assert.equal(d.methodReturnType, NO_TYPE);
    assert.notEqual(d.setterParam, NO_BIND);

    // O(1) moveNode detaches origInit into a fresh NodeId so wrapping + replaceNode(d.storageInit, ...) creates no cycle
    const movedInit = ctx.editor.moveNode(d.storageInit);
    assert.notEqual(movedInit, d.storageInit);
    const wrapped = ctx.editor.binary(numTy, BOP_ADD, movedInit, ctx.editor.litNum(numTy, 1));
    ctx.editor.replaceNode(d.storageInit, wrapped);
    assert.equal(work.slotA(d.storageProp), d.storageInit);
    assert.equal(ctx.reader.readBinary(d.storageInit).left, movedInit);
    ctx.editor.replaceSiteWith(ctx.editor.block([]));

    const vRes = verifyTirSeg(work, { typeTable: tt });
    assert.equal(vRes.ok, true, JSON.stringify(vRes.diagnostics));
  });
});

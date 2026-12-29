import { tirFixture, sealTir } from "./fixtures/hir.mjs";
import { ownerOf } from "./support/decl-owner.mjs";
import { VARIANCE_INVARIANT, declareVariance } from "./support/decl-variance.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_DEF,
  NO_NODE,
  NO_TYPE,
  asProgramTypeId,
  makeDefKey,
  makeModuleKey,
  viewUint8,
} from "../src/hir/ids.ts";
import { HK_THIS, TK_CLASS_DECL, UOP_NEG } from "../src/hir/schema.ts";
import {
  BIND_IMPORT,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_GLOBAL,
  DECL_METHOD,
  EXP_STAR,
  IMP_CLASS,
  IMP_FUNC,
  IMP_VALUE,
  WorkSeg,
  DECL_FIELD,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_PROTECTED,
  DECL_FLAG_READONLY,
  DECL_IFACE,
} from "../src/hir/tree/segment.ts";
import { createTirBuilder, emitHeadSlice, emitNone } from "../src/hir/tree/ops.ts";
import { MEM_READONLY, TUP_REQ, TypeTable } from "../src/hir/types/types.ts";
import { classifyConvert, isSubtypeOf } from "../src/hir/types/subtype-driver.ts";
import { AssembledProgram, ClassHierarchyCycleError, DECL_SUPER, LPRG_MAGIC_U32, ProgramIndex, assembleProgram, assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { LocalProgramTypeContext } from "../src/fe/assemble/type-import.ts";

/** These sections do not go through t2..t6: the assembly-time index and the final skeleton are built on the same group of sections */
function assembleAll(segs, opts) {
  return assembleProgram(segs, assembleProgramIndex(segs, opts), opts);
}

/** TypeContext over the copy of module mod's type table (class inheritance and interface / class structure expansion use the assembly-time index) */
function localCtx(index, mod) {
  return new LocalProgramTypeContext(index, index.typesOf(mod).clone());
}

/** Seals a WorkSeg into the standard read-only "LTRE" TreeSeg (simulates the checker's lithEmitTir output) */
describe("b1-assemble: cross-module declarations, classes, bisimulation types, incremental & SAB zero-copy", () => {
  it("preserves a public hash-prefixed name and its exact field declaration through shared backing", () => {
    const mod = makeModuleKey("app", "fields.ts");
    const { work, tt: table } = tirFixture(mod);
    const cls = makeDefKey(mod, "C");
    work.addDecl("C", "C", DECL_CLASS, table.internClass(cls, []));
    work.addDecl("C.original", "#x", DECL_FIELD, table.internNumber(), 0, NO_NODE, ownerOf(work, "C"));
    const seg = sealTir(work, table);
    const index = assembleProgramIndex([seg]);
    const restored = ProgramIndex.fromBacking(index.sharedBacking(false), new Map([[mod, seg.backing()]]));
    const field = restored.classes.getField(cls, "#x");
    assert.equal(field.visibility, "public");
    assert.equal(field.fieldDefKey, makeDefKey(mod, "C.original"));
  });
  it("keeps Worker entry initialization separate from main and includes the Worker's own imports", () => {
    const main = makeModuleKey("app", "main.ts");
    const worker = makeModuleKey("app", "worker.ts");
    const helper = makeModuleKey("app", "helper.ts");
    const m = sealTir(WorkSeg.createEmpty(main));
    const h = sealTir(WorkSeg.createEmpty(helper));
    const w = WorkSeg.createEmpty(worker);
    w.addImport(helper, "value", IMP_VALUE);
    const index = assembleProgramIndex([m, sealTir(w), h], { entryModule: main, workerModules: [worker] });
    assert.deepEqual(index.entryModules, [main, worker]);
    assert.deepEqual(index.entryInitOrders, [[main], [helper, worker]]);
    const restored = ProgramIndex.fromBacking(index.sharedBacking(false), new Map([[main, m.backing()], [worker, sealTir(w).backing()], [helper, h.backing()]]));
    assert.deepEqual(restored.entryInitOrders, index.entryInitOrders);
  });
  it("evaluates modules in import source order, not module-key order", () => {
    const main = makeModuleKey("app", "main.ts");
    const z = makeModuleKey("app", "z.ts");
    const a = makeModuleKey("app", "a.ts");
    const y = makeModuleKey("app", "y.ts");
    const wMain = WorkSeg.createEmpty(main);
    wMain.addImport(z, "*", IMP_VALUE);
    wMain.addImport(a, "*", IMP_VALUE);
    const wZ = WorkSeg.createEmpty(z);
    wZ.addImport(y, "*", IMP_VALUE);
    const wA = WorkSeg.createEmpty(a);
    wA.addImport(z, "*", IMP_VALUE); // already evaluated: no second visit
    const segs = [sealTir(wA), sealTir(WorkSeg.createEmpty(y)), sealTir(wZ), sealTir(wMain)];
    const index = assembleProgramIndex(segs, { entryModule: main });
    assert.deepEqual(index.initOrder, [y, z, a, main]);
    assert.deepEqual(index.entryInitOrders, [[y, z, a, main]]);
  });
  it("1. resolves multi-module export * / renamed re-export chains (with cycle protection) and computes post-order initOrder", () => {
    const modAmbient = makeModuleKey("std", "z_ambient.d.ts");
    const modLeaf = makeModuleKey("app", "leaf.ts");
    const modLazy = makeModuleKey("app", "z_dynamic.ts");
    const modBarrel = makeModuleKey("app", "barrel.ts");
    const modMain = makeModuleKey("app", "main.ts");

    // a declaration-only module: unreachable from the entry, placed after the entry's evaluation order (numbering order only)
    const wAmbient = WorkSeg.createEmpty(modAmbient);
    const segAmbient = sealTir(wAmbient);

    // module 1 (leaf.ts): defines alpha, beta and one test entry
    const { work: wLeaf, tt: tLeaf, num: leafNum } = tirFixture(modLeaf);
    const alphaRef = wLeaf.addDecl("alpha", "alpha", DECL_GLOBAL, leafNum);
    const betaRef = wLeaf.addDecl("beta", "beta", DECL_FUNC, leafNum);
    const leafTestRef = wLeaf.addDecl("smokeTest", "smokeTest", DECL_FUNC, leafNum);
    const builder = createTirBuilder(wLeaf);
    const test = wLeaf.addImport(makeModuleKey("lith", "test"), "test", IMP_FUNC);
    const binding = wLeaf.addBind("test", NO_TYPE, BIND_IMPORT, test);
    wLeaf.addRoot(builder.exprStmt(builder.call(NO_TYPE, builder.ident(NO_TYPE, binding), [
      builder.litStr(tLeaf.internString(), "smokeTest"), builder.fnExpr(leafNum, leafTestRef, builder.block([])),
    ])));
    // not a test case: the callee is no identifier, though its first slot (a node id) is also the id of a binding of `test`
    const operand = builder.litStr(tLeaf.internString(), "operand");
    for (let i = 0; i < 200; i++) wLeaf.addBind("test", NO_TYPE, BIND_IMPORT, test);
    wLeaf.addRoot(builder.exprStmt(builder.call(NO_TYPE, builder.unary(leafNum, UOP_NEG, operand), [
      builder.litStr(tLeaf.internString(), "bogus"), builder.fnExpr(leafNum, betaRef, builder.block([])),
    ])));
    wLeaf.addExport("alpha", alphaRef);
    wLeaf.addExport("beta", betaRef);
    wLeaf.addExport("smokeTest", leafTestRef);
    const segLeaf = sealTir(wLeaf, tLeaf);

    // dynamic import target module (lazy.ts)
    const { work: wLazy, tt: tLazy, str: lazyStr } = tirFixture(modLazy);
    const lazyValRef = wLazy.addDecl("lazyVal", "lazyVal", DECL_GLOBAL, lazyStr);
    wLazy.addExport("lazyVal", lazyValRef);
    const segLazy = sealTir(wLazy, tLazy);

    // module 2 (barrel.ts): `export * from "app:leaf.ts"` + renaming re-export `export { alpha as renamedAlpha } from "app:leaf.ts"`
    const wBarrel = WorkSeg.createEmpty(modBarrel);
    wBarrel.addExport("*", NO_DEF, modLeaf, EXP_STAR);
    const impAlphaInBarrel = wBarrel.addImport(modLeaf, "alpha", IMP_VALUE);
    wBarrel.addExport("renamedAlpha", impAlphaInBarrel, modLeaf);
    const barrelOwnRef = wBarrel.addDecl("barrelTag", "barrelTag", DECL_GLOBAL, NO_TYPE);
    wBarrel.addExport("barrelTag", barrelOwnRef);
    const segBarrel = sealTir(wBarrel);

    // module 3 (main.ts): imports barrel.ts statically and lazy.ts through TK_DYNAMIC_IMPORT; exports helper and main
    const { work: wMain, tt: tMain, num: mainNum } = tirFixture(modMain);
    wMain.addImport(modBarrel, "renamedAlpha", IMP_VALUE, mainNum);
    wMain.addImport(modBarrel, "beta", IMP_FUNC, mainNum);
    const dynImpRef = wMain.addImport(modLazy, "*", IMP_VALUE);

    const bMain = createTirBuilder(wMain);
    const specLit = bMain.litStr(tMain.internString(), modLazy);
    const dynNode = bMain.dynamicImport(tMain.internUnknown(), specLit, dynImpRef);
    wMain.addRoot(bMain.exprStmt(dynNode));

    const zHelperRef = wMain.addDecl("zHelper", "zHelper", DECL_FUNC, mainNum);
    const mainFnRef = wMain.addDecl("main", "main", DECL_FUNC, mainNum);
    // export zHelper before main on purpose: entryExports must still put main first
    wMain.addExport("zHelper", zHelperRef);
    wMain.addExport("main", mainFnRef);
    wMain.addExport("reexportedBeta", wMain.addImport(modBarrel, "beta", IMP_FUNC), modBarrel);
    const segMain = sealTir(wMain, tMain);

    // shuffle the input modules on purpose: initOrder is independent of section order: post-order DFS from the entry over module requests in source order (module-order.ts)
    const prog = assembleAll([segMain, segBarrel, segLazy, segAmbient, segLeaf], {
      entryModule: modMain,
    });
    const shuffled = assembleAll([segLeaf, segAmbient, segLazy, segBarrel, segMain], { entryModule: modMain });

    assert.deepEqual(prog.initOrder, [
      modLeaf,    // first module request of barrel
      modBarrel,  // first module request of main
      modLazy,    // dynamic import of main (comes before main)
      modMain,    // entry
      modAmbient, // modules unreachable from the entry follow in key order
    ]);
    assert.deepEqual(shuffled.initOrder, prog.initOrder);

    // multi-level renaming re-exports and export * reach the same GlobalDeclId
    const alphaDirectId = prog.decls.resolveDef(makeDefKey(modLeaf, "alpha"));
    const alphaViaStarId = prog.decls.resolveExport(modBarrel, "alpha");
    const alphaViaRenameId = prog.decls.resolveExport(modBarrel, "renamedAlpha");
    assert.ok(alphaDirectId !== undefined);
    assert.equal(alphaViaStarId, alphaDirectId);
    assert.equal(prog.decls.resolveDef(makeDefKey(modBarrel, "alpha")), undefined, "an export name is not a declaration key");
    assert.equal(alphaViaRenameId, alphaDirectId);
    assert.equal(prog.decls.getDecl(alphaViaRenameId)?.defKey, makeDefKey(modLeaf, "alpha"));

    const betaDirectId = prog.decls.resolveDef(makeDefKey(modLeaf, "beta"));
    const betaViaBarrelId = prog.decls.resolveExport(modBarrel, "beta");
    const betaViaMainId = prog.decls.resolveExport(modMain, "reexportedBeta");
    assert.ok(betaDirectId !== undefined);
    assert.equal(betaViaBarrelId, betaDirectId);
    assert.equal(betaViaMainId, betaDirectId);

    // entryExports: `main` must be first
    assert.equal(prog.entryExports.length, 3);
    assert.equal(prog.decls.getDecl(prog.entryExports[0])?.name, "main");
    assert.equal(prog.testCases.length, 1);
    assert.equal(prog.testCases[0]?.moduleKey, modLeaf);
    assert.equal(prog.testCases[0]?.name, "smokeTest");

    // cyclic imports break deterministically, and cyclic export * / renaming re-export protection does not loop forever
    const modCycB = makeModuleKey("app", "cyc_b.ts");
    const modCycA = makeModuleKey("app", "cyc_a.ts");
    const wCycA = WorkSeg.createEmpty(modCycA);
    const impGhostFromB = wCycA.addImport(modCycB, "ghostB", IMP_VALUE);
    wCycA.addExport("*", NO_DEF, modCycB, EXP_STAR);
    wCycA.addExport("ghostA", impGhostFromB, modCycB);
    wCycA.addDecl("realA", "realA", DECL_GLOBAL);

    const wCycB = WorkSeg.createEmpty(modCycB);
    const impGhostFromA = wCycB.addImport(modCycA, "ghostA", IMP_VALUE);
    wCycB.addExport("*", NO_DEF, modCycA, EXP_STAR);
    wCycB.addExport("ghostB", impGhostFromA, modCycA);
    wCycB.addDecl("realB", "realB", DECL_GLOBAL);

    const cycProg1 = assembleAll([sealTir(wCycB), sealTir(wCycA)]);
    const cycProg2 = assembleAll([sealTir(wCycA), sealTir(wCycB)]);
    assert.deepEqual(cycProg1.initOrder, [modCycB, modCycA]);
    assert.deepEqual(cycProg2.initOrder, cycProg1.initOrder);
    assert.equal(cycProg1.decls.resolveExport(modCycA, "ghostA"), undefined);
    assert.equal(cycProg1.decls.resolveExport(modCycB, "nonExistent"), undefined);
  });

  it("2. builds cross-module generic FrozenClassHierarchy with private/#private field slots, vtableSlots, and isSubtypeOf", () => {
    const modBase = makeModuleKey("pkg", "base.ts");
    const modMid = makeModuleKey("pkg", "reexport.ts");
    const modChild = makeModuleKey("app", "child.ts");

    const baseDef = makeDefKey(modBase, "Base");
    const childDef = makeDefKey(modChild, "Child");
    const hasIdIfaceDef = makeDefKey(modBase, "HasId");

    // ---- module 1 (pkg:base.ts): Base<T> with public / protected / private / #private fields and virtual methods ----
    const { work: wBase, tt: tBase, num: bNum, str: bStr, bool: bBool } = tirFixture(modBase);
    const tpT = tBase.internTParam(baseDef, 0, "T");
    const baseSelfTy = tBase.internClass(baseDef, [tpT]);
    const describeFnTy = tBase.internFunc([{ params: [], returnType: bStr }]);
    const getValFnTy = tBase.internFunc([{ params: [], returnType: tpT }]);

    const baseClsRef = wBase.addDecl("Base", "Base", DECL_CLASS, baseSelfTy);
    declareVariance(wBase, baseClsRef, [VARIANCE_INVARIANT]);
    wBase.addDecl("Base.id", "id", DECL_FIELD, bNum, DECL_FLAG_READONLY, 0, ownerOf(wBase, "Base"));                 // slot 0: public readonly
    wBase.addDecl("Base.label", "label", DECL_FIELD, tpT, DECL_FLAG_PROTECTED, 0, ownerOf(wBase, "Base"));           // slot 1: protected
    wBase.addDecl("Base.secret", "secret", DECL_FIELD, bNum, DECL_FLAG_PRIVATE, 0, ownerOf(wBase, "Base"));          // slot 2: private
    wBase.addDecl("Base.#token", "#token", DECL_FIELD, bBool, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wBase, "Base"));    // slot 3: #private
    wBase.addDecl("Base.constructor", "constructor", DECL_CTOR, NO_TYPE, 0, 0, ownerOf(wBase, "Base"));
    wBase.addDecl("Base.describe", "describe", DECL_METHOD, describeFnTy, 0, 0, ownerOf(wBase, "Base"));                // vtable 0
    wBase.addDecl("Base.getValue", "getValue", DECL_METHOD, getValFnTy, 0, 0, ownerOf(wBase, "Base"));                  // vtable 1
    wBase.addDecl("Base.#helper", "#helper", DECL_METHOD, describeFnTy, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wBase, "Base")); // non-virtual #private
    const baseBody = emitHeadSlice(wBase, TK_CLASS_DECL, NO_TYPE, baseClsRef, [NO_NODE]);
    wBase.setDeclBody(baseClsRef, baseBody);
    wBase.addExport("Base", baseClsRef);

    // an interface HasId { readonly id: number } declared in the same module
    const hasIdShapeTy = tBase.internObject({
      members: [{ name: "id", type: bNum, flags: MEM_READONLY }],
    });
    wBase.addDecl("HasId", "HasId", DECL_IFACE, hasIdShapeTy);
    const segBase = sealTir(wBase, tBase);

    // ---- module 2 (pkg:reexport.ts): renaming re-export Base -> ExportedBase ----
    const wMid = WorkSeg.createEmpty(modMid);
    const impBaseInMid = wMid.addImport(modBase, "Base", IMP_CLASS);
    wMid.addExport("ExportedBase", impBaseInMid, modBase);
    const segMid = sealTir(wMid);

    // ---- module 3 (app:child.ts): Child<U> extends ExportedBase<U>, redeclaring its own private secret and #token ----
    const { work: wChild, tt: tChild, num: cNum, str: cStr } = tirFixture(modChild);
    const tpU = tChild.internTParam(childDef, 0, "U");
    const childSelfTy = tChild.internClass(childDef, [tpU]);
    // note: this base reference goes through the re-export alias pkg:reexport.ts#ExportedBase and must be normalized to pkg:base.ts#Base
    const superBaseOfU = tChild.internClass(baseDef, [tpU]);
    const childDescribeFnTy = tChild.internFunc([{ params: [], returnType: cStr }]);
    const childExtraFnTy = tChild.internFunc([{ params: [], returnType: cNum }]);

    // also intern concrete instance types in the type table for the queries: Child<string>, Base<string>, Base<number>, HasId
    const childOfStrLocal = tChild.internClass(childDef, [cStr]);
    const baseOfStrLocal = tChild.internClass(baseDef, [cStr]);
    const baseOfNumLocal = tChild.internClass(baseDef, [cNum]);
    const hasIdIfaceLocal = tChild.internIface(hasIdIfaceDef, []);
    const roViewStructLocal = tChild.internObject({
      members: [
        { name: "id", type: cNum, flags: MEM_READONLY },
        { name: "payload", type: cStr, flags: MEM_READONLY },
      ],
    });

    const impExportedBase = wChild.addImport(modMid, "ExportedBase", IMP_CLASS, superBaseOfU);
    wChild.addBind("ExportedBase", superBaseOfU, BIND_IMPORT, impExportedBase);
    const superExprNode = emitNone(wChild, HK_THIS, superBaseOfU);

    const childClsRef = wChild.addDecl("Child", "Child", DECL_CLASS, childSelfTy);
    declareVariance(wChild, childClsRef, [VARIANCE_INVARIANT]);
    wChild.addDecl("Child.@super", "", DECL_SUPER, superBaseOfU, 0, 0, ownerOf(wChild, "Child")); // the base class and arguments come only from DECL_SUPER
    // the subclass declares private secret and #token of the same names: they must not overwrite base slots 2 and 3 and take slots 4 and 5
    wChild.addDecl("Child.secret", "secret", DECL_FIELD, cStr, DECL_FLAG_PRIVATE, 0, ownerOf(wChild, "Child"));             // slot 4
    wChild.addDecl("Child.#token", "#token", DECL_FIELD, cStr, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wChild, "Child"));        // slot 5
    wChild.addDecl("Child.payload", "payload", DECL_FIELD, tpU, DECL_FLAG_READONLY, 0, ownerOf(wChild, "Child"));           // slot 6
    wChild.addDecl("Child.describe", "describe", DECL_METHOD, childDescribeFnTy, 0, 0, ownerOf(wChild, "Child"));              // overrides vtable 0!
    wChild.addDecl("Child.childOnly", "childOnly", DECL_METHOD, childExtraFnTy, 0, 0, ownerOf(wChild, "Child"));               // vtable 2
    const childBody = emitHeadSlice(wChild, TK_CLASS_DECL, NO_TYPE, childClsRef, [superExprNode]);
    wChild.setDeclBody(childClsRef, childBody);
    wChild.addExport("Child", childClsRef);
    const segChild = sealTir(wChild, tChild);

    const prog = assembleAll([segChild, segMid, segBase], { entryModule: modChild });

    // 1. inheritance across the re-exported base
    assert.equal(prog.classes.isSubclassOf(childDef, baseDef), true);
    assert.equal(prog.classes.isSubclassOf(childDef, baseDef), true);
    assert.equal(prog.classes.isSubclassOf(baseDef, childDef), false);
    assert.equal(prog.classes.getTypeParamCount(baseDef), 1);
    assert.equal(prog.classes.getTypeParamCount(childDef), 1);

    // 2. physical instance field layout (base 4 slots 0..3 + subclass 3 slots 4..6 = 7 globally unique physical slots)
    const childLayout = prog.classes.getClass(childDef);
    assert.ok(childLayout !== undefined);
    assert.equal(childLayout.fields.length, 7);

    assert.equal(prog.classes.getField(baseDef, "id")?.ordinal, 0);
    assert.equal(prog.classes.getField(baseDef, "label")?.ordinal, 1);
    assert.equal(prog.classes.getField(baseDef, "secret")?.ordinal, 2);
    assert.equal(prog.classes.getField(baseDef, "#token")?.ordinal, 3);

    assert.equal(prog.classes.getField(childDef, "id")?.ordinal, 0);
    assert.equal(prog.classes.getField(childDef, "label")?.ordinal, 1);
    assert.equal(prog.classes.getField(childDef, "secret")?.ordinal, 4);  // the subclass's own private slot 4 (no clash with base slot 2)
    assert.equal(prog.classes.getField(childDef, "#token")?.ordinal, 5);  // the subclass's own #private slot 5 (no clash with base slot 3)
    assert.equal(prog.classes.getField(childDef, `${baseDef}.secret`)?.ordinal, 2); // the qualified name reaches base private slot 2
    assert.equal(prog.classes.getField(childDef, `${baseDef}.#token`)?.ordinal, 3); // the qualified name reaches base #private slot 3
    assert.equal(prog.classes.getField(childDef, "payload")?.ordinal, 6);

    // 3. virtual table slot overrides and inheritance resolution
    const baseVtable = prog.classes.vtableSlotsOf(baseDef);
    const childVtable = prog.classes.vtableSlotsOf(childDef);
    assert.equal(baseVtable.length, 2);   // [describe@0, getValue@1] (#helper is not in the vtable)
    assert.equal(childVtable.length, 3);  // [Child.describe@0, Base.getValue@1, Child.childOnly@2]

    const resolvedDescribe = prog.classes.resolveMethod(childDef, "describe");
    assert.equal(resolvedDescribe?.vtableSlot, 0);
    assert.equal(resolvedDescribe?.ownerDef, childDef);
    assert.equal(resolvedDescribe?.declId, prog.decls.resolveDef(makeDefKey(modChild, "Child.describe")));

    const resolvedGetValue = prog.classes.resolveMethod(childDef, "getValue");
    assert.equal(resolvedGetValue?.vtableSlot, 1);
    assert.equal(resolvedGetValue?.ownerDef, baseDef);

    const resolvedPrivHelper = prog.classes.resolveMethod(baseDef, "#helper");
    assert.equal(resolvedPrivHelper?.vtableSlot, -1);
    assert.equal(resolvedPrivHelper?.isPrivate, true);

    // 4. LocalProgramTypeContext on this section's table (assembly-time index) with isSubtypeOf of hir/types/subtype.gen.ts and classifyConvert
    const ctx = localCtx(assembleProgramIndex([segChild, segMid, segBase], { entryModule: modChild }), modChild);
    const gChildStr = childOfStrLocal;
    const gBaseStr = baseOfStrLocal;
    const gBaseNum = baseOfNumLocal;
    const gHasId = hasIdIfaceLocal;
    const gRoStruct = roViewStructLocal;

    assert.equal(isSubtypeOf(ctx, gChildStr, gBaseStr), true);
    assert.equal(classifyConvert(ctx, gChildStr, gBaseStr), "widen");
    assert.equal(isSubtypeOf(ctx, gBaseStr, gChildStr), false);
    assert.equal(classifyConvert(ctx, gBaseStr, gChildStr), "check");
    assert.equal(isSubtypeOf(ctx, gChildStr, gBaseNum), false); // T is invariant by default (TSS1035)
    assert.equal(isSubtypeOf(ctx, gChildStr, gHasId), true);    // class <: interface
    assert.equal(isSubtypeOf(ctx, gChildStr, gRoStruct), true); // class<string> <: { readonly id: number; readonly payload: string }

    // 5. illegal cyclic class inheritance is detected (A extends B, B extends A -> ClassHierarchyCycleError)
    const cycMod = makeModuleKey("app", "bad_cycle.ts");
    const wBad = WorkSeg.createEmpty(cycMod);
    const tBad = new TypeTable();
    const badADef = makeDefKey(cycMod, "A");
    const badBDef = makeDefKey(cycMod, "B");
    const tyBadA = tBad.internClass(badADef, []);
    const tyBadB = tBad.internClass(badBDef, []);
    const refA = wBad.addDecl("A", "A", DECL_CLASS, tyBadA);
    const refB = wBad.addDecl("B", "B", DECL_CLASS, tyBadB);
    wBad.addDecl("A.@super", "", DECL_SUPER, tyBadB, 0, 0, ownerOf(wBad, "A"));
    wBad.addDecl("B.@super", "", DECL_SUPER, tyBadA, 0, 0, ownerOf(wBad, "B"));
    wBad.setDeclBody(refA, emitHeadSlice(wBad, TK_CLASS_DECL, NO_TYPE, refA, [emitNone(wBad, HK_THIS, tyBadB)]));
    wBad.setDeclBody(refB, emitHeadSlice(wBad, TK_CLASS_DECL, NO_TYPE, refB, [emitNone(wBad, HK_THIS, tyBadA)]));
    const segBad = sealTir(wBad, tBad);

    assert.throws(
      () => assembleAll([segBad]),
      (err) => err instanceof ClassHierarchyCycleError && err.cycle.length >= 2,
    );
  });

  it("3. merges cross-module isomorphic anonymous recursive structural types into one ProgramTypeId via Int32Array bisimulation", () => {
    const modA = makeModuleKey("app", "list_a.ts");
    const modB = makeModuleKey("app", "list_b.ts");
    const modC = makeModuleKey("app", "list_diff.ts");

    // module A: intern number/null first, then the self-recursive Node = { val: number; next: Node | null } and the mutually recursive Even <-> Odd
    const tA = new TypeTable();
    const aNum = tA.internNumber();
    const aNull = tA.internNull();
    const aNodeSlot = tA.reserveSlot();
    const aNodeOrNull = tA.internUnion([aNodeSlot, aNull]);
    tA.fillSlot(aNodeSlot, {
      tag: 16 /* TY_OBJECT */,
      members: [
        { name: "val", type: aNum, flags: 0, sym: 0 },
        { name: "next", type: aNodeOrNull, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const aEvenTag = tA.internLitString("even");
    const aOddTag = tA.internLitString("odd");
    const aEvenSlot = tA.reserveSlot();
    const aOddSlot = tA.reserveSlot();
    const aOddOrNull = tA.internUnion([aOddSlot, aNull]);
    const aEvenOrNull = tA.internUnion([aNull, aEvenSlot]);
    tA.fillSlot(aEvenSlot, {
      tag: 16,
      members: [
        { name: "kind", type: aEvenTag, flags: MEM_READONLY, sym: 0 },
        { name: "next", type: aOddOrNull, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    tA.fillSlot(aOddSlot, {
      tag: 16,
      members: [
        { name: "kind", type: aOddTag, flags: MEM_READONLY, sym: 0 },
        { name: "next", type: aEvenOrNull, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    const aNomNode = tA.internClass(makeDefKey(modA, "NominalNode"), []);

    const wA = WorkSeg.createEmpty(modA);
    wA.addDecl("NominalNode", "NominalNode", DECL_CLASS, aNomNode);
    const segA = sealTir(wA, tA);

    // module B: pad with many unrelated types to shuffle LocalTypeId order, then build isomorphic Node and Even <-> Odd independently
    const tB = new TypeTable();
    tB.internString();
    tB.internBoolean();
    tB.internBigInt();
    tB.internTuple([{ kind: TUP_REQ, type: tB.internString() }], true);

    const bNodeSlot = tB.reserveSlot();
    const bNull = tB.internNull();
    // pass the union arms in reverse [bNull, bNodeSlot]
    const bNodeOrNull = tB.internUnion([bNull, bNodeSlot]);
    const bNum = tB.internNumber();
    tB.fillSlot(bNodeSlot, {
      tag: 16,
      members: [
        { name: "val", type: bNum, flags: 0, sym: 0 },
        { name: "next", type: bNodeOrNull, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    // take the Odd slot before the Even slot so the relative LocalTypeId order is the reverse of module A
    const bOddSlot = tB.reserveSlot();
    const bEvenSlot = tB.reserveSlot();
    const bOddTag = tB.internLitString("odd");
    const bEvenTag = tB.internLitString("even");
    tB.fillSlot(bOddSlot, {
      tag: 16,
      members: [
        { name: "kind", type: bOddTag, flags: MEM_READONLY, sym: 0 },
        { name: "next", type: tB.internUnion([bEvenSlot, bNull]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    tB.fillSlot(bEvenSlot, {
      tag: 16,
      members: [
        { name: "kind", type: bEvenTag, flags: MEM_READONLY, sym: 0 },
        { name: "next", type: tB.internUnion([bNull, bOddSlot]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    const bNomNode = tB.internClass(makeDefKey(modB, "NominalNode"), []);

    const wB = WorkSeg.createEmpty(modB);
    wB.addDecl("NominalNode", "NominalNode", DECL_CLASS, bNomNode);
    const segB = sealTir(wB, tB);

    // module C: non-isomorphic recursive types (val is string, different member declaration order and readonly modifiers)
    const tC = new TypeTable();
    const cStr = tC.internString();
    const cNum = tC.internNumber();
    const cNull = tC.internNull();

    const cStrNode = tC.reserveSlot();
    tC.fillSlot(cStrNode, {
      tag: 16,
      members: [
        { name: "val", type: cStr, flags: 0, sym: 0 },
        { name: "next", type: tC.internUnion([cStrNode, cNull]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const cReorderedNode = tC.reserveSlot();
    tC.fillSlot(cReorderedNode, {
      tag: 16,
      members: [
        { name: "next", type: tC.internUnion([cReorderedNode, cNull]), flags: 0, sym: 0 },
        { name: "val", type: cNum, flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const cReadonlyNode = tC.reserveSlot();
    tC.fillSlot(cReadonlyNode, {
      tag: 16,
      members: [
        { name: "val", type: cNum, flags: MEM_READONLY, sym: 0 },
        { name: "next", type: tC.internUnion([cReadonlyNode, cNull]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const segC = sealTir(WorkSeg.createEmpty(modC), tC);

    assert.notEqual(aNodeSlot, bNodeSlot); // LocalTypeIds differ within sections
    const prog = assembleAll([segA, segB, segC]);

    const gNodeA = prog.types.toGlobalType(modA, aNodeSlot);
    const gNodeB = prog.types.toGlobalType(modB, bNodeSlot);
    const gUnionA = prog.types.toGlobalType(modA, aNodeOrNull);
    const gUnionB = prog.types.toGlobalType(modB, bNodeOrNull);
    const gEvenA = prog.types.toGlobalType(modA, aEvenSlot);
    const gEvenB = prog.types.toGlobalType(modB, bEvenSlot);
    const gOddA = prog.types.toGlobalType(modA, aOddSlot);
    const gOddB = prog.types.toGlobalType(modB, bOddSlot);

    // isomorphic self-recursive and mutually recursive structural types must merge into the same ProgramTypeId
    assert.ok(gNodeA > 0);
    assert.equal(gNodeA, gNodeB);
    assert.equal(gUnionA, gUnionB);
    assert.equal(gEvenA, gEvenB);
    assert.equal(gOddA, gOddB);
    assert.notEqual(gEvenA, gOddA);

    // non-isomorphic recursive structures and different nominal classes must stay distinct
    const gStrNodeC = prog.types.toGlobalType(modC, cStrNode);
    const gReorderedC = prog.types.toGlobalType(modC, cReorderedNode);
    const gReadonlyC = prog.types.toGlobalType(modC, cReadonlyNode);
    const gNomA = prog.types.toGlobalType(modA, aNomNode);
    const gNomB = prog.types.toGlobalType(modB, bNomNode);

    assert.notEqual(gNodeA, gStrNodeC);
    assert.notEqual(gNodeA, gReorderedC);
    assert.notEqual(gNodeA, gReadonlyC);
    assert.notEqual(gNomA, gNomB);

    // the self-references of the merged global recursive node are consistent
    const mergedEntry = prog.types.getType(gNodeA);
    assert.equal(mergedEntry?.tag, 16);
    assert.equal(mergedEntry.members[1]?.type, gUnionA);
  });

  it("4. supports --watch: the index describes this round, final assembly interns only the dirty module's types on the previous pool", () => {
    const modStd = makeModuleKey("std", "core.ts");
    const modLib = makeModuleKey("app", "lib.ts");
    const modEntry = makeModuleKey("app", "entry.ts");

    // std module: basic types and the recursive structure Rec = { v: number; next: Rec | null }
    const tStd = new TypeTable();
    const sNum = tStd.internNumber();
    const sStr = tStd.internString();
    const sNull = tStd.internNull();
    const sArrStr = tStd.internArray(sStr);
    const sRec = tStd.reserveSlot();
    tStd.fillSlot(sRec, {
      tag: 16,
      members: [
        { name: "v", type: sNum, flags: 0, sym: 0 },
        { name: "next", type: tStd.internUnion([sRec, sNull]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    const wStd = WorkSeg.createEmpty(modStd);
    const stdHelperRef = wStd.addDecl("stdHelper", "stdHelper", DECL_FUNC, sNum);
    wStd.addExport("stdHelper", stdHelperRef);
    const segStd = sealTir(wStd, tStd);

    // lib module: defines a class Widget
    const tLib = new TypeTable();
    const widgetDef = makeDefKey(modLib, "Widget");
    const widgetTy = tLib.internClass(widgetDef, []);
    const wLib = WorkSeg.createEmpty(modLib);
    const widgetRef = wLib.addDecl("Widget", "Widget", DECL_CLASS, widgetTy);
    wLib.addDecl("Widget.count", "count", DECL_FIELD, tLib.internNumber(), 0, 0, ownerOf(wLib, "Widget"));
    wLib.addExport("Widget", widgetRef);
    const segLib = sealTir(wLib, tLib);

    // entry module v1
    const tEntry1 = new TypeTable();
    const e1Num = tEntry1.internNumber();
    const e1Str = tEntry1.internString();
    const e1Widget = tEntry1.internClass(widgetDef, []);
    const wEntry1 = WorkSeg.createEmpty(modEntry);
    wEntry1.addImport(modStd, "stdHelper", IMP_FUNC, e1Num);
    wEntry1.addImport(modLib, "Widget", IMP_CLASS, e1Widget);
    const mainRef1 = wEntry1.addDecl("main", "main", DECL_FUNC, e1Str);
    wEntry1.addExport("main", mainRef1);
    const segEntry1 = sealTir(wEntry1, tEntry1);

    const prevIndex = assembleProgramIndex([segStd, segLib, segEntry1], { entryModule: modEntry });
    const prevProg = assembleProgram([segStd, segLib, segEntry1], prevIndex);
    const basePoolSize = prevProg.types.size;
    const gNumBase = prevProg.types.toGlobalType(modStd, sNum);
    const gArrStrBase = prevProg.types.toGlobalType(modStd, sArrStr);
    const gRecBase = prevProg.types.toGlobalType(modStd, sRec);
    const gWidgetBase = prevProg.types.toGlobalType(modLib, widgetTy);

    // simulate a --watch hot save: only the function bodies of entry.ts changed (declHash unchanged), two new local types added, existing types and the isomorphic recursive cycle Rec reused
    const tEntry2 = new TypeTable();
    const e2Str = tEntry2.internString();
    const e2Num = tEntry2.internNumber();
    const e2Bool = tEntry2.internBoolean(); // new basic type boolean
    const e2ArrStr = tEntry2.internArray(e2Str); // string[] already in the base
    const e2Widget = tEntry2.internClass(widgetDef, []); // Widget already in the base
    const e2NewLocalObj = tEntry2.internObject({
      members: [
        { name: "tempHits", type: e2Num },
        { name: "ok", type: e2Bool },
      ],
    }); // a new local structural object
    const e2Null = tEntry2.internNull();
    const e2Rec = tEntry2.reserveSlot();
    tEntry2.fillSlot(e2Rec, {
      tag: 16,
      members: [
        { name: "v", type: e2Num, flags: 0, sym: 0 },
        { name: "next", type: tEntry2.internUnion([e2Null, e2Rec]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    }); // recursive type isomorphic to the one in std: must hit the existing gRecBase, not allocate again

    const wEntry2 = WorkSeg.createEmpty(modEntry);
    wEntry2.addImport(modStd, "stdHelper", IMP_FUNC, e2Num);
    wEntry2.addImport(modLib, "Widget", IMP_CLASS, e2Widget);
    const mainRef2 = wEntry2.addDecl("main", "main", DECL_FUNC, e2Str);
    wEntry2.addExport("main", mainRef2);
    const segEntry2 = sealTir(wEntry2, tEntry2);

    const nextIndex = assembleProgramIndex([segStd, segLib, segEntry2], { entryModule: modEntry }, prevIndex);
    const nextProg = assembleProgram([segStd, segLib, segEntry2], nextIndex, undefined, {
      program: prevProg,
      index: prevIndex,
      dirty: new Set([modEntry]),
    });

    // 1. the index is computed over these sections, byte-identical to a build without a previous round; the facts reachability reads are unchanged
    const coldIndex = assembleProgramIndex([segStd, segLib, segEntry2], { entryModule: modEntry });
    assert.deepEqual(viewUint8(nextIndex.sharedBacking(false)), viewUint8(coldIndex.sharedBacking(false)));
    assert.ok(nextIndex.sameReachabilityFacts(prevIndex));
    assert.equal(nextIndex.typesOf(modEntry), segEntry2.types);

    // 2. the localToGlobal Int32Array of unchanged modules is reused by reference with no copy, and prevProg.types stays immutable
    assert.equal(prevProg.types.size, basePoolSize);
    assert.equal(nextProg.types.localToGlobalMapOf(modStd), prevProg.types.localToGlobalMapOf(modStd));
    assert.equal(nextProg.types.localToGlobalMapOf(modLib), prevProg.types.localToGlobalMapOf(modLib));

    // 3. existing types in the dirty module (including the recursive Rec) hit their base ProgramTypeId exactly; only the new boolean and { tempHits, ok } get new ids
    assert.equal(nextProg.types.toGlobalType(modEntry, e2Num), gNumBase);
    assert.equal(nextProg.types.toGlobalType(modEntry, e2ArrStr), gArrStrBase);
    assert.equal(nextProg.types.toGlobalType(modEntry, e2Widget), gWidgetBase);
    assert.equal(nextProg.types.toGlobalType(modEntry, e2Rec), gRecBase);

    const gNewBool = nextProg.types.toGlobalType(modEntry, e2Bool);
    const gNewObj = nextProg.types.toGlobalType(modEntry, e2NewLocalObj);
    assert.ok(gNewBool > basePoolSize);
    assert.ok(gNewObj > basePoolSize);
    assert.equal(nextProg.types.size, basePoolSize + 2);
    assert.equal(nextProg.types.getType(gNewObj)?.tag, 16);
  });

  it("5. packs AssembledProgram into 8B-aligned SharedArrayBuffer and restores 100% equivalent zero-copy view via fromBacking", () => {
    const modBase = makeModuleKey("core", "animal.ts");
    const modBarrel = makeModuleKey("core", "index.ts");
    const modApp = makeModuleKey("app", "zoo.ts");

    const animalDef = makeDefKey(modBase, "Animal");
    const dogDef = makeDefKey(modApp, "Dog");
    const namedIfaceDef = makeDefKey(modBase, "Named");

    // core:animal.ts
    const tBase = new TypeTable();
    const bStr = tBase.internString();
    const bNum = tBase.internNumber();
    const bNull = tBase.internNull();
    const tpA = tBase.internTParam(animalDef, 0, "T");
    const animalSelf = tBase.internClass(animalDef, [tpA]);
    const speakFn = tBase.internFunc([{ params: [], returnType: tpA }]);
    const namedShape = tBase.internObject({
      members: [{ name: "name", type: bStr, flags: MEM_READONLY }],
    });
    const recTag = tBase.reserveSlot();
    tBase.fillSlot(recTag, {
      tag: 16,
      members: [
        { name: "id", type: bNum, flags: 0, sym: 0 },
        { name: "parent", type: tBase.internUnion([recTag, bNull]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const wBase = WorkSeg.createEmpty(modBase);
    const animalRef = wBase.addDecl("Animal", "Animal", DECL_CLASS, animalSelf);
    declareVariance(wBase, animalRef, [VARIANCE_INVARIANT]);
    wBase.addDecl("Animal.name", "name", DECL_FIELD, bStr, DECL_FLAG_READONLY, 0, ownerOf(wBase, "Animal"));
    wBase.addDecl("Animal.#dna", "#dna", DECL_FIELD, bNum, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wBase, "Animal"));
    wBase.addDecl("Animal.speak", "speak", DECL_METHOD, speakFn, 0, 0, ownerOf(wBase, "Animal"));
    wBase.addDecl("Named", "Named", DECL_IFACE, namedShape);
    wBase.setDeclBody(animalRef, emitHeadSlice(wBase, TK_CLASS_DECL, NO_TYPE, animalRef, [NO_NODE]));
    wBase.addExport("Animal", animalRef);
    const segBase = sealTir(wBase, tBase);

    // core:index.ts (export * barrel)
    const wBarrel = WorkSeg.createEmpty(modBarrel);
    wBarrel.addExport("*", NO_DEF, modBase, EXP_STAR);
    const segBarrel = sealTir(wBarrel);

    // app:zoo.ts (Dog<U> extends Animal<U> via core:index.ts#Animal)
    const tApp = new TypeTable();
    const aStr = tApp.internString();
    const aNum = tApp.internNumber();
    const aNull = tApp.internNull();
    const tpU = tApp.internTParam(dogDef, 0, "U");
    const dogSelf = tApp.internClass(dogDef, [tpU]);
    const superAnimalU = tApp.internClass(animalDef, [tpU]);
    const dogSpeakFn = tApp.internFunc([{ params: [], returnType: tpU }]);

    const dogStrLocal = tApp.internClass(dogDef, [aStr]);
    const animalStrLocal = tApp.internClass(animalDef, [aStr]);
    const animalNumLocal = tApp.internClass(animalDef, [aNum]);
    const namedIfaceLocal = tApp.internIface(namedIfaceDef, []);
    const recTagApp = tApp.reserveSlot();
    tApp.fillSlot(recTagApp, {
      tag: 16,
      members: [
        { name: "id", type: aNum, flags: 0, sym: 0 },
        { name: "parent", type: tApp.internUnion([aNull, recTagApp]), flags: 0, sym: 0 },
      ],
      callSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });

    const wApp = WorkSeg.createEmpty(modApp);
    wApp.addImport(modBarrel, "Animal", IMP_CLASS, superAnimalU);
    const dogRef = wApp.addDecl("Dog", "Dog", DECL_CLASS, dogSelf);
    declareVariance(wApp, dogRef, [VARIANCE_INVARIANT]);
    wApp.addDecl("Dog.@super", "", DECL_SUPER, superAnimalU, 0, 0, ownerOf(wApp, "Dog"));
    wApp.addDecl("Dog.#dna", "#dna", DECL_FIELD, aStr, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wApp, "Dog"));
    wApp.addDecl("Dog.breed", "breed", DECL_FIELD, tpU, DECL_FLAG_READONLY, 0, ownerOf(wApp, "Dog"));
    wApp.addDecl("Dog.speak", "speak", DECL_METHOD, dogSpeakFn, 0, 0, ownerOf(wApp, "Dog"));
    wApp.setDeclBody(dogRef, emitHeadSlice(wApp, TK_CLASS_DECL, NO_TYPE, dogRef, [emitNone(wApp, HK_THIS, superAnimalU)]));
    const mainRef = wApp.addDecl("main", "main", DECL_FUNC, aNum);
    const testRef = wApp.addDecl("zooTest", "zooTest", DECL_FUNC, aNum);
    wApp.addExport("Dog", dogRef);
    wApp.addExport("main", mainRef);
    wApp.addExport("zooTest", testRef);
    const segApp = sealTir(wApp, tApp);

    const prog = assembleAll([segApp, segBarrel, segBase], { entryModule: modApp });

    // export as a SharedArrayBuffer and check magic, 8-byte alignment and backing buffer identity
    const backing = prog.sharedBacking(true);
    assert.equal(backing.buffer instanceof SharedArrayBuffer, true);
    assert.equal(backing.byteLength & 7, 0);
    assert.equal(new DataView(backing.buffer).getUint32(0, true), LPRG_MAGIC_U32);
    // a second call returns the same cached SharedArrayBuffer
    assert.equal(prog.sharedBacking(true), backing);
    const corrupt = new Uint8Array(backing.buffer).slice();
    new DataView(corrupt.buffer).setUint32(40, 8, true);
    assert.throws(() => AssembledProgram.fromBacking({ buffer: corrupt.buffer, byteOffset: 0, byteLength: corrupt.byteLength }),
      /LPRG decode: section 1 out of bounds/);


    // simulate restoring AssembledProgram with no copy from the backing received in a Worker thread
    const workerProg = AssembledProgram.fromBacking(backing);

    // a real zero-copy view: the Int32Array of localToGlobalMapOf sits directly on the same SharedArrayBuffer
    const workerAppMap = workerProg.types.localToGlobalMapOf(modApp);
    assert.ok(workerAppMap !== undefined);
    assert.equal(workerAppMap.buffer, backing.buffer);

    // 1. top-level lists are identical
    assert.deepEqual(workerProg.initOrder, prog.initOrder);
    assert.deepEqual(workerProg.entryExports, prog.entryExports);
    assert.deepEqual(workerProg.testCases, prog.testCases);

    // 2. all GlobalDeclTable entries and cross-barrel re-export lookups are identical
    assert.equal(workerProg.decls.size, prog.decls.size);
    for (let id = 1; id <= prog.decls.size; id++) {
      assert.deepEqual(workerProg.decls.getDecl(id), prog.decls.getDecl(id));
    }
    assert.equal(
      workerProg.decls.resolveExport(modBarrel, "Animal"),
      prog.decls.resolveDef(animalDef),
    );
    assert.equal(
      workerProg.decls.publicKey(makeDefKey(modBarrel, "Animal")),
      animalDef,
    );

    // 3. all field slots, vtables and base projections of FrozenClassHierarchy are identical
    assert.equal(workerProg.classes.size, prog.classes.size);
    assert.equal(workerProg.classes.isSubclassOf(dogDef, animalDef), true);
    assert.equal(workerProg.classes.isSubclassOf(animalDef, dogDef), false);
    assert.equal(workerProg.classes.getField(animalDef, "name")?.ordinal, 0);
    assert.equal(workerProg.classes.getField(animalDef, "#dna")?.ordinal, 1);
    assert.equal(workerProg.classes.getField(dogDef, "name")?.ordinal, 0);
    assert.equal(workerProg.classes.getField(dogDef, "#dna")?.ordinal, 2);
    assert.equal(workerProg.classes.getField(dogDef, `${animalDef}.#dna`)?.ordinal, 1);
    assert.equal(workerProg.classes.getField(dogDef, "breed")?.ordinal, 3);
    assert.deepEqual(workerProg.classes.resolveMethod(dogDef, "speak"), prog.classes.resolveMethod(dogDef, "speak"));

    // 4. all global types of ProgramTypePool and each module's localToGlobal are identical
    assert.equal(workerProg.types.size, prog.types.size);
    for (const mod of prog.initOrder) {
      const origArr = prog.types.localToGlobalMapOf(mod);
      const workArr = workerProg.types.localToGlobalMapOf(mod);
      assert.deepEqual(Array.from(workArr ?? []), Array.from(origArr ?? []));
    }
    for (let gid = 1; gid <= prog.types.size; gid++) {
      const pid = asProgramTypeId(gid);
      assert.deepEqual(workerProg.types.getType(pid), prog.types.getType(pid));
    }
    assert.equal(
      workerProg.types.toGlobalType(modBase, recTag),
      workerProg.types.toGlobalType(modApp, recTagApp),
    );

    // 5. subtype judgments on the assembly-time index the Worker restores (declaration table, class headers and each module's TIR section bytes) equal the original's
    const segs5 = [segApp, segBarrel, segBase];
    const index5 = assembleProgramIndex(segs5, { entryModule: modApp });
    const workerIndex = ProgramIndex.fromBacking(index5.sharedBacking(true), new Map(segs5.map((g) => [g.moduleKey, g.backing()])));
    const origCtx = localCtx(index5, modApp);
    const workCtx = localCtx(workerIndex, modApp);
    const gDogStr = dogStrLocal;
    const gAnimalStr = animalStrLocal;
    const gAnimalNum = animalNumLocal;
    const gNamed = namedIfaceLocal;

    const pairs = [
      [gDogStr, gAnimalStr, true, "widen"],
      [gAnimalStr, gDogStr, false, "check"],
      [gDogStr, gAnimalNum, false, "check"],
      [gDogStr, gNamed, true, "widen"],
      [gAnimalStr, gNamed, true, "widen"],
    ];
    for (const [sub, sup, expectedSub, expectedConv] of pairs) {
      assert.equal(isSubtypeOf(workCtx, sub, sup), expectedSub);
      assert.equal(isSubtypeOf(workCtx, sub, sup), isSubtypeOf(origCtx, sub, sup));
      assert.equal(classifyConvert(workCtx, sub, sup), expectedConv);
      assert.equal(classifyConvert(workCtx, sub, sup), classifyConvert(origCtx, sub, sup));
    }

    // also check that useShared=false, falling back to a plain ArrayBuffer, round-trips too
    const abBacking = prog.sharedBacking(false);
    assert.equal(abBacking.buffer instanceof ArrayBuffer, true);
    const abProg = AssembledProgram.fromBacking(abBacking);
    assert.equal(abProg.types.size, prog.types.size);
    const abIndex = ProgramIndex.fromBacking(index5.sharedBacking(false), new Map(segs5.map((g) => [g.moduleKey, g.backing()])));
    assert.equal(isSubtypeOf(localCtx(abIndex, modApp), gDogStr, gAnimalStr), true);
  });

  it("6. handles diamond vs ambiguous export * and compound generic superclass projection across SAB roundtrip", () => {
    const modRoot = makeModuleKey("pkg", "root.ts");
    const modLeft = makeModuleKey("pkg", "left.ts");
    const modRight = makeModuleKey("pkg", "right.ts");
    const modTop = makeModuleKey("app", "top.ts");

    const gridDef = makeDefKey(modRoot, "Grid");
    const matrixDef = makeDefKey(modTop, "Matrix");

    // pkg:root.ts: exports shared and declares the generic base class Grid<E>
    const tRoot = new TypeTable();
    const tpE = tRoot.internTParam(gridDef, 0, "E");
    const gridSelf = tRoot.internClass(gridDef, [tpE]);
    const wRoot = WorkSeg.createEmpty(modRoot);
    const sharedRef = wRoot.addDecl("shared", "shared", DECL_GLOBAL, tRoot.internNumber());
    const gridRef = wRoot.addDecl("Grid", "Grid", DECL_CLASS, gridSelf);
    declareVariance(wRoot, gridRef, [VARIANCE_INVARIANT]);
    wRoot.setDeclBody(gridRef, emitHeadSlice(wRoot, TK_CLASS_DECL, NO_TYPE, gridRef, [NO_NODE]));
    wRoot.addExport("shared", sharedRef);
    wRoot.addExport("Grid", gridRef);
    const segRoot = sealTir(wRoot, tRoot);

    // pkg:left.ts: export * from pkg:root.ts plus its own export clash
    const wLeft = WorkSeg.createEmpty(modLeft);
    wLeft.addExport("*", NO_DEF, modRoot, EXP_STAR);
    const leftClash = wLeft.addDecl("clash", "clash", DECL_GLOBAL);
    wLeft.addExport("clash", leftClash);
    const segLeft = sealTir(wLeft);

    // pkg:right.ts: export * from pkg:root.ts plus its own different declaration clash
    const wRight = WorkSeg.createEmpty(modRight);
    wRight.addExport("*", NO_DEF, modRoot, EXP_STAR);
    const rightClash = wRight.addDecl("clash", "clash", DECL_GLOBAL);
    wRight.addExport("clash", rightClash);
    const segRight = sealTir(wRight);

    // app:top.ts: export * from both left and right, and declares Matrix<T> extends Grid<Array<T>>
    const tTop = new TypeTable();
    const topNum = tTop.internNumber();
    const topStr = tTop.internString();
    const tpT = tTop.internTParam(matrixDef, 0, "T");
    const matrixSelf = tTop.internClass(matrixDef, [tpT]);
    const superGridArrT = tTop.internClass(gridDef, [tTop.internArray(tpT)]);
    const matrixNumLocal = tTop.internClass(matrixDef, [topNum]);
    const gridArrNumLocal = tTop.internClass(gridDef, [tTop.internArray(topNum)]);
    const gridArrStrLocal = tTop.internClass(gridDef, [tTop.internArray(topStr)]);

    const wTop = WorkSeg.createEmpty(modTop);
    wTop.addExport("*", NO_DEF, modLeft, EXP_STAR);
    wTop.addExport("*", NO_DEF, modRight, EXP_STAR);
    wTop.addImport(modLeft, "Grid", IMP_CLASS, superGridArrT);
    const matrixRef = wTop.addDecl("Matrix", "Matrix", DECL_CLASS, matrixSelf);
    declareVariance(wTop, matrixRef, [VARIANCE_INVARIANT]);
    wTop.addDecl("Matrix.@super", "", DECL_SUPER, superGridArrT, 0, 0, ownerOf(wTop, "Matrix"));
    wTop.setDeclBody(matrixRef, emitHeadSlice(wTop, TK_CLASS_DECL, NO_TYPE, matrixRef, [emitNone(wTop, HK_THIS, superGridArrT)]));
    wTop.addExport("Matrix", matrixRef);
    const segTop = sealTir(wTop, tTop);

    const prog = assembleAll([segTop, segLeft, segRight, segRoot], { entryModule: modTop });

    // a diamond export * of one origin must merge to pkg:root.ts#shared; a same-name clash of different origins must return undefined as ESM ambiguity
    assert.equal(
      prog.decls.resolveExport(modTop, "shared"),
      prog.decls.resolveDef(makeDefKey(modRoot, "shared")),
    );
    assert.equal(prog.decls.resolveExport(modTop, "clash"), undefined);

    // compound generic base argument projection: Matrix<number> <: Grid<Array<number>> (on the original and after zero-copy restore from SAB)
    const segs6 = [segTop, segLeft, segRight, segRoot];
    const index6 = assembleProgramIndex(segs6, { entryModule: modTop });
    const tir6 = new Map(segs6.map((g) => [g.moduleKey, g.backing()]));
    for (const ix of [index6, ProgramIndex.fromBacking(index6.sharedBacking(true), tir6)]) {
      const ctx = localCtx(ix, modTop);
      assert.equal(isSubtypeOf(ctx, matrixNumLocal, gridArrNumLocal), true);
      assert.equal(isSubtypeOf(ctx, matrixNumLocal, gridArrStrLocal), false);
    }
  });

  it("6b. layers of modules that each re-export both of the layer below are asked once each", () => {
    const key = (n) => makeModuleKey("app", `${n}.ts`);
    const base = WorkSeg.createEmpty(key("base"));
    for (const n of ["x", "y"]) base.addExport(n, base.addDecl(n, n, DECL_GLOBAL));
    const segs = [sealTir(base)];
    for (let i = 0; i < 60; i++) {
      for (const side of ["a", "b"]) {
        const seg = WorkSeg.createEmpty(key(side + i));
        for (const from of i === 0 ? ["base"] : [`a${i - 1}`, `b${i - 1}`]) seg.addExport("*", NO_DEF, key(from), EXP_STAR);
        // another `y` halfway up one side: ambiguous wherever both sides meet
        if (i === 30 && side === "b") seg.addExport("y", seg.addDecl("y", "y", DECL_GLOBAL));
        segs.push(sealTir(seg));
      }
    }
    const { decls } = assembleAll(segs, { entryModule: key("a59") });
    assert.equal(decls.resolveExport(key("a59"), "x"), decls.resolveDef(makeDefKey(key("base"), "x")));
    assert.equal(decls.resolveExport(key("b30"), "y"), decls.resolveDef(makeDefKey(key("b30"), "y")));
    assert.equal(decls.resolveExport(key("a30"), "y"), decls.resolveDef(makeDefKey(key("base"), "y")));
    assert.equal(decls.resolveExport(key("a59"), "y"), undefined);
  });

  it("7. deduplicates cross-module callable TY_OBJECT (② compound components) across bisimulation and SAB roundtrip", () => {
    const modUi = makeModuleKey("ui", "button.ts");
    const modPage = makeModuleKey("app", "page.ts");

    const tUi = new TypeTable();
    const uStr = tUi.internString();
    const uNum = tUi.internNumber();
    const uGroupFn = tUi.internFunc([{ params: [{ name: "n", type: uNum }], returnType: uStr }]);
    const uButtonComp = tUi.internObject({
      members: [{ name: "Group", type: uGroupFn, flags: MEM_READONLY }],
      callSignatures: [{ params: [{ name: "label", type: uStr }], returnType: uStr }],
    });
    const uNonCallableGroup = tUi.internObject({
      members: [{ name: "Group", type: uGroupFn, flags: MEM_READONLY }],
    });
    const segUi = sealTir(WorkSeg.createEmpty(modUi), tUi);

    const tPage = new TypeTable();
    tPage.internBoolean();
    const pNum = tPage.internNumber();
    const pStr = tPage.internString();
    const pGroupFn = tPage.internFunc([{ params: [{ name: "n", type: pNum }], returnType: pStr }]);
    const pPlainFn = tPage.internFunc([{ params: [{ name: "label", type: pStr }], returnType: pStr }]);
    const pButtonComp = tPage.internObject({
      members: [{ name: "Group", type: pGroupFn, flags: MEM_READONLY }],
      callSignatures: [{ params: [{ name: "label", type: pStr }], returnType: pStr }],
    });
    const segPage = sealTir(WorkSeg.createEmpty(modPage), tPage);

    const prog = assembleAll([segPage, segUi], { entryModule: modPage });
    const gUiBtn = prog.types.toGlobalType(modUi, uButtonComp);
    const gPageBtn = prog.types.toGlobalType(modPage, pButtonComp);
    const gNonCall = prog.types.toGlobalType(modUi, uNonCallableGroup);

    assert.equal(gUiBtn, gPageBtn);
    assert.notEqual(gUiBtn, gNonCall);

    const workerProg = AssembledProgram.fromBacking(prog.sharedBacking(true));
    assert.deepEqual(workerProg.types.getType(gUiBtn), prog.types.getType(gUiBtn));
    assert.equal(workerProg.types.getType(gUiBtn).callSignatures.length, 1);
    // cross-module subtype: the types of module ui are judged after importing page's section table on demand
    const index7 = assembleProgramIndex([segPage, segUi], { entryModule: modPage });
    const ctx7 = localCtx(index7, modPage);
    const lUiBtn = ctx7.importType(modUi, uButtonComp);
    const lNonCall = ctx7.importType(modUi, uNonCallableGroup);
    assert.equal(lUiBtn, pButtonComp);
    assert.equal(isSubtypeOf(ctx7, lUiBtn, pPlainFn), true);
    assert.equal(isSubtypeOf(ctx7, lUiBtn, lNonCall), true);
    assert.equal(isSubtypeOf(ctx7, lNonCall, lUiBtn), false);
  });

  it("8. keeps a base class that is not in the class table (lib / ambient) across the LPRG round trip", () => {
    const mod = makeModuleKey("app", "bytes.ts");
    const libDef = makeDefKey(makeModuleKey("std", "lib/lib.es5.d.ts"), "Uint8Array");
    const subDef = makeDefKey(mod, "PoisonBytes");
    const t = new TypeTable();
    const libTy = t.internClass(libDef, []);
    const subTy = t.internClass(subDef, []);
    const w = WorkSeg.createEmpty(mod);
    w.addDecl("PoisonBytes", "PoisonBytes", DECL_CLASS, subTy);
    w.addDecl("PoisonBytes.@super", "", DECL_SUPER, libTy, 0, 0, ownerOf(w, "PoisonBytes"));
    const seg = sealTir(w, t);
    const index = assembleProgramIndex([seg]);
    assert.equal(index.classes.getClass(subDef)?.superDef, libDef);
    const back = ProgramIndex.fromBacking(index.sharedBacking(false), new Map([[mod, seg.backing()]]));
    assert.deepEqual(back.classes.getClass(subDef)?.ancestorChain, [libDef]);
    assert.equal(back.classes.getClass(subDef)?.superDef, libDef);
  });

  it("an instantiated interface whose member is a recursive alias closes over the instance", () => {
    const mod = makeModuleKey("app", "tree.ts");
    const boxDef = makeDefKey(mod, "Box");
    const { work, tt, str } = tirFixture(mod);
    // type Tree<T> = T | Tree<T>[]; interface Box<T> { tree: Tree<T> }
    const tree = (leaf) => {
      const slot = tt.reserveSlot();
      return tt.fillSlot(slot, tt.getType(tt.internUnion([leaf, tt.internArray(slot)])));
    };
    const box = (leaf) => tt.internObject({ members: [{ name: "tree", type: tree(leaf) }] });
    declareVariance(work, work.addDecl("Box", "Box", DECL_IFACE, box(tt.internTParam(boxDef, 0, "T"))), [VARIANCE_INVARIANT]);
    const boxOfString = box(str);
    const seg = sealTir(work, tt);

    const ctx = localCtx(assembleProgramIndex([seg], { entryModule: mod }), mod);
    const instance = ctx.expandIface(boxDef, [str]);
    assert.equal(isSubtypeOf(ctx, instance, boxOfString), true, "Tree<string> nests Tree<string>, not the template Tree<T>");
    assert.equal(isSubtypeOf(ctx, boxOfString, instance), true);
  });

  it("evalRequests relies solely on structured SEC_IMPORTS records and never guesses from string literals", async () => {
    const { evalRequests } = await import("../src/fe/assemble/module-order.ts");
    const modMain = makeModuleKey("app", "entry.ts");
    const modDyn = makeModuleKey("app", "dyn.ts");
    const modUnlinked = makeModuleKey("app", "unlinked.ts");
    const { work: wMain, tt: tMain } = tirFixture(modMain);
    const dynRef = wMain.addImport(modDyn, "*", IMP_VALUE);
    const tb = createTirBuilder(wMain);
    wMain.addRoot(tb.exprStmt(tb.dynamicImport(tMain.internUnknown(), tb.litStr(tMain.internString(), modDyn), dynRef)));
    // An unlinked dynamicImport node with DefRef 0 must NOT be guessed from its string literal
    wMain.addRoot(tb.exprStmt(tb.dynamicImport(tMain.internUnknown(), tb.litStr(tMain.internString(), modUnlinked))));
    const segMain = sealTir(wMain, tMain);
    const known = new Map([[modMain, true], [modDyn, true], [modUnlinked, true]]);
    assert.deepEqual(evalRequests(segMain, known), [modDyn]);
  });
});

import { tirFixture } from "./fixtures/hir.mjs";
import { InMemoryTypedMacroRunner, createTypedMacroRunner } from "./support/typed-macro-runner.mjs";
import { ownerOf } from "./support/decl-owner.mjs";
import { VARIANCE_INVARIANT, declareVariance } from "./support/decl-variance.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_EXPANSION,
  NO_NODE,
  NO_TYPE,
  asExpansionId,
  asExprId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  AOP_ASSIGN,
  BOP_ADD,
  BOP_MUL,
  HK_BINARY,
  HK_LIT_NUM,
  HK_OBJECT_LIT,
  HK_PROP,
  HK_THIS,
  TK_CALL,
  TK_CLASS_DECL,
  TK_IDENT,
  TK_JSX_ELEM, TK_JSX_ATTR, TK_JSX_SPREAD,
  VAR_CONST,
  VAR_LET,
} from "../src/hir/schema.ts";
import {
  BIND_CONST,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  BIND_PARAM,
  DECL_CLASS,
  DECL_FUNC,
  DECL_GLOBAL,
  DECL_METHOD,
  IMP_CLASS,
  IMP_FUNC,
  IMP_NAMESPACE,
  WorkSeg,
  DECL_FIELD,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_READONLY,
} from "../src/hir/tree/segment.ts";
import {
  emitHeadSlice,
  emitCallRecv, emitUnary,
  emitNone,
  forEachChild,
  readSliceAt,
  readSliceLen,
} from "../src/hir/tree/ops.ts";
import { encodeTreeSeg, decodeTreeSeg } from "../src/hir/wire/wire.ts";
import {
  MEM_METHOD,
  MEM_READONLY,
  TUP_REQ,
  TUP_REST,
  TY_BOX,
  TY_NUMBER,
  TY_STRING,
  TypeTable,
} from "../src/hir/types/types.ts";
import {
  TSS0011,
  TSS0014,
  TSS0015,
  TSS0016,
  TSS0017,
  verifyTirSeg,
} from "../src/hir/verify/verify.ts";
import { ProgramIndex, DECL_SUPER, assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { LocalProgramTypeContext } from "../src/fe/assemble/type-import.ts";
import {
  DEFAULT_MAX_MACRO_DEPTH,
  runT2Macro,
  resolveExprTargetDef,
} from "../src/fe/passes/t2/t2-macro.ts";

function sealTir(work, typeTable) {
  if (typeTable !== undefined) {
    work.setTypeWords(typeTable.toWords(work.strings));
  }
  return decodeTreeSeg(encodeTreeSeg(work));
}

function collectReachableNodes(work) {
  const seen = new Set();
  const out = [];
  const visit = (id) => {
    if (id === NO_NODE || seen.has(id)) return;
    seen.add(id);
    out.push(id);
    forEachChild(work, id, visit);
  };
  for (let i = 0; i < work.rootCount(); i++) visit(work.rootAt(i));
  for (let i = 0; i < work.declCount; i++) visit(work.getDecl(i).bodyNode);
  return out;
}

describe("t2-macro: fast path & structural DefKey resolution (zero name-prefix guessing)", () => {
  it("1. takes O(1) fast path when !work.hasMacroCalls and macroRegistry is omitted, and never guesses macro names", () => {
    const modMain = makeModuleKey("app", "fast.ts");
    const modUtil = makeModuleKey("app", "util.ts");
    const modMacroSrc = makeModuleKey("macros", "core.ts");
    const modMacroBarrel = makeModuleKey("macros", "index.ts");

    // 1a. O(1) fast path: with hasMacroCalls === false and no macroRegistry, expandTypedMacros is never called
    const { work: wFast, tt: ttFast, num: tNumFast, tb: tbFast } = tirFixture(modMain);
    wFast.addRoot(tbFast.exprStmt(tbFast.litNum(tNumFast, 42)));
    const segFast = sealTir(wFast, ttFast);
    const progFast = assembleProgramIndex([segFast]);

    let expandCalled = 0;
    const spyRunner = {
      expandTypedMacros() {
        expandCalled++;
      },
    };

    const workFast = WorkSeg.fromTir(segFast);
    assert.equal(workFast.hasMacroCalls, false);
    const fastRes = runT2Macro({
      work: workFast,
      typeTable: ttFast,
      program: progFast,
      macros: spyRunner,
    });
    assert.equal(fastRes.ok, true);
    assert.equal(fastRes.expandedCount, 0);
    assert.deepEqual(fastRes.macroDeps, []);
    assert.deepEqual(fastRes.diagnostics, []);
    assert.deepEqual(fastRes.rawDiagnostics, []);
    assert.equal(expandCalled, 0, "Fast path must not invoke macros.expandTypedMacros");

    // 1b. macro resolution by re-exported canonicalDefKey and namespace import, no name-prefix guessing
    const { work: wUtil, tt: ttUtil, num: uNum } = tirFixture(modUtil);
    const uFn = ttUtil.internFunc([{ params: [{ name: "x", type: uNum }], returnType: uNum }]);
    const fakeMacroRef = wUtil.addDecl("@notAMacro", "@notAMacro", DECL_FUNC, uFn);
    wUtil.addExport("@notAMacro", fakeMacroRef);
    const segUtil = sealTir(wUtil, ttUtil);

    // macro definition module + barrel renaming re-export `export { doubleExpr as aliasDouble } from "macros:core.ts"`
    const { work: wMacroSrc, tt: ttMacroSrc, num: mNum } = tirFixture(modMacroSrc);
    const mFn = ttMacroSrc.internFunc([{ params: [{ name: "x", type: mNum }], returnType: mNum }]);
    const doubleDeclRef = wMacroSrc.addDecl("doubleExpr", "doubleExpr", DECL_FUNC, mFn);
    const incDeclRef = wMacroSrc.addDecl("incExpr", "incExpr", DECL_FUNC, mFn);
    wMacroSrc.addExport("doubleExpr", doubleDeclRef);
    wMacroSrc.addExport("incExpr", incDeclRef);
    const segMacroSrc = sealTir(wMacroSrc, ttMacroSrc);

    const wMacroBarrel = WorkSeg.createEmpty(modMacroBarrel, "tir");
    const impDoubleInBarrel = wMacroBarrel.addImport(modMacroSrc, "doubleExpr", IMP_FUNC);
    wMacroBarrel.addExport("aliasDouble", impDoubleInBarrel, modMacroSrc);
    const segMacroBarrel = sealTir(wMacroBarrel);

    // main module: calls the ordinary function `@notAMacro(5)`, `aliasDouble(7)` re-exported through the barrel, and `ns.incExpr(10)` from a namespace import
    const { work: wApp, tt: ttApp, tb: tbApp } = tirFixture(modMain);
    wApp.hasMacroCalls = true;
    const aNum = ttApp.internNumber();
    const aFn = ttApp.internFunc([{ params: [{ name: "x", type: aNum }], returnType: aNum }]);
    const aNsObj = ttApp.internObject({ members: [{ name: "incExpr", type: aFn }] });

    const impFake = wApp.addImport(modUtil, "@notAMacro", IMP_FUNC, aFn);
    const bFake = wApp.addBind("@notAMacro", aFn, BIND_IMPORT, impFake);

    const impAliasMacro = wApp.addImport(modMacroBarrel, "aliasDouble", IMP_FUNC, aFn);
    const bAliasMacro = wApp.addBind("aliasDouble", aFn, BIND_IMPORT, impAliasMacro);

    const impNsMacro = wApp.addImport(modMacroSrc, "", IMP_NAMESPACE, aNsObj);
    const bNsMacro = wApp.addBind("macroNs", aNsObj, BIND_IMPORT, impNsMacro);

    const fakeCall = tbApp.call(aNum, tbApp.ident(aFn, bFake), [tbApp.litNum(aNum, 5)]);
    const barrelMacroCall = tbApp.call(aNum, tbApp.ident(aFn, bAliasMacro), [tbApp.litNum(aNum, 7)]);
    const nsCallee = tbApp.prop(aFn, tbApp.ident(aNsObj, bNsMacro), wApp.internStr("incExpr"));
    const nsMacroCall = tbApp.call(aNum, nsCallee, [tbApp.litNum(aNum, 10)]);

    wApp.addRoot(tbApp.exprStmt(fakeCall));
    wApp.addRoot(tbApp.exprStmt(barrelMacroCall));
    wApp.addRoot(tbApp.exprStmt(nsMacroCall));
    wApp.setTypeWords(ttApp.toWords(wApp.strings));

    const segApp = sealTir(wApp, ttApp);
    const program = assembleProgramIndex([segUtil, segMacroSrc, segMacroBarrel, segApp]);

    const canonDoubleKey = makeDefKey(modMacroSrc, "doubleExpr");
    const canonIncKey = makeDefKey(modMacroSrc, "incExpr");

    const runner = createTypedMacroRunner({
      [canonDoubleKey]: (ctx) => {
        const arg = ctx.reader.readCallArgs(ctx.site)[0];
        const val = ctx.reader.readNum(ctx.reader.at(arg, HK_LIT_NUM));
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        ctx.editor.replaceSiteWith(
          ctx.editor.binary(tN, BOP_ADD, ctx.editor.litNum(tN, val), ctx.editor.litNum(tN, val)),
        );
      },
      [canonIncKey]: (ctx) => {
        const arg = ctx.reader.readCallArgs(ctx.site)[0];
        const val = ctx.reader.readNum(ctx.reader.at(arg, HK_LIT_NUM));
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        ctx.editor.replaceSiteWith(
          ctx.editor.binary(tN, BOP_ADD, ctx.editor.litNum(tN, val), ctx.editor.litNum(tN, 1)),
        );
      },
    });

    const workRun = WorkSeg.fromTir(segApp);
    const ttRun = TypeTable.fromWords(workRun.typeWords, (s) => workRun.strings.get(s));
    const res = runT2Macro({
      work: workRun,
      typeTable: ttRun,
      program,
      macros: runner,
      macroRegistry: new Set([canonDoubleKey, canonIncKey]),
    });

    assert.equal(res.ok, true);
    assert.equal(res.expandedCount, 2);
    // `@notAMacro(5)` has `@` in its name but its DefKey is not in the macro table: it stays a TK_CALL without ExpansionId
    assert.equal(workRun.kindOf(fakeCall), TK_CALL);
    assert.equal(workRun.expansionOf(fakeCall), NO_EXPANSION);
    // the macros through the barrel re-export and the namespace import are expanded exactly, with increasing ExpansionId 1, 2
    assert.equal(workRun.kindOf(barrelMacroCall), HK_BINARY);
    assert.equal(workRun.expansionOf(barrelMacroCall), asExpansionId(1));
    assert.equal(workRun.kindOf(nsMacroCall), HK_BINARY);
    assert.equal(workRun.expansionOf(nsMacroCall), asExpansionId(2));

    const vRes = verifyTirSeg(workRun, { typeTable: ttRun, typeCtx: new LocalProgramTypeContext(program, ttRun) });
    assert.equal(vRes.ok, true, JSON.stringify(vRes.diagnostics));
  });
});

describe("t2-macro: cross-module AssembledProgram class field synthesis, macroDeps & verifyTirSeg Layer 1", () => {
  it("2. reads imported class hierarchy fields across barrel + base modules to synthesize clone & serializer trees, records sorted macroDeps, and passes verifyTirSeg Layer 1", () => {
    const modBase = makeModuleKey("pkg-base", "entity.ts");
    const modUser = makeModuleKey("pkg-models", "user.ts");
    const modBarrel = makeModuleKey("pkg-models", "barrel.ts");
    const modService = makeModuleKey("app", "service.ts");
    const modMacros = makeModuleKey("macros", "serde.ts");

    const baseEntityDef = makeDefKey(modBase, "BaseEntity");
    const userDef = makeDefKey(modUser, "User");
    const barrelUserDef = makeDefKey(modBarrel, "User");
    const cloneMacroDef = makeDefKey(modMacros, "clonePublic");
    const serializeMacroDef = makeDefKey(modMacros, "serializeKeys");

    // ---- module 1 (pkg-base:entity.ts): defines BaseEntity { readonly id: number; tags: string[]; private auditHash: string } ----
    const { work: wBase, tt: ttBase, num: bNum, str: bStr } = tirFixture(modBase);
    const bStrArr = ttBase.internArray(bStr);
    const baseSelfTy = ttBase.internClass(baseEntityDef, []);

    const baseClsRef = wBase.addDecl("BaseEntity", "BaseEntity", DECL_CLASS, baseSelfTy);
    wBase.addDecl("BaseEntity.id", "id", DECL_FIELD, bNum, DECL_FLAG_READONLY, 0, ownerOf(wBase, "BaseEntity"));
    wBase.addDecl("BaseEntity.tags", "tags", DECL_FIELD, bStrArr, 0, 0, ownerOf(wBase, "BaseEntity"));
    wBase.addDecl("BaseEntity.auditHash", "auditHash", DECL_FIELD, bStr, DECL_FLAG_PRIVATE, 0, ownerOf(wBase, "BaseEntity"));
    wBase.setDeclBody(baseClsRef, emitHeadSlice(wBase, TK_CLASS_DECL, NO_TYPE, baseClsRef, [NO_NODE]));
    wBase.addExport("BaseEntity", baseClsRef);
    const segBase = sealTir(wBase, ttBase);

    // ---- module 2 (pkg-models:user.ts): defines User extends BaseEntity { name: string; active: boolean; #pin: number; label(): string } ----
    const { work: wUser, tt: ttUser, num: uNum, str: uStr, bool: uBool } = tirFixture(modUser);
    const uSuperBaseTy = ttUser.internClass(baseEntityDef, []);
    const uSelfTy = ttUser.internClass(userDef, []);
    const uLabelMethodTy = ttUser.internFunc([{ params: [], returnType: uStr }]);

    wUser.addImport(modBase, "BaseEntity", IMP_CLASS, uSuperBaseTy);
    const superMarker = emitNone(wUser, HK_THIS, uSuperBaseTy);
    const userClsRef = wUser.addDecl("User", "User", DECL_CLASS, uSelfTy);
    wUser.addDecl("User.@super", "", DECL_SUPER, uSuperBaseTy, 0, 0, ownerOf(wUser, "User"));
    wUser.addDecl("User.name", "name", DECL_FIELD, uStr, 0, 0, ownerOf(wUser, "User"));
    wUser.addDecl("User.active", "active", DECL_FIELD, uBool, 0, 0, ownerOf(wUser, "User"));
    wUser.addDecl("User.#pin", "#pin", DECL_FIELD, uNum, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wUser, "User"));
    wUser.addDecl("User.label", "label", DECL_METHOD, uLabelMethodTy, 0, 0, ownerOf(wUser, "User"));
    wUser.setDeclBody(userClsRef, emitHeadSlice(wUser, TK_CLASS_DECL, NO_TYPE, userClsRef, [superMarker]));
    wUser.addExport("User", userClsRef);
    const segUser = sealTir(wUser, ttUser);

    // ---- module 3 (pkg-models:barrel.ts): re-exports User ----
    const wBarrel = WorkSeg.createEmpty(modBarrel, "tir");
    const impUserInBarrel = wBarrel.addImport(modUser, "User", IMP_CLASS);
    wBarrel.addExport("User", impUserInBarrel, modUser);
    const segBarrel = sealTir(wBarrel);

    // ---- module 4 (app:service.ts): imports only barrel.ts#User (string[] / boolean are not pre-interned here, to check cross-module types import automatically) ----
    const { work: wSvc, tt: ttSvc, tb: tbSvc } = tirFixture(modService);
    wSvc.hasMacroCalls = true;
    const sNum = ttSvc.internNumber();
    const sStr = ttSvc.internString();
    const sUserTy = ttSvc.internClass(userDef, []);
    // clonePublic returns the structural shape `{ readonly id: number; name: string }` (any clone with all public fields is a width subtype)
    const sPublicSummaryTy = ttSvc.internObject({
      members: [
        { name: "id", type: sNum, flags: MEM_READONLY },
        { name: "name", type: sStr },
      ],
    });
    const sCloneMacroSig = ttSvc.internFunc([{ params: [{ name: "value", type: sUserTy }], returnType: sPublicSummaryTy }]);
    const sSerializeMacroSig = ttSvc.internFunc([{ params: [{ name: "value", type: sUserTy }], returnType: sStr }]);
    const sSnapshotFnSig = ttSvc.internFunc([{ params: [{ name: "u", type: sUserTy }], returnType: sPublicSummaryTy }]);

    wSvc.addImport(modBarrel, "User", IMP_CLASS, sUserTy);
    const impClone = wSvc.addImport(modMacros, "clonePublic", IMP_FUNC, sCloneMacroSig);
    const bClone = wSvc.addBind("clonePublic", sCloneMacroSig, BIND_IMPORT, impClone);
    const impSer = wSvc.addImport(modMacros, "serializeKeys", IMP_FUNC, sSerializeMacroSig);
    const bSer = wSvc.addBind("serializeKeys", sSerializeMacroSig, BIND_IMPORT, impSer);


    // SEC_DECLS function body: `export function snapshotUser(u: User): { readonly id: number; name: string } { return clonePublic(u); }`
    const snapshotFnRef = wSvc.addDecl("snapshotUser", "snapshotUser", DECL_FUNC, sSnapshotFnSig);
    wSvc.addExport("snapshotUser", snapshotFnRef);
    wSvc.addBind("snapshotUser", sSnapshotFnSig, BIND_FUNC, snapshotFnRef);
    const bParamU = wSvc.addBind("u", sUserTy, BIND_PARAM, snapshotFnRef);
    const paramNodeU = tbSvc.ident(sUserTy, bParamU, wSvc.internStr("u"));

    const cloneCallSite = wSvc.withPosOrigin(140, NO_NODE, () =>
      tbSvc.call(sPublicSummaryTy, tbSvc.ident(sCloneMacroSig, bClone), [tbSvc.ident(sUserTy, bParamU)]),
    );
    const fnBodyBlock = tbSvc.block([tbSvc.returnStmt(cloneCallSite)]);
    const fnDeclStmt = tbSvc.funcDecl(snapshotFnRef, fnBodyBlock, [paramNodeU]);
    wSvc.setDeclBody(snapshotFnRef, fnBodyBlock);
    wSvc.addRoot(fnDeclStmt);

    // top-level roots statement: `const schemaCsv: string = serializeKeys(globalUser);`
    const globalUserRef = wSvc.addDecl("globalUser", "globalUser", DECL_GLOBAL, sUserTy);
    const bGlobalUser = wSvc.addBind("globalUser", sUserTy, BIND_CONST, globalUserRef);
    const bSchemaCsv = wSvc.addBind("schemaCsv", sStr, BIND_CONST);
    const serCallSite = wSvc.withPosOrigin(220, NO_NODE, () =>
      tbSvc.call(sStr, tbSvc.ident(sSerializeMacroSig, bSer), [tbSvc.ident(sUserTy, bGlobalUser)]),
    );
    wSvc.addRoot(tbSvc.varStmt(VAR_CONST, tbSvc.ident(sStr, bSchemaCsv), serCallSite));

    const segSvc = sealTir(wSvc, ttSvc);
    const coldProgram = assembleProgramIndex([segBase, segUser, segBarrel, segSvc], { entryModules: [modService] });

    // also check that the assembly-time index after zero-copy restore from SharedArrayBuffer across Workers is equivalent
    const tirBackings = new Map([segBase, segUser, segBarrel, segSvc].map((g) => [g.moduleKey, g.backing()]));
    const workerProgram = ProgramIndex.fromBacking(coldProgram.sharedBacking(true), tirBackings);

    let observedDataFieldNames = [];
    let subtypeChecksInsideMacro = { userToSummary: false, cloneToSummary: false };

    const macros = new InMemoryTypedMacroRunner({
      [cloneMacroDef]: (ctx) => {
        const arg0 = ctx.reader.readCallArgs(ctx.site)[0];
        const argIdent = ctx.reader.readIdent(ctx.reader.at(arg0, TK_IDENT));
        const argTy = ctx.types.typeOfNode(arg0);

        // read the cross-module imported class (including inherited fields, excluding private / #private and virtual methods)
        const allMembers = ctx.types.getPropertiesOf(argTy);
        const dataFields = allMembers.filter((m) => (m.flags & MEM_METHOD) === 0);
        observedDataFieldNames = dataFields.map((f) => f.name);

        // synthesize the full clone object type `{ readonly id: number; tags: string[]; name: string; active: boolean }`
        const clonedObjTy = ctx.editor.internObjectType({
          members: dataFields.map((f) => ({
            name: f.name,
            type: f.type,
            flags: f.flags,
          })),
        });

        const expectedRetTy = ctx.reader.typeOf(ctx.site);
        subtypeChecksInsideMacro = {
          userToSummary: ctx.types.isSubtypeOf(argTy, expectedRetTy),
          cloneToSummary: ctx.types.isSubtypeOf(clonedObjTy, expectedRetTy),
        };

        // a separate TK_IDENT + HK_PROP + HK_OBJ_PROP per field (TreeSeg never shares zero-child nodes)
        const propEntries = dataFields.map((f) => {
          const keyId = ctx.editor.internStr(f.name);
          const freshRecv = ctx.editor.ident(argTy, argIdent.binding, argIdent.nameId);
          const fieldRead = ctx.editor.prop(f.type, freshRecv, keyId);
          return ctx.editor.objProp(keyId, fieldRead);
        });

        const synthObj = ctx.editor.objectLit(clonedObjTy, propEntries);
        ctx.editor.replaceSiteWith(synthObj);
      },

      [serializeMacroDef]: (ctx) => {
        const arg0 = ctx.reader.readCallArgs(ctx.site)[0];
        const argIdent = ctx.reader.readIdent(ctx.reader.at(arg0, TK_IDENT));
        const argTy = ctx.types.typeOfNode(arg0);

        // also test that ctx.types.lookupDecl looks through the barrel across modules for the class declaration
        const declView = ctx.types.lookupDecl(barrelUserDef);
        assert.ok(declView !== undefined);
        assert.equal(declView.defKey, userDef);

        const dataFields = (declView.members ?? []).filter((m) => (m.flags & MEM_METHOD) === 0);
        const tString = ctx.editor.internPrimitiveType(TY_STRING);

        // synthesize the segmented serialization expression `"id,tags,name,active:" + globalUser.name`
        const headerPrefix = `${dataFields.map((f) => f.name).join(",")}:`;
        const nameField = dataFields.find((f) => f.name === "name");
        assert.ok(nameField !== undefined);
        const readUserName = ctx.editor.prop(
          nameField.type,
          ctx.editor.ident(argTy, argIdent.binding, argIdent.nameId),
          ctx.editor.internStr("name"),
        );
        const serializedExpr = ctx.editor.binary(
          tString,
          BOP_ADD,
          ctx.editor.litStr(tString, headerPrefix),
          readUserName,
        );
        ctx.editor.replaceSiteWith(serializedExpr);
      },
    });

    const workRun = WorkSeg.fromTir(segSvc);
    const ttRun = TypeTable.fromWords(workRun.typeWords, (s) => workRun.strings.get(s));
    const res = runT2Macro({
      work: workRun,
      typeTable: ttRun,
      program: workerProgram,
      macros,
    });

    assert.equal(res.ok, true, JSON.stringify(res.rawDiagnostics));
    assert.equal(res.expandedCount, 2);
    assert.equal(res.rawDiagnostics.length, 0);

    // all public fields along the inheritance chain are kept (BaseEntity.id, BaseEntity.tags + User.name, User.active) and private fields (auditHash, #pin) never leak
    assert.deepEqual(observedDataFieldNames, ["id", "tags", "name", "active"]);
    assert.deepEqual(subtypeChecksInsideMacro, { userToSummary: true, cloneToSummary: true });

    // macroDeps collects the barrel module, the class module and the base class module, sorted and deduplicated, never app:service.ts itself
    assert.deepEqual(res.macroDeps, [
      "pkg-base:entity.ts",
      "pkg-models:barrel.ts",
      "pkg-models:user.ts",
    ]);
    assert.equal(res.macroDeps.includes(modService), false);

    // the AST after in-place expansion and the ExpansionId / origin trail
    assert.equal(workRun.kindOf(cloneCallSite), HK_OBJECT_LIT);
    assert.equal(workRun.expansionOf(cloneCallSite), asExpansionId(1));
    assert.equal(workRun.posOf(cloneCallSite), 140);
    assert.equal(readSliceLen(workRun, cloneCallSite), 4);
    for (let i = 0; i < 4; i++) {
      const entryNode = readSliceAt(workRun, cloneCallSite, i);
      const valNode = workRun.slotA(entryNode);
      assert.equal(workRun.kindOf(valNode), HK_PROP);
      assert.equal(workRun.expansionOf(valNode), asExpansionId(1));
      assert.equal(workRun.posOf(valNode), 140);
    }

    assert.equal(workRun.kindOf(serCallSite), HK_BINARY);
    assert.equal(workRun.expansionOf(serCallSite), asExpansionId(2));
    assert.equal(workRun.posOf(serCallSite), 220);

    // tv-verify-tir layer 1 right after (including the subtype.gen.ts subtype and return type checks of all macro-built nodes with ExpansionId)
    const verifyWithProg = verifyTirSeg(
      workRun,
      { typeTable: ttRun, typeCtx: new LocalProgramTypeContext(workerProgram, ttRun) },
    );
    assert.equal(verifyWithProg.ok, true, JSON.stringify(verifyWithProg.diagnostics));
    assert.equal(verifyWithProg.diagnostics.length, 0);

    // verifyTirSeg(workRun) on the SEC_TYPES synced in the section, without outer options, is also ok
    const verifyStandalone = verifyTirSeg(workRun);
    assert.equal(verifyStandalone.ok, true, JSON.stringify(verifyStandalone.diagnostics));
  });

  it("2b. resolves generic superclass field substitution across modules and supports local SEC_DECLS macro when macroRegistry is provided with hasMacroCalls=false", () => {
    const modGenericBase = makeModuleKey("pkg-generic", "box.ts");
    const modConcreteSub = makeModuleKey("pkg-concrete", "num-box.ts");
    const modConsumer = makeModuleKey("app", "consumer.ts");

    const boxDef = makeDefKey(modGenericBase, "Box");
    const numBoxDef = makeDefKey(modConcreteSub, "NumBox");
    const localUnwrapMacroDef = makeDefKey(modConsumer, "unwrapBoxValue");

    // module 1: generic base class `class Box<T> { readonly value: T }`
    const { work: wBox, tt: ttBox } = tirFixture(modGenericBase);
    const tpT = ttBox.internTParam(boxDef, 0, "T");
    const boxSelfTy = ttBox.internClass(boxDef, [tpT]);
    const boxClsRef = wBox.addDecl("Box", "Box", DECL_CLASS, boxSelfTy);
    declareVariance(wBox, boxClsRef, [VARIANCE_INVARIANT]);
    wBox.addDecl("Box.value", "value", DECL_FIELD, tpT, DECL_FLAG_READONLY, 0, ownerOf(wBox, "Box"));
    wBox.setDeclBody(boxClsRef, emitHeadSlice(wBox, TK_CLASS_DECL, NO_TYPE, boxClsRef, [NO_NODE]));
    wBox.addExport("Box", boxClsRef);
    const segBox = sealTir(wBox, ttBox);

    // module 2: concrete subclass `class NumBox extends Box<number> { step: number }`
    const { work: wSub, tt: ttSub, num: subNum } = tirFixture(modConcreteSub);
    const superBoxNumTy = ttSub.internClass(boxDef, [subNum]);
    const numBoxSelfTy = ttSub.internClass(numBoxDef, []);
    wSub.addImport(modGenericBase, "Box", IMP_CLASS, superBoxNumTy);
    const superNode = emitNone(wSub, HK_THIS, superBoxNumTy);
    const subClsRef = wSub.addDecl("NumBox", "NumBox", DECL_CLASS, numBoxSelfTy);
    wSub.addDecl("NumBox.@super", "", DECL_SUPER, superBoxNumTy, 0, 0, ownerOf(wSub, "NumBox"));
    wSub.addDecl("NumBox.step", "step", DECL_FIELD, subNum, 0, 0, ownerOf(wSub, "NumBox"));
    wSub.setDeclBody(subClsRef, emitHeadSlice(wSub, TK_CLASS_DECL, NO_TYPE, subClsRef, [superNode]));
    wSub.addExport("NumBox", subClsRef);
    const segSub = sealTir(wSub, ttSub);

    // module 3: hasMacroCalls stays false but macroRegistry is passed explicitly to register the macro unwrapBoxValue(b: NumBox): number of this module's SEC_DECLS
    const { work: wCon, tt: ttCon, tb: tbCon, num: cNum } = tirFixture(modConsumer);
    assert.equal(wCon.hasMacroCalls, false);
    const cNumBoxTy = ttCon.internClass(numBoxDef, []);
    const cMacroSig = ttCon.internFunc([{ params: [{ name: "b", type: cNumBoxTy }], returnType: cNum }]);

    wCon.addImport(modConcreteSub, "NumBox", IMP_CLASS, cNumBoxTy);
    const localMacroRef = wCon.addDecl("unwrapBoxValue", "unwrapBoxValue", DECL_FUNC, cMacroSig);
    const bLocalMacro = wCon.addBind("unwrapBoxValue", cMacroSig, BIND_FUNC, localMacroRef);

    const boxVarRef = wCon.addDecl("myBox", "myBox", DECL_GLOBAL, cNumBoxTy);
    const bMyBox = wCon.addBind("myBox", cNumBoxTy, BIND_CONST, boxVarRef);
    const callSite = wCon.withPosOrigin(92, NO_NODE, () =>
      tbCon.call(cNum, tbCon.ident(cMacroSig, bLocalMacro), [tbCon.ident(cNumBoxTy, bMyBox)]),
    );
    wCon.addRoot(tbCon.exprStmt(callSite));

    const segCon = sealTir(wCon, ttCon);
    const program = assembleProgramIndex([segBox, segSub, segCon], { entryModules: [modConsumer] });

    // also test the plain FrontendHost MacroRunner interface shape (bridged by the expandTypedMacros callback)
    const plainHostMacroRunner = {
      expandTypedMacros(_mod, register) {
        register(localUnwrapMacroDef, (ctx) => {
          // looking up this module's own declarations must not record itself in macroDeps
          const selfDecl = ctx.types.lookupDecl(localUnwrapMacroDef);
          assert.ok(selfDecl !== undefined);

          const arg0 = ctx.reader.readCallArgs(ctx.site)[0];
          const argIdent = ctx.reader.readIdent(ctx.reader.at(arg0, TK_IDENT));
          const argTy = ctx.types.typeOfNode(arg0);
          const props = ctx.types.getPropertiesOf(argTy);
          const valProp = props.find((p) => p.name === "value");
          const stepProp = props.find((p) => p.name === "step");
          assert.ok(valProp !== undefined && stepProp !== undefined);

          // `Box<T>.value` inherited into `NumBox` must be substituted to `number`
          const readVal = ctx.editor.prop(
            valProp.type,
            ctx.editor.ident(argTy, argIdent.binding, argIdent.nameId),
            ctx.editor.internStr("value"),
          );
          const readStep = ctx.editor.prop(
            stepProp.type,
            ctx.editor.ident(argTy, argIdent.binding, argIdent.nameId),
            ctx.editor.internStr("step"),
          );
          ctx.editor.replaceSiteWith(ctx.editor.binary(valProp.type, BOP_ADD, readVal, readStep));
        });
      },
    };

    const workRun = WorkSeg.fromTir(segCon);
    const ttRun = TypeTable.fromWords(workRun.typeWords, (s) => workRun.strings.get(s));
    const res = runT2Macro({
      work: workRun,
      typeTable: ttRun,
      program,
      macros: plainHostMacroRunner,
      macroRegistry: new Set([localUnwrapMacroDef]),
    });

    assert.equal(res.ok, true, JSON.stringify(res.rawDiagnostics));
    assert.equal(res.expandedCount, 1);
    assert.deepEqual(res.macroDeps, ["pkg-concrete:num-box.ts", "pkg-generic:box.ts"]);
    assert.equal(res.macroDeps.includes(modConsumer), false);

    const vRes = verifyTirSeg(workRun, { typeTable: ttRun, typeCtx: new LocalProgramTypeContext(program, ttRun) });
    assert.equal(vRes.ok, true, JSON.stringify(vRes.diagnostics));
  });
});

describe("t2-macro: multi-layer nested macro expansion & maxDepth infinite recursion TSS0011 guard", () => {
  it("3a. expands 2-layer nested macros (both expansion-produced and argument-nested) with monotonic ExpansionIds and passes verifyTirSeg", () => {
    const modMain = makeModuleKey("app", "nested.ts");
    const modMacros = makeModuleKey("macros", "math.ts");
    const outerDef = makeDefKey(modMacros, "outerCalc");
    const innerDef = makeDefKey(modMacros, "innerScale");

    const { work: w, tt, tb } = tirFixture(modMain);
    w.hasMacroCalls = true;
    const tNum = tt.internNumber();
    const tFn = tt.internFunc([{ params: [{ name: "x", type: tNum }], returnType: tNum }]);

    const impOuter = w.addImport(modMacros, "outerCalc", IMP_FUNC, tFn);
    const bOuter = w.addBind("outerCalc", tFn, BIND_IMPORT, impOuter);
    const impInner = w.addImport(modMacros, "innerScale", IMP_FUNC, tFn);
    const bInner = w.addBind("innerScale", tFn, BIND_IMPORT, impInner);

    const bInput = w.addBind("n", tNum, BIND_CONST);
    w.addRoot(tb.varStmt(VAR_CONST, tb.ident(tNum, bInput), tb.litNum(tNum, 3)));

    // call 1: `outerCalc(n)` -> round 1 expands to `innerScale(n + 1) + 10` -> round 2 expands the inner `innerScale` to `(n + 1) * 2`
    const call1 = w.withPosOrigin(64, NO_NODE, () =>
      tb.call(tNum, tb.ident(tFn, bOuter), [tb.ident(tNum, bInput)]),
    );
    // call 2: `outerCalc(innerScale(5))` nested directly in the source
    const innerInSource = w.withPosOrigin(96, NO_NODE, () =>
      tb.call(tNum, tb.ident(tFn, bInner), [tb.litNum(tNum, 5)]),
    );
    const call2 = w.withPosOrigin(88, NO_NODE, () =>
      tb.call(tNum, tb.ident(tFn, bOuter), [innerInSource]),
    );

    w.addRoot(tb.exprStmt(call1));
    w.addRoot(tb.exprStmt(call2));
    const seg = sealTir(w, tt);
    const program = assembleProgramIndex([seg]);

    // helper: safely clones or moves any argument expression (a TK_IDENT gets a new reference, a just expanded compound node gets a wrapping local or the subtree is reused)
    const cloneSimpleExpr = (ctx, nodeId) => {
      if (ctx.reader.is(nodeId, TK_IDENT)) {
        const idv = ctx.reader.readIdent(nodeId);
        return ctx.editor.ident(ctx.reader.typeOf(nodeId), idv.binding, idv.nameId);
      }
      if (ctx.reader.is(nodeId, HK_LIT_NUM)) {
        return ctx.editor.litNum(ctx.reader.typeOf(nodeId), ctx.reader.readNum(nodeId));
      }
      if (ctx.reader.is(nodeId, HK_BINARY)) {
        const children = ctx.reader.childrenOf(nodeId);
        return ctx.editor.binary(
          ctx.reader.typeOf(nodeId),
          ctx.reader.flagsOf(nodeId),
          cloneSimpleExpr(ctx, children[0]),
          cloneSimpleExpr(ctx, children[1]),
        );
      }
      throw new Error(`Unexpected node kind in test helper: ${ctx.reader.kindOf(nodeId)}`);
    };

    const expandedOrder = [];
    const macros = createTypedMacroRunner({
      [outerDef]: (ctx) => {
        expandedOrder.push(["outer", ctx.expansionId]);
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        const arg0 = cloneSimpleExpr(ctx, ctx.reader.readCallArgs(ctx.site)[0]);
        const bInnerBind = ctx.editor.requireImportedBinding(innerDef);
        const tInnerSig = ctx.reader.getBind(bInnerBind).typeId;
        const plusOne = ctx.editor.binary(tN, BOP_ADD, arg0, ctx.editor.litNum(tN, 1));
        const nestedMacroCall = ctx.editor.call(tN, ctx.editor.ident(tInnerSig, bInnerBind), [plusOne]);
        const outerExpr = ctx.editor.binary(tN, BOP_ADD, nestedMacroCall, ctx.editor.litNum(tN, 10));
        ctx.editor.replaceSiteWith(outerExpr);
      },
      [innerDef]: (ctx) => {
        expandedOrder.push(["inner", ctx.expansionId]);
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        const arg0 = cloneSimpleExpr(ctx, ctx.reader.readCallArgs(ctx.site)[0]);
        const timesTwo = ctx.editor.binary(tN, BOP_MUL, arg0, ctx.editor.litNum(tN, 2));
        ctx.editor.replaceSiteWith(timesTwo);
      },
    });

    const workRun = WorkSeg.fromTir(seg);
    const ttRun = TypeTable.fromWords(workRun.typeWords, (s) => workRun.strings.get(s));
    const res = runT2Macro({
      work: workRun,
      typeTable: ttRun,
      program,
      macros,
      maxDepth: 2, // exactly 2 rounds converge
    });

    assert.equal(res.ok, true, JSON.stringify(res.rawDiagnostics));
    // call1: outer(1) -> inner(4); call2: innerInSource(2) -> outer(3) -> inner(5) => 5 macro expansions, all done within 2 rounds
    assert.equal(res.expandedCount, 5);
    assert.deepEqual(
      expandedOrder.map(([, id]) => id),
      [asExpansionId(1), asExpansionId(2), asExpansionId(3), asExpansionId(4), asExpansionId(5)],
    );

    // no macro call remains in the section, and it passes tv-verify-tir layer 1
    for (const nid of collectReachableNodes(workRun)) {
      assert.notEqual(workRun.kindOf(nid), TK_CALL, `Macro TK_CALL #${nid} should have been eliminated`);
    }
    const verifyRes = verifyTirSeg(workRun, { typeTable: ttRun, typeCtx: new LocalProgramTypeContext(program, ttRun) });
    assert.equal(verifyRes.ok, true, JSON.stringify(verifyRes.diagnostics));
  });

  it("3b. halts infinite self-recursive and mutually-recursive macros at maxDepth (custom & default 16) with TSS0011, and handles explicit ctx.reportError", () => {
    const modMain = makeModuleKey("app", "runaway.ts");
    const modMacros = makeModuleKey("macros", "loop.ts");
    const selfLoopDef = makeDefKey(modMacros, "selfLoop");
    const pingDef = makeDefKey(modMacros, "ping");
    const pongDef = makeDefKey(modMacros, "pong");
    const reportDef = makeDefKey(modMacros, "failExplicitly");
    const warnDef = makeDefKey(modMacros, "warnExplicitly");

    const buildLoopFixture = (targetMacroDef, callUtf8Pos) => {
      const { work: w, tt, tb } = tirFixture(modMain);
      w.hasMacroCalls = true;
      const tNum = tt.internNumber();
      const tFn = tt.internFunc([{ params: [{ name: "x", type: tNum }], returnType: tNum }]);

      const impSelf = w.addImport(modMacros, "selfLoop", IMP_FUNC, tFn);
      const bSelf = w.addBind("selfLoop", tFn, BIND_IMPORT, impSelf);
      const impPing = w.addImport(modMacros, "ping", IMP_FUNC, tFn);
      const bPing = w.addBind("ping", tFn, BIND_IMPORT, impPing);
      const impPong = w.addImport(modMacros, "pong", IMP_FUNC, tFn);
      const bPong = w.addBind("pong", tFn, BIND_IMPORT, impPong);
      const impReport = w.addImport(modMacros, "failExplicitly", IMP_FUNC, tFn);
      const bReport = w.addBind("failExplicitly", tFn, BIND_IMPORT, impReport);
      const impWarn = w.addImport(modMacros, "warnExplicitly", IMP_FUNC, tFn);
      const bWarn = w.addBind("warnExplicitly", tFn, BIND_IMPORT, impWarn);

      const bindByDef = new Map([
        [selfLoopDef, bSelf],
        [pingDef, bPing],
        [pongDef, bPong],
        [reportDef, bReport],
        [warnDef, bWarn],
      ]);

      const callNode = w.withPosOrigin(callUtf8Pos, NO_NODE, () =>
        tb.call(tNum, tb.ident(tFn, bindByDef.get(targetMacroDef)), [tb.litNum(tNum, 0)]),
      );
      w.addRoot(tb.exprStmt(callNode));
      const seg = sealTir(w, tt);
      return {
        seg,
        program: assembleProgramIndex([seg]),
      };
    };

    let invocationCounter = 0;
    const loopMacros = createTypedMacroRunner({
      // infinite self recursion: `selfLoop(n)` -> `1 + selfLoop(n)`
      [selfLoopDef]: (ctx) => {
        invocationCounter++;
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        const bSelf = ctx.editor.requireImportedBinding(selfLoopDef);
        const tSig = ctx.reader.getBind(bSelf).typeId;
        const nextCall = ctx.editor.call(tN, ctx.editor.ident(tSig, bSelf), [ctx.editor.litNum(tN, invocationCounter)]);
        ctx.editor.replaceSiteWith(ctx.editor.binary(tN, BOP_ADD, ctx.editor.litNum(tN, 1), nextCall));
      },
      // infinite mutual recursion: `ping(n)` <-> `pong(n)`
      [pingDef]: (ctx) => {
        invocationCounter++;
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        const bPong = ctx.editor.requireImportedBinding(pongDef);
        const tSig = ctx.reader.getBind(bPong).typeId;
        ctx.editor.replaceSiteWith(ctx.editor.call(tN, ctx.editor.ident(tSig, bPong), [ctx.editor.litNum(tN, 1)]));
      },
      [pongDef]: (ctx) => {
        invocationCounter++;
        const tN = ctx.editor.internPrimitiveType(TY_NUMBER);
        const bPing = ctx.editor.requireImportedBinding(pingDef);
        const tSig = ctx.reader.getBind(bPing).typeId;
        ctx.editor.replaceSiteWith(ctx.editor.call(tN, ctx.editor.ident(tSig, bPing), [ctx.editor.litNum(tN, 2)]));
      },
      // call ctx.reportError without rewriting the node: must not loop triggering it again
      [reportDef]: (ctx) => {
        invocationCounter++;
        ctx.reportError(ctx.site, "unsupported argument passed to failExplicitly");
      },
      // ctx.reportWarning: same diagnostic channel with severity "warning"; it does not fail the module
      [warnDef]: (ctx) => {
        invocationCounter++;
        ctx.reportWarning(ctx.site, "careful with warnExplicitly");
        ctx.reportWarning(ctx.site, "a macro's own warning code", "TSS0019");
      },
    });

    // 1) custom maxDepth = 4 stops infinite self recursion
    {
      invocationCounter = 0;
      const { seg, program } = buildLoopFixture(selfLoopDef, 310);
      const work = WorkSeg.fromTir(seg);
      const tt = TypeTable.fromWords(work.typeWords, (s) => work.strings.get(s));
      const res = runT2Macro({ work, typeTable: tt, program, macros: loopMacros, maxDepth: 4, file: "src/runaway.ts" });

      assert.equal(res.ok, false);
      assert.equal(invocationCounter, 4);
      assert.equal(res.expandedCount, 4);
      assert.equal(res.rawDiagnostics.length, 1);
      assert.equal(res.rawDiagnostics[0].code, TSS0011);
      assert.equal(res.rawDiagnostics[0].file, "src/runaway.ts");
      assert.equal(res.rawDiagnostics[0].utf8Pos, 310);
      assert.ok(res.rawDiagnostics[0].message.includes("maximum expansion depth (4)"));
    }

    // 2) default maxDepth = 16 stops infinite mutual recursion ping <-> pong
    {
      invocationCounter = 0;
      const { seg, program } = buildLoopFixture(pingDef, 420);
      const work = WorkSeg.fromTir(seg);
      const tt = TypeTable.fromWords(work.typeWords, (s) => work.strings.get(s));
      const res = runT2Macro({ work, typeTable: tt, program, macros: loopMacros });

      assert.equal(DEFAULT_MAX_MACRO_DEPTH, 16);
      assert.equal(res.ok, false);
      assert.equal(invocationCounter, 16);
      assert.equal(res.rawDiagnostics.length, 1);
      assert.equal(res.rawDiagnostics[0].code, TSS0011);
      assert.equal(res.rawDiagnostics[0].utf8Pos, 420);
      assert.ok(res.rawDiagnostics[0].message.includes("maximum expansion depth (16)"));
    }

    // 3) ctx.reportError: runs once and reports exactly one TSS0011
    {
      invocationCounter = 0;
      const { seg, program } = buildLoopFixture(reportDef, 512);
      const work = WorkSeg.fromTir(seg);
      const tt = TypeTable.fromWords(work.typeWords, (s) => work.strings.get(s));
      const res = runT2Macro({ work, typeTable: tt, program, macros: loopMacros });

      assert.equal(res.ok, false);
      assert.equal(invocationCounter, 1);
      assert.equal(res.rawDiagnostics.length, 1);
      assert.equal(res.rawDiagnostics[0].code, TSS0011);
      assert.equal(res.rawDiagnostics[0].utf8Pos, 512);
      assert.ok(res.rawDiagnostics[0].message.includes("unsupported argument"));
    }

    // 4) ctx.reportWarning: ok stays true, the warning (TSS0018, severity "warning", located like an error) is in `warnings`, not in the errors
    {
      invocationCounter = 0;
      const { seg, program } = buildLoopFixture(warnDef, 640);
      const work = WorkSeg.fromTir(seg);
      const tt = TypeTable.fromWords(work.typeWords, (s) => work.strings.get(s));
      const res = runT2Macro({ work, typeTable: tt, program, macros: loopMacros, file: "src/warn.ts" });

      assert.equal(res.ok, true, JSON.stringify(res.rawDiagnostics));
      assert.equal(invocationCounter, 1, "a warning does not make the macro run again");
      assert.deepEqual(res.rawDiagnostics, []);
      assert.equal(res.warnings.length, 2);
      assert.equal(res.warnings[0].code, "TSS0018", "the default code");
      assert.deepEqual([res.warnings[1].code, res.warnings[1].severity], ["TSS0019", "warning"], "a code the macro chose");
      assert.equal(res.warnings[0].severity, "warning");
      assert.equal(res.warnings[0].file, "src/warn.ts");
      assert.equal(res.warnings[0].utf8Pos, 640);
      assert.ok(res.warnings[0].message.includes("careful"));
    }
  });
});

describe("t2-macro + tv-verify-tir closed-loop contract enforcement (TSS0014 / TSS0015 / TSS0016 / TSS0017)", () => {
  function makeSingleCallFixture(macroName, callUtf8Pos = 180) {
    const modMain = makeModuleKey("app", `check-${macroName}.ts`);
    const modSecret = makeModuleKey("pkg-secret", "vault.ts");
    const modMacros = makeModuleKey("macros", "contracts.ts");
    const macroDef = makeDefKey(modMacros, macroName);
    const unimportedSecretDef = makeDefKey(modSecret, "readMasterKey");

    // readMasterKey exists in an external module but the main module's SEC_IMPORTS deliberately does not import it
    const { work: wSecret, tt: ttSecret, str: secStr } = tirFixture(modSecret);
    const secFn = ttSecret.internFunc([{ params: [], returnType: secStr }]);
    const secDecl = wSecret.addDecl("readMasterKey", "readMasterKey", DECL_FUNC, secFn);
    wSecret.addExport("readMasterKey", secDecl);
    const segSecret = sealTir(wSecret, ttSecret);

    const { work: wMain, tt: ttMain, tb } = tirFixture(modMain);
    wMain.hasMacroCalls = true;
    const tNum = ttMain.internNumber();
    const tStr = ttMain.internString();
    const tTakeNumFn = ttMain.internFunc([{ params: [{ name: "n", type: tNum }], returnType: tNum }]);
    const tMacroSig = ttMain.internFunc([{ params: [], returnType: tNum }]);

    const impMacro = wMain.addImport(modMacros, macroName, IMP_FUNC, tMacroSig);
    const bMacro = wMain.addBind(macroName, tMacroSig, BIND_IMPORT, impMacro);

    // the main module presets an original class declaration ExistingClass (ExpansionId = 0) and a local function expectNumber(n: number): number
    const existingClsRef = wMain.addDecl("ExistingClass", "ExistingClass", DECL_CLASS);
    const existingClsNode = emitHeadSlice(wMain, TK_CLASS_DECL, NO_TYPE, existingClsRef, [NO_NODE]);
    wMain.setDeclBody(existingClsRef, existingClsNode);
    wMain.addRoot(existingClsNode);

    const expectNumRef = wMain.addDecl("expectNumber", "expectNumber", DECL_FUNC, tTakeNumFn);
    const bExpectNum = wMain.addBind("expectNumber", tTakeNumFn, BIND_FUNC, expectNumRef);
    const bParamN = wMain.addBind("n", tNum, BIND_PARAM, expectNumRef);
    const expectNumBody = tb.block([tb.returnStmt(tb.ident(tNum, bParamN))]);
    wMain.setDeclBody(expectNumRef, expectNumBody);
    wMain.addRoot(tb.funcDecl(expectNumRef, expectNumBody, [tb.ident(tNum, bParamN)]));

    const bTargetNum = wMain.addBind("resultNum", tNum, BIND_LET);
    wMain.addRoot(tb.varStmt(VAR_LET, tb.ident(tNum, bTargetNum), tb.litNum(tNum, 0)));

    const callSite = wMain.withPosOrigin(callUtf8Pos, NO_NODE, () =>
      tb.call(tNum, tb.ident(tMacroSig, bMacro), []),
    );
    wMain.addRoot(tb.exprStmt(callSite));

    const segMain = sealTir(wMain, ttMain);
    const program = assembleProgramIndex([segSecret, segMain], { entryModules: [modMain] });
    const work = WorkSeg.fromTir(segMain);
    const typeTable = TypeTable.fromWords(work.typeWords, (s) => work.strings.get(s));

    return {
      modMain,
      macroDef,
      unimportedSecretDef,
      bExpectNum,
      bTargetNum,
      tNum,
      tStr,
      tTakeNumFn,
      existingClsNode,
      callSite,
      callUtf8Pos,
      work,
      typeTable,
      program,
    };
  }

  it("4a. TSS0014: intercepts macro attempting to create/splice a class via MacroContractError and verifyTirSeg defense-in-depth", () => {
    const fx = makeSingleCallFixture("forgedClassMacro", 204);
    // TirEditor exposes no classDecl/classExpr constructor in types or at run time; a macro splicing or appending section class nodes into the module root throws TSS0014
    const macros = createTypedMacroRunner({
      [fx.macroDef]: (ctx) => {
        assert.equal("classDecl" in ctx.editor, false);
        assert.equal("classExpr" in ctx.editor, false);
        ctx.editor.appendModuleStmt(fx.existingClsNode);
      },
    });

    const res = runT2Macro({
      work: fx.work,
      typeTable: fx.typeTable,
      program: fx.program,
      macros,
    });
    assert.equal(res.ok, false);
    assert.equal(res.rawDiagnostics.length, 1);
    assert.equal(res.rawDiagnostics[0].code, TSS0014);
    assert.equal(res.rawDiagnostics[0].utf8Pos, 204);

    // defense in depth: a TK_CLASS_DECL with ExpansionId > 0 forged on the WorkSeg around TirEditor is also rejected by verifyTirSeg layer 1 with TSS0014
    const rogueClsDef = fx.work.addDecl("RogueClass", "RogueClass", DECL_CLASS);
    const rogueNode = fx.work.withPosOrigin(204, fx.callSite, () =>
      fx.work.withExpansion(asExpansionId(1), () =>
        emitHeadSlice(fx.work, TK_CLASS_DECL, NO_TYPE, rogueClsDef, [NO_NODE]),
      ),
    );
    fx.work.addRoot(rogueNode);
    const vRes = verifyTirSeg(
      fx.work,
      {
        typeTable: fx.typeTable,
        typeCtx: new LocalProgramTypeContext(fx.program, fx.typeTable),
      },
    );
    assert.equal(vRes.ok, false);
    assert.ok(vRes.diagnostics.some((d) => d.code === TSS0014));
  });

  it("4b. TSS0015: intercepts macro referencing an unimported external DefKey outside SEC_IMPORTS", () => {
    const fx = makeSingleCallFixture("unimportedRefMacro", 256);
    // the target symbol exists in the AssembledProgram but this module's SEC_IMPORTS does not import it
    assert.ok(fx.program.decls.resolveDef(fx.unimportedSecretDef) !== undefined);

    const macros = createTypedMacroRunner({
      [fx.macroDef]: (ctx) => {
        // referencing the unimported external DefKey -> MacroContractError(TSS0015) at once
        ctx.editor.requireImportedBinding(fx.unimportedSecretDef);
      },
    });

    const res = runT2Macro({
      work: fx.work,
      typeTable: fx.typeTable,
      program: fx.program,
      macros,
    });
    assert.equal(res.ok, false);
    assert.equal(res.rawDiagnostics.length, 1);
    assert.equal(res.rawDiagnostics[0].code, TSS0015);
    assert.equal(res.rawDiagnostics[0].utf8Pos, 256);
    assert.ok(res.rawDiagnostics[0].message.includes(fx.unimportedSecretDef));
  });

  it("4c. TSS0016: intercepts macro attempting to intern internal TY_BOX or outside-model tuple without polluting TypeTable", () => {
    // case 1: insert the internal capture box type TY_BOX
    {
      const fx = makeSingleCallFixture("injectBoxMacro", 300);
      const sizeBefore = fx.typeTable.size;
      const macros = createTypedMacroRunner({
        [fx.macroDef]: (ctx) => {
          ctx.editor.internType({ tag: TY_BOX, inner: fx.tNum });
        },
      });

      const res = runT2Macro({
        work: fx.work,
        typeTable: fx.typeTable,
        program: fx.program,
        macros,
      });
      assert.equal(res.ok, false);
      assert.equal(res.rawDiagnostics.length, 1);
      assert.equal(res.rawDiagnostics[0].code, TSS0016);
      assert.equal(res.rawDiagnostics[0].utf8Pos, 300);
      assert.ok(res.rawDiagnostics[0].message.includes("TY_BOX"));
      assert.equal(fx.typeTable.size, sizeBefore, "Rejected TY_BOX must not pollute module TypeTable");
      assert.equal(fx.typeTable.internArray(fx.typeTable.internArray(fx.tNum)), sizeBefore + 2, "ids go on where the accepted types end");
    }

    // case 2: a middle rest tuple `[number, ...string[], number]`, outside the Lean type model
    {
      const fx = makeSingleCallFixture("outsideModelTupleMacro", 332);
      const sizeBefore = fx.typeTable.size;
      const macros = createTypedMacroRunner({
        [fx.macroDef]: (ctx) => {
          ctx.editor.internTupleType([
            { kind: TUP_REQ, type: fx.tNum },
            { kind: TUP_REST, type: fx.tStr },
            { kind: TUP_REQ, type: fx.tNum },
          ]);
        },
      });

      const res = runT2Macro({
        work: fx.work,
        typeTable: fx.typeTable,
        program: fx.program,
        macros,
      });
      assert.equal(res.ok, false);
      assert.equal(res.rawDiagnostics.length, 1);
      assert.equal(res.rawDiagnostics[0].code, TSS0016);
      assert.equal(res.rawDiagnostics[0].utf8Pos, 332);
      assert.equal(fx.typeTable.size, sizeBefore);
    }
  });

  it("4d. TSS0017: macro produces ill-typed call argument & assignment nodes -> intercepted by subsequent verifyTirSeg Layer 1 subtype.gen.ts check", () => {
    const fx = makeSingleCallFixture("illTypedSynthMacro", 408);

    const macros = createTypedMacroRunner({
      [fx.macroDef]: (ctx) => {
        // expansion legally uses ALLOW_TIR nodes and model basic types (string / number), so t2-macro itself completes (expandedCount = 1),
        // but it passes a string to expectNumber("oops") and assigns a string to the number variable resultNum = "bad" on purpose
        const badCall = ctx.editor.call(
          fx.tNum,
          ctx.editor.ident(fx.tTakeNumFn, fx.bExpectNum),
          [ctx.editor.litStr(fx.tStr, "oops-not-a-number")],
        );
        const badAssign = ctx.editor.assign(
          fx.tNum,
          AOP_ASSIGN,
          ctx.editor.ident(fx.tNum, fx.bTargetNum),
          ctx.editor.litStr(fx.tStr, "bad-rhs-string"),
        );
        ctx.editor.replaceSiteWith(ctx.editor.seq(fx.tNum, badAssign, badCall));
      },
    });

    const t2Res = runT2Macro({
      work: fx.work,
      typeTable: fx.typeTable,
      program: fx.program,
      macros,
    });
    assert.equal(t2Res.ok, true);
    assert.equal(t2Res.expandedCount, 1);
    assert.equal(fx.work.expansionOf(asExprId(fx.callSite)), asExpansionId(1));

    // tv-verify-tir layer 1 right after runs subtype.gen.ts on the macro-built nodes with ExpansionId = 1 and reports exactly 2 TSS0017 pointing back to macro call site 408
    const verifyRes = verifyTirSeg(
      fx.work,
      { typeTable: fx.typeTable, typeCtx: new LocalProgramTypeContext(fx.program, fx.typeTable) },
    );
    assert.equal(verifyRes.ok, false);
    const d17 = verifyRes.diagnostics.filter((d) => d.code === TSS0017);
    assert.equal(d17.length, 2, JSON.stringify(verifyRes.diagnostics));
    for (const d of d17) {
      assert.equal(d.expansionId, asExpansionId(1));
      assert.equal(d.pos, 408);
      assert.equal(d.isInternalContractError, false);
    }
  });
});

describe("development declaration metadata", () => {
  function collect(names, dev = true, insert = false, topLevel = false) {
    const mod = makeModuleKey("app", "state.ts");
    const { work: w, tt, tb: b } = tirFixture(mod);
    w.hasMacroCalls = true;
    const num = tt.internNumber();
    const fn = tt.internFunc([{ params: [], returnType: num }]);
    const macro = w.addDecl("make", "make", DECL_FUNC, fn);
    const binding = w.addBind("make", fn, BIND_FUNC, macro);
    const body = [];
    if (insert) body.push(b.exprStmt(b.arrowFn(fn, 0, b.litNum(num, 10))));
    for (const name of names) {
      const local = w.addBind(name, num, BIND_CONST);
      body.push(b.block([b.varStmt(VAR_CONST, b.ident(num, local), b.call(num, b.ident(fn, binding), []))]));
    }
    const parent = w.addDecl("outer", "outer", DECL_FUNC, fn);
    w.addRoot(topLevel ? b.block(body) : b.funcDecl(parent, b.block(body), []));
    const seg = sealTir(w, tt);
    const result = [];
    const key = makeDefKey(mod, "make");
    const res = runT2Macro({
      work: WorkSeg.fromTir(seg), program: assembleProgramIndex([seg]),
      project: { dev, dir: "", locales: [], readText: () => undefined },
      macroRegistry: new Set([key]),
      macros: createTypedMacroRunner({ [key]: ctx => {
        result.push(ctx.declaration);
        ctx.editor.replaceSiteWith(ctx.editor.litNum(ctx.editor.internPrimitiveType(TY_NUMBER), 1));
      }}),
    });
    assert.deepEqual(res.diagnostics, []);
    assert.equal(result.length, names.length);
    return result;
  }

  it("unrelated arrows and sibling bindings leave the declaration stable", () => {
    const [base] = collect(["count"]);
    assert.equal(base.name, "count");
    assert.ok(base.parent.includes("outer"));
    assert.equal(base.inFunction, true);
    assert.equal(collect(["count"], true, false, true)[0].inFunction, false);
    assert.equal(base.ambiguous, false);
    assert.deepEqual(collect(["other", "count"], true, true)[1], base);
  });
  it("marks both shadows ambiguous and supplies no identity in release", () => {
    assert.deepEqual(collect(["x", "x"]).map(d => [d.ambiguous, d.ordinal]), [[true, 0], [true, 1]]);
    assert.deepEqual(collect(["x"], false), [undefined]);
  });
});

describe("development JSX anchors", () => {
  function collect(groups, dev = true, container = false) {
    const mod = makeModuleKey("app", "view.tsx");
    const { work: w, tb: b } = tirFixture(mod);
    const t = w.types.internUnknown(), s = w.types.internString();
    const fn = w.types.internFunc([{ params: [], returnType: t }]);
    const factory = w.addDecl("jsx", "jsx", DECL_FUNC, fn);
    const tag = name => w.addBind(name, fn, BIND_FUNC, w.addDecl(name, name, DECL_FUNC, fn));
    const tags = { Box: tag("Box"), Row: tag("Row"), Other: tag("Other") };
    function element(name, attrs, children) {
      // `attrs` is an object, or an ordered list of [name, value] pairs / "spread" markers.
      const entries = (Array.isArray(attrs) ? attrs : Object.entries(attrs)).map(e => e === "spread"
        ? emitUnary(w, TK_JSX_SPREAD, NO_TYPE, b.litStr(s, "props"), 0)
        : emitUnary(w, TK_JSX_ATTR, NO_TYPE, b.litStr(s, e[1]), w.internStr(e[0])));
      return emitCallRecv(w, TK_JSX_ELEM, t, b.ident(fn, tags[name]), factory, [...entries, ...children]);
    }
    for (const group of groups) {
      const children = group.map(({ tag = "Row", text = "", list, inner, ...attrs }) =>
        element(tag, list ?? attrs, [inner ? element("Row", {}, []) : b.litStr(s, text)]));
      w.addRoot(b.exprStmt(element("Box", {}, children)));
    }
    w.hasMacroCalls = true;
    const seg = sealTir(w, w.types);
    const key = makeDefKey(mod, "jsx"), rows = [];
    const work = WorkSeg.fromTir(seg);
    const result = runT2Macro({
      work, program: assembleProgramIndex([seg]), macroRegistry: new Set(container ? [key, makeDefKey(mod, "Box")] : [key]),
      project: { dev, dir: "", locales: [], readText: () => undefined },
      macros: createTypedMacroRunner({ [key]: ctx => {
        const tag = ctx.reader.readJsxElement(ctx.site).tag;
        if (ctx.reader.readIdent(tag).name === "Row") rows.push(ctx.declaration);
        ctx.editor.replaceSiteWith(ctx.editor.litUndef(t));
      }, ...(container && { [makeDefKey(mod, "Box")]: ctx => {
        ctx.editor.replaceSiteWith(ctx.editor.moveNode(ctx.reader.readJsxElement(ctx.site).children[0]));
      } }) }),
    });
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(verifyTirSeg(work, { verifyFull: true }).diagnostics, []);
    return rows;
  }

  it("ignores text, class, props and unrelated tags, but separates equal tags and parents", () => {
    const before = collect([[{ class: "p-4", text: "first" }, {}], [{}]]);
    const after = collect([[{ tag: "Other" }, { class: "p-6", title: "edit", text: "next" }, {}], [{}]]);
    assert.deepEqual(after, before);
    assert.deepEqual(before.map(d => [d.ordinal, d.ambiguous, d.jsxKeyed]), [[0, false, false], [1, false, false], [0, false, false]]);
    assert.notEqual(before[0].parent, before[2].parent);
  });

  it("keyed siblings share the runtime-key namespace and never shift unkeyed ordinals", () => {
    const [a, b, plain] = collect([[{ key: "a" }, { key: "b" }, {}]]);
    assert.equal(a.jsxKeyed, true);
    assert.deepEqual(a, b);
    assert.deepEqual(collect([[{}, { key: "b" }, { key: "a" }]]), [plain, b, a]);
    assert.deepEqual(collect([[{}]], false), [undefined]);
  });

  it("an element a container macro holds back keeps its identity", () => {
    assert.deepEqual(collect([[{}]], true, true), collect([[{}]]));
  });

  it("the last same-name key wins and a later spread makes the key dynamic", () => {
    const parentOf = list => collect([[{ list, inner: true }]])[0].parent;
    const keyed = parentOf([["key", "a"]]);
    assert.notEqual(parentOf([["key", "a"], ["key", "b"]]), keyed);
    assert.equal(parentOf([["key", "a"], ["key", "b"]]), parentOf([["key", "b"]]));
    assert.equal(parentOf([["key", "a"], "spread"]), parentOf([["key", "a"], "spread", ["x", "1"]]));
    assert.notEqual(parentOf([["key", "a"], "spread"]), keyed);
    assert.equal(parentOf(["spread", ["key", "a"]]), keyed);
    assert.equal(parentOf([["key", "a"], ["key", "b"], "spread"]), parentOf([["key", "z"], "spread"]));
  });
});

it("a local or parameter is not the function that owns it", () => {
  const { work, tt, tb, num } = tirFixture(makeModuleKey("app", "local.ts"));
  const owner = work.addDecl("tag", "tag", DECL_FUNC, tt.internFunc([{ params: [], returnType: num }]));
  const local = work.addBind("x", num, BIND_LET, owner);
  const named = work.addBind("tag", num, BIND_FUNC, owner);
  const ids = [local, named].map((bind) => tb.ident(num, bind));
  for (const id of ids) work.addRoot(tb.exprStmt(id));
  const program = assembleProgramIndex([sealTir(work, tt)]);
  assert.equal(resolveExprTargetDef(work, program, ids[0]), undefined);
  assert.notEqual(resolveExprTargetDef(work, program, ids[1]), undefined);
});

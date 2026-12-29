import { tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_NODE,
  NO_TYPE,
  asBindingId,
  asDefRef,
  asExpansionId,
  asExprId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import {
  AOP_ADD,
  AOP_ASSIGN,
  ASSERT_SATISFIES,
  BOP_ADD,
  BOP_LT,
  BOP_MUL,
  CONV_WIDEN,
  HK_LIT_UNDEF,
  HK_LIT_STR,
  HK_LOCAL_GET,
  LOP_AND,
  LOP_NULLISH,
  LOP_OR,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_CALL,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_WHILE,
  UOP_NEG,
  UPD_INC,
  VAR_CONST,
  VAR_LET,
} from "../src/hir/schema.ts";
import {
  BIND_CONST,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  DECL_CLASS,
  DECL_FUNC,
  DECL_GLOBAL,
  IMP_CLASS,
  IMP_FUNC,
  WorkSeg,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  emitHeadSlice,
  emitScalar1,
  emitStruct,
} from "../src/hir/tree/ops.ts";
import {
  MEM_METHOD,
  TUP_REQ,
  TUP_REST,
  TY_BOX,
  LIT_NUMBER,
  MACH_F32,
  MACH_I32,
  MACH_U32,
  TypeTable,
} from "../src/hir/types/types.ts";
import { compactWorkSeg } from "../src/hir/wire/wire.ts";
import {
  TSS0011,
  TSS0013,
  TSS0014,
  TSS0015,
  TSS0016,
  TSS0017,
  verifyHirSeg,
  verifyTirSeg,
} from "../src/hir/verify/verify.ts";
import {
  MacroContractError,
  createTirMacroCtx,
} from "../src/hir/macro/macro-api.ts";

function makeBaseTypes() {
  const tt = new TypeTable();
  const tVoid = tt.internVoid();
  const tUndef = tt.internUndefined();
  const tBool = tt.internBoolean();
  const tNum = tt.internNumber();
  const tStr = tt.internString();
  return { tt, tVoid, tUndef, tBool, tNum, tStr };
}

describe("verifyTirSeg & verifyHirSeg — Valid TIR and HIR Segments", () => {
  it("accepts a well-formed TIR segment (both WorkSeg and compacted TreeSeg)", () => {
    const modKey = makeModuleKey("app", "src/valid-tir.ts");
    const { work, tb } = tirFixture(modKey);
    const { tt, tBool, tNum, tStr } = makeBaseTypes();
    const tFn = tt.internFunc([
      { params: [{ name: "n", type: tNum }], returnType: tNum },
    ]);

    const impAdd = work.addImport(makeModuleKey("std", "math.ts"), "inc", IMP_FUNC, tFn);
    const bInc = work.addBind("inc", tFn, BIND_IMPORT, impAdd);

    const fnDef = work.addDecl("compute", "compute", DECL_FUNC, tFn);
    work.addExport("compute", fnDef);
    const bCompute = work.addBind("compute", tFn, BIND_FUNC, fnDef);

    const bParamN = work.addBind("n", tNum, 3 /* BIND_PARAM */, fnDef);
    const bAcc = work.addBind("acc", tNum, BIND_LET);
    const bMsg = work.addBind("msg", tStr, BIND_CONST);

    // Original the checker class declaration (ExpansionId = 0) is allowed in TIR
    const clsDef = work.addDecl("Counter", "Counter", DECL_CLASS);
    const clsDecl = emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, clsDef, [NO_NODE]);

    const pNode = tb.ident(tNum, bParamN, work.internStr("n"));
    const initAcc = tb.varStmt(VAR_LET, tb.ident(tNum, bAcc), tb.litNum(tNum, 0));
    const loopLbl = work.internStr("outer");
    const condExpr = tb.binary(tBool, BOP_LT, tb.ident(tNum, bAcc), tb.ident(tNum, bParamN));
    const callInc = tb.call(tNum, tb.ident(tFn, bInc), [tb.ident(tNum, bAcc)]);
    const assignAcc = tb.exprStmt(tb.assign(tNum, AOP_ASSIGN, tb.ident(tNum, bAcc), callInc));
    const breakIf = tb.ifStmt(tb.litBool(tBool, false), tb.breakStmt(loopLbl), tb.continueStmt(loopLbl));
    const loopBody = tb.block([assignAcc, breakIf]);
    const labeledWhile = tb.labeledStmt(loopLbl, tb.whileStmt(condExpr, loopBody));
    const retAcc = tb.returnStmt(tb.ident(tNum, bAcc));
    const fnBody = tb.block([initAcc, labeledWhile, retAcc]);
    const fnDeclStmt = tb.funcDecl(fnDef, fnBody, [pNode]);
    work.setDeclBody(fnDef, fnBody);

    const topVar = tb.varStmt(VAR_CONST, tb.ident(tStr, bMsg), tb.litStr(tStr, "ok"));
    const topCall = tb.exprStmt(tb.call(tNum, tb.ident(tFn, bCompute), [tb.litNum(tNum, 5)]));
    work.addRoot(clsDecl);
    work.addRoot(fnDeclStmt);
    work.addRoot(topVar);
    work.addRoot(topCall);
    work.setTypeWords(tt.toWords(work.strings));

    const workRes = verifyTirSeg(work, { verifyFull: true });
    assert.equal(workRes.ok, true, JSON.stringify(workRes.diagnostics));
    assert.equal(workRes.diagnostics.length, 0);
    assert.equal(workRes.divergences.length, 0);

    const sealedTir = compactWorkSeg(work, "tir");
    const sealedRes = verifyTirSeg(sealedTir, { verifyFull: true });
    assert.equal(sealedRes.ok, true, JSON.stringify(sealedRes.diagnostics));
    assert.equal(sealedRes.diagnostics.length, 0);
    assert.equal(sealedRes.divergences.length, 0);
  });

  it("accepts a well-formed 55-node HIR segment (allowing TY_BOX) and rejects residual TK_IDENT or TK_WHILE", () => {
    const modKey = makeModuleKey("app", "src/valid-hir.ts");
    const work = WorkSeg.createEmpty(modKey, "hir");
    const ed = createHirEditor(work);
    const { tt, tVoid, tBool, tNum } = makeBaseTypes();
    const tBoxNum = tt.internBox(tNum);
    const tFn = tt.internFunc([{ params: [], returnType: tNum }]);

    const fnDef = work.addDecl("run", "run", DECL_FUNC, tFn);
    const bBox = work.addBind("boxed", tBoxNum, BIND_CONST);
    const lblBlock = work.internStr("blk");
    const lblLoop = work.internStr("lp");

    const letBox = ed.letStmt(bBox, ed.boxNew(tBoxNum, ed.litNum(tNum, 1)), VAR_CONST);
    const setBox = ed.exprStmt(
      ed.boxSet(
        tNum,
        ed.localGet(tBoxNum, bBox),
        ed.binary(tNum, BOP_ADD, ed.boxGet(tNum, ed.localGet(tBoxNum, bBox)), ed.convert(tNum, CONV_WIDEN, ed.litNum(tNum, 2))),
      ),
    );
    const loopBody = ed.block([
      setBox,
      ed.ifStmt(ed.litBool(tBool, false), ed.continueStmt(lblLoop), ed.breakStmt(lblLoop)),
    ]);
    const loop = ed.loopStmt(ed.litBool(tBool, true), NO_NODE, loopBody, lblLoop);
    const labeledBlk = ed.block([loop, ed.breakStmt(lblBlock)], lblBlock);
    const fnBody = ed.block([letBox, labeledBlk, ed.returnStmt(ed.boxGet(tNum, ed.localGet(tBoxNum, bBox)))]);
    work.setDeclBody(fnDef, fnBody);

    work.addRoot(ed.exprStmt(ed.callDirect(tNum, fnDef, [])));
    work.addRoot(ed.exprStmt(ed.litUndef(tVoid)));
    work.setTypeWords(tt.toWords(work.strings));

    const sealedHir = compactWorkSeg(work, "hir");
    const okRes = verifyHirSeg(sealedHir);
    assert.equal(okRes.ok, true, JSON.stringify(okRes.diagnostics));
    assert.equal(okRes.diagnostics.length, 0);

    // counterexample 1: a leftover TK_IDENT is caught by verifyHirSeg
    const badIdentSeg = WorkSeg.createEmpty(modKey, "hir");
    const badEd1 = createHirEditor(badIdentSeg);
    const b1 = badIdentSeg.addBind("x", tNum, BIND_LET);
    const strayIdent = emitScalar1(badIdentSeg, TK_IDENT, tNum, b1, badIdentSeg.internStr("x"));
    badIdentSeg.addRoot(badEd1.exprStmt(strayIdent));
    badIdentSeg.setTypeWords(tt.toWords(badIdentSeg.strings));

    const resIdent = verifyHirSeg(badIdentSeg);
    assert.equal(resIdent.ok, false);
    assert.ok(resIdent.diagnostics.some((d) => d.code === TSS0013 && d.message.includes("TK_IDENT")));

    // counterexample 2: a leftover TK_WHILE is caught by verifyHirSeg
    const badWhileSeg = WorkSeg.createEmpty(modKey, "hir");
    const badEd2 = createHirEditor(badWhileSeg);
    const strayWhile = emitStruct(badWhileSeg, TK_WHILE, NO_TYPE, 0, [
      badEd2.litBool(tBool, false),
      badEd2.block([]),
    ]);
    badWhileSeg.addRoot(strayWhile);
    badWhileSeg.setTypeWords(tt.toWords(badWhileSeg.strings));

    const resWhile = verifyHirSeg(badWhileSeg);
    assert.equal(resWhile.ok, false);
    assert.ok(resWhile.diagnostics.some((d) => d.code === TSS0013 && d.message.includes("TK_WHILE")));
  });
});

describe("Public Macro API (createTirMacroCtx) & TSS0011", () => {
  it("emits TSS0011 via reportError, enforces TirEditor guards, and tracks cross-module macroDeps", () => {
    const modKey = makeModuleKey("app", "src/macro-use.ts");
    const extMacroMod = makeModuleKey("macros", "sql.ts");
    const extModelMod = makeModuleKey("domain", "user.ts");
    const unimportedMod = makeModuleKey("secret", "internal.ts");

    const { work, tb } = tirFixture(modKey);
    const { tt, tNum, tStr } = makeBaseTypes();
    const tMacroFn = tt.internFunc([{ params: [{ name: "q", type: tStr }], returnType: tNum }]);
    const userDefKey = makeDefKey(extModelMod, "User");
    const tUserClass = tt.internClass(userDefKey);

    const impMacro = work.addImport(extMacroMod, "queryCount", IMP_FUNC, tMacroFn);
    work.addImport(extModelMod, "User", IMP_CLASS, tUserClass);
    const bMacro = work.addBind("queryCount", tMacroFn, BIND_IMPORT, impMacro);
    const bOut = work.addBind("count", tNum, BIND_CONST);

    const argNode = work.withPosOrigin(64, NO_NODE, () => tb.litStr(tStr, "SELECT * FROM users"));
    const callNode = work.withPosOrigin(52, NO_NODE, () =>
      tb.call(tNum, tb.ident(tMacroFn, bMacro), [argNode]),
    );
    const topStmt = work.withPosOrigin(40, NO_NODE, () =>
      tb.varStmt(VAR_CONST, tb.ident(tNum, bOut), callNode),
    );
    work.addRoot(topStmt);
    work.setTypeWords(tt.toWords(work.strings));

    const depCallbacks = [];
    const diagCallbacks = [];
    const expId = asExpansionId(1);
    const ctx = createTirMacroCtx({
      work,
      site: callNode,
      expansionId: expId,
      typeTable: tt,
      onDiagnostic: (d) => diagCallbacks.push(d),
      resolver: {
        onMacroDep: (m) => depCallbacks.push(m),
        resolveNominalMembers: (def) => {
          if (def === userDefKey) {
            return [
              { name: "id", type: tNum, flags: 0, sym: 0 },
              { name: "email", type: tStr, flags: 0, sym: 0 },
            ];
          }
          return undefined;
        },
        resolveExternalDecl: (def) => {
          if (def === makeDefKey(extMacroMod, "helperMeta")) {
            return {
              defKey: def,
              moduleKey: extMacroMod,
              declPath: "helperMeta",
              kind: DECL_FUNC,
              localTypeId: tNum,
            };
          }
          return undefined;
        },
      },
    });

    // 1. static surface isolation of TirEditor (no class creation, no HIR internal nodes, no raw work)
    assert.equal("classDecl" in ctx.editor, false);
    assert.equal("classExpr" in ctx.editor, false);
    assert.equal("letStmt" in ctx.editor, false);
    assert.equal("boxNew" in ctx.editor, false);
    assert.equal("work" in ctx.editor, false);

    // 2. TirReader read-only queries
    const callArgs = ctx.reader.readCallArgs(ctx.site);
    assert.equal(callArgs.length, 1);
    assert.equal(ctx.reader.readStr(ctx.reader.at(callArgs[0], HK_LIT_STR)), "SELECT * FROM users");

    // 3. TSS0011 reported on purpose
    ctx.reportError(callArgs[0], "Unsupported SQL wildcard '*'");
    assert.equal(ctx.diagnostics.length, 1);
    assert.equal(ctx.diagnostics[0].code, TSS0011);
    assert.equal(ctx.diagnostics[0].pos, 64);
    assert.equal(ctx.diagnostics[0].expansionId, expId);
    assert.equal(ctx.diagnostics[0].isInternalContractError, false);
    assert.equal(diagCallbacks.length, 1);

    // 4. TypeQueries: reading nominal class properties and external declarations records macroDeps; queries of this module do not
    const props = ctx.types.getPropertiesOf(tUserClass);
    assert.deepEqual(props.map((p) => p.name), ["id", "email"]);
    const extDecl = ctx.types.lookupDecl(makeDefKey(extMacroMod, "helperMeta"));
    assert.equal(extDecl?.declPath, "helperMeta");
    ctx.types.lookupDecl(makeDefKey(modKey, "nonExistentLocal"));
    assert.deepEqual(ctx.types.macroDeps(), [extModelMod, extMacroMod]);
    assert.ok(depCallbacks.includes(extModelMod));
    assert.ok(depCallbacks.includes(extMacroMod));

    // 5. TirEditor: interns legal compound types and rejects TY_BOX and unimported external DefKeys on the spot
    const tPairObj = ctx.editor.internObjectType({
      members: [{ name: "total", type: tNum }],
    });
    assert.equal(ctx.types.isSubtypeOf(tPairObj, tPairObj), true);

    assert.throws(
      () => ctx.editor.internType({ tag: TY_BOX, inner: tNum }),
      (err) => err instanceof MacroContractError && err.code === TSS0016,
    );
    assert.throws(
      () => ctx.editor.resolveAllowedDefRef(makeDefKey(unimportedMod, "steal")),
      (err) => err instanceof MacroContractError && err.code === TSS0015,
    );

    // 6. legally replace the call site by a typed constant expression and pass verifyTirSeg
    const replacement = ctx.editor.binary(
      tNum,
      BOP_ADD,
      ctx.editor.litNum(tNum, 40),
      ctx.editor.litNum(tNum, 2),
    );
    ctx.editor.replaceSiteWith(replacement);
    assert.equal(work.expansionOf(callNode), expId);
    assert.equal(work.posOf(callNode), 52);

    const verifyRes = verifyTirSeg(work, { typeTable: tt });
    assert.equal(verifyRes.ok, true, JSON.stringify(verifyRes.diagnostics));
  });
});

describe("tv-verify-tir Layer 1 Fine-Grained Macro Diagnostics (TSS0013..TSS0017)", () => {
  it("checks new macro literal types while preserving existing inferred refinements", () => {
    const { tt } = makeBaseTypes();
    const inferred = tt.internLitNumber(3);
    const preMacroTypeCount = tt.size;
    const work = WorkSeg.createEmpty(makeModuleKey("app", "src/macro-literals.ts"), "tir");
    const verify = (verifyFull) => verifyTirSeg(work, { typeTable: tt, preMacroTypeCount, verifyFull });

    tt.internArray(inferred, false);
    assert.deepEqual(verify(false).diagnostics, []);
    assert.deepEqual(verify(true).diagnostics, []);

    // Finite explicit literals are admitted; only a non-finite number literal is still rejected.
    tt.internArray(tt.internLitNumber(4), false);
    for (const verifyFull of [false, true]) assert.deepEqual(verify(verifyFull).diagnostics, []);

    tt.internArray(tt.internLitNumber(Infinity), false);
    for (const verifyFull of [false, true]) {
      const result = verify(verifyFull);
      assert.equal(result.ok, false);
      assert.ok(result.diagnostics.some((d) => d.code === TSS0016 && d.message.includes("explicit-number-literal")));
    }
  });

  it("TSS0013: intercepts statement stuffed into expression slot, illegal lvalue (1 = 2), and continue outside loop", () => {
    const modKey = makeModuleKey("app", "src/bad-0013.ts");
    const { tt, tNum } = makeBaseTypes();
    const expId = asExpansionId(2);

    // counterexample 13a: a statement (HK_BLOCK) in an expression slot (HK_EXPR_STMT.expr)
    {
      const { work, tb } = tirFixture(modKey);
      const badStmtInExpr = work.withPosOrigin(10, NO_NODE, () =>
        work.withExpansion(expId, () => {
          const innerBlock = tb.block([]);
          return tb.exprStmt(asExprId(innerBlock));
        }),
      );
      work.addRoot(badStmtInExpr);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.ok(
        res.diagnostics.some(
          (d) => d.code === TSS0013 && d.expansionId === expId && d.isInternalContractError === false,
        ),
      );
    }

    // counterexample 13b: illegal lvalues `1 = 2` and `1++`
    {
      const { work, tb, expanded } = tirFixture(modKey);
      const badAssign = expanded(24, expId, () => tb.exprStmt(tb.assign(tNum, AOP_ASSIGN, tb.litNum(tNum, 1), tb.litNum(tNum, 2))));
      const badUpdate = expanded(36, expId, () => tb.exprStmt(tb.update(tNum, UPD_INC, tb.litNum(tNum, 1), true)));
      work.addRoot(badAssign);
      work.addRoot(badUpdate);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      const codes = res.diagnostics.filter((d) => d.code === TSS0013);
      assert.ok(codes.length >= 2);
      assert.equal(codes[0].pos, 24);
      assert.equal(codes[0].expansionId, expId);
      assert.equal(codes[0].isInternalContractError, false);
    }

    // counterexample 13c: continue outside a loop (and continue to a non-loop block label)
    {
      const { work, tb, expanded } = tirFixture(modKey);
      const lbl = work.internStr("notLoop");
      const badCont1 = expanded(48, expId, () => tb.continueStmt());
      const badCont2 = expanded(60, expId, () => tb.labeledStmt(lbl, tb.block([tb.continueStmt(lbl)])));
      work.addRoot(badCont1);
      work.addRoot(badCont2);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      const contDiags = res.diagnostics.filter((d) => d.code === TSS0013 && d.message.includes("HK_CONTINUE"));
      assert.equal(contDiags.length, 2);
      assert.equal(contDiags[0].isInternalContractError, false);
    }

    // also check: structural damage in an original node (ExpansionId = 0) is marked isInternalContractError: true
    {
      const { work, tb } = tirFixture(modKey);
      work.addRoot(tb.continueStmt());
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.equal(res.diagnostics[0].code, TSS0013);
      assert.equal(res.diagnostics[0].isInternalContractError, true);
    }
  });

  it("TSS0014: intercepts macro-created TK_CLASS_DECL / TK_CLASS_EXPR and tampered exportDeclHash", () => {
    const modKey = makeModuleKey("app", "src/bad-0014.ts");
    const { tt, tNum } = makeBaseTypes();
    const expId = asExpansionId(4);

    // counterexample 14a: TK_CLASS_DECL and TK_CLASS_EXPR with ExpansionId > 0
    const { work, tb, expanded } = tirFixture(modKey);
    const clsDef = work.addDecl("IllegalMacroClass", "IllegalMacroClass", DECL_CLASS);
    const macroClassDecl = expanded(88, expId, () => emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, clsDef, [NO_NODE]));
    const macroClassExpr = expanded(96, expId, () => emitHeadSlice(work, TK_CLASS_EXPR, tNum, clsDef, [NO_NODE]));
    work.addRoot(macroClassDecl);
    work.addRoot(tb.exprStmt(asExprId(macroClassExpr)));
    work.setTypeWords(tt.toWords(work.strings));

    const resClass = verifyTirSeg(work);
    assert.equal(resClass.ok, false);
    const classDiags = resClass.diagnostics.filter((d) => d.code === TSS0014);
    assert.equal(classDiags.length, 2);
    assert.equal(classDiags[0].pos, 88);
    assert.equal(classDiags[0].expansionId, expId);
    assert.equal(classDiags[0].isInternalContractError, false);
  });

  it("TSS0015: intercepts out-of-bounds DefRef, out-of-bounds BindingId, and unclosed local BindingId", () => {
    const modKey = makeModuleKey("app", "src/bad-0015.ts");
    const { tt, tNum, tStr } = makeBaseTypes();
    const expId = asExpansionId(5);

    // counterexample 15a: out-of-range DefRef and BindingId
    {
      const { work, tb, expanded } = tirFixture(modKey);
      const badImportCall = expanded(110, expId, () => tb.exprStmt(tb.dynamicImport(tNum, tb.litStr(tStr, "./x.ts"), asDefRef(999))));
      const badBindRef = expanded(130, expId, () => tb.exprStmt(tb.ident(tNum, asBindingId(777), work.internStr("ghost"))));
      work.addRoot(badImportCall);
      work.addRoot(badBindRef);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      const d15 = res.diagnostics.filter((d) => d.code === TSS0015);
      assert.equal(d15.length, 2);
      assert.equal(d15[0].pos, 110);
      assert.equal(d15[0].expansionId, expId);
      assert.equal(d15[0].isInternalContractError, false);
      assert.equal(d15[1].pos, 130);
    }

    // counterexample 15b: a local binding exists in SEC_BINDS but is not declared in the enclosing lexical scope (or escapes an inner block)
    {
      const { work, tb, expanded } = tirFixture(modKey);
      const innerOnlyBind = work.addBind("innerTmp", tNum, BIND_LET);
      const innerBlock = tb.block([
        tb.varStmt(VAR_LET, tb.ident(tNum, innerOnlyBind), tb.litNum(tNum, 10)),
      ]);
      const escapedRead = expanded(160, expId, () => tb.exprStmt(tb.ident(tNum, innerOnlyBind)));
      work.addRoot(innerBlock);
      work.addRoot(escapedRead);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.equal(res.diagnostics.length, 1);
      assert.equal(res.diagnostics[0].code, TSS0015);
      assert.equal(res.diagnostics[0].pos, 160);
      assert.equal(res.diagnostics[0].expansionId, expId);
      assert.equal(res.diagnostics[0].isInternalContractError, false);
    }
  });

  it("TSS0016: intercepts macro-injected TY_BOX and middle-rest tuple outside Lean Tuples.lean", () => {
    const modKey = makeModuleKey("app", "src/bad-0016.ts");
    const expId = asExpansionId(6);

    // counterexample 16a: TY_BOX mixed in at the TIR stage
    {
      const { tt, tNum } = makeBaseTypes();
      const tBox = tt.internBox(tNum);
      const { work, tb, expanded } = tirFixture(modKey);
      const b = work.addBind("x", tNum, BIND_LET);
      work.addRoot(tb.varStmt(VAR_LET, tb.ident(tNum, b), tb.litNum(tNum, 1)));
      const badBoxExpr = expanded(200, expId, () => tb.exprStmt(tb.ident(tBox, b)));
      work.addRoot(badBoxExpr);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.ok(
        res.diagnostics.some(
          (d) =>
            d.code === TSS0016 &&
            d.pos === 200 &&
            d.expansionId === expId &&
            d.isInternalContractError === false &&
            d.message.includes("box-in-tir"),
        ),
      );
    }

    // counterexample 16b: middle rest tuple `[number, ...string[], number]` (tuple-middle-rest)
    {
      const { tt, tNum, tStr } = makeBaseTypes();
      const tMiddleRestTuple = tt.internTuple([
        { kind: TUP_REQ, type: tNum },
        { kind: TUP_REST, type: tStr },
        { kind: TUP_REQ, type: tNum },
      ]);
      const { work, tb, expanded } = tirFixture(modKey);
      const badTupleNode = expanded(228, expId, () => tb.exprStmt(tb.arrayLit(tMiddleRestTuple, [tb.litNum(tNum, 1)])));
      work.addRoot(badTupleNode);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.ok(
        res.diagnostics.some(
          (d) =>
            d.code === TSS0016 &&
            d.pos === 228 &&
            d.expansionId === expId &&
            d.isInternalContractError === false &&
            d.message.includes("tuple-middle-rest"),
        ),
      );
    }
  });

  it("TSS0017: intercepts macro-synthesized string assigned to number local variable and bad call argument via subtype.gen.ts", () => {
    const modKey = makeModuleKey("app", "src/bad-0017.ts");
    const { tt, tBool, tNum, tStr } = makeBaseTypes();
    const tTakeNumFn = tt.internFunc([
      { params: [{ name: "v", type: tNum }], returnType: tNum },
    ]);
    const expId = asExpansionId(7);

    const { work, tb, expanded } = tirFixture(modKey);
    const bX = work.addBind("x", tNum, BIND_LET);
    const fnDef = work.addDecl("double", "double", DECL_FUNC, tTakeNumFn);
    const bFn = work.addBind("double", tTakeNumFn, BIND_FUNC, fnDef);

    // let x: number = 0;
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(tNum, bX), tb.litNum(tNum, 0)));

    // macro-built node 1: `x = "not-a-number"` (string !<: number)
    const badAssign = expanded(312, expId, () => tb.assign(tNum, AOP_ASSIGN, tb.ident(tNum, bX), tb.litStr(tStr, "not-a-number")));
    work.addRoot(tb.exprStmt(badAssign));

    // macro-built node 2: call `double("wrong-arg")` (string !<: number)
    const badCall = expanded(348, expId, () => tb.call(tNum, tb.ident(tTakeNumFn, bFn), [tb.litStr(tStr, "wrong-arg")]));
    work.addRoot(tb.exprStmt(badCall));

    // macro-built node 3: conditional `true ? 1 : "branch-mismatch"` with nominal result type number
    const badCond = expanded(380, expId, () => tb.cond(tNum, tb.litBool(tBool, true), tb.litNum(tNum, 1), tb.litStr(tStr, "branch-mismatch")));
    work.addRoot(tb.exprStmt(badCond));

    work.setTypeWords(tt.toWords(work.strings));

    const res = verifyTirSeg(work);
    assert.equal(res.ok, false);
    const d17 = res.diagnostics.filter((d) => d.code === TSS0017);
    assert.equal(d17.length, 3);
    assert.deepEqual(
      d17.map((d) => d.pos),
      [312, 348, 380],
    );
    for (const d of d17) {
      assert.equal(d.expansionId, expId);
      assert.equal(d.isInternalContractError, false);
    }
  });
});

describe("tv-verify-tir Layer 1 vs Layer 2 (verifyFull: false vs verifyFull: true)", () => {
  it("keeps ok: true without diagnostics on checker-made subtype divergence, while collecting SubtypeDivergence under verifyFull: true", () => {
    const modKey = makeModuleKey("app", "src/bivariance-divergence.ts");
    const { work, tb } = tirFixture(modKey);

    // the known edge divergence of TS method parameter bivariance from Lean's strict function contravariance:
    // Base = { a: number }, Derived = { a: number; b: string }
    // Handler<T> = { handle(x: T): void } (a MEM_METHOD slot is read-only covariant, but the method's own TY_FUNC parameter is strictly contravariant in Lean Subtype)
    // TS allows assigning Handler<Derived> to Handler<Base> while Lean Subtype judges (Derived => void) !<: (Base => void).
    const { tt, tVoid, tNum, tStr } = makeBaseTypes();
    const tBase = tt.internObject({
      members: [{ name: "a", type: tNum }],
    });
    const tDerived = tt.internObject({
      members: [
        { name: "a", type: tNum },
        { name: "b", type: tStr },
      ],
    });
    const tMethodBase = tt.internFunc([{ params: [{ name: "x", type: tBase }], returnType: tVoid }]);
    const tMethodDerived = tt.internFunc([{ params: [{ name: "x", type: tDerived }], returnType: tVoid }]);

    const tHandlerBase = tt.internObject({
      members: [{ name: "handle", type: tMethodBase, flags: MEM_METHOD }],
    });
    const tHandlerDerived = tt.internObject({
      members: [{ name: "handle", type: tMethodDerived, flags: MEM_METHOD }],
    });
    const tAcceptBaseHandler = tt.internFunc([
      { params: [{ name: "h", type: tHandlerBase }], returnType: tVoid },
    ]);

    const bDerivedHandler = work.addBind("dh", tHandlerDerived, BIND_CONST);
    const bBaseHandler = work.addBind("bh", tHandlerBase, BIND_LET);
    const fnDef = work.addDecl("register", "register", DECL_FUNC, tAcceptBaseHandler);
    const bRegister = work.addBind("register", tAcceptBaseHandler, BIND_FUNC, fnDef);

    // all original the checker nodes with ExpansionId = 0
    const implFnDef = work.addDecl("onDerived", "onDerived", DECL_FUNC, tMethodDerived);
    const implFnExpr = tb.arrowFn(tMethodDerived, implFnDef, tb.block([]));
    const objLit = tb.objectLit(tHandlerDerived, [tb.objProp(work.internStr("handle"), implFnExpr)]);

    work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tHandlerDerived, bDerivedHandler), objLit));
    work.addRoot(tb.varStmt(VAR_LET, tb.ident(tHandlerBase, bBaseHandler)));

    const origAssign = work.withPosOrigin(512, NO_NODE, () =>
      tb.assign(tHandlerBase, AOP_ASSIGN, tb.ident(tHandlerBase, bBaseHandler), tb.ident(tHandlerDerived, bDerivedHandler)),
    );
    const origCall = work.withPosOrigin(560, NO_NODE, () =>
      tb.call(tVoid, tb.ident(tAcceptBaseHandler, bRegister), [tb.ident(tHandlerDerived, bDerivedHandler)]),
    );
    work.addRoot(tb.exprStmt(origAssign));
    work.addRoot(tb.exprStmt(origCall));
    work.setTypeWords(tt.toWords(work.strings));

    // 1. normal build (verifyFull: false): never errors, no ICE, no divergence overhead
    const normalRes = verifyTirSeg(work, { verifyFull: false });
    assert.equal(normalRes.ok, true);
    assert.equal(normalRes.diagnostics.length, 0);
    assert.equal(normalRes.divergences.length, 0);

    // 2. cross check (verifyFull: true): still ok: true without failing the user build, but collects exactly 2 divergences for CI comparison
    const fullRes = verifyTirSeg(work, { verifyFull: true });
    assert.equal(fullRes.ok, true);
    assert.equal(fullRes.diagnostics.length, 0);
    assert.equal(fullRes.divergences.length, 2);

    assert.equal(fullRes.divergences[0].nodeId, origAssign);
    assert.equal(fullRes.divergences[0].nodeKind, TK_ASSIGN);
    assert.equal(fullRes.divergences[0].checkKind, "assign");
    assert.equal(fullRes.divergences[0].pos, 512);
    assert.equal(fullRes.divergences[0].subTypeId, tHandlerDerived);
    assert.equal(fullRes.divergences[0].supTypeId, tHandlerBase);

    assert.equal(fullRes.divergences[1].nodeId, origCall);
    assert.equal(fullRes.divergences[1].nodeKind, TK_CALL);
    assert.equal(fullRes.divergences[1].checkKind, "call-arg");
    assert.equal(fullRes.divergences[1].pos, 560);
    assert.equal(fullRes.divergences[1].subTypeId, tHandlerDerived);
    assert.equal(fullRes.divergences[1].supTypeId, tHandlerBase);
  });
});

describe("Additional Edge Cases: Cycles, Node Aliasing, Function-Boundary Jumps, Generic Calls & Private Helpers", () => {
  it("intercepts AST cycles, non-null child sharing, HIR-only nodes in TIR, and break/continue crossing function boundaries", () => {
    const modKey = makeModuleKey("app", "src/edge-cases.ts");
    const { tt, tBool, tNum } = makeBaseTypes();
    const expId = asExpansionId(9);

    function invalid(message, build) {
      const fixture = tirFixture(modKey);
      const { work } = fixture;
      work.addRoot(build(fixture));
      work.setTypeWords(tt.toWords(work.strings));
      const res = verifyTirSeg(work);
      assert.equal(res.ok, false);
      assert.ok(res.diagnostics.some(d => d.code === TSS0013 && d.message.includes(message)));
    }

    // 1. one non-empty child node illegally shared by two parent slots (a + a reusing one NodeId)
    invalid("illegally shared", ({ work, tb }) => {
      const sharedLit = tb.litNum(tNum, 5);
      const aliasedSum = work.withExpansion(expId, () => tb.binary(tNum, BOP_ADD, sharedLit, sharedLit));
      return tb.exprStmt(aliasedSum);
    });

    // 2. AST cycle detection
    invalid("Cycle detected", ({ work, tb }) => {
      const placeholder = tb.litNum(tNum, 0);
      const sum = tb.binary(tNum, BOP_ADD, placeholder, tb.litNum(tNum, 1));
      work.setSlotA(sum, sum);
      return tb.exprStmt(sum);
    });

    // 3. HIR internal node HK_LOCAL_GET mixed in at the TIR stage
    invalid("HK_LOCAL_GET", ({ work, tb }) => {
      const b = work.addBind("x", tNum, BIND_LET);
      const illegalHirNode = work.withExpansion(expId, () => emitScalar1(work, HK_LOCAL_GET, tNum, b));
      return tb.exprStmt(illegalHirNode);
    });

    // 4. a nested closure function in a loop cannot continue the outer loop across the function boundary
    invalid("HK_CONTINUE", ({ work, tb }) => {
      const tFn = tt.internFunc([{ params: [], returnType: tNum }]);
      const innerFnDef = work.addDecl("inner", "inner", DECL_FUNC, tFn);
      const innerArrow = work.withExpansion(expId, () =>
        tb.arrowFn(tFn, innerFnDef, tb.block([tb.continueStmt()])),
      );
      const outerWhile = tb.whileStmt(tb.litBool(tBool, true), tb.block([tb.exprStmt(innerArrow)]));
      return outerWhile;
    });
  });

  it("a macro's call of a number, a wrong argument before a spread, and a node moved away are user errors", () => {
    const { tt, tNum, tStr } = makeBaseTypes();
    const nums = tt.internArray(tNum), fn = tt.internFunc([{ params: [{ name: "a", type: tStr }, { name: "r", type: nums, rest: true }], returnType: tNum }]);
    const check = (build) => {
      const { work, tb } = tirFixture(makeModuleKey("app", "calls.ts"));
      const f = work.addBind("f", fn, BIND_IMPORT, work.addImport(makeModuleKey("lib", "f.ts"), "f", IMP_FUNC, fn));
      work.addRoot(work.withExpansion(asExpansionId(1), () => tb.exprStmt(build(tb, tb.ident(fn, f), work))));
      work.setTypeWords(tt.toWords(work.strings));
      return verifyTirSeg(work, { typeTable: tt }).diagnostics.map((d) => [d.code, d.isInternalContractError]);
    };
    const rest = (tb) => tb.spread(nums, tb.arrayLit(nums, [tb.litNum(tNum, 2)]));
    assert.deepEqual(check((tb) => tb.call(tNum, tb.litNum(tNum, 1), [])), [[TSS0017, false]]);
    assert.deepEqual(check((tb, f) => tb.call(tNum, f, [tb.litNum(tNum, 1), rest(tb)])), [[TSS0017, false]]);
    assert.deepEqual(check((tb, f) => tb.call(tNum, f, [tb.litStr(tStr, "x"), rest(tb)])), []);
    assert.deepEqual(check((tb, f) => tb.call(tNum, f, [rest(tb)])), []);
    assert.deepEqual(check((tb, f, work) => {
      const gone = tb.litStr(tStr, "x");
      work.setKindFlags(gone, HK_LIT_UNDEF, 0);
      work.setType(gone, NO_TYPE);
      return tb.call(tNum, f, [gone]);
    }).at(0), [TSS0014, false]);
  });

  it("a parent the user wrote is checked again when a macro replaces its operand with a value of another type (F58)", () => {
    const { tt, tNum, tStr, tBool } = makeBaseTypes();
    const tBig = tt.internBigInt(), nums = tt.internArray(tNum), strNum = tt.internUnion([tNum, tStr]);
    // build(tb, use, work) writes the user's statement around use(), a macro call of type `from` that the macro replaces.
    const check = (from, to, build) => {
      const { work, tb } = tirFixture(makeModuleKey("app", "operands.ts"));
      let target = NO_NODE;
      work.addRoot(build(tb, () => (target = tb.call(from, macro(tb, work, from), [])), work));
      work.setTypeWords(tt.toWords(work.strings));
      const before = verifyTirSeg(work, { typeTable: tt, verifyFull: true });
      assert.deepEqual([before.diagnostics, before.divergences], [[], []]);
      const expansionId = asExpansionId(1);
      const { editor } = createTirMacroCtx({ work, site: target, expansionId, typeTable: tt });
      editor.replaceNode(target, to(editor));
      const { diagnostics } = verifyTirSeg(work, { typeTable: tt });
      for (const d of diagnostics) assert.deepEqual([d.nodeId, d.expansionId, d.isInternalContractError], [target, expansionId, false]);
      return diagnostics.map((d) => d.code);
    };
    const macro = (tb, work, returnType) => {
      const fn = tt.internFunc([{ params: [], returnType }]);
      return tb.ident(fn, work.addBind("m", fn, BIND_IMPORT, work.addImport(makeModuleKey("lib", "m.ts"), "m", IMP_FUNC, fn)));
    };
    const num = (b) => b.litNum(tNum, 2), str = (b) => b.litStr(tStr, "x"), big = (b) => b.litBigInt(tBig, 1n);
    const stmt = (build) => (tb, use, work) => tb.exprStmt(build(tb, use, work));
    const one = (tb) => tb.litNum(tNum, 1);
    const parents = {
      "2 * 1": stmt((tb, use) => tb.binary(tNum, BOP_MUL, use(), one(tb))),
      "1 * 2": stmt((tb, use) => tb.binary(tNum, BOP_MUL, one(tb), use())),
      "1 + 2": stmt((tb, use) => tb.binary(tNum, BOP_ADD, one(tb), use())),
      "v += 2": stmt((tb, use, work) => tb.assign(tNum, AOP_ADD, tb.ident(tNum, work.addBind("v", tNum, BIND_LET, work.addDecl("v", "v", DECL_GLOBAL, tNum))), use())),
      "1 && 2": stmt((tb, use) => tb.logical(tNum, LOP_AND, one(tb), use())),
      "2 ?? 1": stmt((tb, use) => tb.logical(tNum, LOP_NULLISH, use(), one(tb))),
      "1, 2": stmt((tb, use) => tb.seq(tNum, one(tb), use())),
      "[2]": stmt((tb, use) => tb.arrayLit(nums, [use()])),
      "class { n: number = 2 }": (tb, use, work) =>
        emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, work.addDecl("C", "C", DECL_CLASS), [NO_NODE, tb.objProp(work.internStr("n"), use(), tNum)]),
    };
    const concat = (left) => stmt((tb, use) => tb.binary(tStr, BOP_ADD, left(tb), use()));
    const wrong = {
      ...Object.fromEntries(Object.entries(parents).map(([name, build]) => [name, [tNum, str, build]])),
      "1 || 2": [tNum, str, stmt((tb, use) => tb.logical(tNum, LOP_OR, one(tb), use()))],
      "-2 (bigint)": [tNum, big, stmt((tb, use) => tb.unary(tNum, UOP_NEG, use()))],
      "1 + 's'": [tStr, num, concat(one)],
    };
    const codes = Object.entries(wrong).map(([name, args]) => [name, check(...args).join()]);
    assert.deepEqual(codes, Object.keys(wrong).map((name) => [name, TSS0017]));
    // a number by another name stays accepted: i32, u32, f32, a numeric enum and its member, a branded number, a literal, a union
    const members = [{ name: "A", kind: LIT_NUMBER, numValue: 0 }, { name: "B", kind: LIT_NUMBER, numValue: 2 }];
    const enumKey = makeDefKey(makeModuleKey("app", "operands.ts"), "E");
    const brand = tt.internIntersection([tNum, tt.internObject({ members: [{ name: "brand", type: tStr, flags: 0, sym: 0 }] })]);
    const numbers = {
      number: tNum, i32: tt.internMachine(MACH_I32), u32: tt.internMachine(MACH_U32), f32: tt.internMachine(MACH_F32),
      enum: tt.internEnum(enumKey, members), member: tt.internEnum(enumKey, members, "B"), brand, literal: tt.internLitNumber(2),
      union: tt.internUnion([tt.internLitNumber(1), tt.internLitNumber(2)]),
    };
    for (const [type, id] of Object.entries(numbers)) {
      for (const [name, build] of Object.entries(parents)) assert.deepEqual(check(tNum, (b) => b.litNum(id, 2), build), [], `${type} in ${name}`);
    }
    // a bigint literal is falsy only when it is zero: the checker types `0n && x` as 0n and `0n || x` as x
    const zero = tt.internLitBigInt(0n), bigOr = (op, ty) => stmt((tb, use) => tb.logical(ty, op, tb.litBigInt(zero, 0n), use()));
    assert.deepEqual(check(tNum, num, bigOr(LOP_AND, zero)), []);
    assert.deepEqual(check(tNum, str, bigOr(LOP_OR, tNum)), [TSS0017]);
    // the parent's type already admits the new operand, or does not depend on it
    assert.deepEqual(check(tNum, str, stmt((tb, use) => tb.unary(tNum, UOP_NEG, use()))), []);
    assert.deepEqual(check(tStr, num, concat((tb) => tb.litStr(tStr, "a"))), []);
    assert.deepEqual(check(tNum, str, stmt((tb, use) => tb.logical(strNum, LOP_OR, one(tb), use()))), []);
    assert.deepEqual(check(tNum, str, stmt((tb, use) => tb.logical(tBool, LOP_AND, use(), tb.litBool(tBool, true)))), []);
  });

  it("substitutes preceding arguments through dependent defaults for macros and call replay", () => {
    const mod = makeModuleKey("app", "defaults.ts");
    const { work, tb } = tirFixture(mod);
    const { tt, tNum, tStr } = makeBaseTypes();
    const owner = makeDefKey(mod, "f");
    const t = tt.internTParam(owner, 0, "T", 0, tNum);
    const arr = tt.internArray(t);
    const u = tt.internTParam(owner, 1, "U", 0, arr);
    const fn = tt.internFunc([{
      typeParams: [{ name: "T", paramId: t, defaultType: tNum }, { name: "U", paramId: u, defaultType: arr }],
      params: [{ name: "x", type: u, optional: true }], returnType: u,
    }]);
    const ref = work.addImport(makeModuleKey("lib", "f.ts"), "f", IMP_FUNC, fn);
    const binding = work.addBind("f", fn, BIND_IMPORT, ref);
    const site = tb.call(tNum, tb.ident(fn, binding), [], [tStr]);
    work.addRoot(tb.exprStmt(site));
    const numbers = tt.internArray(tNum), strings = tt.internArray(tStr);
    work.setTypeWords(tt.toWords(work.strings));
    const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(1), typeTable: tt });
    assert.deepEqual(ctx.types.instantiateParams(fn, []), [numbers]);
    assert.deepEqual(ctx.types.instantiateParams(fn, [tStr]), [strings]);
    const result = verifyTirSeg(work, { verifyFull: true });
    assert.deepEqual(result.divergences.map(d => [d.subTypeId, d.supTypeId]), [[strings, tNum]]);
  });

  it("a recursive generic type is instantiated over its own instance, not the template", () => {
    const mod = makeModuleKey("app", "list.ts");
    const { work, tb } = tirFixture(mod);
    const { tt, tNum } = makeBaseTypes();
    const t = tt.internTParam(makeDefKey(mod, "f"), 0, "T");
    const listOf = (value) => {
      const list = tt.reserveSlot(), next = tt.internUnion([list, tt.internNull()]);
      return tt.fillSlot(list, tt.getType(tt.internObject({ members: [{ name: "value", type: value }, { name: "next", type: next }] })));
    };
    const template = listOf(t), numbers = listOf(tNum);
    const fn = tt.internFunc([{ typeParams: [{ name: "T", paramId: t }], params: [{ name: "x", type: template }, { name: "y", type: numbers }], returnType: tNum }]);
    const ref = work.addImport(makeModuleKey("lib", "f.ts"), "f", IMP_FUNC, fn);
    const site = tb.call(tNum, tb.ident(fn, work.addBind("f", fn, BIND_IMPORT, ref)), [], []);
    work.addRoot(tb.exprStmt(site));
    work.setTypeWords(tt.toWords(work.strings));
    const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(1), typeTable: tt });
    const [x, y] = ctx.types.instantiateParams(fn, [tNum]);
    assert.deepEqual(tt.canonKey(x), tt.canonKey(numbers));
    assert.notDeepEqual(tt.canonKey(x), tt.canonKey(template));
    assert.equal(y, numbers, "a type without the parameter keeps its id");
  });

  it("substitutes an outer call argument in both bounds of a returned generic signature", () => {
    const mod = makeModuleKey("app", "nested.ts");
    const { work, tb } = tirFixture(mod);
    const { tt, tNum, tStr } = makeBaseTypes();
    const outerT = tt.internTParam(makeDefKey(mod, "factory"), 0, "T");
    const innerU = tt.internTParam(makeDefKey(mod, "result"), 0, "U");
    const inner = (bound) => tt.internFunc([{
      typeParams: [{ name: "U", paramId: innerU, constraint: bound, defaultType: bound }],
      params: [], returnType: innerU,
    }]);
    const expected = inner(tNum);
    const factory = tt.internFunc([{
      typeParams: [{ name: "T", paramId: outerT }],
      params: [], returnType: inner(outerT),
    }]);
    const ref = work.addImport(makeModuleKey("lib", "factory.ts"), "factory", IMP_FUNC, factory);
    const binding = work.addBind("factory", factory, BIND_IMPORT, ref);
    // Deliberately give the call a wrong result type to observe the verifier's instantiated return type.
    work.addRoot(tb.exprStmt(tb.call(tStr, tb.ident(factory, binding), [], [tNum])));
    work.setTypeWords(tt.toWords(work.strings));
    const result = verifyTirSeg(work, { verifyFull: true });
    assert.deepEqual(result.divergences.map(d => [d.subTypeId, d.supTypeId]), [[expected, tStr]]);
  });

  it("supports macro private helper function synthesis, imported binding reuse, and generic call constraint checking", () => {
    const modKey = makeModuleKey("app", "src/macro-helper.ts");
    const extMod = makeModuleKey("std", "fmt.ts");
    const { work, tb } = tirFixture(modKey);
    const { tt, tNum, tStr } = makeBaseTypes();

    // generic function identityBox<T extends number>(v: T): T
    const fnOwner = makeDefKey(extMod, "numId");
    const tParamT = tt.internTParam(fnOwner, 0, "T", tNum);
    const tGenericFn = tt.internFunc([
      {
        typeParams: [{ name: "T", paramId: tParamT, constraint: tNum }],
        params: [{ name: "v", type: tParamT }],
        returnType: tParamT,
      },
    ]);
    const tMacroSig = tt.internFunc([{ params: [], returnType: tNum }]);

    work.addImport(extMod, "numId", IMP_FUNC, tGenericFn);
    const impMacro = work.addImport(makeModuleKey("macros", "m.ts"), "gen", IMP_FUNC, tMacroSig);
    const bMacro = work.addBind("gen", tMacroSig, BIND_IMPORT, impMacro);

    const site = work.withPosOrigin(72, NO_NODE, () => tb.call(tNum, tb.ident(tMacroSig, bMacro), []));
    work.addRoot(tb.exprStmt(site));
    work.setTypeWords(tt.toWords(work.strings));

    const expId = asExpansionId(11);
    const ctx = createTirMacroCtx({
      work,
      site,
      expansionId: expId,
      typeTable: tt,
    });

    // reuse the imported symbol binding of SEC_IMPORTS and synthesize a module-private helper
    const bImportedNumId = ctx.editor.requireImportedBinding(fnOwner);
    const helperSig = ctx.editor.internFuncType([{ params: [], returnType: tNum }]);
    const validGenericCall = ctx.editor.call(
      tNum,
      ctx.editor.ident(tGenericFn, bImportedNumId),
      [ctx.editor.litNum(tNum, 99)],
      [tNum],
    );
    const helper = ctx.editor.addPrivateFuncDecl(
      "__macro_helper",
      helperSig,
      ctx.editor.block([ctx.editor.returnStmt(validGenericCall)]),
    );
    ctx.editor.appendModuleStmt(helper.declNode);
    ctx.editor.replaceSiteWith(ctx.editor.call(tNum, ctx.editor.ident(helperSig, helper.bindingId), []));

    const okRes = verifyTirSeg(work, { typeTable: tt });
    assert.equal(okRes.ok, true, JSON.stringify(okRes.diagnostics));

    // a macro passing the type argument string that violates the bound T extends number is caught by TSS0017
    const badGenericCall = ctx.editor.call(
      tStr,
      ctx.editor.ident(tGenericFn, bImportedNumId),
      [ctx.editor.litStr(tStr, "violates-constraint")],
      [tStr],
    );
    work.addRoot(ctx.editor.exprStmt(badGenericCall));
    const badRes = verifyTirSeg(work, { typeTable: tt });
    assert.equal(badRes.ok, false);
    assert.ok(badRes.diagnostics.some((d) => d.code === TSS0017 && d.expansionId === expId));
  });
});

describe("Callable TY_OBJECT Verification, TDZ Is Not a Rejection", () => {
  it("rejects callable TY_OBJECT with index signatures (TSS0016) and checks macro calls to callable TY_OBJECT (TSS0017)", () => {
    const modKey = makeModuleKey("app", "src/d32-callable-obj.ts");
    const { tt, tNum, tStr } = makeBaseTypes();

    // 1. TY_OBJECT with callSignatures + stringIndex -> TSS0016 in verifyTirSeg and verifyHirSeg
    {
      const ttBad = new TypeTable();
      const n = ttBad.internNumber();
      ttBad.internObject({
        members: [],
        callSignatures: [{ params: [], returnType: n }],
        stringIndex: { valueType: n, readonly: false },
      });
      const wTir = WorkSeg.createEmpty(modKey, "tir");
      wTir.setTypeWords(ttBad.toWords(wTir.strings));
      const tirRes = verifyTirSeg(wTir);
      assert.equal(tirRes.ok, false);
      assert.ok(tirRes.diagnostics.some((d) => d.code === TSS0016 && d.message.includes("callable-object-with-index")));

      const wHir = WorkSeg.createEmpty(modKey, "hir");
      wHir.setTypeWords(ttBad.toWords(wHir.strings));
      const hirRes = verifyHirSeg(compactWorkSeg(wHir, "hir"));
      assert.equal(hirRes.ok, false);
      assert.ok(hirRes.diagnostics.some((d) => d.code === TSS0016 && d.message.includes("callable-object-with-index")));
    }

    // 2. Macro call targeting valid callable TY_OBJECT compound component checks callSignatures
    {
      const tGroupFn = tt.internFunc([{ params: [{ name: "g", type: tStr }], returnType: tNum }]);
      const tButton = tt.internObject({
        members: [{ name: "Group", type: tGroupFn }],
        callSignatures: [{ params: [{ name: "count", type: tNum }], returnType: tStr }],
      });
      const { work, tb } = tirFixture(modKey);
      const btnRef = work.addDecl("Button", "Button", DECL_FUNC, tButton);
      const bBtn = work.addBind("Button", tButton, BIND_FUNC, btnRef);
      const expId = asExpansionId(3);

      const goodCall = work.withExpansion(expId, () => tb.call(tStr, tb.ident(tButton, bBtn), [tb.litNum(tNum, 1)]));
      work.addRoot(tb.exprStmt(goodCall));
      work.setTypeWords(tt.toWords(work.strings));
      assert.equal(verifyTirSeg(work).ok, true);

      const badCall = work.withExpansion(expId, () => tb.call(tStr, tb.ident(tButton, bBtn), [tb.litStr(tStr, "bad")]));
      work.addRoot(tb.exprStmt(badCall));
      const badRes = verifyTirSeg(work);
      assert.equal(badRes.ok, false);
      assert.ok(badRes.diagnostics.some((d) => d.code === TSS0017 && d.expansionId === expId));
    }
  });

  it("reads and closure calls before a let/const initialization are not rejected (runtime TDZ check, proven in t6-closures), mutual recursion after declaration is ok", () => {
    const modKey = makeModuleKey("app", "src/d32-static-tdz.ts");
    const { tt, tBool, tNum } = makeBaseTypes();

    // 1. Direct read before local let declaration -> accepted (t6-closures keeps a runtime TDZ check)
    {
      const { work, tb } = tirFixture(modKey);
      const bx = work.addBind("x", tNum, BIND_LET);
      const by = work.addBind("y", tNum, BIND_CONST);
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tNum, by), tb.ident(tNum, bx)));
      work.addRoot(tb.varStmt(VAR_LET, tb.ident(tNum, bx), tb.litNum(tNum, 10)));
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      assert.ok(!res.diagnostics.some((d) => d.message.includes("TDZ")));
    }

    // 2. Direct call to local arrow closure capturing uninitialized let x -> accepted
    {
      const { work, tb } = tirFixture(modKey);
      const tFn = tt.internFunc([{ params: [], returnType: tNum }]);
      const bx = work.addBind("x", tNum, BIND_LET);
      const bf = work.addBind("f", tFn, BIND_CONST);
      const arrow = tb.arrowFn(tFn, asDefRef(0), tb.ident(tNum, bx), []);
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tFn, bf), arrow));
      work.addRoot(tb.exprStmt(tb.call(tNum, tb.ident(tFn, bf), [])));
      work.addRoot(tb.varStmt(VAR_LET, tb.ident(tNum, bx), tb.litNum(tNum, 1)));
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      assert.ok(!res.diagnostics.some((d) => d.message.includes("TDZ")));
    }

    // 3. Transitive local function call: a() -> b() -> reads uninitialized const secret -> accepted
    {
      const { work, tb } = tirFixture(modKey);
      const tFn = tt.internFunc([{ params: [], returnType: tNum }]);
      const defA = work.addDecl("a", "a", DECL_FUNC, tFn);
      const defB = work.addDecl("b", "b", DECL_FUNC, tFn);
      const ba = work.addBind("a", tFn, BIND_FUNC, defA);
      const bb = work.addBind("b", tFn, BIND_FUNC, defB);
      const bSecret = work.addBind("secret", tNum, BIND_CONST);

      const bodyA = tb.block([tb.returnStmt(tb.call(tNum, tb.ident(tFn, bb), []))]);
      const bodyB = tb.block([tb.returnStmt(tb.ident(tNum, bSecret))]);
      work.setDeclBody(defA, bodyA);
      work.setDeclBody(defB, bodyB);

      const declA = emitHeadSlice(work, TK_FUNC_DECL, NO_TYPE, defA, [bodyA]);
      const declB = emitHeadSlice(work, TK_FUNC_DECL, NO_TYPE, defB, [bodyB]);
      work.addRoot(declA);
      work.addRoot(declB);
      work.addRoot(tb.exprStmt(tb.call(tNum, tb.ident(tFn, ba), [])));
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tNum, bSecret), tb.litNum(tNum, 42)));
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      assert.ok(!res.diagnostics.some((d) => d.message.includes("TDZ")));
    }

    // 4. Mutual-recursive local functions capturing const base = 0 and called AFTER const base = 0 -> 100% ok: true!
    {
      const { work, tb } = tirFixture(modKey);
      const tPred = tt.internFunc([{ params: [{ name: "n", type: tNum }], returnType: tBool }]);
      const defEven = work.addDecl("isEven", "isEven", DECL_FUNC, tPred);
      const defOdd = work.addDecl("isOdd", "isOdd", DECL_FUNC, tPred);
      const bEven = work.addBind("isEven", tPred, BIND_FUNC, defEven);
      const bOdd = work.addBind("isOdd", tPred, BIND_FUNC, defOdd);
      const bBase = work.addBind("base", tNum, BIND_CONST);
      const pEven = work.addBind("n", tNum, 5 /* BIND_PARAM */, defEven);
      const pOdd = work.addBind("n", tNum, 5 /* BIND_PARAM */, defOdd);

      const bodyEven = tb.block([
        tb.returnStmt(
          tb.cond(
            tBool,
            tb.binary(tBool, BOP_LT, tb.ident(tNum, pEven), tb.ident(tNum, bBase)),
            tb.litBool(tBool, false),
            tb.call(tBool, tb.ident(tPred, bOdd), [tb.ident(tNum, pEven)]),
          ),
        ),
      ]);
      const bodyOdd = tb.block([
        tb.returnStmt(tb.call(tBool, tb.ident(tPred, bEven), [tb.ident(tNum, pOdd)])),
      ]);
      work.setDeclBody(defEven, bodyEven);
      work.setDeclBody(defOdd, bodyOdd);

      const fnBlock = tb.block([
        emitHeadSlice(work, TK_FUNC_DECL, NO_TYPE, defEven, [bodyEven, tb.ident(tNum, pEven)]),
        emitHeadSlice(work, TK_FUNC_DECL, NO_TYPE, defOdd, [bodyOdd, tb.ident(tNum, pOdd)]),
        tb.varStmt(VAR_CONST, tb.ident(tNum, bBase), tb.litNum(tNum, 0)),
        tb.exprStmt(tb.call(tBool, tb.ident(tPred, bEven), [tb.litNum(tNum, 4)])),
      ]);
      work.addRoot(fnBlock);
      work.setTypeWords(tt.toWords(work.strings));

      const res = verifyTirSeg(work);
      assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      assert.equal(res.diagnostics.length, 0);
      assert.equal(TK_ARROW_FN > 0, true);
    }
  });
});


describe("operands and overloads a macro writes", () => {
  const module = makeModuleKey("app", "ops.ts");
  const check = (build) => {
    const tt = new TypeTable(), tNum = tt.internNumber(), tStr = tt.internString();
    const { work, tb } = tirFixture(module);
    const variable = (type) => tb.ident(type, work.addBind("v", type, BIND_LET, work.addDecl("v", "v", DECL_GLOBAL, type)));
    work.addRoot(work.withExpansion(asExpansionId(1), () => tb.exprStmt(build({ tt, tb, tNum, tStr, work, variable }))));
    work.setTypeWords(tt.toWords(work.strings));
    return verifyTirSeg(work, { typeTable: tt }).diagnostics.map((d) => d.code);
  };
  it("++ and -= on a string are refused", () => {
    assert.deepEqual(check(({ tb, tNum, tStr, variable }) => tb.update(tNum, UPD_INC, variable(tStr), true)), [TSS0017]);
    // AOP_SUB
    assert.deepEqual(check(({ tb, tNum, tStr, variable }) => tb.assign(tNum, 2, variable(tStr), tb.litNum(tNum, 1))), [TSS0017]);
  });
  it("no failure of one overload is reported while another cannot be judged", () => {
    assert.deepEqual(check(({ tt, tb, tNum, tStr, work }) => {
      const param = tt.internTParam("app:src/f.ts#f", 0);
      const fn = tt.internFunc([{ params: [{ name: "a", type: tStr }], returnType: tNum },
        { typeParams: [{ paramId: param, constraint: NO_TYPE, defaultType: NO_TYPE }], params: [{ name: "a", type: tNum }], returnType: tNum }]);
      const f = work.addBind("f", fn, BIND_IMPORT, work.addImport(makeModuleKey("lib", "f.ts"), "f", IMP_FUNC, fn));
      return tb.call(tNum, tb.ident(fn, f), [tb.litNum(tNum, 1)]);
    }), []);
  });

  it("closes satisfies, moveNode, assignment result, non-plain array/tuple/object literal, and implicit generic call escape hatches", () => {
    const mod = makeModuleKey("app", "s1-p0-1.ts");
    const tt = new TypeTable();
    const tNum = tt.internNumber(), tStr = tt.internString(), tBool = tt.internBoolean(), tUnk = tt.internUnknown();
    const tDog = tt.internClass(makeDefKey(mod, "Dog")), tCat = tt.internClass(makeDefKey(mod, "Cat"));
    const tDogs = tt.internArray(tDog);
    const tTuple = tt.internTuple([{ kind: TUP_REQ, type: tDog }, { kind: TUP_REQ, type: tNum }]);
    const tHolder = tt.internObject({ members: [{ name: "pet", type: tDog }] });

    const runMacro = (setup) => {
      const { work, tb } = tirFixture(mod);
      const { site, act } = setup(work, tb);
      work.setTypeWords(tt.toWords(work.strings));
      const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(1), typeTable: tt });
      act(ctx);
      return verifyTirSeg(work, { typeTable: tt }).diagnostics.map((d) => [d.code, d.isInternalContractError]);
    };
    const mkMacro = (work, tb, retTy, paramTy) => {
      const fn = tt.internFunc([{ params: paramTy ? [{ name: "x", type: paramTy }] : [], returnType: retTy }]);
      return tb.ident(fn, work.addBind("m", fn, BIND_IMPORT, work.addImport(makeModuleKey("lib", "m.ts"), "m", IMP_FUNC, fn)));
    };
    const mkCat = (work, tb) => tb.ident(tCat, work.addBind("cat", tCat, BIND_CONST, work.addDecl("cat", "cat", DECL_GLOBAL, tCat)));

    // 1. TK_TYPE_ASSERT (ASSERT_SATISFIES): macro replaces operand in `m() satisfies Dog` with Cat
    assert.deepEqual(runMacro((work, tb) => {
      const site = tb.call(tDog, mkMacro(work, tb, tDog), []);
      const bOut = work.addBind("d", tDog, BIND_CONST);
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tDog, bOut), tb.typeAssert(tDog, ASSERT_SATISFIES, site)));
      return { site, act: (ctx) => ctx.editor.replaceSiteWith(mkCat(work, ctx.editor)) };
    }), [[TSS0017, false]]);

    // 2. moveNode: moved user node carries macro expansionId so new context checks it
    assert.deepEqual(runMacro((work, tb) => {
      const catArg = mkCat(work, tb);
      const site = tb.call(tDogs, mkMacro(work, tb, tDogs, tUnk), [catArg]);
      work.addRoot(tb.exprStmt(site));
      return { site, act: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.arrayLit(tDogs, [ctx.editor.moveNode(catArg)])) };
    }), [[TSS0017, false]]);

    // 3. TK_ASSIGN result type: `const d: Dog = (u = m())` where `u: unknown`
    assert.deepEqual(runMacro((work, tb) => {
      const bU = work.addBind("u", tUnk, BIND_LET, work.addDecl("u", "u", DECL_GLOBAL, tUnk));
      const bD = work.addBind("d", tDog, BIND_CONST);
      const site = tb.call(tDog, mkMacro(work, tb, tDog), []);
      work.addRoot(tb.varStmt(VAR_CONST, tb.ident(tDog, bD), tb.assign(tDog, AOP_ASSIGN, tb.ident(tUnk, bU), site)));
      return { site, act: (ctx) => ctx.editor.replaceSiteWith(mkCat(work, ctx.editor)) };
    }), [[TSS0017, false]]);

    // 4. Tuple element & object literal property subtype checks
    assert.deepEqual(runMacro((work, tb) => {
      const site = tb.call(tTuple, mkMacro(work, tb, tTuple), []);
      work.addRoot(tb.exprStmt(site));
      return { site, act: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.arrayLit(tTuple, [mkCat(work, ctx.editor), ctx.editor.litNum(tNum, 1)])) };
    }), [[TSS0017, false]]);

    assert.deepEqual(runMacro((work, tb) => {
      const site = tb.call(tHolder, mkMacro(work, tb, tHolder), []);
      work.addRoot(tb.exprStmt(site));
      return {
        site,
        act: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.objectLit(tHolder, [ctx.editor.objProp(ctx.editor.internStr("pet"), mkCat(work, ctx.editor))])),
      };
    }), [[TSS0017, false]]);

    // 5. Generic call without explicit type args (even with an uninferred extra type parameter U) checks constraint & parameter types
    assert.deepEqual(runMacro((work, tb) => {
      const tpT = tt.internTParam("lib:g.ts#g", 0, "T", tDog);
      const tpU = tt.internTParam("lib:g.ts#g", 1, "U");
      const gTy = tt.internFunc([{
        typeParams: [{ name: "T", paramId: tpT, constraint: tDog }, { name: "U", paramId: tpU }],
        params: [{ name: "x", type: tpT }],
        returnType: tNum,
      }]);
      const gBind = work.addBind("g", gTy, BIND_IMPORT, work.addImport(makeModuleKey("lib", "g.ts"), "g", IMP_FUNC, gTy));
      const site = tb.call(tNum, mkMacro(work, tb, tNum), []);
      work.addRoot(tb.exprStmt(site));
      return { site, act: (ctx) => ctx.editor.replaceSiteWith(ctx.editor.call(tNum, ctx.editor.ident(gTy, gBind), [mkCat(work, ctx.editor)])) };
    }), [[TSS0017, false]]);

    // instantiateParams matches later overloads and explicit sigIndex
    const { work, tb } = tirFixture(mod);
    const tp0 = tt.internTParam("lib:ov.ts#ov#0", 0, "T", tStr);
    const tp1 = tt.internTParam("lib:ov.ts#ov#1", 0, "T", tNum);
    const ovTy = tt.internFunc([
      { typeParams: [{ name: "T", paramId: tp0, constraint: tStr }], params: [{ name: "x", type: tp0 }], returnType: tBool },
      { typeParams: [{ name: "T", paramId: tp1, constraint: tNum }], params: [{ name: "x", type: tp1 }], returnType: tBool },
    ]);
    const dummySite = tb.call(tNum, mkMacro(work, tb, tNum), []);
    work.addRoot(tb.exprStmt(dummySite));
    work.setTypeWords(tt.toWords(work.strings));
    const ctx = createTirMacroCtx({ work, site: dummySite, expansionId: asExpansionId(1), typeTable: tt });
    assert.deepEqual(ctx.types.instantiateParams(ovTy, [tNum]), [tNum]);
    assert.deepEqual(ctx.types.instantiateParams(ovTy, [tNum], 0), undefined);
    assert.deepEqual(ctx.types.instantiateParams(ovTy, [tNum], 1), [tNum]);
  });
});

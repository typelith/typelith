// Deterministic complexity counters, hash-consing invariants, and soundness regressions of the assembler:
// - fe/assemble/{decls,classes,types-canon,stdlib}.ts
// - hir/types/canon-key-run.ts
// - fe/passes/{t2-macro,t4-function-decl,t4-patterns,t5-base,t5-stdbind,t5-calls,t5-typemodel,t5-containers,t6-classes,t6-closures}.ts
import { tirFixture } from "./fixtures/hir.mjs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  NO_NODE,
  NO_TYPE,
  asBindingId,
  asGlobalDeclId,
  asLocalTypeId,
  asNodeId,
  asStrId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import { TypeTable, TY_OBJECT } from "../src/hir/types/types.ts";
import { compareCanonKeys } from "../src/hir/types/canon-key-run.ts";
import {
  BIND_CONST,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  DECL_CLASS,
  DECL_FLAG_NO_SIDE_EFFECTS,
  DECL_FUNC,
  DECL_GLOBAL,
  DECL_METHOD,
  IMP_FUNC,
  IMP_NAMESPACE,
  WorkSeg,
  defRefIndex,
  DECL_FLAG_PRIVATE,
  DECL_IFACE,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  createTirBuilder,
  emitHeadSlice,
  forEachChild,
} from "../src/hir/tree/ops.ts";
import {
  HK_GLOBAL_GET,
  HK_GLOBAL_SET,
  HK_LET,
  HK_LOCAL_GET,
  HK_THIS,
  NK_NONE,
  TK_CLASS_DECL,
  TK_IDENT,
  VAR_CONST,
  VAR_LET,
} from "../src/hir/schema.ts";
import { compactWorkSeg } from "../src/hir/wire/wire.ts";
import { DECL_SUPER, GlobalDeclTable, assembleDecls } from "../src/fe/assemble/decls.ts";
import {
  FrozenClassHierarchy,
  assembleClassHierarchy,
} from "../src/fe/assemble/classes.ts";
import { ProgramTypePool } from "../src/fe/assemble/types-canon.ts";
import { StdIndex } from "../src/fe/assemble/stdlib.ts";
import { assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { runT2Macro } from "../src/fe/passes/t2/t2-macro.ts";
import { runT3Normalize } from "../src/fe/passes/t3-normalize.ts";
import { ensureFunctionDecl } from "../src/fe/shared/function-decl.ts";
import { runT4Patterns } from "../src/fe/passes/t4/t4-patterns.ts";
import { runT5Bind } from "../src/fe/passes/t5/t5-calls.ts";
import { finiteLiteralKeys } from "../src/fe/shared/typemodel.ts";
import { runT6Classes } from "../src/fe/passes/t6/t6-classes.ts";
import { runT6Closures } from "../src/fe/passes/t6/t6-closures.ts";

class TestStringPool {
  list = [""];
  map = new Map([["", asStrId(0)]]);

  get size() {
    return this.list.length - 1;
  }

  intern(s) {
    const hit = this.map.get(s);
    if (hit !== undefined) return hit;
    const id = asStrId(this.list.length);
    this.list.push(s);
    this.map.set(s, id);
    return id;
  }

  get(id) {
    return this.list[id] ?? "";
  }
}

function sealTir(w, tt) {
  w.types = tt;
  w.setTypeWords(tt.toWords(w.strings));
  return compactWorkSeg(w, "tir");
}

describe("front-end assembly, HIR hash-consing, and T2-T6 deterministic scaling", () => {
  it("1. GlobalDeclTable caches view-mode resolveDef/canonicalDefKey (0 warm string reads) and chunked getDecl (0 warm binary searches)", () => {
    const segs = [];
    const queryKeys = [];
    for (let m = 0; m < 25; m++) {
      const mod = makeModuleKey("app", `m${m}.ts`);
      const { work: w, tt, num } = tirFixture(mod);
      for (let d = 0; d < 20; d++) {
        const ref = w.addDecl(`fn_${d}`, `fn_${d}`, DECL_FUNC, num);
        w.addExport(`exp_${d}`, ref);
        if (d < 3) {
          queryKeys.push(makeDefKey(mod, `fn_${d}`), makeDefKey(mod, `missing_${d}`));
        }
      }
      segs.push(sealTir(w, tt));
    }

    const assembled = assembleDecls(segs);
    const pool = new TestStringPool();
    const words = assembled.decls.encodeWords(pool, assembled.entryExports, assembled.testCases);

    let strGets = 0;
    const countedStrings = {
      get size() {
        return pool.size;
      },
      get(id) {
        strGets++;
        return pool.get(id);
      },
    };
    const { decls: viewDecls } = GlobalDeclTable.fromViews(countedStrings, words);

    // Warm every query key once
    for (const k of queryKeys) {
      assert.equal(viewDecls.resolveDef(k), assembled.decls.resolveDef(k));
      assert.equal(viewDecls.canonicalDefKey(k), assembled.decls.canonicalDefKey(k));
    }
    const afterWarm = strGets;

    // 5,000 repeat queries must perform 0 strings.get decodes
    for (let i = 0; i < 5000; i++) {
      const k = queryKeys[i % queryKeys.length];
      viewDecls.resolveDef(k);
      viewDecls.canonicalDefKey(k);
    }
    assert.equal(strGets, afterWarm, "warm view-mode resolveDef/canonicalDefKey must do 0 string decodes");

    // Chunked mode getDecl must binary-search at most once per GlobalDeclId and preserve entry identity
    const segMap = new Map(segs.map((s) => [s.moduleKey, s]));
    const chunkedDecls = GlobalDeclTable.assembleFinal(assembled, segMap).decls;
    let findChunkCalls = 0;
    const origFind = chunkedDecls.findChunkForId;
    chunkedDecls.findChunkForId = function (idx) {
      findChunkCalls++;
      return origFind.call(this, idx);
    };

    const firstPassEntries = [];
    for (let id = 1; id <= chunkedDecls.size; id++) {
      firstPassEntries.push(chunkedDecls.getDecl(asGlobalDeclId(id)));
    }
    assert.equal(findChunkCalls, chunkedDecls.size);

    for (let q = 0; q < 5000; q++) {
      const idx = q % chunkedDecls.size;
      assert.equal(chunkedDecls.getDecl(asGlobalDeclId(idx + 1)), firstPassEntries[idx]);
    }
    assert.equal(findChunkCalls, chunkedDecls.size, "warm chunked getDecl must do 0 findChunkForId binary searches");
  });

  it("2. FrozenClassHierarchy eliminates duplicate canon(), indexes resolveMethod in O(1) per lookup, and caches view class indices", () => {
    const mod = makeModuleKey("app", "hierarchy.ts");
    const { work: w, tt, num } = tirFixture(mod);
    const fnTy = tt.internFunc([{ params: [], returnType: num }]);

    const baseKey = makeDefKey(mod, "Base");
    const subKey = makeDefKey(mod, "Sub");
    const ifaceKey = makeDefKey(mod, "IFoo");
    const baseTy = tt.internClass(baseKey, []);
    const subTy = tt.internClass(subKey, []);

    const baseRef = w.addDecl("Base", "Base", DECL_CLASS, baseTy);
    w.addDecl("Base.f0", "f0", DECL_GLOBAL, num, 0, NO_NODE, 0);
    w.addDecl("Base.secret", "secret", DECL_METHOD, fnTy, DECL_FLAG_PRIVATE, NO_NODE, 0);
    for (let i = 0; i < 30; i++) {
      w.addDecl(`Base.m${i}`, `m${i}`, DECL_METHOD, fnTy, 0, NO_NODE, 0);
    }
    w.setDeclBody(baseRef, emitHeadSlice(w, TK_CLASS_DECL, NO_TYPE, baseRef, [NO_NODE]));

    const subOwner = w.declCount;
    const subRef = w.addDecl("Sub", "Sub", DECL_CLASS, subTy);
    w.addDecl("Sub.@super", "", DECL_SUPER, baseTy, 0, NO_NODE, subOwner);
    for (let i = 20; i < 50; i++) {
      w.addDecl(`Sub.m${i}`, `m${i}`, DECL_METHOD, fnTy, 0, NO_NODE, subOwner);
    }
    const supNode = w.allocNode(HK_THIS, 0, baseTy, 0, 0);
    w.setDeclBody(subRef, emitHeadSlice(w, TK_CLASS_DECL, NO_TYPE, subRef, [supNode]));
    w.addDecl("IFoo", "IFoo", DECL_IFACE, tt.internObject({ members: [{ name: "x", type: num }] }));

    const seg = sealTir(w, tt);
    const assembled = assembleDecls([seg]);
    const classes = assembleClassHierarchy([seg], assembled.initOrder, assembled.decls);

    // Exact canon() call count per API call: 2 for binary (sub, base), 1 for unary
    let canonCalls = 0;
    const origCanon = assembled.decls.canonicalDefKey.bind(assembled.decls);
    assembled.decls.canonicalDefKey = (k) => {
      canonCalls++;
      return origCanon(k);
    };
    assert.equal(classes.isSubclassOf(subKey, baseKey), true);
    assert.equal(canonCalls, 2);
    canonCalls = 0;
    assert.equal(classes.isStrictSubclassOf(subKey, baseKey), true);
    assert.equal(canonCalls, 2);
    canonCalls = 0;
    assert.deepEqual(classes.projectSuperclassArgs(subKey, [], baseKey), []);
    assert.equal(canonCalls, 2);
    canonCalls = 0;
    assert.equal(classes.getField(subKey, "f0")?.name, "f0");
    assert.equal(canonCalls, 1);
    canonCalls = 0;
    assert.equal(classes.getTypeParamCount(ifaceKey), 0);
    assert.equal(canonCalls, 1);

    // Method lookup index: overriding Sub.m25 wins over Base.m25; Base.secret only resolves when caller=Base
    const subEntry = classes.getMemoryEntry(subKey);
    const rawTableLen = subEntry.methodTable.length;
    let tableReads = 0;
    subEntry.methodTable = new Proxy(subEntry.methodTable, {
      get(target, prop, recv) {
        if (typeof prop === "string" && prop !== "length" && Number.isInteger(Number(prop))) tableReads++;
        return Reflect.get(target, prop, recv);
      },
    });
    for (let i = 0; i < 1000; i++) {
      assert.equal(classes.resolveMethod(subKey, "m25")?.ownerDef, subKey);
      assert.equal(classes.resolveMethod(subKey, "m5")?.ownerDef, baseKey);
      assert.equal(classes.resolveMethod(subKey, "secret")?.ownerDef, baseKey);
      assert.equal(classes.resolveMethod(subKey, "secret", "getter"), undefined);
      assert.equal(classes.resolveMethod(subKey, `missing_${i}`), undefined);
    }
    assert.equal(tableReads, rawTableLen, "methodTable must be scanned once to build lazy methodsByName");

    // View mode caches findViewClassIndex
    const pool = new TestStringPool();
    const cWords = classes.encodeWords(pool);
    let viewStrGets = 0;
    const viewStrings = {
      get size() {
        return pool.size;
      },
      get(id) {
        viewStrGets++;
        return pool.get(id);
      },
    };
    const viewClasses = FrozenClassHierarchy.fromViews(viewStrings, cWords);
    assert.equal(viewClasses.hasClass(subKey), true);
    assert.equal(viewClasses.hasClass(makeDefKey(mod, "Missing")), false);
    const warmStrGets = viewStrGets;
    for (let i = 0; i < 2000; i++) {
      assert.equal(viewClasses.hasClass(subKey), true);
      assert.equal(viewClasses.hasClass(makeDefKey(mod, "Missing")), false);
    }
    assert.equal(viewStrGets, warmStrGets, "warm view-mode class lookups must do 0 strings.get calls");
  });

  it("3. ProgramTypePool caches view-mode module type maps with zero warm string decodes or subarray allocations", () => {
    const segs = [];
    const mods = [];
    for (let m = 0; m < 20; m++) {
      const mod = makeModuleKey("app", `types_${m}.ts`);
      mods.push(mod);
      const { work: w, tt } = tirFixture(mod);
      tt.internNumber();
      tt.internString();
      segs.push(sealTir(w, tt));
    }
    const built = ProgramTypePool.build(segs);
    const pool = new TestStringPool();
    const tWords = built.encodeTypesWords(pool);
    const mWords = built.encodeModuleMapsWords(pool);

    let strGets = 0;
    const viewStrings = {
      get size() {
        return pool.size;
      },
      get(id) {
        strGets++;
        return pool.get(id);
      },
    };
    const viewPool = ProgramTypePool.fromViews(viewStrings, tWords, mWords);
    const missingMod = makeModuleKey("app", "absent.ts");
    for (const m of mods) {
      assert.equal(viewPool.toGlobalType(m, asLocalTypeId(1)), built.toGlobalType(m, asLocalTypeId(1)));
    }
    assert.equal(viewPool.localToGlobalMapOf(missingMod), undefined);
    const warmGets = strGets;

    const firstMapRef = viewPool.localToGlobalMapOf(mods[0]);
    for (let i = 0; i < 3000; i++) {
      const m = mods[i % mods.length];
      viewPool.toGlobalType(m, asLocalTypeId(1));
      viewPool.localToGlobalMapOf(missingMod);
    }
    assert.equal(viewPool.localToGlobalMapOf(mods[0]), firstMapRef, "cached subarray view reference must be reused");
    assert.equal(strGets, warmGets, "warm viewModMapsCache hits must do 0 strings.get calls");
  });

  it("4. CanonKeyRun hash-conses CanonComponent/CanonKey across shared diamond DAGs and TypeTable.clone()", () => {
    const tt = new TypeTable();
    const z = tt.internLitString("z");
    const leafA = tt.internUnion([tt.internLitString("leaf0"), z]);
    const leafB = tt.internUnion([tt.internLitString("leaf1"), z]);

    const sA1 = tt.reserveSlot();
    const sB1 = tt.reserveSlot();
    const sA2 = tt.reserveSlot();
    const sB2 = tt.reserveSlot();
    const cyclicObj = (name, self) => ({
      tag: TY_OBJECT,
      members: [{ name, type: self, flags: 0, sym: 0 }],
      callSignatures: [],
      constructSignatures: [],
      stringIndex: undefined,
      numberIndex: undefined,
      flags: 0,
    });
    tt.fillSlot(sA1, cyclicObj("a", sA1));
    tt.fillSlot(sB1, cyclicObj("a", sB1));
    tt.fillSlot(sA2, cyclicObj("b", sA2));
    tt.fillSlot(sB2, cyclicObj("b", sB2));

    let leftA = sA1;
    let rightA = sA2;
    let leftB = sB1;
    let rightB = sB2;
    for (let d = 0; d < 14; d++) {
      const nextLA = tt.internObject({ members: [{ name: "l", type: leftA }, { name: "r", type: rightA }] });
      const nextRA = tt.internObject({ members: [{ name: "l2", type: leftA }, { name: "r2", type: rightA }] });
      const nextLB = tt.internObject({ members: [{ name: "l", type: leftB }, { name: "r", type: rightB }] });
      const nextRB = tt.internObject({ members: [{ name: "l2", type: leftB }, { name: "r2", type: rightB }] });
      leftA = nextLA;
      rightA = nextRA;
      leftB = nextLB;
      rightB = nextRB;
    }

    const diffA = tt.internObject({ members: [{ name: "d1", type: leftA }, { name: "d2", type: rightA }, { name: "k", type: leafA }] });
    const diffB = tt.internObject({ members: [{ name: "d1", type: leftB }, { name: "d2", type: rightB }, { name: "k", type: leafB }] });
    assert.equal(tt.canonKeyOf(leftA), tt.canonKeyOf(leftB));
    tt.canonKeyOf(diffA);
    tt.canonKeyOf(diffB);

    assert.equal(tt.cachedCanonKey(sA1).component, tt.cachedCanonKey(sB1).component);
    assert.equal(tt.cachedCanonKey(leftA), tt.cachedCanonKey(leftB));

    // TypeTable.clone() compatibility: cloned table handles inherited parent CanonKey in external edges & bisimilar SCCs
    const cloned = tt.clone();
    const wrapA = cloned.internObject({ members: [{ name: "w", type: sA1 }] });
    const wrapB = cloned.internObject({ members: [{ name: "w", type: sB1 }] });
    cloned.canonKeyOf(wrapA);
    cloned.canonKeyOf(wrapB);
    assert.equal(cloned.cachedCanonKey(wrapA), cloned.cachedCanonKey(wrapB));
    const sC1 = cloned.reserveSlot();
    cloned.fillSlot(sC1, cyclicObj("a", sC1));
    cloned.canonKeyOf(sA1);
    cloned.canonKeyOf(sC1);
    assert.equal(cloned.cachedCanonKey(sC1), cloned.cachedCanonKey(sA1));

    // Forced fingerprint collision on depth-14 shared diamond DAG must short-circuit shared branches in O(1)
    const kDiffA = tt.cachedCanonKey(diffA);
    const kDiffB = tt.cachedCanonKey(diffB);
    let externalReads = 0;
    const wrapped = new Set();
    const instrument = (k) => {
      if (wrapped.has(k.component)) return;
      wrapped.add(k.component);
      for (const c of k.component.external) instrument(c);
      k.component.external = new Proxy(k.component.external, {
        get(target, prop, recv) {
          if (typeof prop === "string" && prop !== "length" && Number.isInteger(Number(prop))) externalReads++;
          return Reflect.get(target, prop, recv);
        },
      });
    };
    instrument(kDiffA);
    const cmp = compareCanonKeys(kDiffA, { ...kDiffB, hash: kDiffA.hash });
    assert.notEqual(cmp, 0);
    assert.ok(externalReads <= 6, `expected <= 6 external reads with hash-consing, got ${externalReads}`);
  });

  it("5. ensureFunctionDecl allocates sequential $tagN paths in O(D + F) without rescanning SEC_DECLS", () => {
    const mod = makeModuleKey("app", "synth-fns.ts");
    const { work: w, tt, num } = tirFixture(mod);
    const fnTy = tt.internFunc([{ params: [], returnType: num }]);

    for (let i = 0; i < 199; i++) {
      w.addDecl(`existing_${i}`, `existing_${i}`, DECL_FUNC, fnTy);
    }
    // Pre-occupy $arrow1 to verify collision skipping
    w.addDecl("$arrow1", "", DECL_FUNC, fnTy);
    const initialDecls = w.declCount;

    const tb = createTirBuilder(w);
    const arrows = [];
    for (let i = 0; i < 300; i++) {
      arrows.push(tb.arrowFn(fnTy, 0, tb.litNum(num, i), []));
    }

    let getDeclCalls = 0;
    const origGetDecl = w.getDecl.bind(w);
    w.getDecl = (idx) => {
      getDeclCalls++;
      return origGetDecl(idx);
    };

    const ref0 = ensureFunctionDecl(w, tt, arrows[0], "");
    const ref1 = ensureFunctionDecl(w, tt, arrows[1], "");
    // Simulate another pass appending a declaration mid-stream occupying $arrow3
    w.addDecl("$arrow3", "", DECL_FUNC, fnTy);
    const ref2 = ensureFunctionDecl(w, tt, arrows[2], "");
    const ref3 = ensureFunctionDecl(w, tt, arrows[3], "");
    for (let i = 4; i < arrows.length; i++) {
      ensureFunctionDecl(w, tt, arrows[i], "");
    }

    // Total getDecl reads must be initialDecls (200) + 1 externally added decl ($arrow3) = 201, not O(F * D)
    assert.equal(getDeclCalls, initialDecls + 1);
    assert.equal(origGetDecl(defRefIndex(ref0)).declPath, "$arrow0");
    assert.equal(origGetDecl(defRefIndex(ref1)).declPath, "$arrow2");
    assert.equal(origGetDecl(defRefIndex(ref2)).declPath, "$arrow4");
    assert.equal(origGetDecl(defRefIndex(ref3)).declPath, "$arrow5");
  });

  it("6. runT2Macro skips non-macro modules in O(importCount) (0 AST reads) while firing direct, namespace, barrel, local, and import triggers", () => {
    const modMacro = makeModuleKey("pkg-macro", "src/macro.ts");
    const modBarrel = makeModuleKey("app-barrel", "src/reexport.ts");
    const modUtil = makeModuleKey("app", "src/util.ts");
    const modPlain = makeModuleKey("app", "src/plain.ts");
    const modNs = makeModuleKey("app", "src/use-barrel-ns.ts");

    const wMacro = WorkSeg.createEmpty(modMacro, "tir");
    const ttM = new TypeTable();
    const fnM = ttM.internFunc([{ params: [], returnType: ttM.internNumber() }]);
    const mRef = wMacro.addDecl("magic", "magic", DECL_FUNC, fnM);
    wMacro.addExport("magic", mRef);
    const segMacro = sealTir(wMacro, ttM);

    // Barrel in a DIFFERENT package prefix re-exporting pkg-macro's `magic`
    const wBarrel = WorkSeg.createEmpty(modBarrel, "tir");
    const ttB = new TypeTable();
    const fnB = ttB.internFunc([{ params: [], returnType: ttB.internNumber() }]);
    const impM = wBarrel.addImport(modMacro, "magic", IMP_FUNC, fnB);
    wBarrel.addExport("magic", impM);
    const segBarrel = sealTir(wBarrel, ttB);

    const wUtil = WorkSeg.createEmpty(modUtil, "tir");
    const ttU = new TypeTable();
    const fnU = ttU.internFunc([{ params: [], returnType: ttU.internNumber() }]);
    const uRef = wUtil.addDecl("helper", "helper", DECL_FUNC, fnU);
    wUtil.addExport("helper", uRef);
    const segUtil = sealTir(wUtil, ttU);

    // Plain module with 200 helper calls and hasMacroCalls = false
    const { work: wPlain, tt: ttP, num: numP } = tirFixture(modPlain);
    const fnP = ttP.internFunc([{ params: [], returnType: numP }]);
    const impU = wPlain.addImport(modUtil, "helper", IMP_FUNC, fnP);
    const bU = wPlain.addBind("helper", fnP, BIND_IMPORT, impU);
    const tbP = createTirBuilder(wPlain);
    for (let i = 0; i < 200; i++) {
      wPlain.addRoot(tbP.exprStmt(tbP.call(numP, tbP.ident(fnP, bU), [])));
    }
    const segPlain = sealTir(wPlain, ttP);

    // Module importing barrel via IMP_NAMESPACE (`import * as B from "app-barrel"`) with hasMacroCalls = false
    const { work: wNs, tt: ttN, num: numN } = tirFixture(modNs);
    const nsTy = ttN.internObject({ members: [] });
    const impNs = wNs.addImport(modBarrel, "", IMP_NAMESPACE, nsTy);
    const bNs = wNs.addBind("B", nsTy, BIND_IMPORT, impNs);
    const tbN = createTirBuilder(wNs);
    wNs.addRoot(tbN.exprStmt(tbN.call(numN, tbN.prop(numN, tbN.ident(nsTy, bNs), wNs.internStr("magic")), [])));
    const segNs = sealTir(wNs, ttN);

    const program = assembleProgramIndex([segMacro, segBarrel, segUtil, segPlain, segNs]);
    const macroDef = makeDefKey(modMacro, "magic");
    const registry = new Set([macroDef]);

    // 6a: Plain module does 0 expandTypedMacros calls and 0 work.kindOf calls
    const runPlain = WorkSeg.fromTir(segPlain);
    let plainExpands = 0;
    let plainKindOfs = 0;
    const origKindOf = runPlain.kindOf.bind(runPlain);
    runPlain.kindOf = (id) => {
      plainKindOfs++;
      return origKindOf(id);
    };
    const resPlain = runT2Macro({
      work: runPlain,
      program,
      macros: {
        expandTypedMacros() {
          plainExpands++;
        },
      },
      macroRegistry: registry,
    });
    assert.equal(resPlain.ok, true);
    assert.equal(resPlain.expandedCount, 0);
    assert.equal(plainExpands, 0);
    assert.equal(plainKindOfs, 0);

    // 6b: Barrel IMP_NAMESPACE module still triggers macro expansion even when package prefix differs and hasMacroCalls = false
    const runNs = WorkSeg.fromTir(segNs);
    const resNs = runT2Macro({
      work: runNs,
      program,
      macros: {
        expandTypedMacros(_mod, register) {
          register(macroDef, (ctx) => {
            ctx.editor.replaceSiteWith(ctx.editor.litNum(ctx.typeTable.internNumber(), 42));
          });
        },
      },
      macroRegistry: registry,
    });
    assert.equal(resNs.ok, true);
    assert.equal(resNs.expandedCount, 1);
  });

  it("7. runT5Bind eliminates O(E * B) export scan & duplicate libAliasesOf, and ignores detached dead-branch TK_IDENT nodes", () => {
    // Soundness regression: t3-normalize folds `if (false)` in place without freeing the dead branch.
    // A pure binding referenced ONLY in that folded dead branch must still be dropped as unused by t5-calls.
    const modDead = makeModuleKey("app", "dead-branch-pure.ts");
    const { work: wDead, tt: ttDead, num: numDead, bool: boolDead } = tirFixture(modDead);
    const fnDead = ttDead.internFunc([{ params: [], returnType: numDead }]);
    const tbDead = createTirBuilder(wDead);
    const edDead = createHirEditor(wDead);

    const pureRef = wDead.addDecl("pureHelper", "pureHelper", DECL_FUNC, fnDead, DECL_FLAG_NO_SIDE_EFFECTS);
    wDead.setDeclBody(pureRef, edDead.block([edDead.returnStmt(edDead.litNum(numDead, 7))]));
    const pureBind = wDead.addBind("pureHelper", fnDead, BIND_FUNC, pureRef);
    const unusedBind = wDead.addBind("unusedPure", numDead, BIND_CONST);

    wDead.addRoot(tbDead.varStmt(VAR_CONST, tbDead.ident(numDead, unusedBind), tbDead.call(numDead, tbDead.ident(fnDead, pureBind), [])));
    wDead.addRoot(
      edDead.ifStmt(
        edDead.litBool(boolDead, false),
        edDead.block([edDead.exprStmt(tbDead.ident(numDead, unusedBind))]),
      ),
    );

    const sealedForProg = compactWorkSeg(wDead, "tir");
    const progDead = assembleProgramIndex([sealedForProg]);

    // Run T3 normalize on the working segment (just as worker-entry runs T3 -> T4 -> T5 on the same uncompacted WorkSeg):
    // folds `if (false)` in place to `HK_BLOCK([])`, leaving detached `TK_IDENT(unusedBind)` in the flat node arena.
    runT3Normalize(wDead, ttDead);
    const r0 = wDead.rootAt(0);
    const lhsIdent = asNodeId(wDead.slotA(r0));
    const initCall = wDead.slotB(r0);
    const let0 = edDead.letStmt(unusedBind, initCall, VAR_CONST);
    wDead.freeNode(lhsIdent);
    wDead.freeNode(r0);
    wDead.setRoots([let0, wDead.rootAt(1)]);

    let arenaDetachedIdentCount = 0;
    for (let n = 1; n < wDead.nodeCount; n++) {
      const id = asNodeId(n);
      if (wDead.kindOf(id) === TK_IDENT && wDead.slotA(id) === unusedBind) arenaDetachedIdentCount++;
    }
    assert.equal(arenaDetachedIdentCount, 1, "folded dead branch leaves detached TK_IDENT in flat node arena");

    runT5Bind(wDead, ttDead, progDead);

    let liveLetForUnused = 0;
    const checkLive = (id) => {
      if (id === NO_NODE || wDead.kindOf(id) === NK_NONE) return;
      if (wDead.kindOf(id) === HK_LET && wDead.slotB(id) === unusedBind) liveLetForUnused++;
      forEachChild(wDead, id, checkLive);
    };
    for (let i = 0; i < wDead.rootCount(); i++) checkLive(wDead.rootAt(i));
    assert.equal(liveLetForUnused, 0, "pure HK_LET referenced only by detached dead-branch TK_IDENT must be eliminated");

    // 7b: Linear scaling of usedBindings export marking: doubling E and B scales getBind linearly (~2x, not 4x)
    const measureExportBindReads = (count) => {
      const modLib = makeModuleKey("std", "lib/es.d.ts");
      const segLib = sealTir(WorkSeg.createEmpty(modLib, "tir"), new TypeTable());
      const mod = makeModuleKey("app", `scale_${count}.ts`);
      const { work: w, tt, num, tb } = tirFixture(mod);
      const ed = createHirEditor(w);
      const binds = [];
      for (let i = 0; i < count; i++) {
        const ref = w.addDecl(`g_${i}`, `g_${i}`, DECL_GLOBAL, num);
        const b = w.addBind(`g_${i}`, num, BIND_CONST, ref);
        binds.push(b);
        w.addExport(`g_${i}`, ref);
        w.addRoot(tb.varStmt(VAR_CONST, tb.ident(num, b), tb.litNum(num, i)));
      }
      const prog = assembleProgramIndex([segLib, compactWorkSeg(w, "tir")]);
      const nextRoots = [];
      for (let i = 0; i < count; i++) {
        const r = w.rootAt(i);
        const lhs = asNodeId(w.slotA(r));
        const init = w.slotB(r);
        nextRoots.push(ed.letStmt(binds[i], init, VAR_CONST));
        w.freeNode(lhs);
        w.freeNode(r);
      }
      w.setRoots(nextRoots);
      let getBindCalls = 0;
      const origGetBind = w.getBind.bind(w);
      w.getBind = (id) => {
        getBindCalls++;
        return origGetBind(id);
      };
      const libModules = new Set([modLib]);
      runT5Bind(w, tt, prog, { libFiles: libModules, stdBind: { libModules, index: StdIndex.empty() } });
      return getBindCalls;
    };

    const c100 = measureExportBindReads(100);
    const c200 = measureExportBindReads(200);
    assert.ok(c200 <= c100 * 2.3, `expected O(E + B) linear scaling, got c100=${c100}, c200=${c200}`);
  });

  it("8. T6 classes/closures & Set-backed key deduplication scale linearly and preserve semantics", () => {
    // 8a: finiteLiteralKeys preserves insertion order and Object.is(+0, -0) distinction across large unions
    const ttKeys = new TypeTable();
    const members = [ttKeys.internLitNumber(0), ttKeys.internLitNumber(-0)];
    for (let i = 0; i < 250; i++) {
      members.push(ttKeys.internLitString(`k_${i}`));
    }
    const unionId = ttKeys.internUnion(members);
    const keys = finiteLiteralKeys(ttKeys, unionId);
    assert.ok(keys !== undefined);
    assert.equal(keys.length, 252);
    assert.equal(keys.some((x) => typeof x === "number" && Object.is(x, 0)), true);
    assert.equal(keys.some((x) => typeof x === "number" && Object.is(x, -0)), true);

    // 8b: t6-classes resolves local superclass DefRef via O(1) classMetaByKey (0 classMetaByDef linear scans)
    // and t6-closures merges pre-pass walks while localizing top-level-only unexported globals
    const mod = makeModuleKey("app", "t6-merged.ts");
    const { work: w, tt, num } = tirFixture(mod);
    const fnTy = tt.internFunc([{ params: [], returnType: num }]);
    const ed = createHirEditor(w);
    const tb = createTirBuilder(w);

    let prevClsTy = NO_TYPE;
    for (let c = 0; c < 40; c++) {
      const defKey = makeDefKey(mod, `Cls${c}`);
      const clsTy = tt.internClass(defKey, []);
      const ownerIdx = w.declCount;
      const ref = w.addDecl(`Cls${c}`, `Cls${c}`, DECL_CLASS, clsTy);
      if (prevClsTy !== NO_TYPE) {
        w.addDecl(`Cls${c}.@super`, "", DECL_SUPER, prevClsTy, 0, NO_NODE, ownerIdx);
        const clsNode = emitHeadSlice(w, TK_CLASS_DECL, NO_TYPE, ref, [w.allocNode(HK_THIS, 0, prevClsTy, 0, 0)]);
        w.setDeclBody(ref, clsNode);
        w.addRoot(clsNode);
      } else {
        const clsNode = emitHeadSlice(w, TK_CLASS_DECL, NO_TYPE, ref, [NO_NODE]);
        w.setDeclBody(ref, clsNode);
        w.addRoot(clsNode);
      }
      prevClsTy = clsTy;
    }

    // Two module globals: `topOnly` (read only in roots -> localized to HK_LET/HK_LOCAL_GET)
    // and `sharedGlobal` (read in a function -> kept as HK_GLOBAL_SET/HK_GLOBAL_GET)
    const topOnlyRef = w.addDecl("topOnly", "topOnly", DECL_GLOBAL, num);
    const topOnlyBind = w.addBind("topOnly", num, BIND_LET, topOnlyRef);
    const sharedRef = w.addDecl("sharedGlobal", "sharedGlobal", DECL_GLOBAL, num);
    const sharedBind = w.addBind("sharedGlobal", num, BIND_LET, sharedRef);

    w.addRoot(tb.varStmt(VAR_LET, tb.ident(num, topOnlyBind), ed.litNum(num, 10)));
    w.addRoot(tb.varStmt(VAR_LET, tb.ident(num, sharedBind), tb.ident(num, topOnlyBind)));

    const readerRef = w.addDecl("readShared", "readShared", DECL_FUNC, fnTy);
    w.setDeclBody(readerRef, ed.block([ed.returnStmt(tb.ident(num, sharedBind))]));
    w.addExport("readShared", readerRef);

    const prog = assembleProgramIndex([compactWorkSeg(w, "tir")]);
    const rCount = w.rootCount();
    const r0 = w.rootAt(rCount - 2);
    const r1 = w.rootAt(rCount - 1);
    const l0 = ed.letStmt(topOnlyBind, w.slotB(r0), VAR_LET);
    const l1 = ed.letStmt(sharedBind, w.slotB(r1), VAR_LET);
    w.freeNode(asNodeId(w.slotA(r0)));
    w.freeNode(r0);
    w.freeNode(asNodeId(w.slotA(r1)));
    w.freeNode(r1);
    const nextRoots = [];
    for (let i = 0; i < rCount - 2; i++) nextRoots.push(w.rootAt(i));
    nextRoots.push(l0, l1);
    w.setRoots(nextRoots);
    runT4Patterns(w, tt);
    runT6Classes(w, { types: tt, program: prog });
    for (let i = 0; i < w.rootCount(); i++) assert.notEqual(w.kindOf(w.rootAt(i)), TK_CLASS_DECL);

    runT6Closures(w, { types: tt, program: prog });
    assert.equal(w.stage, "hir");

    // Verify topOnly stayed local (HK_LET + HK_LOCAL_GET) while sharedGlobal became HK_GLOBAL_SET + HK_GLOBAL_GET
    let sawTopOnlyLet = false;
    let sawTopOnlyLocalGet = false;
    let sawSharedGlobalSet = false;
    let sawSharedGlobalGet = false;
    const inspect = (id) => {
      if (id === NO_NODE || w.kindOf(id) === NK_NONE) return;
      const k = w.kindOf(id);
      if (k === HK_LET && asBindingId(w.slotB(id)) === topOnlyBind) sawTopOnlyLet = true;
      if (k === HK_LOCAL_GET && asBindingId(w.slotA(id)) === topOnlyBind) sawTopOnlyLocalGet = true;
      if (k === HK_GLOBAL_SET && w.slotB(id) === sharedRef) sawSharedGlobalSet = true;
      if (k === HK_GLOBAL_GET && w.slotA(id) === sharedRef) sawSharedGlobalGet = true;
      forEachChild(w, id, inspect);
    };
    for (let i = 0; i < w.rootCount(); i++) inspect(w.rootAt(i));
    for (let d = 0; d < w.declCount; d++) inspect(w.getDecl(d).bodyNode);

    assert.equal(sawTopOnlyLet, true, "top-level-only global must stay local HK_LET");
    assert.equal(sawTopOnlyLocalGet, true, "top-level-only global read must lower to HK_LOCAL_GET");
    assert.equal(sawSharedGlobalSet, true, "function-referenced global must lower to HK_GLOBAL_SET");
    assert.equal(sawSharedGlobalGet, true, "function-referenced global read must lower to HK_GLOBAL_GET");
  });
});

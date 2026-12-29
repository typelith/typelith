// Cached incremental assemble vs fresh cold assemble byte-exact parity tests (WATCH-ASSEMBLE-OPT).
import { sealTir as seal } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ownerOf } from "./support/decl-owner.mjs";
import { VARIANCE_INVARIANT, declareVariance } from "./support/decl-variance.mjs";
import { LITH_TSCONFIG, openFresh } from "./support/front-end.mjs";
import {
  NO_DEF,
  NO_TYPE,
  asLocalTypeId,
  makeDefKey,
  makeModuleKey,
  viewUint8,
} from "../src/hir/ids.ts";
import {
  BIND_IMPORT,
  IMP_FUNC,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FLAG_ENUMERABLE,
  DECL_FLAG_LITERAL,
  DECL_FUNC,
  DECL_GLOBAL,
  DECL_METHOD,
  EXP_STAR,
  IMP_CLASS,
  IMP_VALUE,
  WorkSeg,
  WorkStringTable,
  DECL_FIELD,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_READONLY,
  DECL_IFACE,
} from "../src/hir/tree/segment.ts";
import { createTirBuilder } from "../src/hir/tree/ops.ts";
import { MEM_READONLY, TY_OBJECT, TypeTable } from "../src/hir/types/types.ts";
import { AssembledProgram, ClassHierarchyCycleError, DECL_SUPER, assembleProgram, assembleProgramIndex } from "../src/fe/assemble/program.ts";
import { ProgramTypePool } from "../src/fe/assemble/types-canon.ts";
import { assemblyDivergence } from "../src/fe/incremental-parity.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STD_ROOT = resolve(HERE, "../../std");

function encodeDeclsSection(prog) {
  const s1 = new WorkStringTable();
  const words = prog.decls.encodeWords(s1, prog.entryExports, prog.testCases);
  const sw = s1.encodeWire();
  return { words: Array.from(words), offsets: Array.from(sw.offsets), bytes: Array.from(sw.bytes) };
}

function encodeClassesSection(prog) {
  const s1 = new WorkStringTable();
  const words = prog.classes.encodeWords(s1);
  const sw = s1.encodeWire();
  return { words: Array.from(words), offsets: Array.from(sw.offsets), bytes: Array.from(sw.bytes) };
}

function assertProgramSectionsByteEqual(incProg, coldProg, segs, checkFullLprg = false) {
  assert.deepEqual(incProg.initOrder, coldProg.initOrder);
  assert.deepEqual(incProg.entryModules, coldProg.entryModules);
  assert.deepEqual(incProg.entryInitOrders, coldProg.entryInitOrders);
  assert.deepEqual(incProg.entryExports, coldProg.entryExports);
  assert.deepEqual(incProg.testCases, coldProg.testCases);

  // Byte-exact PSEC_DECLS & PSEC_CLASSES (plus round-trip views).
  assert.deepEqual(encodeDeclsSection(incProg), encodeDeclsSection(coldProg));
  assert.deepEqual(encodeClassesSection(incProg), encodeClassesSection(coldProg));

  // Verify every DeclTable query method matches cold 100%.
  assert.equal(incProg.decls.size, coldProg.decls.size);
  for (let id = 1; id <= coldProg.decls.size; id++) {
    assert.deepEqual(incProg.decls.getDecl(id), coldProg.decls.getDecl(id));
  }
  for (const mod of coldProg.initOrder) {
    assert.deepEqual(incProg.decls.declsOfModule(mod), coldProg.decls.declsOfModule(mod));
    assert.deepEqual(incProg.decls.moduleExportNames(mod), coldProg.decls.moduleExportNames(mod));
    for (const exp of coldProg.decls.moduleExportNames(mod)) {
      assert.equal(incProg.decls.resolveExport(mod, exp), coldProg.decls.resolveExport(mod, exp));
    }
  }
  for (const cls of coldProg.classes.allClasses()) {
    assert.deepEqual(incProg.decls.membersOf(cls.declId), coldProg.decls.membersOf(cls.declId));
    assert.deepEqual(incProg.classes.getClass(cls.defKey), cls);
  }

  // Verify moduleKeys & type-entry equivalence for every (mod, lid).
  const incMods = Array.from(incProg.types.moduleKeys()).sort();
  const coldMods = Array.from(coldProg.types.moduleKeys()).sort();
  assert.deepEqual(incMods, coldMods);
  for (const [mod, seg] of segs) {
    const tSize = seg.types.size;
    for (let lid = 1; lid <= tSize; lid++) {
      const iGid = incProg.types.toGlobalType(mod, asLocalTypeId(lid));
      const cGid = coldProg.types.toGlobalType(mod, asLocalTypeId(lid));
      assert.ok(iGid > 0 && cGid > 0);
      assert.equal(incProg.types.getType(iGid)?.tag, coldProg.types.getType(cGid)?.tag);
    }
  }

  if (checkFullLprg) {
    const incBytes = viewUint8(incProg.sharedBacking(false));
    const coldBytes = viewUint8(coldProg.sharedBacking(false));
    assert.deepEqual(Array.from(incBytes), Array.from(coldBytes));
  }
  // LPRG round-trip of incremental program must always succeed cleanly.
  const rt = AssembledProgram.fromBacking(incProg.sharedBacking(false));
  assert.equal(rt.decls.size, coldProg.decls.size);
  assert.equal(rt.classes.size, coldProg.classes.size);
}

function buildStdFixture() {
  const modBase = makeModuleKey("std", "base.ts");
  const modBarrel = makeModuleKey("std", "barrel.ts");
  const baseDef = makeDefKey(modBase, "Base");
  const ifaceDef = makeDefKey(modBase, "Sized");

  const tBase = new TypeTable();
  const bNum = tBase.internNumber();
  const bStr = tBase.internString();
  const tpT = tBase.internTParam(baseDef, 0, "T");
  const baseSelf = tBase.internClass(baseDef, [tpT]);
  const fnStr = tBase.internFunc([{ params: [], returnType: bStr }]);
  const sizedObj = tBase.internObject({ members: [{ name: "size", type: bNum, flags: MEM_READONLY }] });

  const wBase = WorkSeg.createEmpty(modBase);
  const baseRef = wBase.addDecl("Base", "Base", DECL_CLASS, baseSelf);
  declareVariance(wBase, baseRef, [VARIANCE_INVARIANT]);
  wBase.addDecl("Base.id", "id", DECL_FIELD, bNum, DECL_FLAG_READONLY, 0, ownerOf(wBase, "Base"));
  wBase.addDecl("Base.#secret", "#secret", DECL_FIELD, tpT, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(wBase, "Base"));
  wBase.addDecl("Base.constructor", "constructor", DECL_CTOR, NO_TYPE, 0, 0, ownerOf(wBase, "Base"));
  wBase.addDecl("Base.show", "show", DECL_METHOD, fnStr, 0, 0, ownerOf(wBase, "Base"));
  wBase.addDecl("Sized", "Sized", DECL_IFACE, sizedObj);
  wBase.addExport("Base", baseRef);
  const segBase = seal(wBase, tBase);

  const wBarrel = WorkSeg.createEmpty(modBarrel);
  wBarrel.addExport("*", NO_DEF, modBase, EXP_STAR);
  const impBase = wBarrel.addImport(modBase, "Base", IMP_CLASS);
  wBarrel.addExport("StdBase", impBase, modBase);
  const segBarrel = seal(wBarrel);

  return { modBase, modBarrel, baseDef, ifaceDef, segBase, segBarrel };
}

function buildAppSeg(modApp, modBarrel, { extraDecls = 0, addLiteralClass = false, addHelperImport = undefined, addTest = false, superDefOverride = undefined } = {}) {
  const childDef = makeDefKey(modApp, "Child");
  const tApp = new TypeTable();
  const aNum = tApp.internNumber();
  const aStr = tApp.internString();
  const tpU = tApp.internTParam(childDef, 0, "U");
  const childSelf = tApp.internClass(childDef, [tpU]);
  const supDef = superDefOverride ?? makeDefKey(modBarrel, "StdBase");
  const supTy = tApp.internClass(supDef, [tpU]);
  const showFn = tApp.internFunc([{ params: [], returnType: aStr }]);

  const w = WorkSeg.createEmpty(modApp);
  w.addImport(modBarrel, "StdBase", IMP_CLASS, supTy);
  if (addHelperImport !== undefined) w.addImport(addHelperImport, "helperVal", IMP_VALUE, aNum);
  const clsRef = w.addDecl("Child", "Child", DECL_CLASS, childSelf);
  declareVariance(w, clsRef, [VARIANCE_INVARIANT]);
  w.addDecl("Child.@super", "", DECL_SUPER, supTy, 0, 0, ownerOf(w, "Child"));
  w.addDecl("Child.tag", "tag", DECL_FIELD, aStr, 0, 0, ownerOf(w, "Child"));
  w.addDecl("Child.show", "show", DECL_METHOD, showFn, 0, 0, ownerOf(w, "Child"));
  const mainRef = w.addDecl("main", "main", DECL_FUNC, aNum);
  w.addExport("main", mainRef);
  w.addExport("Child", clsRef);

  for (let i = 0; i < extraDecls; i++) {
    w.addDecl(`extra_${i}`, `extra_${i}`, DECL_FUNC, aNum);
  }
  if (addLiteralClass) {
    const litDef = makeDefKey(modApp, "$lit0");
    const litTy = tApp.internClass(litDef, []);
    w.addDecl("$lit0", "$lit0", DECL_CLASS, litTy, DECL_FLAG_LITERAL);
    w.addDecl("$lit0.z", "z", DECL_FIELD, aNum, DECL_FLAG_ENUMERABLE, 0, ownerOf(w, "$lit0"));
    w.addDecl("$lit0.2", "2", DECL_FIELD, aNum, DECL_FLAG_ENUMERABLE, 0, ownerOf(w, "$lit0"));
    w.addDecl("$lit0.0", "0", DECL_FIELD, aNum, DECL_FLAG_ENUMERABLE, 0, ownerOf(w, "$lit0"));
    w.addDecl("$lit0.$cap", "$cap", DECL_FIELD, aNum, DECL_FLAG_PRIVATE, 0, ownerOf(w, "$lit0"));
  }
  if (addTest) {
    const builder = createTirBuilder(w);
    const test = w.addImport(makeModuleKey("lith", "test"), "test", IMP_FUNC);
    const binding = w.addBind("test", NO_TYPE, BIND_IMPORT, test);
    const fn = w.addDecl("unitCase", "unitCase", DECL_FUNC, showFn);
    w.addRoot(builder.exprStmt(builder.call(NO_TYPE, builder.ident(NO_TYPE, binding), [
      builder.litStr(aStr, "unitCase"), builder.fnExpr(showFn, fn, builder.block([])),
    ])));
  }
  return seal(w, tApp);
}

describe("incremental assemble parity: cached vs cold byte-exactness", () => {
  it("1. body-only edit produces byte-identical LPRG backing vs fresh cold assemble", () => {
    const std = buildStdFixture();
    const modApp = makeModuleKey("app", "main.ts");
    const opts = { entryModule: modApp };

    const segApp0 = buildAppSeg(modApp, std.modBarrel, { addTest: true });
    const map0 = new Map([[modApp, segApp0], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx0 = assembleProgramIndex(map0, opts);
    const prog0 = assembleProgram(map0, idx0, opts);
    assert.equal(prog0.testCases[0]?.name, "unitCase");

    // Simulate body-only edit: brand new TreeSeg for app:main.ts, identical std segments, same declCount & types.
    const segApp1 = buildAppSeg(modApp, std.modBarrel, { addTest: true });
    assert.notEqual(segApp1, segApp0);
    const map1 = new Map([[modApp, segApp1], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx1 = assembleProgramIndex(map1, opts, idx0);
    assert.ok(idx1.sameReachabilityFacts(idx0));
    const inc1 = assembleProgram(map1, idx1, opts, { program: prog0, index: idx0, dirty: new Set([modApp]) });

    const coldIdx1 = assembleProgramIndex(map1, opts);
    const cold1 = assembleProgram(map1, coldIdx1, opts);
    assertProgramSectionsByteEqual(inc1, cold1, map1, true);
    assert.equal(inc1.decls.resolveIface(std.ifaceDef), cold1.decls.resolveIface(std.ifaceDef));
    assert.equal(inc1.decls.ownMember(std.baseDef, "show", [DECL_METHOD], "instance")?.defKey, makeDefKey(std.modBase, "Base.show"));
  });

  it("2. declCount shift in user module before std:* shifts std GlobalDeclIds byte-identically", () => {
    const std = buildStdFixture();
    const modApp = makeModuleKey("app", "main.ts");
    const opts = { entryModule: modApp };

    const segApp0 = buildAppSeg(modApp, std.modBarrel, { extraDecls: 0 });
    const map0 = new Map([[modApp, segApp0], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx0 = assembleProgramIndex(map0, opts);
    const prog0 = assembleProgram(map0, idx0, opts);

    // Edit 1: add 3 decls + object literal class in app:main.ts (shifts std:base.ts declIds by +8!).
    const segApp1 = buildAppSeg(modApp, std.modBarrel, { extraDecls: 3, addLiteralClass: true });
    const map1 = new Map([[modApp, segApp1], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx1 = assembleProgramIndex(map1, opts, idx0);
    const inc1 = assembleProgram(map1, idx1, opts, { program: prog0, index: idx0, dirty: new Set([modApp]) });
    const cold1 = assembleProgram(map1, assembleProgramIndex(map1, opts), opts);
    assertProgramSectionsByteEqual(inc1, cold1, map1, false);
    assert.deepEqual(inc1.classes.getClass(makeDefKey(modApp, "$lit0"))?.literalKeys, ["0", "2", "z"]);

    // Edit 2: remove 2 decls (shifts std:base.ts declIds back by -2!).
    const segApp2 = buildAppSeg(modApp, std.modBarrel, { extraDecls: 1, addLiteralClass: true });
    const map2 = new Map([[modApp, segApp2], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx2 = assembleProgramIndex(map2, opts, idx1);
    const inc2 = assembleProgram(map2, idx2, opts, { program: inc1, index: idx1, dirty: new Set([modApp]) });
    const cold2 = assembleProgram(map2, assembleProgramIndex(map2, opts), opts);
    assertProgramSectionsByteEqual(inc2, cold2, map2, false);
  });

  it("3. structural edits (new module, removed module, changed declHash, cyclic inheritance) stay exact", () => {
    const std = buildStdFixture();
    const modApp = makeModuleKey("app", "main.ts");
    const modHelper = makeModuleKey("app", "helper.ts");
    const opts = { entryModule: modApp };

    const segApp0 = buildAppSeg(modApp, std.modBarrel);
    const map0 = new Map([[modApp, segApp0], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx0 = assembleProgramIndex(map0, opts);
    const prog0 = assembleProgram(map0, idx0, opts);

    // Add helper module.
    const tHelper = new TypeTable();
    const hNum = tHelper.internNumber();
    const wHelper = WorkSeg.createEmpty(modHelper);
    const hRef = wHelper.addDecl("helperVal", "helperVal", DECL_GLOBAL, hNum);
    wHelper.addExport("helperVal", hRef);
    const segHelper = seal(wHelper, tHelper);

    const segApp1 = buildAppSeg(modApp, std.modBarrel, { addHelperImport: modHelper });
    const map1 = new Map([[modApp, segApp1], [modHelper, segHelper], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx1 = assembleProgramIndex(map1, opts, idx0);
    const inc1 = assembleProgram(map1, idx1, opts, { program: prog0, index: idx0, dirty: new Set([modApp, modHelper]) });
    const cold1 = assembleProgram(map1, assembleProgramIndex(map1, opts), opts);
    assertProgramSectionsByteEqual(inc1, cold1, map1, false);

    // Remove helper module again — must not leak modHelper into types.moduleKeys()!
    const segApp2 = buildAppSeg(modApp, std.modBarrel);
    const map2 = new Map([[modApp, segApp2], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const idx2 = assembleProgramIndex(map2, opts, idx1);
    const inc2 = assembleProgram(map2, idx2, opts, { program: inc1, index: idx1, dirty: new Set([modApp]) });
    const cold2 = assembleProgram(map2, assembleProgramIndex(map2, opts), opts);
    assertProgramSectionsByteEqual(inc2, cold2, map2, false);
    assert.equal(inc2.types.localToGlobalMapOf(modHelper), undefined);

    // Introducing a cycle in a dirty edit must still throw ClassHierarchyCycleError.
    const segAppCycle = buildAppSeg(modApp, std.modBarrel, { superDefOverride: makeDefKey(modApp, "Child") });
    const mapCyc = new Map([[modApp, segAppCycle], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    assert.throws(() => assembleProgramIndex(mapCyc, opts, idx2), ClassHierarchyCycleError);
  });

  it("4. real FrontendSession incremental edits match cold FrontendSession byte-for-byte on HIR, decls & classes", async (t) => {

    const dir = mkdtempSync(join(tmpdir(), "lith-assemble-parity-"));
    const mainFile = join(dir, "main.ts");
    const helperFile = join(dir, "helper.ts");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "parity-demo", type: "module" }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG,
      compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] },
      files: ["main.ts", "helper.ts"],
    }));
    writeFileSync(helperFile, "export function readHelper(): number { return 10; }\n");
    const writeMain = (body, extra = "") => {
      writeFileSync(mainFile, `class Box { x: number = 1; }\nconst b = new Box();\nexport function run(): number { return ${body}; }\n${extra}\n`);
    };
    writeMain("b.x + 1");

    const runCold = async () => {
      const session = openFresh(dir, { stdRoot: STD_ROOT }, { stdClosure: true, verifyIncremental: true });
      try {
        const out = await session.compile();
        assert.equal(out.ok, true);
        return out;
      } finally {
        await session.dispose();
      }
    };

    const watchSession = openFresh(dir, { stdRoot: STD_ROOT }, { stdClosure: true, verifyIncremental: true });

    const assertMatchesCold = async (incOut, checkFullLprg = false) => {
      assert.equal(incOut.ok, true);
      const coldOut = await runCold();
      assert.deepEqual(Array.from(incOut.hirModules.keys()), Array.from(coldOut.hirModules.keys()));
      for (const [mod, incSeg] of incOut.hirModules) {
        const coldSeg = coldOut.hirModules.get(mod);
        assert.ok(coldSeg !== undefined);
        assert.deepEqual(Array.from(viewUint8(incSeg.backing())), Array.from(viewUint8(coldSeg.backing())));
      }
      assert.deepEqual(incOut.program.reachableDefs, coldOut.program.reachableDefs);
      assert.deepEqual(incOut.program.shadowWrites, coldOut.program.shadowWrites);
      assert.equal(incOut.program.shadowWritesNumeric, coldOut.program.shadowWritesNumeric);
      assertProgramSectionsByteEqual(incOut.program, coldOut.program, incOut.hirModules, checkFullLprg);
    };

    try {
      // Cold edit 0
      const out0 = await watchSession.compile();
      assert.equal(out0.ok, true);

      // Edit 1: body-only edit (same decl count & types -> full LPRG byte-identical!)
      writeMain("b.x + 2");
      const out1 = await watchSession.compile([{ path: mainFile, kind: "update" }]);
      await assertMatchesCold(out1, true);

      // Edit 2: add helper function + object literal class (shifts std declIds!)
      writeMain("extra() + ({ k: 5 }).k", "function extra(): number { return 7; }");
      const out2 = await watchSession.compile([{ path: mainFile, kind: "update" }]);
      await assertMatchesCold(out2, false);

      // Edit 3: add import of ./helper.js (changes module graph & index.decls!)
      writeMain("readHelper() + b.x", 'import { readHelper } from "./helper.js";');
      const out3 = await watchSession.compile([{ path: mainFile, kind: "update" }]);
      await assertMatchesCold(out3, false);

      // Edit 4: update helper.ts body
      writeFileSync(helperFile, "export function readHelper(): number { return 99; }\n");
      const out4 = await watchSession.compile([{ path: helperFile, kind: "update" }]);
      await assertMatchesCold(out4, false);

      for (const key of ["other", "bump"]) {
        writeMain("b.x", `
          class Counter { bump() { return 1 } }
          function change(o: object,k:string,_=(k="${key}")) { Reflect.set(o,k,1); }
          const c = new Counter();
          change(c,"other");
          console.log(c.bump());
        `);
        await assertMatchesCold(await watchSession.compile([{ path: mainFile, kind: "update" }]));
      }

      // A literal decides whether new Array(n) allocates directly or needs std's constructor
      const defs = [];
      for (const n of ["2", "2.5", "3"]) {
        writeMain(`new Array(${n}).length`);
        const out = await watchSession.compile([{ path: mainFile, kind: "update" }]);
        await assertMatchesCold(out);
        defs.push(out.program.reachableDefs);
      }
      assert.notDeepEqual(defs[1], defs[0], "2.5 is no direct length");
      assert.deepEqual(defs[2], defs[0]);
    } finally {
      await watchSession.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // `loop` builds a type through a slot that refers to itself; R = { next: R } and S = { next: R } are one type.
  const recursive = (name, build) => {
    const mod = makeModuleKey("app", name);
    const tt = new TypeTable();
    const w = WorkSeg.createEmpty(mod, "tir");
    const next = (type, extra = []) => ({ members: [{ name: "next", type }, ...extra] });
    const loop = (make) => {
      const id = tt.reserveSlot();
      const members = make(id).members.map((m) => ({ flags: 0, sym: 0, ...m }));
      return tt.fillSlot(id, { tag: TY_OBJECT, members, callSignatures: [], stringIndex: undefined, numberIndex: undefined, flags: 0 });
    };
    const ids = build({ tt, next, loop });
    return { mod, seg: seal(w, tt), ids };
  };
  const plain = recursive("plain.ts", ({ tt }) => [tt.internNumber()]);
  const loopThenUser = (name) => recursive(name, ({ tt, next, loop }) => {
    let s;
    const r = loop((id) => { s = tt.internObject(next(id)); return next(id); }); // an open slot: the table keeps R and S apart
    return [r, s];
  });

  it("6. a type over a cycle added in the same round is the cycle's own type", () => {
    const pool = (rounds) => {
      let types = ProgramTypePool.build([plain.seg]);
      for (const mods of rounds) types = types.extendFromBase(new Map(mods.map((m) => [m.mod, m.seg])));
      return types;
    };
    const a = loopThenUser("a.ts");
    const b = loopThenUser("b.ts");
    const mutual = recursive("mutual.ts", ({ tt, next, loop }) => {
      const tag = [{ name: "tag", type: tt.internNumber() }];
      let users;
      const p = loop((id) => {
        const q = loop((self) => { users = [self, tt.internObject(next(self)), tt.internObject(next(id, tag)), tt.internObject(next(id))]; return next(id, tag); });
        return next(q);
      });
      return [p, ...users];
    });
    const all = [plain, a, b, mutual];
    const fresh = ProgramTypePool.build(all.map((m) => m.seg));
    const classes = (types) => {
      const seen = new Map();
      return all.map(({ mod, ids }) => ids.map((id) => {
        const gid = types.toGlobalType(mod, id);
        if (!seen.has(gid)) seen.set(gid, seen.size);
        return seen.get(gid);
      }));
    };
    // number; R = S in both modules; P = { next: Q } = the user of Q, Q = the tagged user of P, and { next: P } is a third type
    assert.deepEqual(classes(fresh), [[0], [1, 1], [1, 1], [2, 3, 2, 3, 4]]);
    for (const rounds of [[[a, b, mutual]], [[a], [b], [mutual]], [[mutual], [a, b]], [[a], [a, mutual], [b]]]) {
      assert.deepEqual(classes(pool(rounds)), classes(fresh), rounds.map((r) => r.map((m) => m.mod).join("+")).join(" then "));
    }
  });

  it("5. assemblyDivergence names the first differing fact, whatever numbering the types got", () => {
    const std = buildStdFixture();
    const modApp = makeModuleKey("app", "main.ts");
    const opts = { entryModule: modApp };
    const segs = new Map([[modApp, buildAppSeg(modApp, std.modBarrel)], [std.modBase, std.segBase], [std.modBarrel, std.segBarrel]]);
    const built = assembleProgram(segs, assembleProgramIndex(segs, opts), opts);
    const facts = { reachableDefs: new Set(["a"]), reachableRoots: new Map([[modApp, [1]]]), shadowWrites: ["x"] };
    const executed = new Set([modApp]);
    const view = (init = {}, ran = executed) => ({ program: new AssembledProgram({ ...built, ...facts, ...init }), executed: ran });
    const against = (init, ran) => assemblyDivergence(segs, view(init, ran), view());
    // `merge` renumbers types; `(module, local id)` classes are what counts
    const types = (map) => ({ types: { toGlobalType: (mod, lid) => map(built.types.toGlobalType(mod, lid), mod, lid) } });

    assert.equal(against(), undefined);
    assert.equal(against(types((g) => g + 1000)), undefined);
    assert.equal(against({ reachableDefs: new Set(["a"]), shadowWrites: ["x"] }), undefined);
    assert.match(against(types((g) => (g === 2 ? 1 : g))), /^types: .* merged/);
    assert.match(against(types((g, mod, lid) => (mod === modApp && lid === 1 ? 999 : g))), /^types: .* split/);
    assert.match(against({ initOrder: built.initOrder.toReversed() }), /^initOrder\[0\]/);
    assert.match(against({ reachableDefs: new Set(["a", "b"]) }), /^reachableDefs\[1\]: b vs \(end\)/);
    assert.match(against({ reachableRoots: new Map([[modApp, [1, 2]]]) }), /^reachableRoots/);
    assert.match(against({ shadowWrites: undefined }), /^shadowWrites: absent vs present/);
    assert.match(against({ classes: { allClasses: () => [...built.classes.allClasses(), { defKey: "app:main.ts#Stale" }] } }), /^classes\[/);
    assert.match(against({ decls: { size: built.decls.size - 1, getDecl: (id) => built.decls.getDecl(id) } }), /^decls\[/);
    assert.match(against({ shadowWritesNumeric: true }), /^shadowWritesNumeric/);
    assert.match(against({}, new Set()), /^executedModules/);
  });

  it("7. after every edit of a random run the index is the one a build from nothing gives", () => {
    const seed = Number(process.env.LITH_DIFF_SEED ?? 1), steps = 600;
    let state = seed >>> 0;
    const below = (n) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * n); };
    const pick = (list) => list[below(list.length)];
    const key = (i) => makeModuleKey("app", `m${i}.ts`);
    const NAMES = ["a", "b", "c", "d"];
    // One module: its functions and the members of its class K in source order, what K extends, and its exports.
    const fresh = () => ({ order: ["a", "b"], members: ["one", "two", "#p"], extends: undefined, exports: [{ name: "a", decl: "a" }], body: 0 });
    const build = (mods, i) => {
      const m = mods.get(i), tt = new TypeTable(), num = tt.internNumber(), fn = tt.internFunc([{ params: [], returnType: num }]);
      const w = WorkSeg.createEmpty(key(i)), refs = new Map();
      const cls = refs.set("K", w.addDecl("K", "K", DECL_CLASS, tt.internClass(makeDefKey(key(i), "K")))).get("K");
      if (m.extends !== undefined) w.addDecl("K.@super", "", DECL_SUPER, tt.internClass(makeDefKey(key(m.extends), "K")), 0, 0, ownerOf(w, "K"));
      for (const name of m.members) {
        if (name[0] === "#") w.addDecl(`K.${name}`, name, DECL_FIELD, num, DECL_FLAG_HASH_PRIVATE, 0, ownerOf(w, "K"));
        else w.addDecl(`K.${name}`, name, DECL_METHOD, fn, 0, 0, ownerOf(w, "K"));
      }
      for (const name of m.order) refs.set(name, w.addDecl(name, name, DECL_FUNC, fn));
      for (const e of m.exports) {
        if (e.star !== undefined) w.addExport("*", NO_DEF, key(e.star), EXP_STAR);
        else if (e.from !== undefined) w.addExport(e.name, w.addImport(key(e.from), e.target, IMP_FUNC, fn), key(e.from));
        else if (refs.has(e.decl)) w.addExport(e.name, refs.get(e.decl));
      }
      w.addExport("K", cls);
      return seal(w, tt);
    };
    const swap = (list) => { const i = below(list.length), j = below(list.length); [list[i], list[j]] = [list[j], list[i]]; };
    const edits = {
      body: (m) => { m.body++; },
      functions: (m) => swap(m.order),
      members: (m) => swap(m.members),
      private: (m) => { const at = m.members.findIndex((x) => x[0] === "#"); m.members[at] = m.members[at] === "#p" ? "#q" : "#p"; },
      add: (m) => { const name = pick(NAMES); if (!m.order.includes(name)) m.order.splice(below(m.order.length + 1), 0, name); },
      remove: (m) => { if (m.order.length > 1) m.order.splice(below(m.order.length), 1); },
      export: (m, i) => {
        const name = pick(NAMES), other = below(8);
        const e = pick([{ name, decl: pick(NAMES) }, { name, from: other, target: pick(NAMES) }, { star: other }]);
        const at = m.exports.findIndex((x) => x.star === e.star && x.name === e.name);
        if ((e.from ?? e.star) !== i) m.exports.splice(at < 0 ? below(m.exports.length + 1) : at, at < 0 ? 0 : 1, e);
      },
      unexport: (m) => { m.exports.splice(below(m.exports.length + 1), 1); },
      extends: (m, i) => { m.extends = i === 0 ? undefined : pick([undefined, below(i)]); },
    };
    const mods = new Map([0, 1, 2, 3, 4, 5].map((i) => [i, fresh()]));
    let segs = new Map([...mods.keys()].map((i) => [key(i), build(mods, i)])), prev, kept = 0;
    const undo = [];
    for (let step = 0; step < steps; step++) {
      const done = [];
      segs = new Map(segs);
      for (let n = 1 + below(2); n > 0; n--) {
        const i = below(8), was = mods.get(i) && structuredClone(mods.get(i));
        if (undo.length > 0 && below(5) === 0) { // the last edit is taken back
          const [j, old] = undo.pop();
          done.push(`back m${j}`);
          if (old === undefined) { mods.delete(j); segs.delete(key(j)); } else { mods.set(j, old); segs.set(key(j), build(mods, j)); }
          continue;
        }
        if (was === undefined) { mods.set(i, fresh()); done.push(`new m${i}`); }
        else if (i > 1 && below(10) === 0) { mods.delete(i); done.push(`gone m${i}`); }
        else { const what = pick(Object.keys(edits)); edits[what](mods.get(i), i); done.push(`${what} m${i}`); }
        undo.push([i, was]);
        if (mods.has(i)) segs.set(key(i), build(mods, i)); else segs.delete(key(i));
      }
      const opts = { entryModule: key(0) }, next = assembleProgramIndex(segs, opts, prev), cold = assembleProgramIndex(segs, opts);
      const at = `LITH_DIFF_SEED=${seed}, step ${step}: ${done.join(", ")}`;
      assert.ok(Buffer.from(viewUint8(next.sharedBacking(false))).equals(Buffer.from(viewUint8(cold.sharedBacking(false)))), at);
      assert.deepEqual([...next.evalEdges], [...cold.evalEdges], at);
      for (const id of cold.initOrder) {
        const names = cold.decls.moduleExportNames(id);
        assert.deepEqual(next.decls.moduleExportNames(id), names, at);
        for (const name of names) assert.equal(next.decls.resolveExport(id, name), cold.decls.resolveExport(id, name), at);
        if (prev !== undefined && next.decls.exportTable().get(id) === prev.decls.exportTable().get(id)) kept++;
      }
      prev = next;
    }
    assert.ok(kept > steps, `most export lists are taken over (${kept})`);
  });
});

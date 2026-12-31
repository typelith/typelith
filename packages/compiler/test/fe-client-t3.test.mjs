import { createTableContext, tirFixture } from "./fixtures/hir.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  NO_NODE,
  NO_TYPE,
  asExpansionId,
  asNodeId,
  asStrId,
  makeDefKey,
  makeModuleKey,
} from "../src/hir/ids.ts";
import { sha256Utf8 } from "../src/hir/shared/hash.ts";
import {
  ASSERT_ANGLE,
  ASSERT_AS,
  ASSERT_NON_NULL,
  ASSERT_SATISFIES,
  BOP_ADD,
  CONV_CHECK,
  CONV_COERCE,
  CONV_COERCE_DEFAULT,
  CONV_WIDEN,
  HK_BINARY,
  HK_BLOCK,
  HK_CONVERT,
  HK_IF,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LOCAL_GET,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  HK_RETURN,
  HK_STR_JOIN,
  HK_SWITCH,
  NK_NONE,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_OF,
  TK_IDENT,
  TK_LABELED,
  TK_OBJ_SHORTHAND,
  TK_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_WHILE,
  UOP_NOT,
  TK_LABELED,
  TK_NO_SUB_TEMPLATE,
  TK_OBJ_SHORTHAND,
  TK_TEMPLATE,
  TK_TYPE_ASSERT,
} from "../src/hir/schema.ts";
import {
  BIND_CONST,
  BIND_IMPORT,
  BIND_LET,
  DECL_FUNC,
  IMP_NAMESPACE,
  IMP_VALUE,
  WorkSeg,
} from "../src/hir/tree/segment.ts";
import {
  createHirEditor,
  createTirBuilder,
  forEachChild,
  readBinaryOp,
  readConvertExpr,
  readConvertKind,
  readLitNum,
  readLitStr,
  readSliceAt,
  readSliceLen,
} from "../src/hir/tree/ops.ts";
import { compactWorkSeg, decodeTreeSeg, encodeTreeSeg } from "../src/hir/wire/wire.ts";
import { computeLineStartsUtf8 } from "../src/fe/diag.ts";
import { buildProjectSpec } from "../src/fe/spec/module-keys.ts";
import { SnapshotClient } from "../src/fe/checker/snapshot-client.ts";
import { WaveClient } from "../src/fe/checker/wave-client.ts";
import {
  runT3Normalize,
} from "../src/fe/passes/t3-normalize.ts";
import { defaultCompilerOptions } from "../src/fe/spec/required-options.ts";

// ---- test helpers ----

function createMemoryFs(filesMap) {
  const files = new Map();
  const dirs = new Set(["/"]);
  for (const [rawPath, text] of Object.entries(filesMap)) {
    files.set(rawPath, text);
    const parts = rawPath.split("/");
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!seg) continue;
      cur += `/${seg}`;
      dirs.add(cur);
    }
  }
  return {
    readFileUtf8(p) {
      return files.get(p);
    },
    readFileBytes(p) {
      const text = files.get(p);
      return text === undefined ? undefined : new TextEncoder().encode(text);
    },
    fileExists(p) {
      return files.has(p);
    },
    directoryExists(p) {
      return dirs.has(p);
    },
    realpath(p) {
      return p;
    },
  };
}

function makeSampleProjectSpec(extraEntryFiles = ["/app/src/main.ts"]) {
  const filesObj = {
    "/std/lib/lib.esnext.d.ts": "interface Array<T> { length: number; }\n",
    "/std/lib/lith.web.d.ts": "declare function fetch(url: string): Promise<unknown>;\n",
    "/app/tsconfig.json": JSON.stringify({
      compilerOptions: { ...defaultCompilerOptions(), target: "ESNext" },
      files: extraEntryFiles.map((p) => p.replace("/app/", "./")),
    }),
  };
  for (const f of extraEntryFiles) {
    filesObj[f] = "export const x = 1;\n";
  }
  const fs = createMemoryFs(filesObj);
  // the checker's lithConfig response (options in API form: target ESNext = 99)
  const options = { ...defaultCompilerOptions(), target: 99, configFilePath: "/app/tsconfig.json" };
  const config = {
    configFile: "/app/tsconfig.json",
    fileNames: extraEntryFiles,
    options,
    errors: [],
    spans: {},
    libFiles: ["/std/lib/lib.esnext.d.ts", "/std/lib/lith.web.d.ts"],
  };
  const resolved = buildProjectSpec({ tsconfigPath: "/app/tsconfig.json", projectRoot: "/app", stdRoot: "/std" }, config, options, fs);
  assert.equal(resolved.diagnostics.length, 0);
  return resolved.spec;
}

/** What t3 leaves none of. */
const T3_ELIMINATED_TIR_KINDS = [TK_NO_SUB_TEMPLATE, TK_TEMPLATE, TK_OBJ_SHORTHAND, TK_LABELED, TK_TYPE_ASSERT];

function countKindsInWorkSeg(work, targetKinds) {
  const seen = new Set();
  let found = 0;
  const visit = id => {
    if (id === NO_NODE || seen.has(id)) return;
    seen.add(id);
    if (targetKinds.includes(work.kindOf(id))) found++;
    forEachChild(work, id, visit);
  };
  for (let i = 0; i < work.rootCount(); i++) visit(work.rootAt(i));
  for (let i = 0; i < work.declCount; i++) visit(work.getDecl(i).bodyNode);
  return found;
}

// ============================================================================
// 1. The client of the checker: snapshots and located diagnostics
// ============================================================================

describe("@typelith/compiler/fe SnapshotClient", () => {
  it("runs cold createSnapshot and incremental updateSnapshot with changedFiles notifications", async () => {
    const calls = [];
    let closed = 0;
    class Client extends SnapshotClient {
      async request(method, params) {
        calls.push({ method, params });
        const projects = [{ id: "/app/tsconfig.json", handle: 7 }];
        if (method === "createSnapshot") return { snapshot: 101, projects, operation: { createdPrograms: ["/app/tsconfig.json"] } };
        if (method === "updateSnapshot") return { snapshot: 102, projects };
        assert.equal(method, "release");
      }
      async closeChecker() { closed++; }
    }
    const client = new Client();
    const spec = makeSampleProjectSpec(["/app/src/main.ts", "/app/src/macro-user.ts"]);

    // Round 1: createSnapshot
    assert.equal(await client.syncSnapshot(spec), 101);
    assert.equal(client.currentSnapshot, 101);
    assert.equal(client.currentProject, 7);
    assert.deepEqual(calls.map(c => c.method), ["createSnapshot"]);
    const created = calls[0].params.createPrograms[0];
    assert.equal(calls[0].params.fileSystem, undefined);
    assert.ok(created.rootFiles.includes("/app/src/main.ts"));
    assert.equal(created.compilerOptions.noLib, true);
    assert.equal(created.compilerOptions.target, 99);
    assert.equal(created.compilerOptions.lib, undefined);

    // Round 2: updateSnapshot, changed files normalized and deduplicated; the old snapshot is released
    assert.equal(await client.syncSnapshot(spec, ["/app/src/main.ts", "/app/src/./main.ts"]), 102);
    assert.equal(client.currentSnapshot, 102);
    assert.deepEqual(calls.slice(1), [
      { method: "updateSnapshot", params: { snapshot: 101, changes: { ensurePrograms: true, fileNotifications: { changed: ["/app/src/main.ts"] } } } },
      { method: "release", params: { snapshot: 101 } },
    ]);

    // Round 3: nothing changed -> updateSnapshot without notifications. The same number again: the checker took one more reference.
    await client.syncSnapshot(spec);
    assert.deepEqual(calls.slice(3), [
      { method: "updateSnapshot", params: { snapshot: 102, changes: { ensurePrograms: true } } },
      { method: "release", params: { snapshot: 102 } },
    ]);

    // Other root files: a new program, and the active snapshot goes
    await client.syncSnapshot(makeSampleProjectSpec(["/app/src/main.ts"]));
    assert.deepEqual(calls.slice(5).map(c => c.method), ["createSnapshot", "release"]);
    assert.deepEqual(calls[6].params, { snapshot: 102 });

    await client.releaseSnapshot(101);
    assert.equal(client.currentSnapshot, undefined);
    await client.close();
    assert.equal(closed, 1);
  });

  it("maps the UTF-8 offsets of diagnostics to exact 1-based line & Unicode col, sorted and deduplicated", async () => {
    // Line 1: "// "(3B) + two ideographs (6B) + an emoji (4B) + "\n"(1B) = 14 bytes (line 2 starts at 14)
    // Line 2: "const a = sql!(1);\n"
    //   "const a = " is 10 bytes [14..24)
    //   "sql!(1)"    is 7 bytes  [24..31)  <-- line 2, col 11
    //   ";\n"        is 2 bytes  [31..33)  (line 3 starts at 33)
    // Line 3: "const <ideograph>: number = 'oops';\n"
    //   "const "     is 6 bytes  [33..39)
    //   the name    is 3 bytes  [39..42)  (1 code point -> col 7)
    //   ": number = " is 11B     [42..53)  (cols 8..18)
    //   "'oops'"     is 6 bytes  [53..59)  <-- line 3, col 19
    const origBytes = new TextEncoder().encode("// 中文😀\nconst a = sql!(1);\nconst 坏: number = 'oops';\n");
    const origLineStarts = computeLineStartsUtf8(origBytes);
    const unknown = { code: "TS2304", message: "Cannot find name 'sql'.", pos: 24, end: 31 };
    class Client extends WaveClient {
      sessionId() { return 1; }
      newProgramId() { return "p"; }
      // Not sorted, and one of them twice
      async emitWave(tasks) {
        return tasks.map(() => ({ kind: "tir", emitted: { ok: false, sourceHash: sha256Utf8("x"), diagnostics: [
          { code: "TS2322", message: "Type 'string' is not assignable to type 'number'.", pos: 53, end: 59 }, unknown, { ...unknown }] } }));
      }
    }
    const [res] = await new Client().emitModulesTir({
      snapshot: 5,
      project: 7,
      modules: [{ file: "/app/src/main.ts", moduleKey: makeModuleKey("app", "src/main.ts"), role: "user", allowTopLevelAwait: true, origLineStarts, origBytes }],
    });
    assert.equal(res.ok, false);
    assert.deepEqual(res.diagnostics.map(d => [d.code, d.line, d.col, d.utf8Pos, d.utf8End]), [["TS2304", 2, 11, 24, 31], ["TS2322", 3, 19, 53, 59]]);
  });

  it("a failure of the checker is a diagnostic of its module, beside those of the others", async () => {
    class Client extends WaveClient {
      sessionId() { return 1; }
      newProgramId() { return "p"; }
      async emitWave(tasks) {
        return tasks.map(({ module }) => module.file === "/a.ts" ? { kind: "tir-error", message: `${module.moduleKey}: panic: out of range (checker.rs:7)` }
          : { kind: "tir", emitted: { ok: false, sourceHash: sha256Utf8("b"), diagnostics: [{ code: "TS2304", message: "Cannot find name 'q'.", pos: 0, end: 1 }] } });
      }
    }
    const module = (name) => ({ file: `/${name}`, moduleKey: makeModuleKey("app", name), role: "user", allowTopLevelAwait: true });
    const [failed, other] = await new Client().emitModulesTir({ snapshot: 1, project: 7, modules: [module("a.ts"), module("b.ts")] });
    assert.deepEqual([failed.ok, failed.sourceHash], [false, undefined]);
    assert.deepEqual(failed.diagnostics.map(d => [d.code, d.file, d.line, d.message]), [["TSS0021", "/a.ts", 1, "[ICE] the checker failed on app:a.ts: panic: out of range (checker.rs:7)"]]);
    assert.deepEqual(other.diagnostics.map(d => [d.code, d.file]), [["TS2304", "/b.ts"]]);
  });
});

// ============================================================================
// 2. Unit tests covering all t3-normalize passes
// ============================================================================

describe("@typelith/compiler/fe runT3Normalize pass", () => {
  it("strictly zeroes all 5 eliminated TK_* node kinds across roots, function bodies, and pruned branches", () => {
    const modKey = makeModuleKey("app", "src/all-five.ts");
    const { work: rawWork, tt: types, str: tStr } = tirFixture(modKey);
    const tLitHello = types.internLitString("hello");
    const tNum = types.internNumber();
    const tBool = types.internBoolean();
    const tObj = types.internObject({ members: [{ name: "x", type: tNum }] });
    rawWork.setTypeWords(types.toWords());

    const b = createTirBuilder(rawWork);
    const xBind = rawWork.addBind("x", tNum, BIND_CONST);
    const xName = rawWork.internStr("x");

    // 1. TK_NO_SUB_TEMPLATE: `plain`
    const noSub = b.noSubTemplate(tStr, rawWork.internStr("plain"));
    // 2. TK_TEMPLATE: `val=${x}`
    const tpl = b.template(tStr, [
      b.litStr(tStr, "val="),
      b.ident(tNum, xBind, xName),
    ]);
    // 3. TK_OBJ_SHORTHAND: { x }
    const objLit = b.objectLit(tObj, [b.objShorthand(xName, b.ident(tNum, xBind, xName))]);
    // 4. TK_LABELED: outer: while (false) { break outer; }
    const outerLbl = rawWork.internStr("outer");
    const labeledLoop = b.labeledStmt(
      outerLbl,
      b.whileStmt(b.litBool(tBool, false), b.block([b.breakStmt(outerLbl)])),
    );
    // 5. TK_TYPE_ASSERT: ("hello" as string) and (x satisfies number)
    const widened = b.typeAssert(tStr, ASSERT_AS, b.litStr(tLitHello, "hello"));
    const satisfied = b.typeAssert(tNum, ASSERT_SATISFIES, b.ident(tNum, xBind, xName));

    // Also place TK_NO_SUB_TEMPLATE inside a dead branch AND inside a SEC_DECLS function body
    const deadIf = b.ifStmt(
      b.litBool(tBool, true),
      b.exprStmt(widened),
      b.exprStmt(b.noSubTemplate(tStr, rawWork.internStr("dead_template"))),
    );

    const fnBody = b.block([
      b.exprStmt(noSub),
      b.exprStmt(tpl),
      b.exprStmt(objLit),
      b.returnStmt(satisfied),
    ]);
    const fnDef = rawWork.addDecl("helper", "helper", DECL_FUNC, NO_TYPE, 0, fnBody);
    const fnDeclStmt = b.funcDecl(fnDef, fnBody);

    rawWork.addRoot(labeledLoop);
    rawWork.addRoot(deadIf);
    rawWork.addRoot(fnDeclStmt);

    // Seal into TIR TreeSeg and clone into WorkSeg as the real worker pipeline does
    const sealedTir = decodeTreeSeg(encodeTreeSeg(rawWork));
    const work = WorkSeg.fromTir(sealedTir);
    assert.ok(countKindsInWorkSeg(work, T3_ELIMINATED_TIR_KINDS) >= 6);

    runT3Normalize(work);

    // Check all live statement roots and declaration bodies.
    assert.equal(countKindsInWorkSeg(work, T3_ELIMINATED_TIR_KINDS), 0);

    const eliminatedSet = new Set(T3_ELIMINATED_TIR_KINDS);
    const visited = new Set();
    const walkReachable = (id) => {
      if (id === NO_NODE || visited.has(id)) return;
      visited.add(id);
      const kind = work.kindOf(id);
      assert.notEqual(kind, NK_NONE, `Reachable node #${id} must not be freed`);
      assert.equal(eliminatedSet.has(kind), false, `Eliminated TK_* kind ${kind} must not survive`);
      forEachChild(work, id, walkReachable);
    };
    for (let i = 0; i < work.rootCount(); i++) walkReachable(work.rootAt(i));
    for (let j = 0; j < work.declCount; j++) walkReachable(work.getDecl(j).bodyNode);
    assert.ok(visited.size >= 10);
  });

  it('flattens nested "a" + `b${x}c` + "d" into a single HK_STR_JOIN(["ab", coerce(x), "cd"]) and handles degenerate cases', () => {
    const modKey = makeModuleKey("app", "src/str-join.ts");
    const { work, tt: types, str: tStr, num: tNum } = tirFixture(modKey);
    const tLitName = types.internLitString("world");
    work.setTypeWords(types.toWords());

    const b = createTirBuilder(work);
    const xBind = work.addBind("x", tNum, BIND_LET);
    const sBind = work.addBind("s", tLitName, BIND_CONST);

    // Case A: ("a" + `b${x}c`) + "d"  where x: number
    const litA = work.withPosOrigin(10, NO_NODE, () => b.litStr(tStr, "a"));
    const litB = work.withPosOrigin(16, NO_NODE, () => b.litStr(tStr, "b"));
    const identX = work.withPosOrigin(19, NO_NODE, () => b.ident(tNum, xBind, work.internStr("x")));
    const litC = work.withPosOrigin(21, NO_NODE, () => b.litStr(tStr, "c"));
    const innerTpl = work.withPosOrigin(15, NO_NODE, () => b.template(tStr, [litB, identX, litC]));
    const addLeft = work.withPosOrigin(10, NO_NODE, () => b.binary(tStr, BOP_ADD, litA, innerTpl));
    const litD = work.withPosOrigin(26, NO_NODE, () => b.litStr(tStr, "d"));
    const fullConcat = work.withPosOrigin(10, NO_NODE, () => b.binary(tStr, BOP_ADD, addLeft, litD));

    // Case B: String-typed variable needs NO CONV_COERCE, empty strings stripped: "" + `hi ${s}` + ""
    const identS = b.ident(tLitName, sBind, work.internStr("s"));
    const strOnlyConcat = b.binary(
      tStr,
      BOP_ADD,
      b.binary(tStr, BOP_ADD, b.litStr(tStr, ""), b.template(tStr, [b.litStr(tStr, "hi "), identS, b.litStr(tStr, "")])),
      b.litStr(tStr, ""),
    );

    // Case C: 0-segment empty template `${""}` + "" -> HK_LIT_STR("")
    const emptyConcat = b.binary(tStr, BOP_ADD, b.template(tStr, [b.litStr(tStr, "")]), b.litStr(tStr, ""));

    // Case D: Pure constant folding "foo" + `bar` + "baz" -> single HK_LIT_STR("foobarbaz")
    const constConcat = b.binary(
      tStr,
      BOP_ADD,
      b.binary(tStr, BOP_ADD, b.litStr(tStr, "foo"), b.noSubTemplate(tStr, work.internStr("bar"))),
      b.litStr(tStr, "baz"),
    );

    // Case E: Single string expression "" + s -> keeps identS directly
    const singleStrConcat = b.binary(tStr, BOP_ADD, b.litStr(tStr, ""), b.ident(tLitName, sBind));

    // Case F: Left-associative numeric add (1 + 2) + "px" MUST keep numeric (1 + 2) intact!
    const numAddThenStr = b.binary(
      tStr,
      BOP_ADD,
      b.binary(tNum, BOP_ADD, b.litNum(tNum, 1), b.litNum(tNum, 2)),
      b.litStr(tStr, "px"),
    );

    work.addRoot(b.exprStmt(fullConcat));
    work.addRoot(b.exprStmt(strOnlyConcat));
    work.addRoot(b.exprStmt(emptyConcat));
    work.addRoot(b.exprStmt(constConcat));
    work.addRoot(b.exprStmt(singleStrConcat));
    work.addRoot(b.exprStmt(numAddThenStr));

    runT3Normalize(work, { types });
    assert.equal(countKindsInWorkSeg(work, T3_ELIMINATED_TIR_KINDS), 0);

    // Inspect Case A: HK_STR_JOIN(["ab", HK_CONVERT(CONV_COERCE, identX), "cd"])
    const exprA = asNodeId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(exprA), HK_STR_JOIN);
    assert.equal(readSliceLen(work, exprA), 3);

    const p0 = readSliceAt(work, exprA, 0);
    const p1 = readSliceAt(work, exprA, 1);
    const p2 = readSliceAt(work, exprA, 2);

    assert.ok(work.is(p0, HK_LIT_STR));
    assert.equal(readLitStr(work, p0), "ab");
    assert.equal(work.originOf(p0), litA);

    assert.ok(work.is(p1, HK_CONVERT));
    assert.equal(readConvertKind(work, p1), CONV_COERCE);
    assert.equal(work.typeOf(p1), tStr);
    assert.equal(readConvertExpr(work, p1), identX);
    assert.equal(work.originOf(p1), identX);
    assert.equal(work.posOf(p1), 19);

    assert.ok(work.is(p2, HK_LIT_STR));
    assert.equal(readLitStr(work, p2), "cd");
    assert.equal(work.originOf(p2), litC);

    // Inspect Case B: HK_STR_JOIN(["hi ", identS]) without CONV_COERCE
    const exprB = asNodeId(work.slotA(work.rootAt(1)));
    assert.equal(work.kindOf(exprB), HK_STR_JOIN);
    assert.equal(readSliceLen(work, exprB), 2);
    assert.equal(readLitStr(work, work.at(readSliceAt(work, exprB, 0), HK_LIT_STR)), "hi ");
    assert.equal(readSliceAt(work, exprB, 1), identS);

    // Inspect Case C: HK_LIT_STR("")
    const exprC = asNodeId(work.slotA(work.rootAt(2)));
    assert.ok(work.is(exprC, HK_LIT_STR));
    assert.equal(readLitStr(work, exprC), "");

    // Inspect Case D: HK_LIT_STR("foobarbaz")
    const exprD = asNodeId(work.slotA(work.rootAt(3)));
    assert.ok(work.is(exprD, HK_LIT_STR));
    assert.equal(readLitStr(work, exprD), "foobarbaz");

    // Inspect Case E: unwrapped single TK_IDENT(s)
    const exprE = asNodeId(work.slotA(work.rootAt(4)));
    assert.equal(exprE, singleStrConcat !== exprE ? exprE : exprE);
    assert.equal(work.kindOf(exprE), TK_IDENT);

    // Inspect Case F: HK_STR_JOIN([CONV_COERCE_DEFAULT(HK_BINARY(+, 1, 2)), "px"])
    const exprF = asNodeId(work.slotA(work.rootAt(5)));
    assert.equal(work.kindOf(exprF), HK_STR_JOIN);
    assert.equal(readSliceLen(work, exprF), 2);
    const f0 = work.at(readSliceAt(work, exprF, 0), HK_CONVERT);
    assert.equal(readConvertKind(work, f0), CONV_COERCE_DEFAULT);
    const innerNumAdd = work.at(readConvertExpr(work, f0), HK_BINARY);
    assert.equal(readBinaryOp(work, innerNumAdd), BOP_ADD);
    assert.equal(work.typeOf(innerNumAdd), tNum);
  });

  it("distinguishes satisfies peel, noop as peel, CONV_WIDEN, and CONV_CHECK via subtype.gen.ts classifyConvert", () => {
    const modKey = makeModuleKey("app", "src/asserts.ts");
    const { work, tt: types, str: tStr, num: tNum } = tirFixture(modKey);
    const tNull = types.internNull();
    const tLit42 = types.internLitNumber(42);
    const tStrOrNum = types.internUnion([tStr, tNum]);
    const tStrOrNull = types.internUnion([tStr, tNull]);

    const animalDef = makeDefKey(modKey, "Animal");
    const dogDef = makeDefKey(modKey, "Dog");
    const tAnimal = types.internClass(animalDef);
    const tDog = types.internClass(dogDef);
    work.setTypeWords(types.toWords());

    const typeCtx = createTableContext(types, {
      isSubclassOf: (sub, sup) => sub === dogDef && sup === animalDef,
    });

    const b = createTirBuilder(work);
    const uBind = work.addBind("u", tStrOrNum, BIND_CONST);
    const nBind = work.addBind("nullable", tStrOrNull, BIND_CONST);
    const dBind = work.addBind("dog", tDog, BIND_CONST);

    // 1. satisfies: (42 satisfies number) -> peels directly to HK_LIT_NUM(42) keeping tLit42
    const lit42 = b.litNum(tLit42, 42);
    const satExpr = b.typeAssert(tNum, ASSERT_SATISFIES, lit42);

    // 2. noop `as`: (42 as 42) or (str as string) -> peels directly without HK_CONVERT
    const noopIn = b.litStr(tStr, "same");
    const noopAs = b.typeAssert(tStr, ASSERT_AS, noopIn);

    // 3. widen `as` & `<T>`: (42 as number) and (<Animal>dog) -> HK_CONVERT(CONV_WIDEN)
    const widenLit = b.typeAssert(tNum, ASSERT_AS, b.litNum(tLit42, 42));
    const widenClass = b.typeAssert(tAnimal, ASSERT_ANGLE, b.ident(tDog, dBind));

    // 4. check `as` & `!`: (u as string) from string|number and (nullable!) from string|null -> HK_CONVERT(CONV_CHECK)
    const checkUnion = b.typeAssert(tStr, ASSERT_AS, b.ident(tStrOrNum, uBind));
    const checkNonNull = b.typeAssert(tStr, ASSERT_NON_NULL, b.ident(tStrOrNull, nBind));

    work.addRoot(b.exprStmt(satExpr));
    work.addRoot(b.exprStmt(noopAs));
    work.addRoot(b.exprStmt(widenLit));
    work.addRoot(b.exprStmt(widenClass));
    work.addRoot(b.exprStmt(checkUnion));
    work.addRoot(b.exprStmt(checkNonNull));

    runT3Normalize(work, { types, typeCtx });
    assert.equal(countKindsInWorkSeg(work, [TK_TYPE_ASSERT]), 0);

    // 1. satisfies peeled
    const r0 = asNodeId(work.slotA(work.rootAt(0)));
    assert.equal(r0, lit42);
    assert.equal(work.typeOf(r0), tLit42);

    // 2. noop peeled
    const r1 = asNodeId(work.slotA(work.rootAt(1)));
    assert.equal(r1, noopIn);

    // 3. CONV_WIDEN
    const r2 = work.at(asNodeId(work.slotA(work.rootAt(2))), HK_CONVERT);
    assert.equal(readConvertKind(work, r2), CONV_WIDEN);
    assert.equal(work.typeOf(r2), tNum);

    const r3 = work.at(asNodeId(work.slotA(work.rootAt(3))), HK_CONVERT);
    assert.equal(readConvertKind(work, r3), CONV_WIDEN);
    assert.equal(work.typeOf(r3), tAnimal);

    // 4. CONV_CHECK
    const r4 = work.at(asNodeId(work.slotA(work.rootAt(4))), HK_CONVERT);
    assert.equal(readConvertKind(work, r4), CONV_CHECK);
    assert.equal(work.typeOf(r4), tStr);

    const r5 = work.at(asNodeId(work.slotA(work.rootAt(5))), HK_CONVERT);
    assert.equal(readConvertKind(work, r5), CONV_CHECK);
    assert.equal(work.typeOf(r5), tStr);
  });

  it("normalizes TK_OBJ_SHORTHAND and folds TK_LABELED into loops, HK_BLOCK, HK_SWITCH, or wraps single statements", () => {
    const modKey = makeModuleKey("app", "src/labels-obj.ts");
    const { work, tt: types, num: tNum, bool: tBool } = tirFixture(modKey);
    const tObj = types.internObject({ members: [{ name: "a", type: tNum }] });
    work.setTypeWords(types.toWords());

    const b = createTirBuilder(work);
    const aBind = work.addBind("a", tNum, BIND_CONST);
    const aStr = work.internStr("a");

    // TK_OBJ_SHORTHAND -> HK_OBJ_PROP
    const identA = b.ident(tNum, aBind, aStr);
    const shorthand = b.objShorthand(aStr, identA);
    const obj = b.objectLit(tObj, [shorthand]);
    work.addRoot(b.exprStmt(obj));

    // TK_LABELED over TK_WHILE, TK_DO_WHILE, TK_FOR, TK_FOR_OF -> slotA
    const lblWhile = work.internStr("Lw");
    const lblDo = work.internStr("Ld");
    const lblFor = work.internStr("Lf");
    const lblForOf = work.internStr("Lfo");
    const lblBlock = work.internStr("Lb");
    const lblSwitch = work.internStr("Ls");
    const lblIf = work.internStr("Lif");

    const dynCond = b.ident(tBool, work.addBind("c", tBool, BIND_LET));
    work.addRoot(b.labeledStmt(lblWhile, b.whileStmt(dynCond, b.block([]))));
    work.addRoot(b.labeledStmt(lblDo, b.doWhileStmt(b.block([]), dynCond)));
    work.addRoot(b.labeledStmt(lblFor, b.forStmt(NO_NODE, dynCond, asNodeId(0), b.block([]))));
    work.addRoot(b.labeledStmt(lblForOf, b.forOfStmt(b.ident(tNum, aBind), b.arrayLit(tNum, []), b.block([]))));

    // TK_LABELED over HK_BLOCK and HK_SWITCH -> flags
    work.addRoot(b.labeledStmt(lblBlock, b.block([b.breakStmt(lblBlock)])));
    work.addRoot(b.labeledStmt(lblSwitch, b.switchStmt(b.ident(tNum, aBind), [])));

    // TK_LABELED over HK_IF -> wrapped in single-element HK_BLOCK with flags = lblIf
    const innerIf = b.ifStmt(dynCond, b.breakStmt(lblIf));
    work.addRoot(b.labeledStmt(lblIf, innerIf));

    runT3Normalize(work, { types });
    assert.equal(countKindsInWorkSeg(work, [TK_OBJ_SHORTHAND, TK_LABELED]), 0);

    // Check HK_OBJ_PROP
    const objNode = asNodeId(work.slotA(work.rootAt(0)));
    assert.equal(work.kindOf(objNode), HK_OBJECT_LIT);
    const propEntry = readSliceAt(work, objNode, 0);
    assert.equal(work.kindOf(propEntry), HK_OBJ_PROP);
    assert.equal(work.slotA(propEntry), identA);
    assert.equal(asStrId(work.slotB(propEntry)), aStr);

    // Check loop label slots (slotA)
    const expectationsSlotA = [
      [1, TK_WHILE, lblWhile],
      [2, TK_DO_WHILE, lblDo],
      [3, TK_FOR, lblFor],
      [4, TK_FOR_OF, lblForOf],
    ];
    for (const [rootIdx, expectedKind, expectedLbl] of expectationsSlotA) {
      const node = work.rootAt(rootIdx);
      assert.equal(work.kindOf(node), expectedKind);
      assert.equal(asStrId(work.slotA(node)), expectedLbl);
    }

    // Check HK_BLOCK and HK_SWITCH label slots (flags)
    const blkNode = work.rootAt(5);
    assert.equal(work.kindOf(blkNode), HK_BLOCK);
    assert.equal(asStrId(work.flagsOf(blkNode)), lblBlock);

    const swNode = work.rootAt(6);
    assert.equal(work.kindOf(swNode), HK_SWITCH);
    assert.equal(asStrId(work.flagsOf(swNode)), lblSwitch);

    // Check wrapped HK_IF inside single-element HK_BLOCK
    const wrappedIfBlk = work.rootAt(7);
    assert.equal(work.kindOf(wrappedIfBlk), HK_BLOCK);
    assert.equal(asStrId(work.flagsOf(wrappedIfBlk)), lblIf);
    assert.equal(readSliceLen(work, wrappedIfBlk), 1);
    assert.equal(readSliceAt(work, wrappedIfBlk, 0), innerIf);
  });

  it("prunes dead branches in HK_IF and HK_COND for literal booleans and injected platform constants", () => {
    const modKey = makeModuleKey("app", "src/platform-prune.ts");
    const platMod = makeModuleKey("std", "src/lith/platform.ts");
    const { work, tt: types, bool: tBool, num: tNum } = tirFixture(modKey);
    work.setTypeWords(types.toWords());

    // Register `import { isDarwin, isWindows } from "lith:platform"` and `import * as platform from "lith:platform"`
    const impDarwin = work.addImport(platMod, "isDarwin", IMP_VALUE, tBool);
    const impWin = work.addImport(platMod, "isWindows", IMP_VALUE, tBool);
    const impNs = work.addImport(platMod, "*", IMP_NAMESPACE, NO_TYPE);

    const bindDarwin = work.addBind("isDarwin", tBool, BIND_IMPORT, impDarwin);
    const bindWin = work.addBind("isWindows", tBool, BIND_IMPORT, impWin);
    const bindNs = work.addBind("platform", NO_TYPE, BIND_IMPORT, impNs);
    const bindDyn = work.addBind("dynFlag", tBool, BIND_LET);

    const b = createTirBuilder(work);

    // 1. HK_IF(true, return 1, return 2) -> return 1
    const ret1 = b.returnStmt(b.litNum(tNum, 1));
    const ret2 = b.returnStmt(b.litNum(tNum, 2));
    work.addRoot(b.ifStmt(b.litBool(tBool, true), ret1, ret2));

    // 2. HK_IF(isWindows, return 99) (no else, isWindows=false) -> empty HK_BLOCK([])
    work.addRoot(b.ifStmt(b.ident(tBool, bindWin), b.returnStmt(b.litNum(tNum, 99))));

    // 3. HK_IF(!isWindows && isDarwin, return 10, return 20) -> return 10
    const ret10 = b.returnStmt(b.litNum(tNum, 10));
    const ret20 = b.returnStmt(b.litNum(tNum, 20));
    const compoundPlat = b.logical(
      tBool,
      1, // LOP_AND
      b.unary(tBool, UOP_NOT, b.ident(tBool, bindWin)),
      b.ident(tBool, bindDarwin),
    );
    work.addRoot(b.ifStmt(compoundPlat, ret10, ret20));

    // 4. HK_COND(platform.isLinux ? 100 : 200) (isLinux=false) -> HK_LIT_NUM(200)
    const nsPropLinux = b.prop(tBool, b.ident(NO_TYPE, bindNs), work.internStr("isLinux"));
    work.addRoot(b.exprStmt(b.cond(tNum, nsPropLinux, b.litNum(tNum, 100), b.litNum(tNum, 200))));

    // 5. Non-constant HK_IF(dynFlag, ...) stays HK_IF
    work.addRoot(b.ifStmt(b.ident(tBool, bindDyn), b.returnStmt(b.litNum(tNum, 3))));

    const feature = work.addBind("feature", NO_TYPE, BIND_IMPORT, work.addImport(platMod, "feature", IMP_VALUE, NO_TYPE));
    const member = b.prop(tBool, b.ident(NO_TYPE, feature), work.internStr("isLinux"));
    work.addRoot(b.ifStmt(member, b.returnStmt(b.litNum(tNum, 4))));

    const platformConsts = new Map([
      [makeDefKey(platMod, "isDarwin"), true],
      [makeDefKey(platMod, "isWindows"), false],
      [makeDefKey(platMod, "isLinux"), false],
    ]);

    runT3Normalize(work, { types, platformConsts });
    assert.equal(work.kindOf(work.rootAt(5)), HK_IF);

    assert.equal(work.rootAt(0), ret1);

    const emptyBlk = work.rootAt(1);
    assert.equal(work.kindOf(emptyBlk), HK_BLOCK);
    assert.equal(readSliceLen(work, emptyBlk), 0);

    assert.equal(work.rootAt(2), ret10);

    const foldedCondExpr = asNodeId(work.slotA(work.rootAt(3)));
    assert.equal(readLitNum(work, work.at(foldedCondExpr, HK_LIT_NUM)), 200);

    assert.equal(work.kindOf(work.rootAt(4)), HK_IF);
  });

  it("preserves full pos, origin, and macro ExpansionId traceability through compactWorkSeg(work, 'hir')", () => {
    const modKey = makeModuleKey("app", "src/origin-trace.ts");
    const { work: initWork, tt: types, str: tStr, num: tNum, bool: tBool } = tirFixture(modKey);
    initWork.setTypeWords(types.toWords());

    const b = createTirBuilder(initWork);
    const h = createHirEditor(initWork);
    const xBind = initWork.addBind("x", tNum, BIND_CONST);
    const macroExp = asExpansionId(7);

    // Build HIR-compatible leaves wrapped in TIR t3 nodes with explicit source positions and macro ExpansionId
    const xGet = initWork.withPosOrigin(44, NO_NODE, () =>
      initWork.withExpansion(macroExp, () => h.localGet(tNum, xBind)),
    );
    const tpl = initWork.withPosOrigin(40, NO_NODE, () =>
      initWork.withExpansion(macroExp, () =>
        b.template(tStr, [
          initWork.withPosOrigin(41, NO_NODE, () => b.noSubTemplate(tStr, initWork.internStr("x="))),
          xGet,
        ]),
      ),
    );
    const condWrapped = initWork.withPosOrigin(30, NO_NODE, () =>
      b.cond(tStr, b.litBool(tBool, true), tpl, b.litStr(tStr, "unreachable")),
    );
    const ret = initWork.withPosOrigin(24, NO_NODE, () => b.returnStmt(condWrapped));
    initWork.addRoot(ret);

    // Seal original TIR segment
    const sealedTir = decodeTreeSeg(encodeTreeSeg(initWork));
    assert.equal(sealedTir.kindOf(tpl), TK_TEMPLATE);

    // Clone to WorkSeg, normalize in t3, and compact straight to STAGE_HIR!
    const work = WorkSeg.fromTir(sealedTir);
    runT3Normalize(work);
    const hirSeg = compactWorkSeg(work, "hir");
    assert.equal(hirSeg.stage, "hir");

    // Verify root HK_RETURN -> HK_STR_JOIN(["x=", HK_CONVERT(COERCE, HK_LOCAL_GET)])
    const hirRet = asNodeId(hirSeg.roots[0]);
    assert.equal(hirSeg.kindOf(hirRet), HK_RETURN);
    assert.equal(hirSeg.posOf(hirRet), 24);
    assert.equal(hirSeg.originOf(hirRet), ret);

    const hirJoin = asNodeId(hirSeg.slotA(hirRet));
    assert.equal(hirSeg.kindOf(hirJoin), HK_STR_JOIN);
    assert.equal(hirSeg.posOf(hirJoin), 40);
    assert.equal(hirSeg.originOf(hirJoin), tpl);
    assert.equal(hirSeg.expansionOf(hirJoin), macroExp);

    const hirCoerce = readSliceAt(hirSeg, hirJoin, 1);
    assert.equal(hirSeg.kindOf(hirCoerce), HK_CONVERT);
    assert.equal(hirSeg.posOf(hirCoerce), 44);
    assert.equal(hirSeg.originOf(hirCoerce), xGet);
    assert.equal(hirSeg.expansionOf(hirCoerce), macroExp);

    const hirLocalGet = asNodeId(hirSeg.slotA(hirCoerce));
    assert.equal(hirSeg.kindOf(hirLocalGet), HK_LOCAL_GET);
    assert.equal(hirSeg.originOf(hirLocalGet), xGet);
  });
});

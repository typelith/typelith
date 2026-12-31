import { countEarlyCutoffSavedModules, rawDiagWithSource } from "../src/fe/session-stats.ts";
import { tirFixture } from "./fixtures/hir.mjs";
import { executeWorkerModulePayload } from "../src/fe/worker/compile-module.ts";
const createWorkerModuleHandler = (env) => (task) => executeWorkerModulePayload(task, env);
import { InMemoryTypedMacroRunner } from "./support/typed-macro-runner.mjs";
import { ownerOf } from "./support/decl-owner.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  ALLOW_HIR,
  AOP_ASSIGN,
  BIND_CLASS,
  BIND_CONST,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  BIND_PARAM,
  BOP_ADD,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FUNC,
  DECL_METHOD,
  EXP_STAR,
  HK_BLOCK_EXPR,
  HK_BOX_NEW,
  HK_BOX_SET,
  HK_CALL_DIRECT,
  HK_CAPTURE_GET,
  HK_CLOSURE,
  HK_COND,
  HK_LOOP,
  HK_NEW_DIRECT,
  HK_PROP,
  HK_PROP_SET,
  HK_STR_JOIN,
  IMP_CLASS,
  IMP_FUNC,
  MEM_METHOD,
  NK_NONE,
  NO_DEF,
  NO_NODE,
  NO_TYPE,
  TK_CLASS_DECL,
  TY_NUMBER,
  TY_STRING,
  TypeTable,
  VAR_CONST,
  VAR_LET,
  WorkSeg,
  asNodeId,
  createHirEditor,
  createTirBuilder,
  emitHeadSlice,
  encodeTreeSeg,
  ALLOW_TIR,
  makeDefKey,
  makeModuleKey,
  schemaOf,
  sha256Utf8,
  verifyHirSeg,
  viewUint8,
  DECL_FIELD,
  DECL_FLAG_HASH_PRIVATE,
  DECL_IFACE,
} from "../src/hir/index.ts";
import {
  FrontendSession,
  InMemoryFrontendCacheStore,
  InlineSerialWorkerPool,
  NoopMacroRunner,
  TSS0005,
  TSS0017,
  TSS1038,
  assembleProgramIndex,
  compileModuleTirToHir,
  createFrontendSession,
  posixDirname,
  posixNormalize,
} from "../src/fe/index.ts";
import { workerEnvFromWire } from "../src/fe/worker-env.ts";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { InProcessMacroExpander } from "../src/fe/macro-worker.ts";
import { defaultCompilerOptions } from "../src/fe/spec/required-options.ts";
import { SnapshotClient } from "../src/fe/checker/snapshot-client.ts";
import { resolveRawDiag, sortDiagnostics } from "../src/fe/diag.ts";
import { decodeTreeSeg } from "../src/hir/wire/wire.ts";

// ---- 1. shared test infrastructure: mutable memory file system, mock checker, out-of-order concurrent WorkerPool ----

/** The most recently created memory file system: the mock checker reads config and sources from it */
let latestMemoryFs;

function createMutableMemoryFs(initialFiles) {
  const files = new Map();
  const dirs = new Set(["/"]);

  const addDirChain = (dirPath) => {
    let cur = posixNormalize(dirPath);
    for (;;) {
      dirs.add(cur);
      const parent = posixDirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };

  const setFile = (rawPath, content) => {
    const norm = posixNormalize(rawPath);
    files.set(norm, content);
    addDirChain(posixDirname(norm));
  };

  for (const [p, text] of Object.entries(initialFiles)) {
    setFile(p, text);
  }

  const fs = {
    readFileUtf8(p) {
      return files.get(posixNormalize(p));
    },
    readFileBytes(p) {
      const text = files.get(posixNormalize(p));
      return text === undefined ? undefined : new TextEncoder().encode(text);
    },
    fileExists(p) {
      return files.has(posixNormalize(p));
    },
    directoryExists(p) {
      return dirs.has(posixNormalize(p));
    },
    realpath(p) {
      return posixNormalize(p);
    },
    writeFile(p, text) {
      setFile(p, text);
    },
    deleteFile(p) {
      files.delete(posixNormalize(p));
    },
  };
  latestMemoryFs = fs;
  return fs;
}

// Mock of the checker's lithConfig / lithModuleGraph (real checker behavior is in crates/lith-checker; only what the test project uses is done here):
// tsconfig is plain JSON, lib names map to file names by the checker's lib table, imports are the two statements `import … from "…"` / `export … from "…"`.
const MOCK_LIB_FILE = { esnext: "lib.esnext.d.ts", "lith.web": "lith.web.d.ts", web: "lith.web.d.ts", lith: "lith" };

function mockLithConfig(fs, params) {
  if (params.file === undefined) {
    return { libFiles: params.defaultLibs.map((l) => `${params.libDir}/${l}`).filter((f) => fs.fileExists(f)) };
  }
  const cfg = JSON.parse(fs.readFileUtf8(params.file));
  const dir = posixDirname(params.file);
  const options = { ...(cfg.compilerOptions ?? {}), configFilePath: params.file };
  if (cfg.compilerOptions?.lib !== undefined) options.lib = cfg.compilerOptions.lib.map((n) => MOCK_LIB_FILE[n] ?? `lib.${n}.d.ts`);
  const libs = options.lib ?? params.defaultLibs;
  return {
    configFile: params.file,
    fileNames: (cfg.files ?? []).map((f) => posixNormalize(`${dir}/${f}`)),
    options,
    errors: [],
    spans: {},
    libFiles: libs.map((l) => `${params.libDir}/${l}`).filter((f) => fs.fileExists(f)),
  };
}

function mockLithModuleGraph(fs, paths, params, state) {
  const resolveSpec = (from, spec) => {
    const mapped = paths[spec]?.[0];
    if (mapped !== undefined) return fs.fileExists(mapped) ? mapped : "";
    if (!spec.startsWith(".")) return "";
    const base = posixNormalize(`${posixDirname(from)}/${spec}`);
    return [base, `${base}.ts`, `${base}/index.ts`].find((c) => fs.fileExists(c)) ?? "";
  };
  // as the real checker: one request returns the whole graph reachable from the roots (following every resolved target)
  const files = [];
  const seen = new Set();
  const queue = [...params.roots];
  for (const r of queue) seen.add(r);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    const text = fs.readFileUtf8(file);
    if (text === undefined) {
      files.push({ file, found: false, sourceHash: "", imports: [] });
      continue;
    }
    const imports = [];
    for (const m of text.matchAll(/\b(import|export)\b[^'";]*?(?:from\s*)?(['"])([^'"]+)\2/g)) {
      const target = resolveSpec(file, m[3]);
      imports.push({ specifier: m[3], kind: m[1] === "export" ? "reexport" : "import", pos: m.index, end: m.index + m[0].length, target });
      if (target !== "" && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
    files.push({ file, found: true, sourceHash: sha256Utf8(text), imports });
  }
  state.moduleGraphCalls++;
  // ambient files (ambientFiles in crates/lith-checker): the test project uses only scripts (files without top-level import / export) and `declare global`
  const ambientFiles = files
    .filter((f) => f.found && (/\bdeclare\s+global\b/.test(fs.readFileUtf8(f.file)) || !/^\s*(import|export)\b/m.test(fs.readFileUtf8(f.file))))
    .map((f) => ({ file: f.file, sourceHash: f.sourceHash }));
  return { files, macros: [], ambientFiles };
}

function createStandardStdFiles() {
  return {
    "/std/lib/lib.esnext.d.ts": "// minimal esnext lib\n",
    "/std/lib/lith.web.d.ts": "// minimal lith.web lib\n",
    "/std/internal-runtime.d.ts": "export declare function __rt_noop(): void;\n",
    "/std/src/lith/fs.ts": "export declare function readText(p: string): string;\n",
  };
}

function mockChecker(onEmitModuleTir) {
  const fs = latestMemoryFs;
  let nextSnapshot = 1;
  let rootFiles = [];
  let paths = {};
  const state = {
    closed: false,
    moduleGraphCalls: 0,
    createSnapshotCalls: 0,
    updateSnapshotCalls: 0,
    emittedModules: [],
    lastChangedFiles: [],
    resetRoundLog() {
      this.emittedModules = [];
      this.lastChangedFiles = [];
    },
  };

  return new class extends SnapshotClient {
    state = state;

    async request(method, params) {
      if (method === "lithConfig") {
        return mockLithConfig(fs, params);
      }

      if (method === "lithModuleGraph") {
        return mockLithModuleGraph(fs, paths, params, state);
      }

      if (method === "getSourceFileNames") {
        return rootFiles;
      }

      if (method === "createSnapshot") {
        state.createSnapshotCalls++;
        rootFiles = params.createPrograms[0].rootFiles;
        paths = params.createPrograms[0].compilerOptions.paths ?? {};
        const snap = nextSnapshot++;
        return {
          snapshot: snap,
          projects: [{ id: "project:/proj/tsconfig.json", handle: 7, configFileName: "/proj/tsconfig.json" }],
          operation: { createdPrograms: ["project:/proj/tsconfig.json"] },
        };
      }

      if (method === "updateSnapshot") {
        state.updateSnapshotCalls++;
        state.lastChangedFiles = params?.changes?.fileNotifications?.changed ?? [];
        const snap = nextSnapshot++;
        return {
          snapshot: snap,
          projects: [{ id: "project:/proj/tsconfig.json", handle: 7 }],
        };
      }

      if (method === "release") {
        return {};
      }

      throw new Error(`Unexpected request to the mock checker: ${method}`);
    }
    async emitModulesTir(req) {
      const out = [];
      for (const m of req.modules) {
        state.emittedModules.push(m.moduleKey);
        const sourceHash = sha256Utf8(fs.readFileUtf8(m.file));
        const res = await onEmitModuleTir({ ...m, snapshot: req.snapshot, project: req.project, moduleKeys: req.moduleKeys, stdRoot: req.stdRoot }, state);
        out.push(res.ok
          ? { ok: true, sourceHash, declHash: res.declHash, externalDeps: res.externalDeps ?? [], tirSeg: decodeTreeSeg(res.ltre) }
          : { ok: false, sourceHash, diagnostics: sortDiagnostics(res.diagnostics.map((d) => resolveRawDiag(d, m.origLineStarts, m.origBytes))) });
      }
      return out;
    }

    async closeChecker() {
      state.closed = true;
    }
  }();
}

function createShuffledConcurrentWorkerPool(delaysMs, handlerEnv = {}) {
  // the environment the session carries through WorkerEnvWire (restored by fe/worker-env.ts), overridden by this pool's own macro executor etc.
  const handlerFor = (env) => createWorkerModuleHandler({ ...(env ? workerEnvFromWire(env) : {}), ...handlerEnv });
  const completionOrder = [];
  let closed = false;

  return {
    completionOrder,
    get isClosed() {
      return closed;
    },
    async mapModules(tasks, env) {
      const handler = handlerFor(env);
      const promises = tasks.map(async (task, idx) => {
        const waitMs = delaysMs[idx % delaysMs.length] ?? 0;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        const reply = await handler(task, idx);
        completionOrder.push(task.moduleKey);
        return reply;
      });
      return Promise.all(promises);
    },
    async close() {
      closed = true;
    },
  };
}

function sealTirWork(work, types, shared = true) {
  work.setTypeWords(types.toWords(work.strings));
  return encodeTreeSeg(work, shared);
}

function collectSegNodeKinds(seg) {
  const kinds = new Set();
  for (let i = 1; i < seg.nodeCount; i++) {
    const k = seg.kindOf(asNodeId(i));
    if (k !== NK_NONE) kinds.add(k);
  }
  return kinds;
}

function assertBytesEqual(bufA, bufB, label = "") {
  const a = viewUint8(bufA, 0, bufA.byteLength);
  const b = viewUint8(bufB, 0, bufB.byteLength);
  assert.equal(a.byteLength, b.byteLength, `Byte length mismatch ${label}: ${a.byteLength} vs ${b.byteLength}`);
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) {
      assert.fail(`Byte mismatch ${label} at offset ${i}: ${a[i]} !== ${b[i]}`);
    }
  }
}

// ---- 2. multi-module TIR section fixture (lib -> mid [re-export + class inheritance] -> app [optional chain / destructuring / loop / class / #private / arrow closure capture]) ----
// Note: cross-module convention: no internFunc call passes thisType, and the removed for..in is never used.

const MOD_LIB = makeModuleKey("demo", "src/lib.ts");
const MOD_MID = makeModuleKey("demo", "src/mid.ts");
const MOD_APP = makeModuleKey("demo", "src/app.ts");

function buildLibTirLtre({ addend = 1, returnStrings = false } = {}) {
  const { work, tt, num: numTy, str: strTy, tb } = tirFixture(MOD_LIB);
  const ed = createHirEditor(work);

  // export class Base { tag: number = 10; getTag(): number { return this.tag; } }
  const baseDefKey = makeDefKey(MOD_LIB, "Base");
  const baseClsTy = tt.internClass(baseDefKey);
  const baseClsRef = work.addDecl("Base", "Base", DECL_CLASS, baseClsTy, 0, NO_NODE);
  work.addBind("Base", baseClsTy, BIND_CLASS, baseClsRef);

  const tagStr = work.internStr("tag");
  work.addDecl("Base.tag", "tag", DECL_FIELD, numTy, 0, NO_NODE, ownerOf(work, "Base"));
  const baseCtorTy = tt.internFunc([{ params: [], returnType: baseClsTy }]);
  const baseCtorBody = ed.block([
    ed.exprStmt(tb.assign(numTy, AOP_ASSIGN, ed.prop(numTy, ed.thisExpr(baseClsTy), tagStr), ed.litNum(numTy, 10))),
  ]);
  work.addDecl("Base.constructor", "constructor", DECL_CTOR, baseCtorTy, 0, baseCtorBody, ownerOf(work, "Base"));

  const getTagFnTy = tt.internFunc([{ params: [], returnType: numTy }]);
  const getTagBody = ed.block([ed.returnStmt(ed.prop(numTy, ed.thisExpr(baseClsTy), tagStr))]);
  work.addDecl("Base.getTag", "getTag", DECL_METHOD, getTagFnTy, 0, getTagBody, ownerOf(work, "Base"));

  const clsDeclStmt = emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, baseClsRef, [NO_NODE]);
  work.addRoot(clsDeclStmt);
  work.addExport("Base", baseClsRef);

  // export function computeBase(x: number) { return x + addend } (or string when returnStrings=true)
  const retTy = returnStrings ? strTy : numTy;
  const computeSig = tt.internFunc([{ params: [{ name: "x", type: numTy }], returnType: retTy }]);
  const xParam = work.addBind("x", numTy, BIND_PARAM);
  const fnBody = returnStrings
    ? ed.block([
        ed.returnStmt(
          tb.template(strTy, [ed.litStr(strTy, "v:"), tb.ident(numTy, xParam, work.internStr("x"))]),
        ),
      ])
    : ed.block([
        ed.returnStmt(
          ed.binary(numTy, BOP_ADD, tb.ident(numTy, xParam, work.internStr("x")), ed.litNum(numTy, addend)),
        ),
      ]);
  const computeRef = work.addDecl("computeBase", "computeBase", DECL_FUNC, computeSig, 0, NO_NODE);
  work.addBind("computeBase", computeSig, BIND_FUNC, computeRef);
  const computeFnNode = tb.funcDecl(
    computeRef,
    fnBody,
    [tb.ident(numTy, xParam, work.internStr("x"))],
  );
  work.setDeclBody(computeRef, computeFnNode);
  work.addRoot(computeFnNode);
  work.addExport("computeBase", computeRef);

  const ltre = sealTirWork(work, tt, true);
  const declHash = sha256Utf8(returnStrings ? "lib-decl:Base+computeBase()->string" : "lib-decl:Base+computeBase()->number");
  return { ltre, declHash, externalDeps: [] };
}

function buildMidTirLtre({ reExportAllFromLib = true } = {}) {
  const { work, tt, num: numTy, bool: boolTy, tb } = tirFixture(MOD_MID);
  const ed = createHirEditor(work);

  const baseDefKey = makeDefKey(MOD_LIB, "Base");
  const baseClsTy = tt.internClass(baseDefKey);
  const impBaseRef = work.addImport(MOD_LIB, "Base", IMP_CLASS, baseClsTy);
  const impBaseBind = work.addBind("Base", baseClsTy, BIND_IMPORT, impBaseRef);

  const computeSig = tt.internFunc([{ params: [{ name: "x", type: numTy }], returnType: numTy }]);
  const impComputeRef = work.addImport(MOD_LIB, "computeBase", IMP_FUNC, computeSig);
  const impComputeBind = work.addBind("computeBase", computeSig, BIND_IMPORT, impComputeRef);

  if (reExportAllFromLib) {
    work.addExport("*", NO_DEF, MOD_LIB, EXP_STAR);
  }

  // export class Mid extends Base { step: number = 2; }
  const midDefKey = makeDefKey(MOD_MID, "Mid");
  const midClsTy = tt.internClass(midDefKey);
  const midClsRef = work.addDecl("Mid", "Mid", DECL_CLASS, midClsTy, 0, NO_NODE);
  work.addBind("Mid", midClsTy, BIND_CLASS, midClsRef);

  work.addDecl("Mid.step", "step", DECL_FIELD, numTy, 0, NO_NODE, ownerOf(work, "Mid"));
  const midCtorTy = tt.internFunc([{ params: [], returnType: midClsTy }]);
  const midCtorBody = ed.block([
    ed.exprStmt(ed.superCtor(midClsTy, ed.thisExpr(midClsTy), impBaseRef, [])),
  ]);
  work.addDecl("Mid.constructor", "constructor", DECL_CTOR, midCtorTy, 0, midCtorBody, ownerOf(work, "Mid"));

  const stepPropInit = ed.objProp(work.internStr("step"), ed.litNum(numTy, 2));
  const superIdent = tb.ident(baseClsTy, impBaseBind, work.internStr("Base"));
  const midClsStmt = emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, midClsRef, [superIdent, stepPropInit]);
  work.addRoot(midClsStmt);
  work.addExport("Mid", midClsRef);

  // export function isPositiveCheck(n: number): boolean
  const checkSig = tt.internFunc([{ params: [{ name: "n", type: numTy }], returnType: boolTy }]);
  const nParam = work.addBind("n", numTy, BIND_PARAM);
  const checkRef = work.addDecl("isPositiveCheck", "isPositiveCheck", DECL_FUNC, checkSig, 0, NO_NODE);
  work.addBind("isPositiveCheck", checkSig, BIND_FUNC, checkRef);
  const callCompute = tb.call(
    numTy,
    tb.ident(computeSig, impComputeBind, work.internStr("computeBase")),
    [tb.ident(numTy, nParam, work.internStr("n"))],
  );
  const checkBody = ed.block([
    ed.exprStmt(callCompute),
    ed.returnStmt(ed.litBool(boolTy, true)),
  ]);
  const checkFnNode = tb.funcDecl(checkRef, checkBody, [tb.ident(numTy, nParam, work.internStr("n"))]);
  work.setDeclBody(checkRef, checkFnNode);
  work.addRoot(checkFnNode);
  work.addExport("isPositiveCheck", checkRef);

  const ltre = sealTirWork(work, tt, true);
  const declHash = sha256Utf8("mid-decl:Mid+isPositiveCheck()->boolean");
  return { ltre, declHash, externalDeps: [MOD_LIB] };
}

function buildAppTirLtre({ importComputeFromMid = true } = {}) {
  const { work, tt, undef: undefTy, num: numTy, str: strTy } = tirFixture(MOD_APP);
  const arrNumTy = tt.internArray(numTy);
  const optBoxTy = tt.internUnion([
    tt.internObject({ members: [{ name: "val", type: numTy }] }),
    undefTy,
  ]);
  const pairObjTy = tt.internObject({
    members: [
      { name: "p", type: numTy },
      { name: "q", type: numTy },
    ],
  });
  const tb = createTirBuilder(work);
  const ed = createHirEditor(work);

  const midDefKey = makeDefKey(MOD_MID, "Mid");
  const midClsTy = tt.internClass(midDefKey);
  const impMidRef = work.addImport(MOD_MID, "Mid", IMP_CLASS, midClsTy);
  const impMidBind = work.addBind("Mid", midClsTy, BIND_IMPORT, impMidRef);

  let impComputeBind = null;
  const computeSig = tt.internFunc([{ params: [{ name: "x", type: numTy }], returnType: numTy }]);
  if (importComputeFromMid) {
    const impComputeRef = work.addImport(MOD_MID, "computeBase", IMP_FUNC, computeSig);
    impComputeBind = work.addBind("computeBase", computeSig, BIND_IMPORT, impComputeRef);
  }

  // class Widget extends Mid {
  //   #secret: number = 7;
  //   run(items: number[], maybeBox: { val: number } | undefined): string {
  //     const { p } = { p: 3, q: 4 };
  //     const [head] = items;
  //     let total = (maybeBox?.val ?? 0) + p + head;
  //     for (const v of items) { total += v; }
  //     const bump = (d: number) => { total = total + d + this.#secret; return total; };
  //     this.#secret = bump(1);
  //     return `res=${this.#secret}`;
  //   }
  // }
  const widgetDefKey = makeDefKey(MOD_APP, "Widget");
  const widgetClsTy = tt.internClass(widgetDefKey);
  const widgetClsRef = work.addDecl("Widget", "Widget", DECL_CLASS, widgetClsTy, 0, NO_NODE);
  const widgetClsBind = work.addBind("Widget", widgetClsTy, BIND_CLASS, widgetClsRef);

  work.addDecl("Widget.#secret", "#secret", DECL_FIELD, numTy, DECL_FLAG_HASH_PRIVATE, NO_NODE, ownerOf(work, "Widget"));

  const widgetCtorTy = tt.internFunc([{ params: [], returnType: widgetClsTy }]);
  const widgetCtorBody = ed.block([
    ed.exprStmt(ed.superCtor(widgetClsTy, ed.thisExpr(widgetClsTy), impMidRef, [])),
  ]);
  work.addDecl("Widget.constructor", "constructor", DECL_CTOR, widgetCtorTy, 0, widgetCtorBody, ownerOf(work, "Widget"));

  const runSig = tt.internFunc([
    {
      params: [
        { name: "items", type: arrNumTy },
        { name: "maybeBox", type: optBoxTy },
      ],
      returnType: strTy,
    },
  ]);
  const itemsBind = work.addBind("items", arrNumTy, BIND_PARAM);
  const maybeBoxBind = work.addBind("maybeBox", optBoxTy, BIND_PARAM);
  const pBind = work.addBind("p", numTy, BIND_CONST);
  const headBind = work.addBind("head", numTy, BIND_CONST);
  const totalBind = work.addBind("total", numTy, BIND_LET);
  const vBind = work.addBind("v", numTy, BIND_CONST);
  const dBind = work.addBind("d", numTy, BIND_PARAM);
  const bumpFnTy = tt.internFunc([{ params: [{ name: "d", type: numTy }], returnType: numTy }]);
  const bumpBind = work.addBind("bump", bumpFnTy, BIND_CONST);

  // 1) object destructuring: const { p } = { p: 3, q: 4 };
  const patObj = tb.patObject(
    [tb.patProp(work.internStr("p"), tb.ident(numTy, pBind, work.internStr("p")))],
    pairObjTy,
  );
  const pairLit = ed.objectLit(pairObjTy, [
    ed.objProp(work.internStr("p"), ed.litNum(numTy, 3), numTy),
    ed.objProp(work.internStr("q"), ed.litNum(numTy, 4), numTy),
  ]);
  const destructObjStmt = tb.varStmt(VAR_CONST, patObj, pairLit);

  // 2) array destructuring: const [head] = items;
  const patArr = tb.patArray(
    [tb.patElem(tb.ident(numTy, headBind, work.internStr("head")))],
    arrNumTy,
  );
  const destructArrStmt = tb.varStmt(
    VAR_CONST,
    patArr,
    tb.ident(arrNumTy, itemsBind, work.internStr("items")),
  );

  // 3) optional chain: maybeBox?.val
  const optValExpr = tb.optChain(
    tt.internUnion([numTy, undefTy]),
    tb.optProp(
      numTy,
      tb.ident(optBoxTy, maybeBoxBind, work.internStr("maybeBox")),
      work.internStr("val"),
    ),
  );
  const initTotalStmt = tb.varStmt(
    VAR_LET,
    tb.ident(numTy, totalBind, work.internStr("total")),
    ed.binary(
      numTy,
      BOP_ADD,
      tb.ident(numTy, pBind, work.internStr("p")),
      tb.ident(numTy, headBind, work.internStr("head")),
    ),
  );
  const optStmt = ed.exprStmt(optValExpr);

  // 4) static array for-of loop: for (const v of items) { total = total + v; }
  const loopVarDecl = tb.varStmt(VAR_CONST, tb.ident(numTy, vBind, work.internStr("v")));
  const addVToTotal = ed.exprStmt(
    tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.ident(numTy, totalBind, work.internStr("total")),
      ed.binary(
        numTy,
        BOP_ADD,
        tb.ident(numTy, totalBind, work.internStr("total")),
        tb.ident(numTy, vBind, work.internStr("v")),
      ),
    ),
  );
  const forOfStmt = tb.forOfStmt(
    loopVarDecl,
    tb.ident(arrNumTy, itemsBind, work.internStr("items")),
    ed.block([addVToTotal]),
  );

  // 5) arrow function closure (captures the mutable local total and the outer method's lexical this, reading the #secret private field)
  const hashSecretStr = work.internStr("#secret");
  const readThisSecretInArrow = tb.privateName(numTy, ed.thisExpr(widgetClsTy), hashSecretStr);
  const arrowUpdateTotal = ed.exprStmt(
    tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.ident(numTy, totalBind, work.internStr("total")),
      ed.binary(
        numTy,
        BOP_ADD,
        ed.binary(
          numTy,
          BOP_ADD,
          tb.ident(numTy, totalBind, work.internStr("total")),
          tb.ident(numTy, dBind, work.internStr("d")),
        ),
        readThisSecretInArrow,
      ),
    ),
  );
  const arrowNode = tb.arrowFn(
    bumpFnTy,
    NO_DEF,
    ed.block([arrowUpdateTotal, ed.returnStmt(tb.ident(numTy, totalBind, work.internStr("total")))]),
    [tb.ident(numTy, dBind, work.internStr("d"))],
  );
  const declBumpStmt = tb.varStmt(
    VAR_CONST,
    tb.ident(bumpFnTy, bumpBind, work.internStr("bump")),
    arrowNode,
  );

  // 6) call the closure, write the #secret private field and return a template string concatenation
  const bumpArg =
    impComputeBind !== null
      ? tb.call(numTy, tb.ident(computeSig, impComputeBind, work.internStr("computeBase")), [ed.litNum(numTy, 1)])
      : ed.litNum(numTy, 1);
  const callBump = tb.call(numTy, tb.ident(bumpFnTy, bumpBind, work.internStr("bump")), [bumpArg]);
  const writeThisSecret = ed.exprStmt(
    tb.assign(
      numTy,
      AOP_ASSIGN,
      tb.privateName(numTy, ed.thisExpr(widgetClsTy), hashSecretStr),
      callBump,
    ),
  );
  const retTemplate = ed.returnStmt(
    tb.template(strTy, [
      ed.litStr(strTy, "res="),
      tb.privateName(numTy, ed.thisExpr(widgetClsTy), hashSecretStr),
    ]),
  );

  const runBody = ed.block([
    destructObjStmt,
    destructArrStmt,
    optStmt,
    initTotalStmt,
    forOfStmt,
    declBumpStmt,
    writeThisSecret,
    retTemplate,
  ]);
  work.addDecl("Widget.run", "run", DECL_METHOD, runSig, 0, runBody, ownerOf(work, "Widget"));

  const secretInitProp = ed.objProp(hashSecretStr, ed.litNum(numTy, 7));
  const superMidIdent = tb.ident(midClsTy, impMidBind, work.internStr("Mid"));
  const widgetClsStmt = emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, widgetClsRef, [
    superMidIdent,
    secretInitProp,
  ]);
  work.addRoot(widgetClsStmt);

  // export function main(): string { const w = new Widget(); return w.run([5, 6], { val: 9 }); }
  const mainSig = tt.internFunc([{ params: [], returnType: strTy }]);
  const wBind = work.addBind("w", widgetClsTy, BIND_CONST);
  const mainRef = work.addDecl("main", "main", DECL_FUNC, mainSig, 0, NO_NODE);
  work.addBind("main", mainSig, BIND_FUNC, mainRef);

  const newWidgetExpr = tb.newExpr(
    widgetClsTy,
    tb.ident(widgetClsTy, widgetClsBind, work.internStr("Widget")),
    [],
  );
  const letW = tb.varStmt(VAR_CONST, tb.ident(widgetClsTy, wBind, work.internStr("w")), newWidgetExpr);
  const boxArg = ed.objectLit(tt.internObject({ members: [{ name: "val", type: numTy }] }), [
    ed.objProp(work.internStr("val"), ed.litNum(numTy, 9), numTy),
  ]);
  const callRun = tb.call(
    strTy,
    ed.prop(runSig, tb.ident(widgetClsTy, wBind, work.internStr("w")), work.internStr("run")),
    [ed.arrayLit(arrNumTy, [ed.litNum(numTy, 5), ed.litNum(numTy, 6)]), boxArg],
  );
  const mainFnNode = tb.funcDecl(mainRef, ed.block([letW, ed.returnStmt(callRun)]), []);
  work.setDeclBody(mainRef, mainFnNode);
  work.addRoot(mainFnNode);
  work.addExport("main", mainRef);

  const ltre = sealTirWork(work, tt, true);
  const declHash = sha256Utf8("app-decl:main()->string");
  return { ltre, declHash, externalDeps: [MOD_MID] };
}

function createThreeModuleProjectFiles({ midReExportsAll = true, libBodyExpr = "x + 1" } = {}) {
  return {
    ...createStandardStdFiles(),
    "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
    "/proj/tsconfig.json": JSON.stringify({
      compilerOptions: { ...defaultCompilerOptions(), lib: ["esnext", "lith.web", "lith"] },
      files: ["src/app.ts"],
    }),
    "/proj/src/lib.ts": `export class Base { tag: number = 10; getTag(): number { return this.tag; } }\nexport function computeBase(x: number) { return ${libBodyExpr}; }\n`,
    "/proj/src/mid.ts": midReExportsAll
      ? `import { Base, computeBase } from "./lib.ts";\nexport * from "./lib.ts";\nexport class Mid extends Base { step: number = 2; }\nexport function isPositiveCheck(n: number): boolean { computeBase(n); return true; }\n`
      : `import { Base, computeBase } from "./lib.ts";\nexport class Mid extends Base { step: number = 2; }\nexport function isPositiveCheck(n: number): boolean { computeBase(n); return true; }\n`,
    "/proj/src/app.ts": midReExportsAll
      ? `import { Mid, computeBase } from "./mid.ts";\nexport function main(): string { computeBase(1); return String(new Mid().step); }\n`
      : `import { Mid, isPositiveCheck } from "./mid.ts";\nexport function main(): string { isPositiveCheck(1); return String(new Mid().step); }\n`,
  };
}

// ---- 3. end-to-end integration suite (all core contract scenarios) ----

function sessionFixture({
  cache = new InMemoryFrontendCacheStore(), workers = new InlineSerialWorkerPool(),
  macros = new NoopMacroRunner(), ...host
}, options) {
  return new FrontendSession({ tsconfigPath: "/proj/tsconfig.json", stdRoot: "/std" },
    { ...host, cache, workers, macros }, options);
}

describe("FrontendSession & compileModuleTirToHir end-to-end multi-module pipeline", () => {
  it("1. compiles multi-module project (lib -> mid -> app) cold start to 55-node HIR passing verifyHirSeg and preserving sealed TIR", async () => {
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const cache = new InMemoryFrontendCacheStore();
    const transport = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend: 1 }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      if (req.moduleKey === MOD_APP) return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const session = createFrontendSession(
      { tsconfigPath: "/proj/tsconfig.json", stdRoot: "/std" },
      {
        fs,
        checker: transport,
        cache,
        workers: new InlineSerialWorkerPool(),
        macros: new NoopMacroRunner(),
      },
    );

    const out = await session.compile();
    assert.equal(out.ok, true);
    if (!out.ok) throw new Error("expected cold build ok");

    assert.deepEqual(out.program.initOrder, [MOD_LIB, MOD_MID, MOD_APP]);
    assert.equal(out.stats.totalModules, 3);
    assert.equal(out.stats.checkerEmittedModules, 3);
    assert.equal(out.stats.workerCompiledModules, 3);
    // a three-level import graph (app → mid → lib) comes back from one lithModuleGraph
    assert.equal(transport.state.moduleGraphCalls, 1);
    assert.equal(out.stats.tirCacheHits, 0);
    assert.equal(out.stats.hirCacheHits, 0);
    assert.equal(out.reusedModules.size, 0);
    assert.equal(transport.state.createSnapshotCalls, 1);

    for (const modKey of [MOD_LIB, MOD_MID, MOD_APP]) {
      const tirSeg = out.tirModules.get(modKey);
      const hirSeg = out.hirModules.get(modKey);
      assert.ok(tirSeg !== undefined && hirSeg !== undefined);
      assert.equal(tirSeg.stage, "tir");
      assert.equal(hirSeg.stage, "hir");

      const hirCheck = verifyHirSeg(hirSeg);
      assert.equal(hirCheck.ok, true, `verifyHirSeg failed on ${modKey}: ${JSON.stringify(hirCheck.diagnostics)}`);

      for (const k of collectSegNodeKinds(hirSeg)) {
        assert.equal(schemaOf(k).stageMask === ALLOW_TIR, false, `unlowered TIR kind ${schemaOf(k).name} in ${modKey}`);
        assert.notEqual(schemaOf(k).stageMask & ALLOW_HIR, 0);
      }
    }

    assert.ok(session.roundTirMemo.size > 0);
    for (const { entry, seg } of session.roundTirMemo.values()) {
      assert.equal(out.tirModules.get(seg.moduleKey), seg);
      assert.equal(seg.backing(), entry.ltre);
    }

    const appTirKinds = collectSegNodeKinds(out.tirModules.get(MOD_APP));
    assert.equal(appTirKinds.has(TK_CLASS_DECL), true);

    const appHirKinds = collectSegNodeKinds(out.hirModules.get(MOD_APP));
    assert.equal(appHirKinds.has(HK_BLOCK_EXPR), true);
    assert.equal(appHirKinds.has(HK_COND), true);
    assert.equal(appHirKinds.has(HK_LOOP), true);
    assert.equal(appHirKinds.has(HK_CLOSURE), true);
    assert.equal(appHirKinds.has(HK_BOX_NEW), true);
    assert.equal(appHirKinds.has(HK_BOX_SET), true);
    assert.equal(appHirKinds.has(HK_CAPTURE_GET), true);
    assert.equal(appHirKinds.has(HK_PROP), true);
    assert.equal(appHirKinds.has(HK_PROP_SET), true);
    assert.equal(appHirKinds.has(HK_STR_JOIN), true);
    assert.equal(appHirKinds.has(HK_NEW_DIRECT), true);
    assert.equal(appHirKinds.has(HK_CALL_DIRECT), true);

    await session.dispose();
    assert.equal(transport.state.closed, true);
  });

  it("2. hits L1 TIR & L2 HIR persistent caches on 2nd cold start with 0 the checker emissions, 0 Worker runs, and byte-identical LTRE segments", async () => {
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const sharedCache = new InMemoryFrontendCacheStore();
    const transport1 = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend: 1 }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      if (req.moduleKey === MOD_APP) return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const session1 = sessionFixture({ fs, checker: transport1, cache: sharedCache });
    const out1 = await session1.compile();
    assert.equal(out1.ok, true);
    await session1.dispose();

    const transport2 = mockChecker(() => {
      throw new Error("the checker must NOT be called when L1 TIR persistent cache hits 100%");
    });
    let workerCallsOnCold2 = 0;
    const cold2Pool = new InlineSerialWorkerPool(async () => {
      workerCallsOnCold2++;
      throw new Error("Worker must NOT be called when L2 HIR persistent cache hits 100%");
    });

    const session2 = sessionFixture({ fs, checker: transport2, cache: sharedCache, workers: cold2Pool });

    const out2 = await session2.compile();
    assert.equal(out2.ok, true);
    assert.equal(out2.stats.tirCacheHits, 3);
    assert.equal(out2.stats.hirCacheHits, 3);
    assert.equal(out2.stats.checkerEmittedModules, 0);
    assert.equal(out2.stats.workerCompiledModules, 0);
    assert.equal(workerCallsOnCold2, 0);
    // the module graph comes from the checker's program: with all hits one snapshot is still created (parse and resolve imports only, no lithEmitTir)
    assert.equal(transport2.state.createSnapshotCalls, 1);
    assert.deepEqual(transport2.state.emittedModules, []);

    for (const modKey of [MOD_LIB, MOD_MID, MOD_APP]) {
      assertBytesEqual(out1.hirModules.get(modKey).backing(), out2.hirModules.get(modKey).backing(), modKey);
      assertBytesEqual(out1.tirModules.get(modKey).backing(), out2.tirModules.get(modKey).backing(), modKey);
    }
    await session2.dispose();
  });

  it("3. performs Early Cutoff on --watch hot incremental edit when lib.ts body changes without altering exported declHash", async () => {
    let libAddend = 1;
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const cache = new InMemoryFrontendCacheStore();
    const transport = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend: libAddend }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      if (req.moduleKey === MOD_APP) return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const session = createFrontendSession({
      project: { tsconfigPath: "/proj/tsconfig.json", stdRoot: "/std" },
      host: {
        fs,
        checker: transport,
        cache,
        workers: new InlineSerialWorkerPool(),
        macros: new NoopMacroRunner(),
      },
      verifyIncremental: true,
    });

    const out1 = await session.compile();
    assert.equal(out1.ok, true);
    const origLibTirSnapshot = new Uint8Array(viewUint8(out1.tirModules.get(MOD_LIB).backing()));

    transport.state.resetRoundLog();
    libAddend = 999;
    fs.writeFile(
      "/proj/src/lib.ts",
      `export class Base { tag: number = 10; getTag(): number { return this.tag; } }\nexport function computeBase(x: number) { return x + 999; }\n`,
    );

    const out2 = await session.compile([{ path: "/proj/src/lib.ts", kind: "update" }]);
    assert.equal(out2.ok, true);

    assert.equal(transport.state.createSnapshotCalls, 1, "must reuse the checker server via updateSnapshot");
    assert.equal(transport.state.updateSnapshotCalls, 1);
    assert.deepEqual(transport.state.emittedModules, [MOD_LIB], "mid and app must make 0 lithEmitTir calls");
    assert.equal(out2.stats.checkerEmittedModules, 1);
    assert.equal(out2.stats.workerCompiledModules, 1, "mid and app must make 0 Worker runs");
    assert.equal(out2.stats.earlyCutoffSavedModules, 2);
    assert.equal(out2.hirModules.get(MOD_MID), out1.hirModules.get(MOD_MID));
    assert.equal(out2.hirModules.get(MOD_APP), out1.hirModules.get(MOD_APP));
    assert.equal(out2.reusedModules.has(MOD_LIB), false);
    assert.equal(out2.reusedModules.has(MOD_MID), true);
    assert.equal(out2.reusedModules.has(MOD_APP), true);

    // the final skeleton is rebuilt once per round from the HIR sections after t6: declaration and class table contents unchanged, the first round's sealed TIR intact
    assert.deepEqual(out2.program.initOrder, out1.program.initOrder);
    assert.equal(out2.program.decls.size, out1.program.decls.size);
    assert.deepEqual(
      out2.program.classes.allClasses().map((c) => [c.defKey, c.fields.map((f) => f.name), c.vtableSlots.map((v) => v.name)]),
      out1.program.classes.allClasses().map((c) => [c.defKey, c.fields.map((f) => f.name), c.vtableSlots.map((v) => v.name)]),
    );
    assert.deepEqual(Array.from(viewUint8(out1.tirModules.get(MOD_LIB).backing())), Array.from(origLibTirSnapshot));

    await session.dispose();
  });

  it("4. propagates inferred return type declHash change across --watch: secondary cutoff at mid vs full propagation through export *", async () => {
    // ---- 4a: mid does not pass lib through (no export *); lib's inferred return type changes declHash -> mid is rebuilt -> mid's external declHash unchanged, early stop for app ----
    let libReturnsString = false;
    const fsA = createMutableMemoryFs(createThreeModuleProjectFiles({ midReExportsAll: false }));
    const cacheA = new InMemoryFrontendCacheStore();
    const transportA = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) {
        return { ok: true, ...buildLibTirLtre({ returnStrings: libReturnsString }) };
      }
      if (req.moduleKey === MOD_MID) {
        return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: false }) };
      }
      if (req.moduleKey === MOD_APP) {
        return { ok: true, ...buildAppTirLtre({ importComputeFromMid: false }) };
      }
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const sessionA = sessionFixture({ fs: fsA, checker: transportA, cache: cacheA });

    const coldA = await sessionA.compile();
    assert.equal(coldA.ok, true);
    assert.equal(coldA.stats.checkerEmittedModules, 3);

    transportA.state.resetRoundLog();
    libReturnsString = true;
    fsA.writeFile(
      "/proj/src/lib.ts",
      `export class Base { tag: number = 10; getTag(): number { return this.tag; } }\nexport function computeBase(x: number) { return \`v:\${x}\`; }\n`,
    );

    const incrA = await sessionA.compile([{ path: "/proj/src/lib.ts", kind: "update" }]);
    assert.equal(incrA.ok, true);
    assert.deepEqual(
      transportA.state.emittedModules,
      [MOD_LIB, MOD_MID],
      "lib declHash change must propagate to mid, then secondary early-cutoff must stop before app",
    );
    assert.equal(incrA.stats.checkerEmittedModules, 2);
    assert.equal(incrA.stats.earlyCutoffSavedModules, 1);
    assert.deepEqual(Array.from(incrA.reusedModules), [MOD_APP]);
    await sessionA.dispose();

    // ---- 4b: mid passes lib's exports through `export * from "./lib.ts"` -> a lib declHash change propagates and rebuilds mid and app ----
    let libReturnsStringB = false;
    const fsB = createMutableMemoryFs(createThreeModuleProjectFiles({ midReExportsAll: true }));
    const cacheB = new InMemoryFrontendCacheStore();
    const transportB = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) {
        return { ok: true, ...buildLibTirLtre({ returnStrings: libReturnsStringB }) };
      }
      if (req.moduleKey === MOD_MID) {
        return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      }
      if (req.moduleKey === MOD_APP) {
        return { ok: true, ...buildAppTirLtre({ importComputeFromMid: false }) };
      }
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const sessionB = sessionFixture({ fs: fsB, checker: transportB, cache: cacheB });

    const coldB = await sessionB.compile();
    assert.equal(coldB.ok, true);

    transportB.state.resetRoundLog();
    libReturnsStringB = true;
    fsB.writeFile(
      "/proj/src/lib.ts",
      `export class Base { tag: number = 10; getTag(): number { return this.tag; } }\nexport function computeBase(x: number) { return \`v:\${x}\`; }\n`,
    );

    const incrB = await sessionB.compile([{ path: "/proj/src/lib.ts", kind: "update" }]);
    assert.equal(incrB.ok, true);
    assert.deepEqual(
      transportB.state.emittedModules,
      [MOD_LIB, MOD_MID, MOD_APP],
      "export * re-export surface must propagate declHash change transitively to app",
    );
    assert.equal(incrB.stats.checkerEmittedModules, 3);
    assert.equal(incrB.reusedModules.size, 0);
    await sessionB.dispose();
  });

  it("5. expands t2-macro reading cross-module inherited class fields and invalidates L2 HIR cache via macroDeps when target class declHash changes", async () => {
    const modBaseModel = makeModuleKey("demo", "src/base-model.ts");
    const modMacros = makeModuleKey("demo", "src/macros.ts");
    const modConsumer = makeModuleKey("demo", "src/consumer.ts");
    const macroDefKey = makeDefKey(modMacros, "countModelFields");
    const baseModelClassDef = makeDefKey(modBaseModel, "Account");

    let extraAgeField = false;

    const fs = createMutableMemoryFs({
      ...createStandardStdFiles(),
      "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "/proj/tsconfig.json": JSON.stringify({
        compilerOptions: { ...defaultCompilerOptions() },
        // list both base-model.ts and consumer.ts as project roots; consumer.ts imports only macros.ts, not base-model.ts
        files: ["src/base-model.ts", "src/consumer.ts"],
      }),
      "/proj/src/base-model.ts": "export class Account { id: number = 1; name: string = 'a'; }\n",
      "/proj/src/macros.ts": "export declare function countModelFields(): number;\n",
      "/proj/src/consumer.ts":
        "import { countModelFields } from './macros.ts';\nexport function getAccountArity(): number { return countModelFields(); }\n",
    });

    const buildBaseModelLtre = () => {
      const { work, tt, num: numTy, str: strTy } = tirFixture(modBaseModel);
      const members = [
        { name: "id", type: numTy },
        { name: "name", type: strTy },
      ];
      if (extraAgeField) {
        members.push({ name: "age", type: numTy });
      }
      const shapeTy = tt.internObject({ members });
      const ifaceRef = work.addDecl("Account", "Account", DECL_IFACE, shapeTy, 1, NO_NODE);
      work.addExport("Account", ifaceRef);
      return {
        ltre: sealTirWork(work, tt, true),
        declHash: sha256Utf8(extraAgeField ? "Account:id,name,age" : "Account:id,name"),
        externalDeps: [],
      };
    };

    const buildMacrosLtre = () => {
      const { work, tt, num: numTy } = tirFixture(modMacros);
      const fnTy = tt.internFunc([{ params: [], returnType: numTy }]);
      const ref = work.addDecl("countModelFields", "countModelFields", DECL_FUNC, fnTy, 1, NO_NODE);
      work.addExport("countModelFields", ref);
      return {
        ltre: sealTirWork(work, tt, true),
        declHash: sha256Utf8("macros:countModelFields"),
        externalDeps: [],
      };
    };

    const buildConsumerLtre = () => {
      const work = WorkSeg.createEmpty(modConsumer, "tir");
      work.hasMacroCalls = true;
      const tt = new TypeTable();
      const numTy = tt.internNumber();
      const fnTy = tt.internFunc([{ params: [], returnType: numTy }]);
      const tb = createTirBuilder(work);
      const ed = createHirEditor(work);

      const impMacroRef = work.addImport(modMacros, "countModelFields", IMP_FUNC, fnTy);
      const impMacroBind = work.addBind("countModelFields", fnTy, BIND_IMPORT, impMacroRef);

      const fnRef = work.addDecl("getAccountArity", "getAccountArity", DECL_FUNC, fnTy, 0, NO_NODE);
      work.addBind("getAccountArity", fnTy, BIND_FUNC, fnRef);
      const macroCall = tb.call(numTy, tb.ident(fnTy, impMacroBind, work.internStr("countModelFields")), []);
      const fnNode = tb.funcDecl(fnRef, ed.block([ed.returnStmt(macroCall)]), []);
      work.setDeclBody(fnRef, fnNode);
      work.addRoot(fnNode);
      work.addExport("getAccountArity", fnRef);
      return {
        ltre: sealTirWork(work, tt, true),
        declHash: sha256Utf8("consumer:getAccountArity()->number"),
        externalDeps: [modMacros],
      };
    };

    let macroExpandInvocations = 0;
    const macroRunner = new InMemoryTypedMacroRunner({
      [macroDefKey]: (ctx) => {
        macroExpandInvocations++;
        const declView = ctx.types.lookupDecl(baseModelClassDef);
        assert.ok(declView !== undefined && declView.members !== undefined);
        const fieldCount = declView.members.filter((m) => (m.flags & MEM_METHOD) === 0).length;
        const numTy = ctx.editor.internPrimitiveType(TY_NUMBER);
        ctx.editor.replaceSiteWith(ctx.editor.litNum(numTy, fieldCount));
      },
    });

    const cache = new InMemoryFrontendCacheStore();
    const transport = mockChecker((req) => {
      if (req.moduleKey === modBaseModel) return { ok: true, ...buildBaseModelLtre() };
      if (req.moduleKey === modMacros) return { ok: true, ...buildMacrosLtre() };
      if (req.moduleKey === modConsumer) return { ok: true, ...buildConsumerLtre() };
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const session = sessionFixture({ fs, checker: transport, cache, macros: macroRunner });

    // round 1: the macro reads Account's 2 fields across modules and synthesizes the constant 2, recording modBaseModel in macroDeps
    const r1 = await session.compile();
    assert.equal(r1.ok, true);
    assert.equal(macroExpandInvocations, 1);
    const consumerHir1Hash = r1.hirModules.get(modConsumer).contentHash;

    // second cold start in a fresh session (Account unchanged): two-phase macroDeps validation hits the L2 HIR cache, no macro expansion
    const sessionColdHit = sessionFixture({
        fs,
        checker: mockChecker(() => {
          throw new Error("should hit L1 TIR cache");
        }),
        cache,
        macros: macroRunner,
      });
    const rColdHit = await sessionColdHit.compile();
    assert.equal(rColdHit.ok, true);
    assert.equal(rColdHit.stats.hirCacheHits, 3);
    assert.equal(rColdHit.stats.workerCompiledModules, 0);
    assert.equal(macroExpandInvocations, 1);
    await sessionColdHit.dispose();

    // round 2 (--watch adds the age field to base-model.ts, declHash changes):
    // consumer.ts's source and its direct import macros.ts are unchanged (no compile by the checker of consumer), but macroDeps sees Account's declHash change,
    // so consumer.ts's L2 HIR cache is invalidated exactly, the Worker reruns and synthesizes field count 3
    transport.state.resetRoundLog();
    extraAgeField = true;
    fs.writeFile(
      "/proj/src/base-model.ts",
      "export class Account { id: number = 1; name: string = 'a'; age: number = 20; }\n",
    );

    const r2 = await session.compile([{ path: "/proj/src/base-model.ts", kind: "update" }]);
    assert.equal(r2.ok, true);
    assert.deepEqual(
      transport.state.emittedModules,
      [modBaseModel],
      "consumer.ts TIR must be reused without calling the checker lithEmitTir",
    );
    assert.equal(macroExpandInvocations, 2, "consumer.ts L2 HIR cache must invalidate and re-run t2-macro");
    assert.equal(r2.reusedModules.has(modConsumer), false, "consumer HIR changed, must not be marked reused");
    assert.notEqual(r2.hirModules.get(modConsumer).contentHash, consumerHir1Hash);

    await session.dispose();
  });

  it("5b. a macro that imports a value is expanded again when the module in between no longer imports it", async () => {
    const [modSeed, modMid, modMacros, modConsumer] = ["seed", "mid", "macros", "consumer"].map(n => makeModuleKey("demo", `src/${n}.ts`));
    const mid = imports => `${imports ? "import './seed.ts';\n" : ""}export function mid(): number { return 1; }\n`;
    const fs = createMutableMemoryFs({
      ...createStandardStdFiles(),
      "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "/proj/tsconfig.json": JSON.stringify({ compilerOptions: { ...defaultCompilerOptions() }, files: ["src/seed.ts", "src/consumer.ts"] }),
      "/proj/src/seed.ts": "export function seed(): number { return 7; }\n",
      "/proj/src/mid.ts": mid(true),
      "/proj/src/macros.ts": "export declare function seeded(): number;\n",
      "/proj/src/consumer.ts": "import { seeded } from './macros.ts';\nimport { mid } from './mid.ts';\nexport function get(): number { return seeded(); }\n",
    });
    let linked = true, expanded = 0;
    // `name(): number`, whose body is a number or the call of an import
    const moduleOf = (key, name, { value, imports = [], calls } = {}) => {
      const { work, tt, num } = tirFixture(key);
      const fnTy = tt.internFunc([{ params: [], returnType: num }]);
      const tb = createTirBuilder(work), ed = createHirEditor(work);
      const binds = imports.map(([mod, imported]) => [imported, work.addBind(imported, fnTy, BIND_IMPORT, work.addImport(mod, imported, IMP_FUNC, fnTy))]);
      const ref = work.addDecl(name, name, DECL_FUNC, fnTy, value === undefined && calls === undefined ? 1 : 0, NO_NODE);
      if (value !== undefined || calls !== undefined) {
        work.addBind(name, fnTy, BIND_FUNC, ref);
        if (calls !== undefined) work.hasMacroCalls = true;
        const bind = binds.find(([imported]) => imported === calls)?.[1];
        const result = calls === undefined ? ed.litNum(num, value) : tb.call(num, tb.ident(fnTy, bind, work.internStr(calls)), []);
        const node = tb.funcDecl(ref, ed.block([ed.returnStmt(result)]), []);
        work.setDeclBody(ref, node);
        work.addRoot(node);
      }
      work.addExport(name, ref);
      return { ok: true, ltre: sealTirWork(work, tt, true), declHash: sha256Utf8(`${key}:${name}`), externalDeps: imports.map(([mod]) => mod) };
    };
    const checker = () => mockChecker(({ moduleKey }) =>
      moduleKey === modSeed ? moduleOf(modSeed, "seed", { value: 7 })
        : moduleKey === modMid ? moduleOf(modMid, "mid", { value: 1, imports: linked ? [[modSeed, "seed"]] : [] })
          : moduleKey === modMacros ? moduleOf(modMacros, "seeded")
            : moduleOf(modConsumer, "get", { imports: [[modMacros, "seeded"], [modMid, "mid"]], calls: "seeded" }));
    const macros = new InMemoryTypedMacroRunner({
      [makeDefKey(modMacros, "seeded")]: (ctx) => {
        expanded++;
        ctx.editor.replaceSiteWith(ctx.editor.callDef(makeDefKey(modSeed, "seed"), []));
      },
    });
    const cache = new InMemoryFrontendCacheStore();
    const compile = async (...changes) => {
      const cold = sessionFixture({ fs, checker: checker(), cache, macros });
      try { return await cold.compile(...changes); } finally { await cold.dispose(); }
    };
    const refused = (result, when) => {
      assert.equal(result.ok, false, when);
      assert.match(JSON.stringify(result.diagnostics), /TSS0015.*does not import module/, when);
    };
    const save = value => {
      linked = value;
      fs.writeFile("/proj/src/mid.ts", mid(value));
      return [{ path: "/proj/src/mid.ts", kind: "update" }];
    };
    const session = sessionFixture({ fs, checker: checker(), cache, macros });
    const first = await session.compile();
    assert.equal(first.ok, true, JSON.stringify(first.diagnostics));
    assert.equal((await compile()).ok, true);
    assert.equal(expanded, 1, "unchanged sources use the cache");
    const changed = save(false);
    refused(await session.compile(changed), "the session that saw the edit");
    refused(await session.compile([]), "the same session without another edit");
    refused(await compile(), "a new session on the same cache");
    // A session that has only seen the refusal
    const late = sessionFixture({ fs, checker: checker(), cache, macros });
    refused(await late.compile(), "the first round of a session");
    const back = save(true);
    for (const s of [session, late]) {
      assert.equal((await s.compile(back)).ok, true, "the import is there again");
      await s.dispose();
    }
    assert.equal((await compile()).ok, true);
  });

  it("6. intercepts macro-synthesized ill-typed node with TSS0017 in tv-verify-tir Layer 1 at the exact original line/col", async () => {
    const modMacros = makeModuleKey("demo", "src/macros.ts");
    const modBad = makeModuleKey("demo", "src/bad.ts");
    const badMacroKey = makeDefKey(modMacros, "badTypedMacro");

    // the source contains Chinese multi-byte characters; the typed macro call `badTypedMacro()` starts at column 12 of line 3
    const line1 = "import { badTypedMacro, takeNumber } from './macros.ts';\n";
    const line2 = "// 中文注释测试🚀多字节偏移\n";
    const line3Prefix = "const 结果 = ";
    const macroCall = "badTypedMacro()";
    const origSource = line1 + line2 + line3Prefix + macroCall + ";\n";
    const callStart = new TextEncoder().encode(line1 + line2 + line3Prefix).byteLength;

    const fs = createMutableMemoryFs({
      ...createStandardStdFiles(),
      "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "/proj/tsconfig.json": JSON.stringify({
        compilerOptions: { ...defaultCompilerOptions() },
        files: ["src/bad.ts"],
      }),
      "/proj/src/macros.ts":
        "export declare function badTypedMacro(): number;\nexport declare function takeNumber(n: number): number;\n",
      "/proj/src/bad.ts": origSource,
    });

    const macroRunner = new InMemoryTypedMacroRunner(
      {
        [badMacroKey]: (ctx) => {
          // the macro passes the string literal "oops" to takeNumber(n: number) on purpose -> triggers TSS0017 at layer 1 of tv-verify-tir
          const strTy = ctx.editor.internPrimitiveType(TY_STRING);
          const numTy = ctx.editor.internPrimitiveType(TY_NUMBER);
          const takeNumBind = ctx.editor.requireImportedBinding(makeDefKey(modMacros, "takeNumber"));
          const fnTy = ctx.reader.getBind(takeNumBind).typeId;
          const badCall = ctx.editor.call(
            numTy,
            ctx.editor.ident(fnTy, takeNumBind, ctx.editor.internStr("takeNumber")),
            [ctx.editor.litStr(strTy, ctx.editor.internStr("oops-not-a-number"))],
          );
          ctx.editor.replaceSiteWith(badCall);
        },
      },
    );

    const transport = mockChecker((req, st) => {
      if (req.moduleKey === modMacros) {
        const { work: w, tt, num: numTy } = tirFixture(modMacros);
        const mSig = tt.internFunc([{ params: [], returnType: numTy }]);
        const tSig = tt.internFunc([{ params: [{ name: "n", type: numTy }], returnType: numTy }]);
        const r1 = w.addDecl("badTypedMacro", "badTypedMacro", DECL_FUNC, mSig, 1, NO_NODE);
        const r2 = w.addDecl("takeNumber", "takeNumber", DECL_FUNC, tSig, 1, NO_NODE);
        w.addExport("badTypedMacro", r1);
        w.addExport("takeNumber", r2);
        return { ok: true, ltre: sealTirWork(w, tt, true), declHash: sha256Utf8("m"), externalDeps: [] };
      }

      if (req.moduleKey === modBad) {
        const w = WorkSeg.createEmpty(modBad, "tir");
        w.hasMacroCalls = true;
        const tt = new TypeTable();
        const numTy = tt.internNumber();
        const mSig = tt.internFunc([{ params: [], returnType: numTy }]);
        const tSig = tt.internFunc([{ params: [{ name: "n", type: numTy }], returnType: numTy }]);
        const tb = createTirBuilder(w);

        const impMacroRef = w.addImport(modMacros, "badTypedMacro", IMP_FUNC, mSig);
        const impMacroBind = w.addBind("badTypedMacro", mSig, BIND_IMPORT, impMacroRef);
        const impTakeRef = w.addImport(modMacros, "takeNumber", IMP_FUNC, tSig);
        w.addBind("takeNumber", tSig, BIND_IMPORT, impTakeRef);

        const resBind = w.addBind("结果", numTy, BIND_CONST);
        const callNode = w.withPosOrigin(callStart, NO_NODE, () =>
          tb.call(numTy, tb.ident(mSig, impMacroBind, w.internStr("badTypedMacro")), []),
        );
        const stmt = w.withPosOrigin(callStart, NO_NODE, () =>
          tb.varStmt(VAR_CONST, tb.ident(numTy, resBind, w.internStr("结果")), callNode),
        );
        w.addRoot(stmt);
        return {
          ok: true,
          ltre: sealTirWork(w, tt, true),
          declHash: sha256Utf8("bad"),
          externalDeps: [modMacros],
        };
      }

      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    });

    const session = sessionFixture({ fs, checker: transport, macros: macroRunner });

    const out = await session.compile();
    assert.equal(out.ok, false);
    assert.ok(out.diagnostics.length >= 1);
    const d = out.diagnostics[0];
    assert.equal(d.code, TSS0017);
    assert.equal(d.file, "/proj/src/bad.ts");
    // line 3: "const " (6 columns) + the name of two ideographs (2 code point columns) + " = " (3 columns) => the macro call starts at column exactly 12
    assert.equal(d.line, 3);
    assert.equal(d.col, 12);
    assert.equal(d.utf8Pos, callStart);

    await session.dispose();
  });

  it("a round whose macro finalize fails publishes nothing: the next good round reports its modules as changed", async () => {
    let addend = 1;
    let broken = false;
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const transport = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
    });
    const expander = InProcessMacroExpander.of([{
      name: "probe:", macros: new Map(),
      finalize: (ctx) => { if (ctx.project.readText("data/words.txt") === undefined && broken) throw new Error("not now"); },
    }], new Map(), undefined, { dir: "/proj", dev: false, locales: ["en"] }, () => undefined);
    const session = sessionFixture({ fs, checker: transport, workers: new DriverFrontendPool(undefined, expander) }, { verifyIncremental: true });
    const edit = (n) => {
      addend = n;
      fs.writeFile("/proj/src/lib.ts", `export class Base { tag: number = 10; getTag(): number { return this.tag; } }\nexport function computeBase(x: number) { return x + ${n}; }\n`);
      return session.compile([{ path: "/proj/src/lib.ts", kind: "update" }]);
    };
    assert.equal((await session.compile()).ok, true);
    broken = true;
    const failed = await edit(2);
    assert.deepEqual(failed.diagnostics.map((d) => d.code), ["TSS0011"]);
    // Creating the file the finalizer looked for may repair the round
    assert.deepEqual([...failed.dependencies.macroInputs], ["@app/data/words.txt"]);
    assert.ok(failed.dependencies.missingCandidates.has("/proj/data/words.txt"));
    assert.ok(failed.dependencies.missingCandidateDirs.has("/proj"));
    broken = false;
    // Same sources as the failed round, whose output nobody received
    const good = await session.compile([]);
    assert.equal(good.ok, true);
    assert.deepEqual([...good.reusedModules].sort(), [MOD_APP, MOD_MID].sort(), "lib.ts differs from the last round that succeeded");
    assert.equal(good.stats.checkerEmittedModules, 0, "its TIR is still valid and cached");
    await session.dispose();
  });

  it("a round whose macros saw two contents of one file is given up and run again", async () => {
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const transport = mockChecker((req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend: 1 }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
    });
    // Stands for macro Workers that each read data.txt themselves: every module of a torn round reports another content
    let batches = 0;
    let torn = 1;
    class TearingPool extends InlineSerialWorkerPool {
      async mapTasks(tasks, fn) {
        const batch = ++batches;
        const replies = await super.mapTasks(tasks, fn);
        return replies.map((r, i) => ({ ...r, macroInputs: [{ path: "@app/data.txt", hash: batch <= torn ? `${batch}.${i}` : `${batch}` }] }));
      }
    }
    const workers = new TearingPool();
    const session = sessionFixture({ fs, checker: transport, workers });
    const out = await session.compile();
    assert.equal(out.ok, true);
    assert.equal(batches, 2, "the torn round and the one that replaced it");
    assert.deepEqual([...out.macroInputs], ["@app/data.txt"]);
    await session.dispose();

    batches = 0;
    torn = Infinity;
    const unstable = sessionFixture({ fs, checker: transport, workers: new TearingPool() });
    const failed = await unstable.compile();
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.diagnostics.map((d) => [d.code, d.file]), [["TSS0001", "@app/data.txt"]]);
    assert.deepEqual([...failed.dependencies.macroInputs], ["@app/data.txt"]);
    await unstable.dispose();
  });

  it("7. collects non-macro subtypeDivergences in Layer 2 under --verify-full without blocking user builds", async () => {
    const modDiv = makeModuleKey("demo", "src/diverge.ts");
    const fs = createMutableMemoryFs({
      ...createStandardStdFiles(),
      "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "/proj/tsconfig.json": JSON.stringify({
        compilerOptions: { ...defaultCompilerOptions() },
        files: ["src/diverge.ts"],
      }),
      "/proj/src/diverge.ts": "export function boundaryCase(): number { return 1; }\n",
    });

    const buildDivergentOriginalTir = () => {
      const { work: w, tt, num: numTy, str: strTy } = tirFixture(modDiv);
      const fnTy = tt.internFunc([{ params: [], returnType: numTy }]);
      const tb = createTirBuilder(w);
      const ed = createHirEditor(w);

      // original node (ExpansionId === 0): a local initializer the checker accepts but where it diverges from Lean's Subtype at the edge (string -> number)
      const localX = w.addBind("x", numTy, BIND_CONST);
      const divergentVar = w.withPosOrigin(16, NO_NODE, () =>
        tb.varStmt(VAR_CONST, tb.ident(numTy, localX, w.internStr("x")), ed.litStr(strTy, "lean-gap")),
      );
      const fnRef = w.addDecl("boundaryCase", "boundaryCase", DECL_FUNC, fnTy, 0, NO_NODE);
      w.addBind("boundaryCase", fnTy, BIND_FUNC, fnRef);
      const fnNode = tb.funcDecl(
        fnRef,
        ed.block([divergentVar, ed.returnStmt(ed.litNum(numTy, 1))]),
        [],
      );
      w.setDeclBody(fnRef, fnNode);
      w.addRoot(fnNode);
      w.addExport("boundaryCase", fnRef);

      return {
        ltre: sealTirWork(w, tt, true),
        declHash: sha256Utf8("diverge:v1"),
        externalDeps: [],
      };
    };

    const transport = mockChecker(() => ({ ok: true, ...buildDivergentOriginalTir() }));

    // 7a. normal build (verifyFull = false): no layer 2 on original nodes, the build succeeds and the divergence list is empty
    const sessionNormal = sessionFixture({ fs, checker: transport }, { verifyFull: false });
    const normalOut = await sessionNormal.compile();
    assert.equal(normalOut.ok, true);
    assert.equal(normalOut.subtypeDivergences.length, 0);
    // The same session asked for the full check: HIR that never had it is lowered again from the same TIR, and only once
    for (const [verifyFull, compiled, found] of [[true, 1, 1], [true, 0, 1], [false, 0, 0], [true, 0, 1]]) {
      const out = await sessionNormal.compile([], { verifyFull });
      assert.equal(out.stats.workerCompiledModules, compiled);
      assert.equal(out.stats.checkerEmittedModules, 0);
      assert.equal(out.subtypeDivergences.length, found);
    }
    await sessionNormal.dispose();

    // 7b. with --verify-full (verifyFull = true): collects subtypeDivergences of original nodes and never blocks the user build (ok === true)
    const sessionFull = sessionFixture({ fs, checker: mockChecker(() => ({ ok: true, ...buildDivergentOriginalTir() })) }, { verifyFull: true });
    const fullOut = await sessionFull.compile();
    assert.equal(fullOut.ok, true, "--verify-full must not fail or throw ICE on non-macro divergences");
    assert.equal(fullOut.subtypeDivergences.length, 1);
    assert.equal(fullOut.subtypeDivergences[0].moduleKey, modDiv);
    assert.equal(fullOut.subtypeDivergences[0].checkKind, "var-init");

    // call the pure compileModuleTirToHir synchronously and check its subtypeDivergences
    const directRes = compileModuleTirToHir({
      tirSeg: fullOut.tirModules.get(modDiv),
      program: assembleProgramIndex(fullOut.tirModules),
      verifyFull: true,
    });
    assert.equal(directRes.ok, true);
    if (directRes.ok) {
      assert.equal(directRes.subtypeDivergences.length, 1);
    }
    await sessionFull.dispose();
  });

  it("8. produces 100% byte-identical HIR & deterministic diagnostics across 1-Worker serial vs out-of-order concurrent WorkerPool", async () => {
    const fs = createMutableMemoryFs(createThreeModuleProjectFiles());
    const emitThree = (req) => {
      if (req.moduleKey === MOD_LIB) return { ok: true, ...buildLibTirLtre({ addend: 7 }) };
      if (req.moduleKey === MOD_MID) return { ok: true, ...buildMidTirLtre({ reExportAllFromLib: true }) };
      if (req.moduleKey === MOD_APP) return { ok: true, ...buildAppTirLtre({ importComputeFromMid: true }) };
      throw new Error(`Unexpected moduleKey: ${req.moduleKey}`);
    };

    // 8a. serial build with 1 Worker
    const serialSession = sessionFixture({ fs, checker: mockChecker(emitThree) });
    const outSerial = await serialSession.compile();
    assert.equal(outSerial.ok, true);

    // 8b. concurrent out-of-order WorkerPool resolving promises in reverse (app at 1ms first, mid at 8ms next, lib at 22ms last)
    const concurrentPool = createShuffledConcurrentWorkerPool([22, 8, 1]);
    const concurrentSession = sessionFixture({ fs, checker: mockChecker(emitThree), workers: concurrentPool });
    const outConcurrent = await concurrentSession.compile();
    assert.equal(outConcurrent.ok, true);

    // the pool really finished in reverse order, yet module order, contentHash and "LTRE" bytes are identical
    assert.deepEqual(concurrentPool.completionOrder, [MOD_APP, MOD_MID, MOD_LIB]);
    assert.deepEqual(Array.from(outSerial.hirModules.keys()), Array.from(outConcurrent.hirModules.keys()));

    for (const modKey of [MOD_LIB, MOD_MID, MOD_APP]) {
      const segS = outSerial.hirModules.get(modKey);
      const segC = outConcurrent.hirModules.get(modKey);
      assert.equal(segS.contentHash, segC.contentHash);
      assertBytesEqual(segS.backing(), segC.backing(), `serial vs concurrent ${modKey}`);
    }

    // 8d. diagnostic order of multi-module macro errors in the out-of-order pool is deterministic
    const failMacroKey = makeDefKey(MOD_LIB, "failMacro");
    const failRunner = new InMemoryTypedMacroRunner({
      [failMacroKey]: (ctx) => {
        ctx.reportError(ctx.site, `intentional failure in ${ctx.reader.moduleKey}`);
      },
    });
    const makeFailingSeg = (modKey) => {
      const w = WorkSeg.createEmpty(modKey, "tir");
      w.hasMacroCalls = true;
      const tt = new TypeTable();
      const numTy = tt.internNumber();
      const sig = tt.internFunc([{ params: [], returnType: numTy }]);
      const tb = createTirBuilder(w);
      const ref =
        modKey === MOD_LIB
          ? w.addDecl("failMacro", "failMacro", DECL_FUNC, sig, 1, NO_NODE)
          : w.addImport(MOD_LIB, "failMacro", IMP_FUNC, sig);
      const bind = w.addBind("failMacro", sig, modKey === MOD_LIB ? BIND_FUNC : BIND_IMPORT, ref);
      if (modKey === MOD_LIB) w.addExport("failMacro", ref);
      w.addRoot(
        w.withPosOrigin(10, NO_NODE, () =>
          createHirEditor(w).exprStmt(tb.call(numTy, tb.ident(sig, bind, w.internStr("failMacro")), [])),
        ),
      );
      return sealTirWork(w, tt, true);
    };
    const emitFailing = ({ moduleKey }) => ({
      ok: true, ltre: makeFailingSeg(moduleKey), declHash: sha256Utf8(moduleKey), externalDeps: moduleKey === MOD_LIB ? [] : [MOD_LIB],
    });

    const failSerialSession = sessionFixture({ fs, checker: mockChecker(emitFailing), macros: failRunner });
    const failConcurrentSession = sessionFixture({ fs, checker: mockChecker(emitFailing), workers: createShuffledConcurrentWorkerPool([20, 5, 1], { macros: failRunner }), macros: failRunner });

    const failOut1 = await failSerialSession.compile();
    const failOut2 = await failConcurrentSession.compile();
    assert.equal(failOut1.ok, false);
    assert.equal(failOut2.ok, false);
    assert.deepEqual(failOut1.diagnostics, failOut2.diagnostics);

    await serialSession.dispose();
    await concurrentSession.dispose();
    await failSerialSession.dispose();
    await failConcurrentSession.dispose();
  });

  it("9. enforces platform-module visibility (TSS1038 & TSS0005) on the checker's import graph before any lithEmitTir", async () => {
    const fs = createMutableMemoryFs({
      ...createStandardStdFiles(),
      "/proj/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "/proj/tsconfig.json": JSON.stringify({
        compilerOptions: { ...defaultCompilerOptions(), lib: ["esnext"] }, // the "lith" capability is deliberately not enabled
        files: ["src/illegal.ts"],
      }),
      "/proj/src/illegal.ts":
        "import { __rt_noop } from 'lith:internal:runtime';\nimport { readText } from 'lith:fs';\nexport const v = 1;\n",
    });

    const forbidden = mockChecker(() => {
      throw new Error("lithEmitTir must NOT be called when the visibility check fails");
    });

    const session = sessionFixture({ fs, checker: forbidden });

    const out = await session.compile();
    assert.equal(out.ok, false);
    assert.equal(out.stats.checkerEmittedModules, 0);
    assert.equal(out.diagnostics.length, 2);
    assert.equal(out.diagnostics[0].code, TSS1038);
    assert.equal(out.diagnostics[0].line, 1);
    assert.equal(out.diagnostics[1].code, TSS0005);
    assert.equal(out.diagnostics[1].line, 2);

    await session.dispose();
  });
});

// The L2 key environment and the per-module envelope: fe-hir-env-cache.test.mjs.

it("inline sessions pass live TIR/HIR without encoding LPRG", async () => {
  const original = (await import("../src/fe/assemble/program.ts")).ProgramIndex.prototype.sharedBacking;
  const ProgramIndex = (await import("../src/fe/assemble/program.ts")).ProgramIndex;
  ProgramIndex.prototype.sharedBacking = () => { throw new Error("inline path encoded LPRG"); };
  const session = sessionFixture({
    fs: createMutableMemoryFs(createThreeModuleProjectFiles()),
    checker: mockChecker(({ moduleKey }) => ({
      ok: true, ...(moduleKey === MOD_LIB ? buildLibTirLtre() : moduleKey === MOD_MID ? buildMidTirLtre() : buildAppTirLtre()),
    })),
  });
  try {
    const result = await session.compile();
    assert.equal(result.ok, true);
    assert.equal(result.hirModules.size, 3);
  } finally {
    ProgramIndex.prototype.sharedBacking = original;
    await session.dispose();
  }
});

it("early cutoff counts every module of an import cycle that reaches the cutoff module", () => {
  const deps = new Map([["a", ["b", "c"]], ["b", ["a"]], ["c", []]]);
  assert.equal(countEarlyCutoffSavedModules(new Set(["a", "b"]), new Set(["c"]), deps), 2);
});

it("a configuration diagnostic is placed without the file's BOM", () => {
  const fs = createMutableMemoryFs({ "/proj/tsconfig.json": "\uFEFF{\n\"a\": 1 }\n" });
  const d = rawDiagWithSource({ code: "TSS0003", message: "m", file: "/proj/tsconfig.json", utf8Pos: 2, utf8End: 5 }, fs);
  assert.deepEqual([d.line, d.col], [2, 1]);
});

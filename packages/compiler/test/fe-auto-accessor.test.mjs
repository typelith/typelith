import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// Clean Auto-Accessor + Decorated Getter Lowering Tests:
// 1. The real checker lithEmitTir structural verification:
//    - Undecorated `accessor m: T = init` emits NO dead DECL_FIELD(m); emits hidden DECL_FIELD(m$storage, DECL_FLAG_HIDDEN, T)
//      + HK_OBJ_PROP + DECL_GETTER(m) + DECL_SETTER(m) + HK_OBJ_ACCESSOR.
//    - Decorated `@tracked accessor m: T = init` emits hidden DECL_FIELD(m$storage, DECL_FLAG_HIDDEN, TY_UNKNOWN)
//      + HK_OBJ_PROP + DECL_GETTER + DECL_SETTER + TK_DECORATOR(tracked, getterRef); ZERO call-site rewrites.
//    - Decorated `@cached get m(): T` emits hidden DECL_FIELD(m$storage, DECL_FLAG_HIDDEN, TY_UNKNOWN)
//      + HK_OBJ_PROP("m$storage", HK_LIT_UNDEF) + TK_DECORATOR(cached, getterRef).
// 2. End-to-end compile, link, execute & byte-for-byte Node 26 match for undecorated `accessor count: number = 10`
//    across modules, through structural interfaces, optional chaining `s?.count`, `s["count"]`, dynamic key `s[k]`,
//    compound assignment `s.count += 1`, subclass override, static accessor, and own-key hiding (`Object.keys`, `in`, JSON).

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LIB_FILES,
  buildProjectSpec,
  defaultCompilerOptions,
  stdRootsOf,
} from "../src/fe/index.ts";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { factoryArchive } from "./support/factory-archive.mjs";
import { asExpansionId, asNodeId, makeDefKey, makeModuleKey } from "../src/hir/ids.ts";
import { createTirMacroCtx } from "../src/hir/macro/macro-api.ts";
import { BOP_ADD, HK_LIT_UNDEF, TK_DECORATOR } from "../src/hir/schema.ts";
import {
  DECL_FIELD,
  DECL_FLAG_HIDDEN,
  DECL_GETTER,
  DECL_SETTER,
  WorkSeg,
} from "../src/hir/tree/segment.ts";
import { TY_BOOLEAN, TY_NUMBER, TY_STRING, TY_UNION, TY_UNKNOWN } from "../src/hir/types/types.ts";
import { verifyTirSeg } from "../src/hir/verify/verify.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { buildDev } from "./support/build-dev.mjs";
import { LITH_TSCONFIG, compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const STD_ROOT = resolve(HERE, "../../std");
async function emitWithMacroDecorators(files, targetFile, macroDecorators) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-auto-acc-"));
  const dir = realpathSync(tmp.path);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] },
    files: Object.keys(files),
  }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  const fs = createNodeReadonlyFs();
  const client = openChecker(dir);
  try {
    const tsconfigPath = join(dir, "tsconfig.json");
    const config = await client.projectConfig({
      tsconfigPath,
      libDir: stdRootsOf(STD_ROOT, fs).stdLibDir,
      defaultLibs: DEFAULT_LIB_FILES,
    });
    const built = buildProjectSpec({ tsconfigPath, stdRoot: STD_ROOT }, config, config.options ?? defaultCompilerOptions(), fs);
    const snapshot = await client.syncSnapshot(built.spec);
    const moduleKeys = {};
    for (const name of Object.keys(files)) moduleKeys[join(dir, name)] = makeModuleKey("demo", name);
    const [result] = await client.emitModulesTir({
      snapshot, project: client.currentProject, moduleKeys, stdRoot: STD_ROOT, macroDecorators,
      modules: [{ file: join(dir, targetFile), moduleKey: moduleKeys[join(dir, targetFile)], role: "user", allowTopLevelAwait: true }],
    });
    return result;
  } finally {
    await client.close();
  }
}

describe("TIR of the real checker: clean auto-accessor & decorated getter lowering", () => {
  it("undecorated accessor emits hidden typed m$storage + getter + setter, with NO dead DECL_FIELD(m)", async () => {
    const res = await emitWithMacroDecorators({
      "store.ts": `
        export class Store {
          accessor count: number = 10;
          plain: string = "ok";
        }
      `,
    }, "store.ts", []);
    assert.equal(res.ok, true, JSON.stringify(res.ok ? [] : res.diagnostics));
    const tir = res.tirSeg;
    assert.equal(tir.hasMacroCalls, false);

    const decls = Array.from({ length: tir.declCount }, (_, i) => tir.getDecl(i));
    assert.equal(decls.find((d) => d.kind === DECL_FIELD && d.name === "count"), undefined, "must not emit dead DECL_FIELD(count)");
    const storage = decls.find((d) => d.kind === DECL_FIELD && d.name === "count$storage");
    assert.ok(storage, "must emit hidden count$storage");
    assert.ok((storage.flags & DECL_FLAG_HIDDEN) !== 0, "count$storage must have DECL_FLAG_HIDDEN");
    assert.equal(tir.types.getType(storage.typeId)?.tag, TY_NUMBER, "undecorated storage field keeps declared type T");
    assert.ok(decls.find((d) => d.kind === DECL_GETTER && d.name === "count"), "must emit DECL_GETTER(count)");
    assert.ok(decls.find((d) => d.kind === DECL_SETTER && d.name === "count"), "must emit DECL_SETTER(count)");

    const v = verifyTirSeg(tir, { typeTable: tir.types });
    assert.equal(v.ok, true, JSON.stringify(v.diagnostics));
  });

  it("decorated @tracked accessor & @cached getter emit hidden TY_UNKNOWN m$storage + TK_DECORATOR, rewritable locally via DecoratorView", async () => {
    const res = await emitWithMacroDecorators({
      "marks.ts": `
        export function tracked<T, V>(_target: ClassAccessorDecoratorTarget<T, V>, _ctx: ClassAccessorDecoratorContext<T, V>): void {}
        export function cached<T, V>(_target: (this: T) => V, _ctx: ClassGetterDecoratorContext<T, V>): void {}
      `,
      "store.ts": `
        import { tracked, cached } from "./marks.js";
        export class Store {
          @tracked accessor count: number = 10;
          @cached get doubled(): number { return this.count * 2; }
        }
      `,
    }, "store.ts", [
      makeDefKey(makeModuleKey("demo", "marks.ts"), "tracked"),
      makeDefKey(makeModuleKey("demo", "marks.ts"), "cached"),
    ]);
    assert.equal(res.ok, true, JSON.stringify(res.ok ? [] : res.diagnostics));
    const tir = res.tirSeg;
    assert.equal(tir.hasMacroCalls, true);
    const v0 = verifyTirSeg(tir, { typeTable: tir.types });
    assert.equal(v0.ok, true, JSON.stringify(v0.diagnostics));

    const decls = Array.from({ length: tir.declCount }, (_, i) => tir.getDecl(i));
    assert.equal(decls.find((d) => d.kind === DECL_FIELD && d.name === "count"), undefined, "no dead DECL_FIELD(count)");
    const countStorage = decls.find((d) => d.kind === DECL_FIELD && d.name === "count$storage");
    assert.ok(countStorage && (countStorage.flags & DECL_FLAG_HIDDEN) !== 0);
    assert.equal(tir.types.getType(countStorage.typeId)?.tag, TY_UNKNOWN, "decorated accessor storage is TY_UNKNOWN");

    const doubledStorage = decls.find((d) => d.kind === DECL_FIELD && d.name === "doubled$storage");
    assert.ok(doubledStorage && (doubledStorage.flags & DECL_FLAG_HIDDEN) !== 0);
    assert.equal(tir.types.getType(doubledStorage.typeId)?.tag, TY_UNKNOWN, "decorated getter storage is TY_UNKNOWN");

    const work = WorkSeg.fromTir(tir);
    const decNodes = [];
    for (let id = 1; id < work.nodeCount; id++) {
      if (work.kindOf(asNodeId(id)) === TK_DECORATOR) decNodes.push(asNodeId(id));
    }
    assert.equal(decNodes.length, 2);

    // Inspect & rewrite both via DecoratorView (declaration-site only!)
    let exp = 1;
    const numTy = work.types.internNumber();
    for (const site of decNodes) {
      const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(exp++), typeTable: work.types });
      const d = ctx.reader.readDecorator(site);
      if (d.memberName === "count") {
        assert.equal(d.memberKind, "accessor");
        assert.equal(d.isStatic, false);
        assert.ok(d.classType > 0 && d.valueType > 0);
        assert.ok(d.storageField > 0 && d.storageProp > 0 && d.storageInit > 0);
        assert.ok(d.getter > 0 && d.getterBody > 0 && d.setter > 0 && d.setterBody > 0 && d.setterParam > 0);
        // Simulate declaration-site rewrite via moveNode + replaceNode (1:1 pattern!)
        const movedInit = ctx.editor.moveNode(d.storageInit);
        const nextInit = ctx.editor.binary(numTy, BOP_ADD, movedInit, ctx.editor.litNum(numTy, 1));
        ctx.editor.replaceNode(d.storageInit, nextInit);
      } else {
        assert.equal(d.memberName, "doubled");
        assert.equal(d.memberKind, "getter");
        assert.ok(d.storageField > 0 && d.storageProp > 0 && d.storageInit > 0);
        assert.equal(work.kindOf(d.storageInit), HK_LIT_UNDEF);
        assert.ok(d.getter > 0 && d.getterFn > 0 && d.getterBody > 0);
        assert.equal(d.setter, 0);
      }
      ctx.editor.replaceSiteWith(ctx.editor.block([]));
    }
    const v1 = verifyTirSeg(work, { typeTable: work.types });
    assert.equal(v1.ok, true, JSON.stringify(v1.diagnostics));
  });

  it("a decorated setter reads as a setter, alone or beside a getter; only `accessor m` reads as an accessor (F62)", async () => {
    const res = await emitWithMacroDecorators({
      "marks.ts": `export function mark(_target: unknown, _ctx: DecoratorContext): void {}`,
      "store.ts": `
        import { mark } from "./marks.js";
        export class Store {
          text = "";
          @mark set alone(v: number) { this.text = \`\${v}\`; }
          @mark set paired(v: string | number) { this.text = \`\${v}\`; }
          @mark get paired(): string { return this.text; }
          @mark static set shared(v: boolean) {}
          @mark static accessor shared2: number = 1;
          @mark accessor auto: number = 1;
        }
      `,
    }, "store.ts", [makeDefKey(makeModuleKey("demo", "marks.ts"), "mark")]);
    assert.equal(res.ok, true, JSON.stringify(res.ok ? [] : res.diagnostics));
    const work = WorkSeg.fromTir(res.tirSeg);
    const seen = [];
    for (let id = 1; id < work.nodeCount; id++) {
      const site = asNodeId(id);
      if (work.kindOf(site) !== TK_DECORATOR) continue;
      const ctx = createTirMacroCtx({ work, site, expansionId: asExpansionId(1), typeTable: work.types });
      const d = ctx.reader.readDecorator(site);
      seen.push([d.memberName, d.memberKind, work.types.getType(d.valueType)?.tag, d.getter > 0, d.setter > 0, d.storageField > 0]);
    }
    assert.deepEqual(seen.sort(), [
      ["alone", "setter", TY_NUMBER, false, true, false],
      ["auto", "accessor", TY_NUMBER, true, true, true],
      ["paired", "getter", TY_STRING, true, true, true],
      ["paired", "setter", TY_UNION, true, true, true],
      ["shared", "setter", TY_BOOLEAN, false, true, false],
      ["shared2", "accessor", TY_NUMBER, true, true, true],
    ]);
  });

  it("a macro decorator listed under its barrel export (named re-export or export *) is admitted, not TSS1020", async () => {
    for (const barrel of [`export { tracked } from "./internal.js";`, `export * from "./internal.js";`]) {
      const res = await emitWithMacroDecorators({
        "internal.ts": `export function tracked<T, V>(_t: ClassAccessorDecoratorTarget<T, V>, _c: ClassAccessorDecoratorContext<T, V>): void {}`,
        "index.ts": barrel,
        "store.ts": `import { tracked } from "./index.js"; export class S { @tracked accessor x: number = 1; }`,
      }, "store.ts", [makeDefKey(makeModuleKey("demo", "index.ts"), "tracked")]);
      assert.equal(res.ok, true, `${barrel}: ${JSON.stringify(res.ok ? [] : res.diagnostics)}`);
      const work = WorkSeg.fromTir(res.tirSeg);
      let decorators = 0;
      for (let id = 1; id < work.nodeCount; id++) if (work.kindOf(asNodeId(id)) === TK_DECORATOR) decorators++;
      assert.equal(decorators, 1, barrel);
    }
  });

  it("unregistered decorators are still rejected with TSS1020", async () => {
    const res = await emitWithMacroDecorators({
      "marks.ts": `export function unknownDec(_t: unknown, _c: ClassAccessorDecoratorContext): void {}`,
      "store.ts": `import { unknownDec } from "./marks.js"; export class S { @unknownDec accessor x = 1; }`,
    }, "store.ts", []);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.code === "TSS1020"), JSON.stringify(res.diagnostics));
  });
});

const e2eTools = locateTools(LITH, factoryArchive);

describe("E2E auto-accessor: cross-module, structural interface, optional chain, dynamic key, +=, hidden storage (matches Node 26)", () => {
  if (e2eTools.missing.length > 0) {
    // a test that cannot run FAILS (no-fake-green): the gate builds the toolchain and liblith.a first
    it("missing native tools or liblith.a fails", () => assert.fail(`E2E prerequisites missing (never skipped): ${e2eTools.missing.join("; ")}`));
    return;
  }

  let work;
  let llvm;
  let manifest;
  let allocator;
  let objCache;

  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-auto-acc-e2e-"));
    objCache = openObjCache(createNodeDriverHost(), join(work, "tier0"), createHash("sha256").update(`auto-acc ${e2eTools.libllvm}`).digest("hex"));
    ({ llvm, manifest, allocator } = openNativeTools(LITH, e2eTools, work));
  });

  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("matches Node 26 output byte-for-byte across modules and all access forms", async () => {
    const storeSrc = `
export class Store {
  accessor count: number = 10;
  accessor label: string = "init";
  ownField: number = 7;
  static accessor shared: number = 100;
}

export class SubStore extends Store {
  override accessor count: number = 50;
}
`;
    const readerSrc = `
import { Store } from "./store.js";

export interface CountLike {
  count: number;
}

export function readStructural(x: CountLike): number {
  return x.count;
}

export function bumpStructural(x: CountLike, delta: number): number {
  x.count += delta;
  return x.count;
}

export function readOptional(x: Store | undefined): number | undefined {
  return x?.count;
}

export function readDynamic(x: Store, key: "count" | "label"): number | string {
  return x[key];
}

export function writeDynamic(x: Store, key: "count", value: number): void {
  x[key] = value;
}
`;
    const mainSrc = `
import { Store, SubStore } from "./store.js";
import { readStructural, bumpStructural, readOptional, readDynamic, writeDynamic } from "./reader.js";

const s = new Store();
console.log("initial:", s.count, s.label, s.ownField, Store.shared);

// Direct write & compound assignment
s.count += 1;
console.log("plusEq:", s.count);
s.count = s.count * 2;
console.log("mul:", s.count);
console.log("preInc:", ++s.count, s.count);

// Cross-module structural interface read & write
console.log("structRead:", readStructural(s as { count: number }));
console.log("structBump:", bumpStructural(s as { count: number }, 5), s.count);

// Optional chaining
const maybeSome: Store | undefined = s;
const maybeNone: Store | undefined = undefined;
console.log("opt:", readOptional(maybeSome), readOptional(maybeNone));

// Bracket string literal & dynamic key
const dynKey: "count" | "label" = s.ownField === 7 ? "count" : "label";
console.log("bracket:", s["count"], s[dynKey], readDynamic(s, dynKey));
s["count"] = 42;
console.log("afterBracketSet:", s.count, readDynamic(s, dynKey));
writeDynamic(s, "count", 99);
console.log("afterDynSet:", s.count);

// Hidden backing slot must not leak into JS enumeration / serialization / in
console.log("keys:", Object.keys(s).join(","));
console.log("hasStorage:", "count$storage" in s);
console.log("json:", JSON.stringify(s));

// Subclass override keeps independent backing slot
const sub = new SubStore();
console.log("subInit:", sub.count, readStructural(sub));
sub.count += 7;
console.log("subAfter:", sub.count, s.count);

// Static auto-accessor
Store.shared += 23;
console.log("static:", Store.shared);
`;

    const fe = await compileSource(mainSrc, { stdClosure: true }, { "store.ts": storeSrc, "reader.ts": readerSrc });
    assert.equal(fe.ok, true, JSON.stringify(fe.diagnostics));

    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: e2eTools.liblith, allocator, linker: e2eTools.clang });
    const exe = join(work, "auto-accessor");
    await buildDev({ frontend: fe, host, llvm, toolchain, manifest, objCache, workDir: join(work, "units"), output: exe });

    const lithRun = spawnSync(exe, [], { encoding: "utf8" });
    assert.equal(lithRun.status, 0, `lith binary failed (${lithRun.status}):\n${lithRun.stderr}`);

    // Run the TC39 auto-accessor spec equivalent under Node 26 (Node's type-stripping does not desugar Stage-3 `accessor` syntax)
    const nodeStoreSrc = `
export class Store {
  #count: number = 10;
  get count(): number { return this.#count; }
  set count(v: number) { this.#count = v; }
  #label: string = "init";
  get label(): string { return this.#label; }
  set label(v: string) { this.#label = v; }
  ownField: number = 7;
  static #shared: number = 100;
  static get shared(): number { return Store.#shared; }
  static set shared(v: number) { Store.#shared = v; }
}

export class SubStore extends Store {
  #count: number = 50;
  override get count(): number { return this.#count; }
  override set count(v: number) { this.#count = v; }
}
`;
    writeFileSync(join(work, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(work, "store.ts"), nodeStoreSrc);
    writeFileSync(join(work, "reader.ts"), readerSrc.replace(/\.js";/g, '.ts";'));
    writeFileSync(join(work, "main.ts"), mainSrc.replace(/\.js";/g, '.ts";'));
    const nodeRun = spawnSync(process.execPath, ["--no-warnings", join(work, "main.ts")], { encoding: "utf8" });
    assert.equal(nodeRun.status, 0, `node reference failed:\n${nodeRun.stderr}`);
    assert.equal(lithRun.stdout, nodeRun.stdout, `stdout mismatch:\n--- lith ---\n${lithRun.stdout}\n--- node ---\n${nodeRun.stdout}`);
    assert.equal(
      lithRun.stdout,
      [
        "initial: 10 init 7 100",
        "plusEq: 11",
        "mul: 22",
        "preInc: 23 23",
        "structRead: 23",
        "structBump: 28 28",
        "opt: 28 undefined",
        "bracket: 28 28 28",
        "afterBracketSet: 42 42",
        "afterDynSet: 99",
        "keys: ownField",
        "hasStorage: false",
        'json: {"ownField":7}',
        "subInit: 50 50",
        "subAfter: 57 99",
        "static: 123",
        "",
      ].join("\n"),
    );
  });
});

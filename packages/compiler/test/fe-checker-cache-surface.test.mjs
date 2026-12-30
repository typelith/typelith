// The real checker: what it gives the tier0 cache keys and t5:
// - declHash covers the type surface: editing an exported interface, or a field of an unexported base class an
//   exported class inherits, changes the importer's L1 / L2 keys (under LITH_CACHE_VERIFY a stale hit throws);
// - in an import cycle the keys are computed after the whole cycle is typed: editing one member's exported type
//   invalidates the other members, and a cyclic re-export gets the same effective hashes warm as cold;
// - the keys hold no workspace path (D6): the same project in two directories asks for the same L1 / L2 keys, a changed
//   compiler option changes every L1 key;
// - a file whose declarations reach other modules without an import (a script .d.ts, `declare global`) is in every
//   module's L1 key: editing it invalidates a module that uses the global but does not import the file;
// - a dynamic `import("…")` carries its resolved target module (a namespace import record), so t5 does not match the
//   specifier against the whole program's modules.
// Without the binary: NOT RUN.

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempDisposableSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession,
} from "../src/fe/index.ts";
import { Tier0Store } from "../src/driver/cache/store.ts";
import { Tier0FrontendCacheStore } from "../src/driver/cache/frontend-store.ts";
import { TK_DYNAMIC_IMPORT } from "../src/hir/schema.ts";
import { dumpTreeSeg } from "../src/hir/index.ts";
import { defRefIndex, isImportDefRef } from "../src/hir/tree/segment.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

const STD_ROOT = new URL("../../std", import.meta.url).pathname;

function writeProject(dir, files, extraOptions = {}) {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"], ...extraOptions },
    files: Object.keys(files),
  }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
}

function openSession(dir, cache) {
  const checker = openChecker(dir);
  return createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
    { fs: createNodeReadonlyFs(), checker, cache, workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    ({ stdClosure: true }), // the front end calls std's lang items for runtime operations
  );
}

async function compileOk(session, changes) {
  const out = await session.compile(changes);
  if (!out.ok) throw new Error(`frontend failed: ${JSON.stringify(out.diagnostics)}`);
  return out;
}

/** Compiles the project in dir (files: name → text, all listed in tsconfig) with the given cache store. */
async function compileProject(dir, files, cache, extraOptions) {
  writeProject(dir, files, extraOptions);
  const session = openSession(dir, cache);
  try {
    return await compileOk(session);
  } finally {
    await session.dispose();
  }
}

/** The disk store of these tests; `verify`: every entry is recomputed and compared with the stored one. */
function diskStore(cacheDir, verify) {
  return new Tier0FrontendCacheStore(new Tier0Store(createNodeDriverHost({}), cacheDir, verify), "v");
}

const EMPTY_PROGRAM = { "main.ts": "export {};\n" };
let stdDisk, stdMemory;
after(async () => { if (stdDisk !== undefined) rmSync(await stdDisk, { recursive: true, force: true }); });

async function compileEmpty(cache) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-std-only-"));
  const dir = realpathSync(tmp.path);
  await compileProject(dir, EMPTY_PROGRAM, cache);
}

/** A cache directory of its own that starts with the entries of std and an empty program, compiled once for the file. */
async function cacheWithStd() {
  stdDisk ??= (async () => {
    const seed = mkdtempSync(join(tmpdir(), "lith-std-cache-"));
    await compileEmpty(diskStore(seed, false));
    return seed;
  })();
  const dir = mkdtempSync(join(tmpdir(), "lith-surface-cache-"));
  cpSync(await stdDisk, dir, { recursive: true });
  return dir;
}

/** The same in memory. What a test puts stays in its own store. */
async function memoryWithStd() {
  stdMemory ??= (async () => {
    const seed = new InMemoryFrontendCacheStore();
    await compileEmpty(seed);
    return seed;
  })();
  const std = await stdMemory, own = new InMemoryFrontendCacheStore();
  return {
    getTir: async (k) => await own.getTir(k) ?? await std.getTir(k),
    putTir: (k, e) => own.putTir(k, e),
    getHir: async (k) => await own.getHir(k) ?? await std.getHir(k),
    putHir: (k, e) => own.putHir(k, e),
  };
}

/** A cache store that records the L1 / L2 keys the session asks for. */
function recordingStore(inner) {
  const keys = new Set();
  return {
    keys,
    getTir: (k) => { keys.add(`tir:${k}`); return inner.getTir(k); },
    putTir: (k, e) => { keys.add(`tir:${k}`); inner.putTir(k, e); },
    getHir: (k) => { keys.add(`hir:${k}`); return inner.getHir(k); },
    putHir: (k, e) => { keys.add(`hir:${k}`); inner.putHir(k, e); },
  };
}

describe("real checker: cache keys and dynamic import targets", () => {
  it("invalidates deep members and phantom defaults but stops at a private body edit", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-deep-")));
    async function keys(leaf, def, body) {
      const rec = recordingStore(await memoryWithStd());
      const nested = "{ a: ".repeat(12) + leaf + " }".repeat(12);
      await compileProject(dir, {
        "lib.ts": `export interface Deep<T = ${def}> { x: ${nested} } export function f(): number { return ${body}; }`,
        "main.ts": 'import { f } from "./lib.js"; console.log(f());',
      }, rec);
      return [...rec.keys].filter(k => k.startsWith("tir:"));
    }
    try {
      const first = await keys("number", "number", 1);
      const changed = ks => ks.filter(k => !first.includes(k)).length;
      assert.equal(changed(await keys("number", "number", 2)), 1);
      assert.equal(changed(await keys("string", "number", 1)), 2);
      assert.equal(changed(await keys("number", "string", 1)), 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("①②: editing an exported interface or an inherited unexported base class invalidates the importer", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-surface-")));
    const cacheDir = await cacheWithStd();
    const store = (verify) => diskStore(cacheDir, verify);
    const main =
      "import type { Point } from \"./shapes.js\";\nimport { Labeled } from \"./classes.js\";\n" +
      "export function px(p: Point): string { return \"\" + p.x; }\n" +
      "console.log(new Labeled().tag);\n";
    const v1 = {
      "shapes.ts": "export interface Point { x: number; }\n",
      "classes.ts": "class Base { tag = 1; }\nexport class Labeled extends Base {}\n",
      "main.ts": main,
    };
    try {
      await compileProject(dir, v1, store(false));
      // unchanged sources under VERIFY: every entry recomputes identically
      await compileProject(dir, v1, store(true));
      // the interface's field type changes: the importer's TIR and HIR change with it
      const v2 = { ...v1, "shapes.ts": "export interface Point { x: string; }\n" };
      await compileProject(dir, v2, store(true)); // a stale L1 / L2 hit for main.ts would throw CacheVerifyError here
      await compileProject(dir, v2, store(false));
      // a field of the unexported base class changes type
      const v3 = { ...v2, "classes.ts": "class Base { tag = \"t\"; }\nexport class Labeled extends Base {}\n" };
      await compileProject(dir, v3, store(true));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  // `user` always reads `width` as a number; the edit of the declaration file must surface there, cold cache or not.
  const DTS_EDITS = [
    ["an interface field's type", "export interface Opts { width: number }\n", "export interface Opts { width: string }\n", "TS2322"],
    ["an interface field's name", "export interface Opts { width: number }\n", "export interface Opts { size: number }\n", "TS2339"],
    ["a class field's type", "export declare class Opts { width: number }\n", "export declare class Opts { width: string }\n", "TS2322"],
    ["a class field's name", "export declare class Opts { width: number }\n", "export declare class Opts { size: number }\n", "TS2339"],
  ];
  const DTS_SHAPES = [
    ["imported directly", { "main.ts": 'import type { Opts } from "./api.js";\nexport function user(o: Opts): number { return o.width; }\n' }],
    ["one .d.ts away", {
      "mid.d.ts": 'import type { Opts } from "./api.js";\nexport interface Box { o: Opts }\n',
      "main.ts": 'import type { Box } from "./mid.js";\nexport function user(b: Box): number { return b.o.width; }\n',
    }],
    ["one .ts away", {
      "mid.ts": 'import type { Opts } from "./api.js";\nexport interface Box { o: Opts }\n',
      "main.ts": 'import type { Box } from "./mid.js";\nexport function user(b: Box): number { return b.o.width; }\n',
    }],
  ];
  const dtsCache = new InMemoryFrontendCacheStore(); // one store: std is typed once
  for (const [edit, before, after, code] of DTS_EDITS) {
    for (const [shape, rest] of DTS_SHAPES) {
      it(`${edit} edited in a .d.ts, ${shape}: the open session (lith watch) and a new one over the cache report ${code}`, async () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-dts-")));
        const v1 = { "api.d.ts": before, ...rest };
        writeProject(dir, v1);
        const session = openSession(dir, dtsCache);
        try {
          await compileOk(session);
          writeFileSync(join(dir, "api.d.ts"), after);
          await assert.rejects(compileOk(session, [{ path: join(dir, "api.d.ts"), kind: "update" }]), new RegExp(code), "the open session");
          await assert.rejects(compileProject(dir, { ...v1, "api.d.ts": after }, dtsCache), new RegExp(code), "a new session");
        } finally {
          await session.dispose();
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }

  for (const ext of [".d.ts", ".ts"]) {
    it(`a generic interface's deferred type in a ${ext}, and the alias it is written with, reach the importer`, async () => {
      // Cond's member type has no canonical key; mid.ts must hash the files that wrote it, not its own text
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-dts-open-")));
      const files = (yes, no) => ({
        ["alias" + ext]: `export type Pick1<T> = T extends string ? ${yes} : boolean;\n`,
        ["cond" + ext]: `import type { Pick1 } from "./alias.js";\nexport interface Cond<T> { v: Pick1<T>[]; w: T extends string ? ${no} : boolean }\n`,
        "mid.ts": 'import type { Cond } from "./cond.js";\nexport interface Box { c: Cond<string> }\n',
        "main.ts": 'import type { Box } from "./mid.js";\nexport function user(b: Box): number { for (const v of b.c.v) return v; return b.c.w; }\n',
      });
      try {
        await compileProject(dir, files("number", "number"), dtsCache);
        await assert.rejects(compileProject(dir, files("number", "string"), dtsCache), /TS2322/, "the interface's own file");
        await assert.rejects(compileProject(dir, files("string", "number"), dtsCache), /TS2322/, "the alias's file");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("a declaration file whose types expand without end still gets a surface", { timeout: 60_000 }, async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-dts-rec-"));
    const dir = realpathSync(tmp.path);
    await compileProject(dir, {
      "api.d.ts": "type D<T> = { v: T; next: D<T[]> | null };\nexport interface Holder { n: number; d: D<number> }\n",
      "main.ts": 'import type { Holder } from "./api.js";\nexport function user(h: Holder): number { return h.n; }\n',
    }, await memoryWithStd());
  });

  it("a field change two levels up an A → B → C chain across modules misses C's and the importer's entries", async () => {
    // checker/tir/surface.ts walks a class's base types into its declHash, so A's surface is in B's and, through B, in C's
    // effective hash; c.ts and main.ts are unchanged source text in every round
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-inherit3-")));
    const cacheDir = await cacheWithStd();
    const store = (verify) => diskStore(cacheDir, verify);
    const v1 = {
      "a.ts": "export class A { x = 1; }\n",
      "b.ts": "import { A } from \"./a.js\";\nexport class B extends A { y = 2; }\n",
      "c.ts": "import { B } from \"./b.js\";\nexport class C extends B { z = 3; }\n",
      "main.ts": "import { C } from \"./c.js\";\nconst c = new C();\nconsole.log(\"\" + c.x + c.y + c.z);\n",
    };
    const tirKeys = (rec) => [...rec.keys].filter((k) => k.startsWith("tir:"));
    try {
      const r1 = recordingStore(store(false));
      await compileProject(dir, v1, r1);
      await compileProject(dir, v1, store(true));
      for (const [round, a] of [
        ["A's field changes type", "export class A { x = \"s\"; }\n"],
        ["A gains a field (C's layout shifts)", "export class A { w = 0; x = \"s\"; }\n"],
        ["A's other field becomes private (C's public surface stays)", "export class A { private w = 0; x = \"s\"; }\n"],
      ]) {
        const rec = recordingStore(store(true));
        // under VERIFY a stale L1 / L2 hit for b.ts, c.ts or main.ts throws CacheVerifyError
        await compileProject(dir, { ...v1, "a.ts": a }, rec);
        const fresh = tirKeys(rec).filter((k) => !r1.keys.has(k));
        assert.ok(fresh.length >= 4, `${round}: a.ts, b.ts, c.ts and main.ts each ask a new L1 key (${fresh.length} new)`);
      }
      // back to v1: the entries the first round wrote are hit again and recompute identically under VERIFY
      const back = recordingStore(store(true));
      await compileProject(dir, v1, back);
      assert.deepEqual(tirKeys(back).filter((k) => !r1.keys.has(k)), [], "v1's L1 keys come back with v1's sources");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("D6: the same project in two directories gets the same keys; a changed compiler option changes every L1 key", async () => {
    const files = {
      "shapes.ts": "export interface Point { x: number; }\n",
      "main.ts": "import type { Point } from \"./shapes.js\";\nexport function px(p: Point): string { return \"\" + p.x; }\nconsole.log(px({ x: 1 }));\n",
    };
    const dirs = [0, 1, 2].map(() => realpathSync(mkdtempSync(join(tmpdir(), "lith-d6-"))));
    try {
      const keysIn = async (dir, extraOptions) => {
        const rec = recordingStore(await memoryWithStd());
        await compileProject(dir, files, rec, extraOptions);
        return rec.keys;
      };
      const a = await keysIn(dirs[0]);
      const b = await keysIn(dirs[1]);
      assert.ok([...a].some((k) => k.startsWith("tir:")) && [...a].some((k) => k.startsWith("hir:")));
      assert.deepEqual([...b].sort(), [...a].sort(), "the same project in another directory should have the same L1 / L2 keys");
      const c = await keysIn(dirs[2], { noFallthroughCasesInSwitch: true });
      const tirA = [...a].filter((k) => k.startsWith("tir:"));
      assert.ok(tirA.length > 0 && tirA.every((k) => !c.has(k)), "after changing compiler options every L1 key should change");
    } finally {
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  });

  it("ambient declarations: editing a global .d.ts invalidates a module that uses it without importing it", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-ambient-")));
    const cacheDir = await cacheWithStd();
    const store = (verify) => diskStore(cacheDir, verify);
    // main.ts never imports either declaration file; the type of `b.v` / `c.w` comes only from them
    const main = "export function show(b: Box, c: Crate): string { return \"\" + b.v + c.w; }\n";
    const v1 = {
      "script-globals.d.ts": "interface Box { v: number; }\n",
      "module-globals.d.ts": "export {};\ndeclare global { interface Crate { w: number; } }\n",
      "main.ts": main,
    };
    try {
      await compileProject(dir, v1, store(false));
      await compileProject(dir, v1, store(true));
      // a script .d.ts (its top-level declarations are globals) changes a field type
      const v2 = { ...v1, "script-globals.d.ts": "interface Box { v: string; }\n" };
      await compileProject(dir, v2, store(true)); // a stale L1 hit for main.ts throws CacheVerifyError
      await compileProject(dir, v2, store(false));
      // a `declare global` block in a module .d.ts changes a field type
      const v3 = { ...v2, "module-globals.d.ts": "export {};\ndeclare global { interface Crate { w: boolean; } }\n" };
      await compileProject(dir, v3, store(true));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("in a 2-module import cycle, editing one module's exported type invalidates its partner", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-scc-")));
    const cacheDir = await cacheWithStd();
    const store = (verify) => diskStore(cacheDir, verify);
    // a.ts and b.ts import each other; a.ts sorts first, so it is typed before b.ts in the cycle's batch
    const a =
      "import type { Point } from \"./b.js\";\n" +
      "export interface Tag { name: string; }\n" +
      "export function px(p: Point): string { return \"\" + p.x; }\n";
    const v1 = {
      "a.ts": a,
      "b.ts": "import { px, type Tag } from \"./a.js\";\nexport interface Point { x: number; }\n" +
        "export function show(t: Tag): string { return t.name + px({ x: 1 }); }\n",
      "main.ts": "import { show } from \"./b.js\";\nconsole.log(show({ name: \"n\" }));\n",
    };
    try {
      await compileProject(dir, v1, store(false));
      await compileProject(dir, v1, store(true));
      // b.ts's exported interface changes: a.ts (same source) types `p.x` differently, so its L1 / L2 entries must miss
      const v2 = {
        ...v1,
        "b.ts": "import { px, type Tag } from \"./a.js\";\nexport interface Point { x: string; }\n" +
          "export function show(t: Tag): string { return t.name + px({ x: \"1\" }); }\n",
      };
      await compileProject(dir, v2, store(true)); // a stale hit for a.ts throws CacheVerifyError
      await compileProject(dir, v2, store(false));
      // the other direction: only a.ts changes (`t.name` in b.ts gets a literal union type)
      const v3 = { ...v2, "a.ts": a.replace("name: string", "name: \"n\" | \"m\"") };
      await compileProject(dir, v3, store(true));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("a cyclic re-export gets the same effective hashes and keys warm (--watch) as cold", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-scc-reexport-")));
    const cacheDir = await cacheWithStd();
    const store = (verify) => diskStore(cacheDir, verify);
    // a.ts re-exports b.ts and b.ts imports a.ts: one SCC with a re-export edge; a.ts sorts (and is typed) first
    const v1 = {
      "a.ts": "export * from \"./b.js\";\nexport const one = 1;\n",
      "b.ts": "import { one } from \"./a.js\";\nexport interface Point { x: number; }\nexport const two = one + 1;\n",
      "main.ts": "import { two, type Point } from \"./a.js\";\nconst p: Point = { x: two };\nconsole.log(\"\" + p.x);\n",
    };
    const v2b = "import { one } from \"./a.js\";\nexport interface Point { x: string; }\nexport const two = \"\" + one;\n";
    try {
      writeProject(dir, v1);
      // warm: one session sees v1, then b.ts's exported type changes (a.ts unchanged); writes go through VERIFY
      const warmStore = recordingStore(store(true));
      const session = openSession(dir, warmStore);
      try {
        await compileOk(session);
        warmStore.keys.clear();
        writeFileSync(join(dir, "b.ts"), v2b);
        await compileOk(session, [{ path: join(dir, "b.ts"), kind: "update" }]);
      } finally {
        await session.dispose();
      }
      // cold: a fresh session on v2 over the same cache (VERIFY: an entry the warm round wrote must recompute identically)
      const coldStore = recordingStore(store(true));
      await compileProject(dir, { ...v1, "b.ts": v2b }, coldStore);
      const missing = [...warmStore.keys].filter((k) => !coldStore.keys.has(k));
      assert.deepEqual(missing, [], "every key the warm round used is one the cold build computes too");
      assert.ok(warmStore.keys.size > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("TK_DYNAMIC_IMPORT names its target module through a namespace import record", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-dynimport-"));
    const dir = realpathSync(tmp.path);
    const out = await compileProject(dir, {
      "mod.ts": "export const v = 41;\n",
      "main.ts": "export async function load(): Promise<number> { const m = await import(\"./mod.js\"); return m.v + 1; }\n" +
        "load().then((n) => console.log(n));\n",
    }, await memoryWithStd());
    const tir = out.tirModules.get("demo:main.ts");
    let found = 0;
    for (let id = 1; id < tir.nodeCount; id++) {
      if (tir.kindOf(id) !== TK_DYNAMIC_IMPORT) continue;
      const ref = tir.slotB(id);
      assert.ok(isImportDefRef(ref), "the target is an import record");
      assert.equal(tir.getImport(defRefIndex(ref)).moduleKey, "demo:mod.ts");
      found++;
    }
    assert.equal(found, 1, "one TK_DYNAMIC_IMPORT in the TIR");
    // t5 builds the namespace object from that record alone (no whole-program candidate-key matching): the
    // resolved promise of std's @lang importResolved carries mod.ts's export `v`
    const hir = dumpTreeSeg(out.hirModules.get("demo:main.ts"));
    assert.match(hir, /import #\d+ "std:src\/async\/promise\.ts#__rt_importResolved"/);
    assert.match(hir, /import #\d+ "demo:mod\.ts#v"/);
    assert.match(hir, /import #\d+ "std:src\/values\/object\.ts#__rt_moduleNamespace"/);
    assert.match(hir, /\(HK_OBJECT_LIT :t\d+\n\s+\(HK_OBJ_PROP :t\d+ "v" \(HK_GLOBAL_GET /);
  });

  it("an edit of the export clause alone rebinds the importers, through a barrel too, and equals a cold build", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-export-swap-")));
    const lib = (clause) => `class A { name(): string { return "A"; } }\nclass B { name(): string { return "B"; } }\n${clause}\n`;
    const files = {
      "lib.ts": lib("export { A, B };"),
      "barrel.ts": 'export * from "./lib.js";\n',
      "main.ts": 'import { A } from "./barrel.js";\nimport * as ns from "./barrel.js";\nconsole.log(new A().name(), new ns.B().name());\n',
    };
    const targets = (out) => {
      const hir = out.hirModules.get("demo:main.ts");
      return Array.from({ length: hir.importCount }, (_, i) => hir.getImport(i)).filter((x) => x.moduleKey === "demo:lib.ts").map((x) => x.declPath).sort();
    };
    writeProject(dir, files);
    const session = openSession(dir, await memoryWithStd());
    try {
      await compileOk(session);
      for (const [clause, want] of [["export { B as A, A as B };", ["A", "B"]], ["export { B as A, B };", ["B"]], ["export { A, A as B };", ["A"]]]) {
        writeFileSync(join(dir, "lib.ts"), lib(clause));
        const warm = await session.compile([{ path: join(dir, "lib.ts"), kind: "update" }], { verifyIncremental: true });
        assert.equal(warm.ok, true, JSON.stringify(warm.diagnostics));
        // A class comes with the slot that says whether its module has declared it (t6-classes classReadyPath)
        assert.deepEqual(targets(warm), [...want.map((name) => "@declared." + name), ...want], clause);
        const cold = await compileProject(dir, { ...files, "lib.ts": lib(clause) }, await memoryWithStd());
        assert.equal(dumpTreeSeg(warm.hirModules.get("demo:main.ts")), dumpTreeSeg(cold.hirModules.get("demo:main.ts")), clause);
      }
    } finally {
      await session.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an entry file that becomes a dependency is checked as one: it may no longer await at its top level", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-entry-role-")));
    const files = { "a.ts": "export const x = await Promise.resolve(1);\n", "b.ts": 'import { x } from "./a.js";\nconsole.log(x);\n' };
    const cache = await memoryWithStd();
    const compile = async (entry) => {
      writeProject(dir, files);
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] }, files: [entry] }));
      const session = openSession(dir, cache);
      try {
        const out = await session.compile();
        return out.ok ? [] : out.diagnostics.map((d) => d.code);
      } finally {
        await session.dispose();
      }
    };
    try {
      assert.deepEqual([await compile("a.ts"), await compile("b.ts"), await compile("a.ts")], [[], ["TSS1013"], []]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rechecks a Worker's top-level await when another module adds and removes an import", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-worker-await-")));
    const worker = join(dir, "worker.ts");
    const importer = join(dir, "other.ts");
    writeProject(dir, {
      "main.ts": 'import { Worker } from "lith:worker";\nimport "./other.js";\nnew Worker(new URL("./worker.ts", import.meta.url));\n',
    }, { lib: ["esnext", "lith.web", "lith"] });
    writeFileSync(worker, "export const x = await Promise.resolve(1);\n");
    writeFileSync(importer, "export {};\n");
    const session = openSession(dir, await memoryWithStd());
    const changes = [{ path: importer, kind: "update" }];
    try {
      const first = await compileOk(session);
      assert.ok(first.tirModules.has("demo:worker.ts"));
      writeFileSync(importer, 'import "./worker.js";\n');
      const rejected = await session.compile(changes);
      assert.equal(rejected.ok, false);
      assert.deepEqual(rejected.diagnostics.map(d => [d.file, d.code]), [[worker, "TSS1013"]]);
      writeFileSync(importer, "export {};\n");
      const restored = await compileOk(session, changes);
      assert.ok(restored.tirModules.has("demo:worker.ts"));
    } finally {
      await session.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

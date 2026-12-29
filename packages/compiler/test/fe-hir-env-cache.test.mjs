// The L2 HIR cache entry of a module records what of the program outside its dependencies it actually used (its
// std bindings, its lib class aliases, the Worker entry table when it has a Worker site), and a lookup checks exactly those.
// The program's std module set and Worker entry list are not in every module's key: one more Worker entry must leave the
// @std/* and @pkg/* entries (and every module without a Worker site) hitting. A stale hit is a miscompile, so every warm
// compile here is also compared byte for byte with a cold compile of the same project. The real checker; without the binary the
// suite reports "NOT RUN".

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession, hirEnvironmentHash, stdBindHash } from "../src/fe/index.ts";
import { StdIndex } from "../src/fe/assemble/stdlib.ts";
import { dumpTreeSeg, sha256Utf8 } from "../src/hir/index.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

const STD_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../std");

/** The serial pool, recording which modules the session sent to t3..t6 (the L2 misses). */
class RecordingPool extends InlineSerialWorkerPool {
  compiled = [];
  async mapTasks(tasks, fn) {
    for (const t of tasks) if (typeof t?.moduleKey === "string") this.compiled.push(t.moduleKey);
    return super.mapTasks(tasks, fn);
  }
}

function writeProject(dir, roots, files) {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module", dependencies: { shared: "1" } }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web", "lith"] },
    files: roots,
  }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

/** One cold session (no in-memory reuse) over `cache`: only the L2 entries can make a module hit. */
async function compileOnce(dir, cache, stdRoot = STD_ROOT) {
  const checker = openChecker(dir);
  const pool = new RecordingPool();
  const session = createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), stdRoot },
    { fs: createNodeReadonlyFs(), checker, cache, workers: pool, macros: new NoopMacroRunner() },
    { stdClosure: true },
  );
  try {
    const out = await session.compile();
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    return { out, compiled: new Set(pool.compiled) };
  } finally {
    await session.dispose();
  }
}

/** The warm result is what a cold compile of the same sources gives, module by module (no stale entry was taken). */
async function assertSameAsCold(dir, warm, stdRoot = STD_ROOT) {
  const { out: cold } = await compileOnce(dir, new InMemoryFrontendCacheStore(), stdRoot);
  assert.deepEqual([...warm.hirModules.keys()], [...cold.hirModules.keys()]);
  for (const [mod, seg] of cold.hirModules) {
    assert.equal(warm.hirModules.get(mod).contentHash, seg.contentHash, `HIR of ${mod} differs from a cold compile`);
  }
}

const WORKER_MAIN = [
  'import { Worker } from "lith:worker";',
  'import { twice } from "./util.js";',
  'const w = new Worker(new URL("./w1.ts", import.meta.url));',
  "console.log(twice(Math.abs(-21)));",
  "w.terminate();",
].join("\n");

const BASE_FILES = {
  "main.ts": WORKER_MAIN,
  "w1.ts": 'console.log("w1");\n',
  "util.ts": 'import { first } from "shared";\nexport function twice(x: number): number { return x * first(); }\n',
  "node_modules/shared/package.json": JSON.stringify({ name: "shared", exports: "./lib.ts", type: "module" }),
  "node_modules/shared/lib.ts": "export function first(): number { return 2; }\n",
};

const extraWorker = (name, target) => ({
  [name]: `import { Worker } from "lith:worker";\nconst w = new Worker(new URL("./${target}", import.meta.url));\nw.terminate();\n`,
  [target]: `console.log("${target}");\n`,
});

describe("L2 HIR cache: per-module environment envelope", () => {
  it("one more Worker entry keeps every module without a Worker site hitting (std, pkg, app)", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-hirenv-"));
    const dir = realpathSync(tmp.path);
    const cache = new InMemoryFrontendCacheStore();
    writeProject(dir, ["main.ts"], BASE_FILES);
    const first = await compileOnce(dir, cache);
    const total = first.out.stats.totalModules;
    assert.equal(first.out.stats.hirCacheHits, 0);
    assert.ok([...first.compiled].some((m) => m.startsWith("std:")), "the std closure is in the program");
    assert.ok(first.compiled.has("shared:lib.ts"), [...first.compiled].join(","));

    // `zz.ts` sorts after main.ts: w1 keeps entry 1, the new w2 is entry 2
    writeProject(dir, ["main.ts", "zz.ts"], { ...BASE_FILES, ...extraWorker("zz.ts", "w2.ts") });
    const second = await compileOnce(dir, cache);
    const added = ["demo:zz.ts", "demo:w2.ts"];
    assert.equal(second.out.stats.totalModules, total + added.length);
    // main.ts has a Worker site: the entry table it was lowered against changed, so it is lowered again
    const expected = new Set([...added, "demo:main.ts"]);
    assert.deepEqual([...second.compiled].sort(), [...expected].sort(), "only the new modules and the Worker-site module miss");
    assert.equal(second.out.stats.hirCacheHits, second.out.stats.totalModules - expected.size);
    await assertSameAsCold(dir, second.out);
  });

  it("a Worker entry that renumbers this module's Worker target invalidates exactly that module", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-hirenv-"));
    const dir = realpathSync(tmp.path);
    const cache = new InMemoryFrontendCacheStore();
    writeProject(dir, ["main.ts"], BASE_FILES);
    await compileOnce(dir, cache);
    // `aa.ts` sorts before main.ts: its w2 becomes entry 1 and main.ts's w1 moves to entry 2
    writeProject(dir, ["aa.ts", "main.ts"], { ...BASE_FILES, ...extraWorker("aa.ts", "w2.ts") });
    const second = await compileOnce(dir, cache);
    assert.ok(second.compiled.has("demo:main.ts"), "main.ts was lowered against the old Worker entry numbers");
    assert.ok(!second.compiled.has("shared:lib.ts") && !second.compiled.has("demo:util.ts") && !second.compiled.has("demo:w1.ts"),
      [...second.compiled].join(","));
    await assertSameAsCold(dir, second.out);
  });

  it("a change to a std binding a module uses invalidates that module", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-hirenv-")));
    const std = realpathSync(mkdtempSync(join(tmpdir(), "lith-hirenv-std-")));
    try {
      cpSync(STD_ROOT, std, { recursive: true, filter: (src) => !src.includes("/node_modules") && !src.endsWith("/test") });
      const cache = new InMemoryFrontendCacheStore();
      writeProject(dir, ["main.ts"], BASE_FILES);
      await compileOnce(dir, cache, std);
      // main.ts binds Math.abs to std:src/numbers/math.ts#Math$abs; give that implementation another (compatible) signature
      const math = join(std, "src/numbers/math.ts");
      const text = readFileSync(math, "utf8");
      const edited = text.replace(/function Math\$abs\(([^)]*)\)/, "function Math$abs($1, _unused?: number)");
      assert.notEqual(edited, text, "std:src/numbers/math.ts declares Math$abs");
      writeFileSync(math, edited);
      const second = await compileOnce(dir, cache, std);
      assert.ok(second.compiled.has("std:src/numbers/math.ts"));
      assert.ok(second.compiled.has("demo:main.ts"), "main.ts's binding of Math.abs changed");
      assert.ok(!second.compiled.has("shared:lib.ts") && !second.compiled.has("demo:w1.ts"), [...second.compiled].join(","));
      await assertSameAsCold(dir, second.out, std);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(std, { recursive: true, force: true });
    }
  });
});

const PLATFORM = {
  "platform.ts": "export const isLinux: boolean = true;\n",
  "main.ts": [
    'import { isLinux } from "./platform.js";',
    'import * as p from "./platform.js";',
    'export const direct = isLinux ? "linux" : "other";',
    'export const member = p.isLinux ? "linux" : "other";',
    "console.log(direct, member);",
  ].join("\n"),
};
const isLinux = (value) => new Map([["demo:platform.ts#isLinux", value]]);

/** What the folded branches of main.ts still hold: "linux", "other", or both when nothing was folded. */
function branches(out) {
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  const text = dumpTreeSeg(out.hirModules.get("demo:main.ts"));
  return ["linux", "other"].filter((s) => text.includes(JSON.stringify(s))).join("+");
}

describe("platform constants are part of the HIR environment", () => {
  const open = (dir, cache, opts) => {
    const checker = openChecker(dir);
    const pool = new RecordingPool();
    const session = createFrontendSession({ tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
      { fs: createNodeReadonlyFs(), checker, cache, workers: pool, macros: new NoopMacroRunner() }, opts);
    return { session, pool };
  };
  for (const stdClosure of [true, false]) it("one session follows true, false, true and an edit of the same Map" + (stdClosure ? "" : " without std"), async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-hir-consts-")));
    const { session } = open(dir, new InMemoryFrontendCacheStore(), { stdClosure });
    try {
      writeProject(dir, ["main.ts"], PLATFORM);
      for (const value of [true, false, true]) {
        const out = await session.compile({ changes: [], platformConsts: isLinux(value) });
        assert.equal(branches(out), value ? "linux" : "other");
      }
      const table = isLinux(true);
      await session.compile({ changes: [], platformConsts: table });
      table.set("demo:platform.ts#isLinux", false);
      const edited = await session.compile({ changes: [], platformConsts: table });
      assert.equal(branches(edited), "other");
      assert.equal(edited.stats.checkerEmittedModules, 0, "the TIR does not depend on platform constants");
      const none = await session.compile({ changes: [] });
      assert.equal(branches(none), "linux+other");
    } finally {
      await session.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a new session shares L2 entries only for equal constants", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-hir-consts-"));
    const dir = realpathSync(tmp.path);
    writeProject(dir, ["main.ts"], PLATFORM);
    const cache = new InMemoryFrontendCacheStore();
    const run = async (platformConsts) => {
      const { session, pool } = open(dir, cache, { platformConsts });
      try { return { out: await session.compile(), compiled: pool.compiled }; } finally { await session.dispose(); }
    };
    const linux = await run(isLinux(true));
    assert.equal(branches(linux.out), "linux");
    const other = await run(isLinux(false));
    assert.equal(branches(other.out), "other");
    assert.equal(other.out.stats.checkerEmittedModules, 0);
    const unused = ["demo:platform.ts#unused", true];
    await run(new Map([...isLinux(true), unused]));
    assert.deepEqual((await run(new Map([unused, ...isLinux(true)]))).compiled, [], "insertion order is not identity");
  });
});

describe("hirEnvironmentHash: the std binding universe, never the program's module or Worker lists", () => {
  const macro = sha256Utf8("macro-impl");
  const index = (entries) => StdIndex.fromEntries(entries);
  const abs = { tag: "lib", value: "Math.abs", def: "std:src/numbers/math.ts#Math$abs", kind: "function", file: "/a/std/src/numbers/math.ts" };
  const max = { tag: "lib", value: "Math.max", def: "std:src/numbers/math.ts#Math$max", kind: "function", file: "/a/std/src/numbers/math.ts" };
  const libs = new Set(["std:lib/lib.es5.d.ts"]);
  const hash = (m, stdBind, consts, ambient = "ambient") => hirEnvironmentHash(m, stdBind && stdBindHash(stdBind), consts, sha256Utf8(ambient));

  it("keeps platform constants and global declarations with and without a std binding, by content", () => {
    for (const stdBind of [undefined, { libModules: libs, index: index([abs]) }]) {
      const t = hash(macro, stdBind, new Map([["a", true], ["b", false]]));
      assert.equal(t, hash(macro, stdBind, new Map([["b", false], ["a", true]])));
      assert.notEqual(t, hash(macro, stdBind, new Map([["a", true], ["b", true]])));
      assert.notEqual(t, hash(macro, stdBind, new Map([["a", true]])));
      assert.notEqual(t, hash(macro, stdBind, undefined));
      assert.notEqual(t, hash(macro, stdBind, new Map([["a", true], ["b", false]]), "another global declaration"));
    }
    assert.notEqual(hash(macro, undefined), hash(macro, { libModules: new Set(), index: index([]) }));
  });

  it("depends on the binding table and the lib modules, not on order or checkout paths", () => {
    const a = hash(macro, { libModules: libs, index: index([abs, max]) });
    assert.equal(a, hash(macro, { libModules: libs, index: index([max, abs]) }));
    assert.equal(a, hash(macro, { libModules: libs, index: index([{ ...abs, file: "/b/std/src/numbers/math.ts" }, max]) }));
    // a binding appears, moves or the lib set changes: a lowering that looked it up (or missed it) may differ
    assert.notEqual(a, hash(macro, { libModules: libs, index: index([abs]) }));
    assert.notEqual(a, hash(macro, { libModules: libs, index: index([abs, { ...max, def: "std:src/math2.ts#Math$max" }]) }));
    assert.notEqual(a, hash(macro, { libModules: new Set([...libs, "std:lib/lib.dom.d.ts"]), index: index([abs, max]) }));
    assert.notEqual(a, hash(sha256Utf8("other"), { libModules: libs, index: index([abs, max]) }));
  });
});

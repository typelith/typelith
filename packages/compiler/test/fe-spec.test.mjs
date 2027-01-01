// fe/spec/module-keys.ts: after the checker parses the config and imports, the frontend keeps only ModuleKey naming, file roles, the `lith:*` platform module table
// and TSS0001 / TSS0002 / TSS0005 / TSS1038. Pure functions use a memory file system; the checker side (extends / include / exclude of lithConfig,
// relative paths / package.json exports / paths resolution of lithModuleGraph) uses the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sha256Bytes } from "../src/hir/shared/hash.ts";
import { makeModuleKey } from "../src/hir/ids.ts";
import {
  DEFAULT_LIB_FILES,
  ModuleKeys,
  PLATFORM_MODULE_TABLE,
  buildProjectSpec,
  classifyFileRole,
  isPathUnderDir,
  isPosixAbsolute,
  posixDirname,
  posixJoin,
  posixNormalize,
  posixRelative,
  posixResolve,
  resolveModuleGraph,
  SourceFileReader,
  stdRootsOf,
} from "../src/fe/index.ts";
import { defaultCompilerOptions } from "../src/fe/spec/required-options.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG, openFresh } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STD_ROOT = resolve(HERE, "../../std");

function createMemoryFs(filesMap) {
  const files = new Map(Object.entries(filesMap).map(([p, t]) => [posixNormalize(p), t]));
  const dirs = new Set(["/"]);
  for (const p of files.keys()) {
    for (let d = posixDirname(p); !dirs.has(d); d = posixDirname(d)) dirs.add(d);
  }
  return {
    readFileUtf8: (p) => files.get(posixNormalize(p)),
    readFileBytes: (p) => { const text = files.get(posixNormalize(p)); return text === undefined ? undefined : new TextEncoder().encode(text); },
    fileExists: (p) => files.has(posixNormalize(p)),
    directoryExists: (p) => dirs.has(posixNormalize(p)),
    realpath: (p) => posixNormalize(p),
  };
}

const STD_FILES = {
  "/std/lib/lib.esnext.d.ts": "/// <reference path=\"./lib.es5.d.ts\" />\n",
  "/std/lib/lib.es5.d.ts": "interface Array<T> {}\n",
  "/std/lib/lith.web.d.ts": "declare function fetch(u: string): unknown;\n",
  "/std/machine-types.d.ts": "declare namespace is {}\n",
  "/std/src/index.ts": "export {};\n",
  "/std/src/collections/array.ts": "export {};\n",
  "/std/src/lith/fs.ts": "export {};\n",
  "/std/internal-system.d.ts": "declare module \"lith:internal:system\" {}\n",
};

/** Shape of the checker's lithConfig response (options already in API form, lib lists file names of the checker's lib table) */
function configOf(fileNames, options, libFiles = ["/std/lib/lib.es5.d.ts", "/std/lib/lib.esnext.d.ts", "/std/lib/lith.web.d.ts"]) {
  return { configFile: "/app/tsconfig.json", fileNames, options, errors: [], spans: {}, libFiles };
}

function specOf(files, options = { ...defaultCompilerOptions() }, extra = {}) {
  const fs = createMemoryFs({ ...STD_FILES, ...files });
  const res = buildProjectSpec({ tsconfigPath: "/app/tsconfig.json", stdRoot: "/std", ...extra }, configOf(["/app/src/main.ts"], options), options, fs);
  return { fs, ...res };
}

describe("fe/spec/module-keys.ts: paths, ProjectSpec, FileRole", () => {
  it("normalizes POSIX and Windows-style paths without node:path", () => {
    assert.equal(posixNormalize("/a/./b/../c//d/"), "/a/c/d");
    assert.equal(posixNormalize("C:\\x\\..\\y"), "C:/y");
    assert.equal(posixNormalize("../a/../../b"), "../../b");
    assert.equal(posixJoin("/a", "", "b/../c"), "/a/c");
    assert.equal(posixResolve("/a/b", "../c"), "/a/c");
    assert.equal(posixResolve("/a/b", "/z"), "/z");
    assert.equal(posixDirname("/a/b.ts"), "/a");
    assert.equal(posixDirname("/"), "/");
    assert.equal(posixRelative("/a/b", "/a/c/d.ts"), "../c/d.ts");
    assert.equal(posixRelative("/a", "/a"), "");
    assert.equal(isPosixAbsolute("D:/x"), true);
    assert.equal(isPathUnderDir("/std", "/std/lib/x.d.ts"), true);
    assert.equal(isPathUnderDir("/std", "/stdlib/x.ts"), false);
    assert.equal(isPathUnderDir("/std", "/std"), false);
  });

  it("builds the spec from the checker's configuration: lib capabilities, lib closure roots, platform files, entries", () => {
    const { spec, diagnostics } = specOf({ "/app/src/main.ts": "" }, { ...defaultCompilerOptions(), lib: ["lib.esnext.d.ts", "lith"] });
    assert.deepEqual(diagnostics, []);
    assert.deepEqual([...spec.enabledCapabilities].sort(), ["core", "lith"]);
    assert.deepEqual(spec.libFiles, ["/std/lib/lib.es5.d.ts", "/std/lib/lib.esnext.d.ts", "/std/lib/lith.web.d.ts"]);
    assert.deepEqual(spec.entryFiles, ["/app/src/main.ts"]);
    assert.equal(spec.projectRoot, "/app");
    assert.equal(spec.platformFiles.get("lith:fs"), "/std/src/lith/fs.ts");
    assert.equal(spec.platformFiles.get("lith:internal:jit"), "/std/src/lith/internal-jit.ts");
    assert.equal(spec.platformFiles.get("lith:internal:core"), "/std/primitives.d.ts"); // visibility only, not the checker's paths
    assert.deepEqual(spec.stdGlobalFiles, ["/std/machine-types.d.ts"]);
    assert.equal(spec.stdEntryFile, "/std/src/index.ts");
  });

  it("no lib in the configuration means esnext + lith.web + lith", () => {
    const { spec } = specOf({ "/app/src/main.ts": "" });
    assert.deepEqual(DEFAULT_LIB_FILES, ["lib.esnext.d.ts", "lith.web.d.ts", "lith"]);
    assert.deepEqual([...spec.enabledCapabilities].sort(), ["core", "lith", "web"]);
  });

  it("TSS0002 for a lib the checker knows but std has no file for; TSS0001 for a missing explicit entry", () => {
    const lib = specOf({ "/app/src/main.ts": "" }, { ...defaultCompilerOptions(), lib: ["lib.esnext.d.ts", "lib.dom.d.ts"] });
    assert.deepEqual(lib.diagnostics.map((d) => [d.code, d.file]), [["TSS0002", "/app/tsconfig.json"]]);
    assert.match(lib.diagnostics[0].message, /Library 'dom' is not available/);
    const entry = specOf({}, defaultCompilerOptions(), { entryFiles: ["src/missing.ts"], projectRoot: "/app" });
    assert.deepEqual(entry.diagnostics.map((d) => d.code), ["TSS0001"]);
  });

  it("classifies roles by the platform table and std directories, not by file names", () => {
    const { spec } = specOf({ "/app/src/main.ts": "" });
    assert.equal(classifyFileRole(spec, "/std/src/lith/fs.ts"), "platform");
    assert.equal(classifyFileRole(spec, "/std/internal-system.d.ts"), "platform");
    assert.equal(classifyFileRole(spec, "/std/lib/lib.es2015.core.d.ts"), "lib");
    assert.equal(classifyFileRole(spec, "/std/machine-types.d.ts"), "lib");
    assert.equal(classifyFileRole(spec, "/std/src/collections/array.ts"), "std");
    assert.equal(classifyFileRole(spec, "/app/src/main.ts"), "user");
    assert.equal(classifyFileRole(spec, "/stdx/fs.ts"), "user");
  });
});

describe("fe/spec/module-keys.ts: ModuleKey naming and import visibility", () => {
  const files = {
    "/app/package.json": JSON.stringify({ name: "demo" }),
    "/app/src/main.ts": "",
    "/app/packages/util/package.json": JSON.stringify({ name: "@acme/util" }),
    "/app/packages/util/src/x.ts": "",
    "/app/node_modules/pkg/package.json": JSON.stringify({ version: "1.0.0" }),
    "/app/node_modules/pkg/index.ts": "",
    "/elsewhere/loose.ts": "",
  };

  it("names modules: platform table, std:<path>, nearest package.json name (else app), app:ext for files outside", () => {
    const { spec, fs } = specOf(files);
    const keys = new ModuleKeys(spec, fs);
    assert.equal(keys.keyOf("/std/src/lith/fs.ts"), makeModuleKey("lith", "fs"));
    assert.equal(keys.keyOf("/std/internal-system.d.ts"), makeModuleKey("lith", "internal:system"));
    assert.equal(keys.keyOf("/std/src/collections/array.ts"), makeModuleKey("std", "src/collections/array.ts"));
    assert.equal(keys.keyOf("/std/lib/lib.es5.d.ts"), makeModuleKey("std", "lib/lib.es5.d.ts"));
    assert.equal(keys.keyOf("/app/src/main.ts"), makeModuleKey("demo", "src/main.ts"));
    assert.equal(keys.keyOf("/app/packages/util/src/x.ts"), makeModuleKey("@acme/util", "src/x.ts"));
    assert.equal(keys.keyOf("/app/node_modules/pkg/index.ts"), makeModuleKey("app", "index.ts"));
    assert.equal(keys.keyOf("/elsewhere/loose.ts"), makeModuleKey("app", "ext/../elsewhere/loose.ts"));
    assert.equal(PLATFORM_MODULE_TABLE.get("lith:fs").moduleKey, makeModuleKey("lith", "fs"));
  });

  it("TSS1038 for std-internal and toolchain modules and for direct paths into std / platform files; TSS0005 by lib capability", () => {
    const { spec, fs } = specOf(files, { ...defaultCompilerOptions(), lib: ["lib.esnext.d.ts"] });
    const keys = new ModuleKeys(spec, fs);
    const user = "/app/src/main.ts";
    const code = (specifier, target = "") => keys.checkImport(user, specifier, target, 3, 9)?.code;
    assert.equal(code("lith:internal:system", "/std/internal-system.d.ts"), "TSS1038");
    assert.equal(code("lith:internal:runtime"), "TSS1038");
    assert.equal(keys.checkImport("/std/src/collections/array.ts", "lith:internal:core", "/std/primitives.d.ts", 3, 9), undefined);
    assert.equal(code("lith:internal:core"), "TSS1038");
    assert.equal(code("lith:internal:jit"), "TSS1038");
    assert.equal(code("lith:fs", "/std/src/lith/fs.ts"), "TSS0005");
    assert.equal(code("lith:http", "/std/src/lith/http.ts"), "TSS0005");
    assert.equal(code("../../std/src/collections/array.ts", "/std/src/collections/array.ts"), "TSS1038");
    assert.equal(code("../../std/src/lith/fs.ts", "/std/src/lith/fs.ts"), "TSS1038");
    assert.equal(code("./other.ts", "/app/src/other.ts"), undefined);
    assert.equal(code("./unresolved.ts"), undefined);
    const d = keys.checkImport(user, "lith:internal:jit", "", 3, 9);
    assert.deepEqual([d.file, d.utf8Pos, d.utf8End], [user, 3, 9]);
    // imports between std and platform files are not checked
    assert.equal(keys.checkImport("/std/src/collections/array.ts", "lith:internal:runtime", "", 0, 0), undefined);
    // FFI is not among the default capabilities
    const all = specOf(files);
    const open = new ModuleKeys(all.spec, all.fs);
    assert.equal(open.checkImport(user, "lith:ffi", "", 0, 0)?.code, "TSS0005");
    assert.equal(open.checkImport(user, "lith:fs", "/std/src/lith/fs.ts", 0, 0), undefined);
  });
});

describe("the checker is the configuration and module resolution authority (real checker: lithConfig, lithModuleGraph)", () => {
  function writeTree(root, tree) {
    for (const [rel, text] of Object.entries(tree)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
  }

  async function withChecker(root, body) {
    const client = openChecker(root);
    try {
      return await body(client);
    } finally {
      await client.close();
    }
  }

  it("lithConfig: JSONC, extends chain, ${configDir}, include / exclude globs, lith lib names, key spans", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-spec-"));
    const root = realpathSync(tmp.path);
    writeTree(root, {
      "base/tsconfig.base.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, include: ["${configDir}/src/**/*.ts"], exclude: ["${configDir}/src/skip/**"] }),
      "app/tsconfig.json": '{\n  // comment\n  "extends": "../base/tsconfig.base.json",\n  "compilerOptions": { "moduleDetection": "force", },\n}\n',
      "app/src/main.ts": "export {};\n",
      "app/src/deep/b.ts": "export {};\n",
      "app/src/skip/c.ts": "export {};\n",
    });
    await withChecker(root, async (client) => {
      const cfg = await client.projectConfig({ tsconfigPath: join(root, "app/tsconfig.json"), libDir: stdRootsOf(STD_ROOT, createNodeReadonlyFs()).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
      assert.deepEqual(cfg.errors, []);
      assert.deepEqual(cfg.fileNames.map((f) => f.slice(root.length)).sort(), ["/app/src/deep/b.ts", "/app/src/main.ts"]);
      assert.deepEqual(cfg.options.lib, ["lib.esnext.d.ts", "lith.web.d.ts", "lith"]);
      assert.equal(cfg.options.strict, true);
      assert.equal(cfg.options.moduleDetection, 3); // API form: enum values are numbers
      assert.ok(cfg.libFiles.some((f) => f.endsWith("/lib/lib.es5.d.ts")), "lib closure follows /// <reference path>");
      assert.ok(cfg.libFiles.some((f) => f.endsWith("/lib/lith.web.d.ts")));
      assert.deepEqual(Object.keys(cfg.spans).sort(), ["compilerOptions", "compilerOptions.moduleDetection", "extends"]);
      const text = '{\n  // comment\n  "extends"';
      assert.deepEqual(cfg.spans.extends, [text.length - 9, text.length]);
    });
  });

  it("lithModuleGraph: an asset from outside, two packages of one name and a half-written package.json are diagnostics", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-spec-")));
    try {
      const pkg = (name) => JSON.stringify({ name, type: "module", exports: "./index.ts" });
      writeTree(root, {
        "secret.txt": "s",
        "ws/package.json": JSON.stringify({ private: true, workspaces: ["*"] }),
        "ws/shared/logo.txt": "l",
        "ws/app/package.json": JSON.stringify({ name: "demo", type: "module" }),
        "ws/app/tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts", "assets.d.ts"] }),
        "ws/app/assets.d.ts": 'declare module "*.txt" { const url: string; export default url; }\n',
        "ws/app/main.ts": 'import ok from "../shared/logo.txt";\nimport k from "../../secret.txt";\nimport u from "broken/logo.txt";\nimport { x } from "x";\nimport { y } from "a";\nexport const v = [ok, k, u, x, y];\n',
        "ws/app/node_modules/broken/package.json": "{",
        "ws/app/node_modules/x/package.json": pkg("x"),
        "ws/app/node_modules/x/index.ts": "export const x = 1;\n",
        "ws/app/node_modules/a/package.json": pkg("a"),
        "ws/app/node_modules/a/index.ts": 'export { x as y } from "x";\n',
        "ws/app/node_modules/a/node_modules/x/package.json": pkg("x"),
        "ws/app/node_modules/a/node_modules/x/index.ts": "export const x = 2;\n",
      });
      const fs = createNodeReadonlyFs();
      await withChecker(root, async (client) => {
        const tsconfigPath = join(root, "ws/app/tsconfig.json");
        const cfg = await client.projectConfig({ tsconfigPath, libDir: stdRootsOf(STD_ROOT, fs).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
        const { spec } = buildProjectSpec({ tsconfigPath, stdRoot: STD_ROOT }, cfg, cfg.options, fs);
        const snap = await client.syncSnapshot(spec);
        const graph = await resolveModuleGraph(spec, spec.entryFiles, fs, new SourceFileReader(fs), client, snap, client.currentProject);
        const messages = graph.diagnostics.map((d) => d.message).sort();
        assert.equal(messages.length, 3, messages.join("\n"));
        assert.match(messages[0], /are both the module 'x:index\.ts'/);
        assert.match(messages[1], /secret\.txt', outside the project/);
        assert.match(messages[2], /broken\/logo\.txt/);
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a project reached through a linked directory compiles: a file that `paths` and a relative import name is one module", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-spec-"));
    const root = realpathSync(tmp.path);
    writeTree(root, {
      "real/package.json": JSON.stringify({ name: "demo", type: "module" }),
      "real/tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", paths: { "#shared": ["./shared.ts"] } }, files: ["main.ts"] }),
      "real/shared.ts": "export const one = 1;\n",
      "real/other.ts": 'export { one as two } from "./shared.js";\n',
      "real/main.ts": 'import { one } from "#shared";\nimport { two } from "./other.js";\nconsole.log(one + two);\n',
    });
    // a junction needs no privilege on Windows; elsewhere the type is ignored
    symlinkSync(join(root, "real"), join(root, "link"), "junction");
    const session = openFresh(join(root, "link"), { stdRoot: STD_ROOT });
    try {
      const out = await session.compile();
      assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    } finally {
      await session.dispose();
    }
  });

  it("inspectTir leaves no old HIR behind for the next compile; a global declaration file is watched", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-spec-")));
    try {
      writeTree(root, {
        "package.json": JSON.stringify({ name: "demo", type: "module" }),
        "tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts", "globals.d.ts"] }),
        "globals.d.ts": "declare const G: number;\n",
        "main.ts": "export const v = 1;\n",
      });
      const session = openFresh(root, { stdRoot: STD_ROOT }, { stdClosure: true });
      try {
        const main = join(root, "main.ts"), key = makeModuleKey("demo", "main.ts");
        const first = await session.compile();
        assert.equal(first.ok, true);
        writeFileSync(main, "export const v = 2;\n");
        assert.equal((await session.inspectTir([main], [{ path: main, kind: "update" }])).ok, true);
        const next = await session.compile([]);
        assert.notEqual(next.hirModules.get(key), first.hirModules.get(key));
        assert.equal(session.userSourcesCurrent(), true);
        writeFileSync(join(root, "globals.d.ts"), "declare const G: string;\n");
        assert.equal(session.userSourcesCurrent(), false);
      } finally {
        await session.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lithConfig: config errors keep the checker's codes (missing base config, unknown lib name)", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-spec-"));
    const root = realpathSync(tmp.path);
    writeTree(root, {
      "tsconfig.json": JSON.stringify({ extends: "./missing.json", compilerOptions: { lib: ["esnxt"] }, files: ["main.ts"] }),
      "main.ts": "export {};\n",
    });
    await withChecker(root, async (client) => {
      const cfg = await client.projectConfig({ tsconfigPath: join(root, "tsconfig.json"), libDir: join(STD_ROOT, "lib"), defaultLibs: DEFAULT_LIB_FILES });
      assert.deepEqual(cfg.errors.map((e) => e.code).sort(), ["TS5083", "TS6046"]);
    });
  });

  it("lithModuleGraph: relative .js -> .ts, package.json exports, tsconfig paths, platform paths; visibility on the edges", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-spec-"));
    const root = realpathSync(tmp.path);
    writeTree(root, {
      "package.json": JSON.stringify({ name: "demo", type: "module" }),
      "tsconfig.json": JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", paths: { "#alias/*": ["./src/alias/*"] } }, files: ["src/main.ts"] }),
      "src/main.ts": 'import { a } from "./a.js";\nimport { p } from "pkg/sub";\nimport { q } from "#alias/q.ts";\nexport * from "./a.ts";\nexport const v = a + p + q;\n',
      "src/a.ts": "export const a = 1;\n",
      "src/alias/q.ts": "export const q = 3;\n",
      "node_modules/pkg/package.json": JSON.stringify({ name: "pkg", type: "module", exports: { "./sub": { types: "./sub.ts", default: "./sub.js" } } }),
      "node_modules/pkg/sub.ts": "export const p = 2;\n",
      "src/bad.ts": 'import "lith:internal:runtime";\nexport {};\n',
    });
    const fs = createNodeReadonlyFs();
    await withChecker(root, async (client) => {
      const tsconfigPath = join(root, "tsconfig.json");
      const cfg = await client.projectConfig({ tsconfigPath, libDir: stdRootsOf(STD_ROOT, fs).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
      const { spec } = buildProjectSpec({ tsconfigPath, stdRoot: STD_ROOT }, cfg, cfg.options, fs);
      const snap = await client.syncSnapshot({ ...spec, entryFiles: [...spec.entryFiles, join(root, "src/bad.ts")] });
      const graph = await resolveModuleGraph(spec, spec.entryFiles, fs, new SourceFileReader(fs), client, snap, client.currentProject);
      assert.deepEqual(graph.diagnostics, []);
      assert.deepEqual(graph.modules.map((m) => m.moduleKey), [
        makeModuleKey("demo", "src/a.ts"), makeModuleKey("demo", "src/alias/q.ts"), makeModuleKey("demo", "src/main.ts"), makeModuleKey("pkg", "sub.ts"),
      ]);
      const main = graph.byModuleKey.get(makeModuleKey("demo", "src/main.ts"));
      assert.deepEqual(main.staticDeps, [makeModuleKey("demo", "src/a.ts"), makeModuleKey("demo", "src/alias/q.ts"), makeModuleKey("pkg", "sub.ts")]);
      assert.deepEqual(main.reExportDeps, [makeModuleKey("demo", "src/a.ts")]);

      const bad = await resolveModuleGraph(spec, [join(root, "src/bad.ts")], fs, new SourceFileReader(fs), client, snap, client.currentProject);
      assert.deepEqual(bad.diagnostics.map((d) => [d.code, d.line, d.col]), [["TSS1038", 1, 1]]);
    });
  });

  it("--watch: include create / delete re-runs lithConfig, a tsconfig edit reaches the checker (createSnapshot)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-spec-")));
    const tsconfig = (extra) => JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", ...extra }, include: ["src/**/*.ts"] });
    try {
      writeTree(root, {
        "package.json": JSON.stringify({ name: "demo", type: "module" }),
        "tsconfig.json": tsconfig({}),
        "src/a.ts": "export function a(): number { const unused = 1; return 1; }\n",
      });
      const session = openFresh(root, { stdRoot: STD_ROOT });
      const keysOf = (out) => [...out.hirModules.keys()].sort();
      const A = makeModuleKey("demo", "src/a.ts");
      const B = makeModuleKey("demo", "src/b.ts");
      try {
        const out1 = await session.compile();
        assert.equal(out1.ok, true, JSON.stringify(out1.diagnostics));
        assert.deepEqual(keysOf(out1), [A]);

        // a new file matched by include becomes a root file (no .json change)
        writeFileSync(join(root, "src/b.ts"), "export const b = 2;\n");
        const out2 = await session.compile([{ path: join(root, "src/b.ts"), kind: "update" }]);
        assert.equal(out2.ok, true, JSON.stringify(out2.diagnostics));
        assert.deepEqual(keysOf(out2), [A, B]);

        unlinkSync(join(root, "src/b.ts"));
        const out3 = await session.compile([{ path: join(root, "src/b.ts"), kind: "delete" }]);
        assert.equal(out3.ok, true, JSON.stringify(out3.diagnostics));
        assert.deepEqual(keysOf(out3), [A]);

        // a compiler option changed in tsconfig.json reaches the checker: noUnusedLocals now reports the unused local
        writeFileSync(join(root, "tsconfig.json"), tsconfig({ noUnusedLocals: true }));
        const out4 = await session.compile([{ path: join(root, "tsconfig.json"), kind: "update" }]);
        assert.equal(out4.ok, false);
        assert.deepEqual(out4.diagnostics.map((d) => d.code), ["TS6133"]);

        writeFileSync(join(root, "tsconfig.json"), tsconfig({}));
        const out5 = await session.compile([{ path: join(root, "tsconfig.json"), kind: "update" }]);
        assert.equal(out5.ok, true, JSON.stringify(out5.diagnostics));
      } finally {
        await session.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it("JIT trusts the toolchain LLVM real path, never a package name or enable flag", () => {
  const { spec, fs } = specOf({
    "/app/package.json": '{"name":"innocent-user-app"}',
    "/app/src/main.ts": "",
    "/app/vendor/package.json": '{"name":"@typelith/llvm"}',
    "/app/vendor/x.ts": "",
    "/toolchain/llvm/native.ts": "",
    "/toolchain/llvm-other/native.ts": "",
    "/toolchain/llvm/escape.ts": "",
    "/app/llvm-link.ts": "",
  });
  fs.realpath = (p) => ({
    "/prefix/llvm": "/toolchain/llvm",
    "/toolchain/llvm/escape.ts": "/app/vendor/x.ts",
    "/app/llvm-link.ts": "/toolchain/llvm/native.ts",
  })[p] ?? posixNormalize(p);
  const directoryExists = fs.directoryExists;
  fs.directoryExists = (p) => p === "/prefix/llvm" || directoryExists(p);
  const keys = new ModuleKeys(spec, fs, { llvmRoot: "/prefix/llvm" });
  assert.equal(keys.checkImport("/toolchain/llvm/native.ts", "lith:ffi", "", 0, 0)?.code, "TSS0005");
  assert.equal(keys.checkImport("/app/src/main.ts", "../std/src/lith/ffi.ts", "/std/src/lith/ffi.ts", 0, 0)?.code, "TSS1038");
  assert.equal(keys.checkImport("/app/src/main.ts", "lith:fs", "/std/src/lith/ffi.ts", 0, 0)?.code, "TSS1038");
  const meta = PLATFORM_MODULE_TABLE.get("lith:internal:jit");
  assert.equal(meta.visibility, "toolchain");
  for (const field of ["ownerPackage", "requiredCapability"]) assert.equal(meta[field], undefined);
  for (const file of ["/app/src/main.ts", "/app/vendor/x.ts", "/toolchain/llvm-other/native.ts", "/toolchain/llvm/escape.ts", "/std/src/collections/array.ts"]) {
    const diag = keys.checkImport(file, "lith:internal:jit", "", 2, 12);
    assert.equal(diag?.code, "TSS1038", file);
    assert.deepEqual([diag.utf8Pos, diag.utf8End], [2, 12]);
  }
  for (const file of ["/toolchain/llvm/native.ts", "/app/llvm-link.ts"]) {
    assert.equal(keys.checkImport(file, "lith:internal:jit", "", 0, 0), undefined);
  }
  assert.equal(new ModuleKeys(spec, fs).checkImport("/toolchain/llvm/native.ts", "lith:internal:jit", "", 0, 0)?.code, "TSS1038");
  assert.equal(keys.checkImport("/app/src/main.ts", "../std/src/lith/internal-jit.ts", "/std/src/lith/internal-jit.ts", 0, 0)?.code, "TSS1038");
});

describe("logical-path host parity (POSIX vs path.win32 host paths)", () => {
  it("produces identical logical macro inputs, asset URIs, programSources keys, and ModuleKeys on Windows and POSIX hosts", async () => {
    const { posix, win32 } = await import("node:path");
    const { MacroFileSnapshot, logicalMacroOptions, macroInputPath, physicalMacroInput } = await import("../src/fe/macro-input.ts");
    const { MacroWorkerState } = await import("../src/fe/macro-worker.ts");
    const { programSources } = await import("../src/driver/cache/program.ts");
    const { posixBasename, posixExtname, posixJoin, posixResolve } = await import("../src/fe/spec/module-keys.ts");

    assert.equal(posixBasename("/@app/fonts/Inter.ttf"), "Inter.ttf");
    assert.equal(posixBasename("/"), "");
    assert.equal(posixExtname("./fonts/Inter.ttf"), ".ttf");
    assert.equal(posixExtname(".gitignore"), "");
    assert.equal(posixExtname("dir.v1/README"), "");

    // 1. Macro options & inputs: identical logical /@app and @app paths on POSIX and Win32 roots
    const posixRoot = "/work/app";
    const winRoot = "C:\\work\\app";
    const posixOpts = logicalMacroOptions(posixRoot, {
      theme: "./kit/lith.theme.ts",
      sibling: "../shared/lith.theme.ts",
      abs: posix.resolve(posixRoot, "../locales"),
      locale: "en-US",
    });
    const winOpts = logicalMacroOptions(winRoot, {
      theme: ".\\kit\\lith.theme.ts",
      sibling: "..\\shared\\lith.theme.ts",
      abs: win32.resolve(winRoot, "..\\locales"),
      locale: "en-US",
    });
    assert.deepEqual(winOpts, posixOpts);
    assert.equal(winOpts.theme, "/@app/kit/lith.theme.ts");
    assert.equal(winOpts.sibling, "/@app/%2E%2E/shared/lith.theme.ts");
    assert.equal(winOpts.abs, "/@app/%2E%2E/locales");
    assert.equal(winOpts.locale, "en-US");

    // 2. MacroWorkerState readText & readAsset produce identical logical inputs and asset:// URIs
    const readFor = (root, hostPath) => {
      const files = new Map([
        [posixNormalize(hostPath.join(root, "lith.theme.ts")), new TextEncoder().encode("export default {};")],
        [posixNormalize(hostPath.join(root, "fonts", "Inter.ttf")), new Uint8Array([1, 2, 3, 4])],
      ]);
      const state = MacroWorkerState.of([]);
      const proj = state.projectOf({ dir: root, dev: false, locales: ["en"] }, new MacroFileSnapshot((p) => files.get(posixNormalize(p))));
      const text = proj.readText(posixJoin(proj.dir, "lith.theme.ts"));
      const asset = proj.readAsset(posixResolve(proj.dir, "./fonts/Inter.ttf"));
      return { dir: proj.dir, text, uri: asset?.uri };
    };
    assert.deepEqual(readFor(winRoot, win32), readFor(posixRoot, posix));
    for (const path of [posix, win32]) {
      assert.equal(macroInputPath(path.join("/@app", "_")), "@app/_");
      assert.throws(() => macroInputPath(path.join("/@app", "..", "_")), /macro input outside @app/);
    }
    assert.equal(macroInputPath(win32.resolve(winRoot, "/@app", "_")), "@app/_");
    assert.throws(() => macroInputPath(win32.resolve(winRoot, "/@app-other", "_")), /macro input outside @app/);
    assert.equal(physicalMacroInput(winRoot, "@app/kit/lith.theme.ts"), "C:/work/app/kit/lith.theme.ts");

    // 3. programSources handles Windows backslash roots/tracked/generated identically to POSIX
    const runProgramSources = (base, hostPath) => {
      const stdDir = hostPath.join(base, "std");
      const macroDir = hostPath.join(base, "lapis-compiler");
      const appDir = hostPath.join(base, "app");
      const genDir = hostPath.join(base, "tmp-gen");
      const content = new Map([
        [posixNormalize(hostPath.join(stdDir, "src", "index.ts")), new TextEncoder().encode("std")],
        [posixNormalize(hostPath.join(macroDir, "src", "lith-macro.ts")), new TextEncoder().encode("macro")],
        [posixNormalize(hostPath.join(appDir, "src", "main.ts")), new TextEncoder().encode("app")],
      ]);
      const host = { readFileIfExists: (p) => content.get(posixNormalize(p)), frontendFs: { realpath: p => p, directoryExists: () => false } };
      const roots = new Map([["@std", stdDir], ["@pkg/lapis-compiler@0123456789abcdef", macroDir]]);
      const sources = programSources(host, appDir, roots);
      const read = new Map([
        hostPath.join(stdDir, "src", "index.ts"),
        posixNormalize(hostPath.join(macroDir, "src", "lith-macro.ts")),
        hostPath.join(appDir, "src", "main.ts"),
        posixNormalize(hostPath.join(genDir, "macro_worker_main.ts")),
      ].map(f => [posixNormalize(f), content.has(posixNormalize(f)) ? sha256Bytes(content.get(posixNormalize(f))) : undefined]));
      const graph = sources.capture({ files: read, packages: new Map() }, [genDir]);
      assert.equal(sources.matches(graph), true);
      return graph;
    };
    const posixGraph = runProgramSources("/repo", posix);
    const winGraph = runProgramSources("C:\\repo", win32);
    assert.deepEqual(winGraph, posixGraph);
    assert.deepEqual(winGraph.rows.map(row => row.path), [
      "@app/src/main.ts",
      "@pkg/lapis-compiler@0123456789abcdef/src/lith-macro.ts",
      "@std/src/index.ts",
    ]);

    // 4. ModuleKeys logicalPath & keyOf produce identical POSIX keys under Windows realpaths
    const keysFor = (base, hostPath) => {
      const stdRoot = hostPath.join(base, "std");
      const appRoot = hostPath.join(base, "app");
      const pkgRoot = hostPath.join(base, "pkgs", "ui");
      const rawFiles = {
        [posixNormalize(hostPath.join(stdRoot, "lib", "lib.esnext.d.ts"))]: "",
        [posixNormalize(hostPath.join(stdRoot, "src", "lith", "fs.ts"))]: "",
        [posixNormalize(hostPath.join(appRoot, "package.json"))]: '{"name":"demo"}',
        [posixNormalize(hostPath.join(appRoot, "src", "main.ts"))]: "",
        [posixNormalize(hostPath.join(pkgRoot, "package.json"))]: '{"name":"@acme/ui"}',
        [posixNormalize(hostPath.join(pkgRoot, "src", "button.ts"))]: "",
      };
      const baseFs = createMemoryFs(rawFiles);
      const fs = {
        ...baseFs,
        realpath: (p) => hostPath.normalize(posixNormalize(p)),
      };
      const cfg = {
        configFile: hostPath.join(appRoot, "tsconfig.json"),
        fileNames: [hostPath.join(appRoot, "src", "main.ts")],
        options: { ...defaultCompilerOptions() },
        errors: [],
        spans: {},
        libFiles: [hostPath.join(stdRoot, "lib", "lib.esnext.d.ts")],
      };
      const { spec } = buildProjectSpec({ projectRoot: appRoot, stdRoot }, cfg, cfg.options, fs);
      const keys = new ModuleKeys(spec, fs);
      const main = hostPath.join(appRoot, "src", "main.ts");
      const btn = hostPath.join(pkgRoot, "src", "button.ts");
      const stdFs = hostPath.join(stdRoot, "src", "lith", "fs.ts");
      return {
        logical: [keys.logicalPath(main), keys.logicalPath(btn), keys.logicalPath(stdFs)],
        keys: [keys.keyOf(main), keys.keyOf(btn), keys.keyOf(stdFs)],
      };
    };
    const posixKeys = keysFor("/ws", posix);
    const winKeys = keysFor("C:\\ws", win32);
    assert.deepEqual(winKeys, posixKeys);
    assert.deepEqual(winKeys.logical, [
      "@app/src/main.ts",
      "@pkg/@acme/ui/src/button.ts",
      "@std/src/lith/fs.ts",
    ]);
    assert.deepEqual(winKeys.keys, ["demo:src/main.ts", "@acme/ui:src/button.ts", "lith:fs"]);
  });
});

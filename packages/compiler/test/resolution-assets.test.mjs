import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { createFrontendSession, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner } from "../src/fe/index.ts";
import { sha256Bytes, sha256Utf8 } from "../src/hir/shared/hash.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { LITH_TSCONFIG } from "./support/front-end.mjs";

function project(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-assets-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => writeFileSync(join(dir, file), text);
  write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  write("tsconfig.json", JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"] }));
  write("a.png", "a");
  write("b.png", "b");
  const cache = new InMemoryFrontendCacheStore();
  async function compile(source) {
    write("main.ts", source);
    const checker = openChecker(dir);
    const session = createFrontendSession(
      { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: resolve(import.meta.dirname, "../../std") },
      { fs: createNodeReadonlyFs(), checker, cache, workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
      { stdClosure: true },
    );
    try { return await session.compile(); } finally { await session.dispose(); }
  }
  return { compile, dir, write };
}

test("changing one static asset leaves unrelated TIR entries warm", async t => {
  const { compile, write } = project(t);
  write("other.ts", "export const n = 1;");
  for (const name of ["a", "b"]) {
    const out = await compile(`import url from "./${name}.png"; import { n } from "./other.js"; console.log(url, n);`);
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    assert.deepEqual([...out.assets.keys()], ["asset://" + sha256Utf8("@app/" + name + ".png")]);
    if (name === "b") {
      assert.ok(out.stats.tirCacheHits > 0);
      assert.equal(out.stats.checkerEmittedModules, 1);
    }
  }
});

test("a type-only module contributes no embedded assets", async t => {
  const { compile, write } = project(t);
  write("types.ts", 'import url from "./b.png"; console.log(url); export type Id = number;');
  const out = await compile('import type { Id } from "./types.js"; const x: Id = 1; console.log(x);');
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  assert.deepEqual([...out.assets], []);
});

test("an app asset imported through a symlink has the same URI as project.readAsset", async t => {
  const { compile, dir } = project(t);
  symlinkSync("a.png", join(dir, "alias.png"));
  const out = await compile('import url from "./alias.png"; console.log(url);');
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  assert.deepEqual([...out.assets.keys()], ["asset://" + sha256Utf8("@app/alias.png")]);
});

test("binary edits preserve the URI and TIR but refresh the edge digest on a cache hit", async t => {
  const { compile, dir, write } = project(t);
  const source = 'import icon from "./a.png"; console.log(icon);';
  let uri;
  for (const byte of [255, 254]) {
    const bytes = Uint8Array.of(byte, 0, 42);
    write("a.png", bytes);
    const out = await compile(source);
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    const edge = out.dependencies.resources.find(x => x.logical === "@app/a.png");
    assert.equal(edge.owner, "demo:main.ts");
    assert.equal(edge.digest, sha256Bytes(bytes));
    assert.ok(out.dependencies.watchedFiles.has(join(dir, "a.png")));
    if (uri) {
      assert.equal(out.stats.checkerEmittedModules, 0);
      assert.equal(out.stats.workerCompiledModules, 0);
      assert.deepEqual([...out.assets.keys()], [uri]);
    }
    uri = [...out.assets.keys()][0];
  }
});

test("package export remapping refreshes the importing module and watches the manifest", async t => {
  const { compile, dir, write } = project(t);
  const pkg = "node_modules/pictures";
  mkdirSync(join(dir, pkg), { recursive: true });
  write("other.ts", "export const n = 1;");
  for (const name of ["day", "night"]) {
    write(pkg + "/" + name + ".png", name);
    write(pkg + "/package.json", JSON.stringify({ exports: { "./logo.png": "./" + name + ".png" } }));
    const out = await compile('import logo from "pictures/logo.png"; import { n } from "./other.js"; console.log(logo,n);');
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    assert.deepEqual([...out.assets.values()], [join(dir, pkg, name + ".png")]);
    assert.ok(out.dependencies.watchedFiles.has(join(dir, pkg, "package.json")));
    if (name === "night") assert.equal(out.stats.checkerEmittedModules, 1);
  }
});

test("an alias records failed substitutions and follows a newly created higher priority file", async t => {
  const { compile, dir, write } = project(t);
  write("tsconfig.json", JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: {
    lib: ["esnext", "lith.web", "lith"], paths: { "icons/*": ["./preferred/*", "./*"] },
  }, files: ["main.ts"] }));
  const source = 'import icon from "icons/a.png"; console.log(icon);';
  for (const file of ["a.png", "preferred/a.png"]) {
    if (file.startsWith("preferred")) {
      mkdirSync(join(dir, "preferred"));
      write(file, "new");
    }
    const out = await compile(source);
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    const edge = out.dependencies.resources.find(e => e.owner === "demo:main.ts");
    assert.equal(edge.path, join(dir, file));
    assert.ok(edge.configFiles.includes(join(dir, "tsconfig.json")));
    assert.deepEqual(edge.missingCandidateDirs, file === "a.png" ? [dir] : []);
    assert.deepEqual([...out.assets.values()], [edge.path]);
  }
});

// Actual Git worktrees, independent projects, one package and one LT0B root.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
// @requires-archives
import { runCli } from "../src/driver/cli.ts";
import { HEADER, openTier0 } from "../src/driver/cache/store.ts";
import { decodeFrontendEntry, Tier0FrontendCacheStore } from "../src/driver/cache/frontend-store.ts";
import { decodeTreeSeg } from "../src/hir/wire/wire.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";

test("worktree and package hits, stable whole-module object, no checkout bytes", async t => {
  const tmp = mkdtempSync(join(tmpdir(), "cache-share-"));
  t.after(() => rmSync(tmp, { force: true, recursive: true }));
  const host = createNodeCliHost();
  const a = join(tmp, "a"), b = join(tmp, "b"), cache = join(tmp, "cache");
  const git = (...args) => execFileSync("git", ["-C", a, ...args]);
  const pkg = join(a, "node_modules/shared");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "shared", exports: "./lib.ts", type: "module" }));
  writeFileSync(join(pkg, "lib.ts"), "export function first(): number {return 1;} export function second(): number {return 2;}\n");
  for (const id of ["one", "two"]) {
    const dir = join(a, id);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: id, type: "module", dependencies: { shared: "1" } }));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: host.baseTsconfig, files: ["main.ts"] }));
    writeFileSync(join(dir, "main.ts"), id === "one" ? 'import { first } from "shared"; console.log(first());\n'
      : 'import { first, second } from "shared"; console.log(first() + second());\n');
  }
  git("init", "-q");
  git("add", "-f", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
  git("worktree", "add", "--detach", "-q", b);
  const mod = "shared:lib.ts";
  const unit = sym.moduleUnit(mod);
  let firstIR;
  let bound;
  const frontend = new Tier0FrontendCacheStore(openTier0(host, cache), "test");
  for (const [step, wt, project] of [["cold", a, "one"], ["warm", a, "one"], ["worktree", b, "one"], ["project", b, "two"]]) {
    const work = join(tmp, step);
    const app = join(tmp, step + ".out");
    const hits = { tir: 0, hir: 0, obj: 0 };
    const objects = [];
    const written = [];
    let err = "";
    const cli = {
      ...host,
      env: k => k === "LITH_TIMING" ? "1" : host.env(k),
      stderr: s => { err += s; },
      readFileIfExists(path) {
        const raw = host.readFileIfExists(path);
        if (raw && path.startsWith(cache + "/")) {
          const bucket = path.split("/").at(-3);
          const bytes = raw.subarray(HEADER);
          if (bucket === "obj") objects.push(Buffer.from(bytes));
          if (bucket === "tir" || bucket === "hir") {
            const { seg } = decodeFrontendEntry(bytes);
            if (seg.byteLength && decodeTreeSeg(seg).moduleKey === mod) hits[bucket]++;
          }
        }
        return raw;
      },
      writeFileAtomic(path, data) {
        if (path.startsWith(cache + "/")) assert.ok(!Buffer.from(data).includes(tmp), "leaked worktree into " + path);
        if (path.startsWith(cache + "/") && path.includes("/hir/")) written.push(path.split("/").at(-1));
        host.writeFileAtomic(path, data);
      },
    };
    const start = performance.now();
    const code = await runCli(cli, ["build", "--project", join(wt, project, "tsconfig.json"), "--jobs", "1", "--cache-dir", cache, "--work-dir", work, "-o", app]);
    const ms = Math.round(performance.now() - start);
    assert.equal(code, 0, err);
    assert.equal(execFileSync(app, { encoding: "utf8" }).trim(), project === "one" ? "1" : "3");
    const ir = readFileSync(join(work, unit + ".ll"), "utf8");
    assert.ok(!ir.includes(tmp));
    firstIR ??= ir;
    assert.equal(ir, firstIR);
    const obj = readFileSync(join(work, unit + ".o"));
    hits.obj = objects.filter(o => o.equals(obj)).length;
    console.log(step, ms, "ms", hits, err.split("\n").filter(s => s.includes(" cache:")));
    if (step === "cold") {
      for (const key of written) {
        const entry = await frontend.getHir(key);
        if (entry.stdDeps.length) {
          bound = { key, entry };
          break;
        }
      }
      assert.ok(bound, "recorded a real std binding");
    } else {
      assert.equal(written.length, step === "project" ? 1 : 0);
    }
    const expected = step === "cold" ? 0 : 1;
    assert.deepEqual(hits, { tir: expected, hir: expected, obj: expected });
  }
  // A checksum-valid HIR with a stale std declaration must miss by itself.
  const { key, entry } = bound;
  const [first, ...rest] = entry.stdDeps;
  frontend.putHir(key, { ...entry, stdDeps: [[first[0], "0".repeat(64)], ...rest] });
  const repaired = [];
  const code = await runCli({ ...host, writeFileAtomic(path, data) {
    if (path.startsWith(cache + "/") && path.includes("/hir/")) repaired.push(path.split("/").at(-1));
    host.writeFileAtomic(path, data);
  } }, ["build", "--project", join(a, "one/tsconfig.json"), "--jobs", "1", "--cache-dir", cache, "-o", join(tmp, "repair")]);
  assert.equal(code, 0);
  assert.deepEqual(repaired, [key]);
  assert.deepEqual((await frontend.getHir(key)).stdDeps, entry.stdDeps);
});

test("VERIFY keys shared serde HIR by the declarations of implicit std imports", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cache-std-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const host = createNodeCliHost();
  const stdRoot = join(dir, "std"), cache = join(dir, "cache");
  cpSync(host.stdRoot, stdRoot, { recursive: true, filter: p => !p.includes("/node_modules") && !p.endsWith("/test") });
  const keys = [];
  const cli = {
    ...host, stdRoot,
    env: k => k === "LITH_CACHE_VERIFY" ? "1" : host.env(k),
    writeFileAtomic(path, data) {
      if (path.startsWith(cache + "/") && path.includes("/hir/")) {
        const { seg } = decodeFrontendEntry(data.subarray(HEADER));
        if (seg.byteLength && decodeTreeSeg(seg).moduleKey === "std:src/lith/serde-cursor.ts") keys.push(path.split("/").at(-1));
      }
      host.writeFileAtomic(path, data);
    },
  };
  for (const name of ["one", "two"]) {
    const entry = join(dir, name + ".ts");
    writeFileSync(entry, 'import { TAG_NULL } from "lith:serde"; console.log(TAG_NULL);\n');
    if (name === "two") {
      const file = join(stdRoot, "src/values/errors.ts"); // declares DOMException, which serde-cursor throws without importing
      writeFileSync(file, readFileSync(file, "utf8") + "\nexport const extra = 1;\n");
    }
    assert.equal(await runCli(cli, ["check", "--jobs", "1", "--cache-dir", cache, entry]), 0);
  }
  assert.equal(new Set(keys).size, 2);
});

test("an edit inside a dependency costs the modules it reaches, not the whole package", async t => {
  const tmp = mkdtempSync(join(tmpdir(), "cache-pkg-"));
  t.after(() => rmSync(tmp, { force: true, recursive: true }));
  const app = join(tmp, "app"), pkg = join(app, "node_modules/shared"), cache = join(tmp, "cache");
  mkdirSync(pkg, { recursive: true });
  const files = {
    "package.json": JSON.stringify({ name: "shared", exports: "./index.ts", type: "module" }),
    "index.ts": 'import type { Opts } from "./opts.js";\nimport { twice } from "./math.js";\nexport function area(o: Opts): number { return twice(o.width); }\n',
    "math.ts": "export function twice(n: number): number { return n * 2; }\n",
    "opts.d.ts": "export interface Opts { width: number }\n",
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(pkg, name), text);
  const node = createNodeCliHost();
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "app", type: "module" }));
  writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: node.baseTsconfig, files: ["main.ts"] }));
  writeFileSync(join(app, "main.ts"), 'import { area } from "shared";\nconsole.log(area({ width: 3 }));\n');
  const check = async (...cacheArgs) => {
    let err = "";
    const host = { ...node, env: k => k === "LITH_TIMING" ? "1" : node.env(k), stderr: s => { err += s; } };
    const code = await runCli(host, ["check", "--project", join(app, "tsconfig.json"), "--jobs", "1", ...cacheArgs]);
    const tir = /frontend cache: tir (\d+)\/(\d+)/.exec(err);
    return { code, err, missed: tir === null ? undefined : tir[2] - tir[1], errors: err.split("\n").filter(l => l.includes(" error ")) };
  };
  const warm = () => check("--cache-dir", cache);
  assert.equal((await warm()).code, 0);
  assert.equal((await warm()).missed, 0);

  writeFileSync(join(pkg, "README.md"), "# shared\n");
  const readme = await warm();
  assert.deepEqual([readme.code, readme.missed], [0, 0], readme.err);

  writeFileSync(join(pkg, "math.ts"), "export function twice(n: number): number { return n + n; }\n");
  const body = await warm();
  assert.deepEqual([body.code, body.missed], [0, 1], body.err);

  // The hash of the tree used to hide what the modules' own keys did not cover: they must cover it now.
  for (const [name, text, code] of [
    ["opts.d.ts", "export interface Opts { width: string }\n", "TS2345"],
    ["package.json", JSON.stringify({ name: "shared", exports: "./index.ts", type: "commonjs" }), undefined],
  ]) {
    writeFileSync(join(pkg, name), text);
    const [stale, fresh] = [await warm(), await check("--no-cache")];
    assert.deepEqual([stale.code, stale.errors], [fresh.code, fresh.errors], name);
    if (code !== undefined) assert.ok(stale.errors.some(l => l.includes(code)), stale.err);
    writeFileSync(join(pkg, name), files[name]);
  }
});

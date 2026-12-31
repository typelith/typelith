#!/usr/bin/env node
// Front-end coverage of std itself: every std implementation module
// (packages/std/src/**/*.ts, the std-internal declaration modules they import) is an entry file of one project and goes
// through the same FrontendSession.compile() as any program: the checker, then every front-end pass to a
// verified HIR segment (the worker verifies each one at its exit). A gate:
// exit 1 when any module is not ok (every std module compiles today), 0 when all are ok.
//
//   node tools/corpus/std-corpus.mjs [--json <file>] [--filter <substring>]
//
// Per module: ok, failed (it has diagnostics), not-built (the compile stopped on other modules' diagnostics).

import { admit } from "../lib/joblock.mjs";
import { mkdtempSync, globSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { makeModuleKey, verifyHirSeg } = await import("../../packages/compiler/src/hir/index.ts");
const {
  InMemoryFrontendCacheStore,
  InlineSerialWorkerPool,
  DEFAULT_LIB_FILES,
  buildProjectSpec,
  createFrontendSession,
  stdRootsOf,
} = await import("../../packages/compiler/src/fe/index.ts");
import { createNodeReadonlyFs } from "../../packages/host-node/src/frontend-host.mjs";
import { openChecker } from "../lib/checker.mjs";
import { stdMacroRunner } from "../../packages/compiler/test/support/std-macros.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STD_ROOT = join(LITH, "packages", "std");
import { options } from "../lib/cli.mjs";
const args = options(process.argv.slice(2), ["filter", "json"], []);
const filter = (args.filter ?? "");
const jsonOut = args.json;

admit({ threads: Number(process.env.LITH_MAX_JOBS || 4) });
{
  const gen = spawnSync(process.execPath, [join(LITH, "tools", "gen.mjs"), "--only", "rt"], { stdio: "inherit" });
  if (gen.status !== 0) {
    console.log("NOT RUN: tools/gen.mjs --only rt failed");
    process.exit(2);
  }
}

function stdSources(dir) {
  return globSync("**/*.ts", { cwd: dir, exclude: ["**/*.d.ts"] }).map(file => join(dir, file)).sort();
}

function bucketOf(msg) {
  return String(msg)
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/`[^`]*`/g, (s) => (s.length <= 24 ? s : "`…`"))
    .replace(/\b\d+\b/g, "N")
    .slice(0, 160);
}

const fs = createNodeReadonlyFs();
// The native module of the library: a build takes its declarations from the archive, of which this file is made (tools/gen.mjs)
const appModules = [{ specifier: "lith:native:quickjs", ownerPackage: "@typelith/std", file: join(STD_ROOT, "types/lith-native-quickjs.d.ts"), hash: "" }];
const files = stdSources(join(STD_ROOT, "src")).filter((f) => f.includes(filter));
const app = realpathSync(mkdtempSync(join(tmpdir(), "lith-std-corpus-")));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "std-corpus", type: "module" }));
function writeTsconfig(name, roots) {
  writeFileSync(
    join(app, name),
    JSON.stringify({ extends: join(STD_ROOT, "..", "tsconfig", "tsconfig.json"), compilerOptions: { moduleDetection: "force", noUncheckedIndexedAccess: true }, files: roots }),
  );
  return join(app, name);
}

// Keep the compiler's runtime signature assertions under ordinary TypeScript checking.
// This type-only file is a project root of its own project, outside the Lith module graph.
if (filter === "") {
  const runtimeSignatures = join(LITH, "packages/compiler/check/required-rt-items.ts");
  const tsconfigPath = writeTsconfig("tsconfig.signatures.json", [...files, runtimeSignatures]);
  const client = openChecker(app);
  const config = await client.projectConfig({ tsconfigPath, libDir: stdRootsOf(STD_ROOT, fs).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
  const specRes = buildProjectSpec({ tsconfigPath, stdRoot: STD_ROOT, appModules }, config, config.options ?? {}, fs);
  const snapshot = await client.syncSnapshot(specRes.spec);
  const [result] = await client.emitModulesTir({
    snapshot, project: client.currentProject, stdRoot: STD_ROOT,
    modules: [{ file: runtimeSignatures, moduleKey: makeModuleKey("std", "required-rt-items.ts"), role: "std", allowTopLevelAwait: false }],
  });
  if (!result.ok) throw new Error(result.diagnostics.map(d => `${runtimeSignatures}:${d.utf8Pos}: ${d.code} ${d.message}`).join("\n"));
  await client.close();
}

const t0 = performance.now();
const session = createFrontendSession(
  { tsconfigPath: writeTsconfig("tsconfig.json", files), stdRoot: STD_ROOT, appModules },
  { fs, checker: openChecker(app), cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: stdMacroRunner },
  { stdClosure: true },
);
const status = new Map(); // file -> { state, diags, ice }
let failure;
try {
  const out = await session.compile();
  if (out.ok) {
    for (const [key, { file }] of out.moduleFiles) {
      const hir = out.hirModules.get(key);
      status.set(file, hir !== undefined && verifyHirSeg(hir).ok ? { state: "ok" } : { state: "failed", ice: "no valid HIR" });
    }
    for (const file of files) if (!status.has(file)) status.set(file, { state: "failed", ice: "not in the compiled program" });
  } else {
    for (const d of out.diagnostics) {
      const file = d.file === undefined ? "(project)" : resolve(d.file);
      if (!status.has(file)) status.set(file, { state: "failed", diags: [] });
      status.get(file).diags.push(d);
    }
    for (const file of files) if (!status.has(file)) status.set(file, { state: "not-built" });
  }
} catch (err) {
  failure = String(err?.message ?? err).split("\n")[0];
}
const ms = performance.now() - t0;
await session.dispose();
rmSync(app, { recursive: true, force: true });

const nameOf = (file) => file.startsWith(STD_ROOT) ? file.slice(STD_ROOT.length + 1) : file;
console.log(`std front-end coverage: modules=${status.size} (${(ms / 1000).toFixed(1)} s)`);
for (const st of ["ok", "failed", "not-built"]) {
  const entries = [...status].filter(([, s]) => s.state === st).sort(([a], [b]) => a < b ? -1 : 1);
  console.log(`\n== ${st}: ${entries.length}`);
  for (const [file, s] of entries) {
    if (s.ice !== undefined) console.log(`  ${nameOf(file)}  ${s.ice}`);
    else if (s.diags === undefined) console.log(`  ${nameOf(file)}`);
    else {
      const buckets = new Map();
      for (const d of s.diags) {
        const b = `${d.code} ${bucketOf(d.message)}`;
        const cur = buckets.get(b) ?? { n: 0, lines: [] };
        cur.n++;
        if (cur.lines.length < 4) cur.lines.push(d.line);
        buckets.set(b, cur);
      }
      console.log(`  ${nameOf(file)}  (${s.diags.length} diagnostics)`);
      for (const [b, v] of [...buckets].sort((x, y) => y[1].n - x[1].n)) console.log(`      ${String(v.n).padStart(4)}  ${b}  [lines ${v.lines.join(",")}]`);
    }
  }
}
if (jsonOut !== undefined) {
  const obj = {};
  for (const [k, s] of [...status].sort()) obj[nameOf(k)] = { ...s, diags: s.diags?.map((d) => ({ code: d.code, line: d.line, message: d.message })) };
  writeFileSync(jsonOut, JSON.stringify(obj, null, 1));
}

// gate: fails if any std module is not ok; with --filter only the selected modules count
const notOk = [...status].filter(([, s]) => s.state === "failed").map(([k]) => nameOf(k)).sort();
const notBuilt = [...status.values()].filter((s) => s.state === "not-built").length;
if (failure !== undefined) {
  console.log(`FAIL  std-corpus: compile aborted: ${failure.slice(0, 400)}`);
  process.exitCode = 1;
} else if (status.size === 0) {
  console.log("FAIL  std-corpus: no module selected");
  process.exitCode = 1;
} else if (notOk.length > 0) {
  console.log(`FAIL  std-corpus: ${notOk.length} modules did not pass: ${notOk.slice(0, 10).join("; ")}${notOk.length > 10 ? " …" : ""}${notBuilt > 0 ? ` (${notBuilt} more not compiled because of this)` : ""}`);
  process.exitCode = 1;
} else {
  console.log(`std-corpus passed: ${status.size} / ${status.size} modules ok`);
}

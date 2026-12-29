#!/usr/bin/env node
// Diagnostic census of the Lapis probe. `lith check` computes TIR by dependency wavefront and stops after the first failing modules (fe/tir-round.ts), so at a time only
// the lowest gaps are visible; here lithEmitTir runs once for every non-std module of the project's module graph (independent of whether dependencies fail), giving all diagnostics
// in four buckets. Not a gate, only a work list; once all modules pass TIR, `lith check --project` is authoritative (diagnostics and ICEs of t3..t6).
//
//   node tests/lapis-probe/census.mjs <tsconfig> [--json <output>] [--root <path prefix to strip>]

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const {
  DEFAULT_LIB_FILES, SourceFileReader, buildProjectSpec, checkRequiredCompilerOptions, resolveModuleGraph, stdRootsOf,
} = await import("../../packages/compiler/src/fe/index.ts");
import { createNodeReadonlyFs } from "../../packages/host-node/src/frontend-host.mjs";
import { openChecker } from "../../tools/lib/checker.mjs";

import { appModulesOf, writeAppModules } from "../../packages/compiler/src/driver/project/app-modules.ts";
import { archiveManifest } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { installedIndex } from "../../packages/compiler/src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../packages/host-node/src/driver-host.mjs";
import { prefix } from "./archive.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STD_ROOT = join(LITH, "packages", "std");
const generated = ["packages/lapis/src/generated/style-fields.ts",
  "packages/lapis/src/generated/style-table.ts", "packages/lapis-compiler/src/generated/style-fields.ts"];
if (generated.some(file => !existsSync(join(LITH, file)))) {
  const { generateStyleFields } = await import("../../tools/lapis/gen-style-fields.mjs");
  await generateStyleFields();
}

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const tsconfig = args[0] === undefined ? undefined : realpathSync(resolve(args[0]));
if (tsconfig === undefined) {
  console.error("usage: census.mjs <tsconfig> [--json <output>] [--root <prefix>]");
  process.exit(2);
}
const root = resolve(opt("--root") ?? join(LITH, ".."));

// Buckets. a: subset bans; b: JSX / macro diagnostics;
// c: missing API in std / lib / lith:native:lapis; d: the rest (type model, other subset rules).
// lithEmitTir has three stages per module (fe/checker/emit.ts): syntax → checker + subset rules → writing (TSS8xxx); an error in an earlier stage skips the later ones, so a / c are complete,
// while the writing-stage diagnostics in d cover only modules that passed the first two stages.
const SUBSET_BANS_D2C = new Set(["TSS1045", "TSS1009", "TSS1005"]);
const JSX_CODES = new Set(["TS17004", "TS7026", "TS2875", "TS17008", "TS17014", "TS2604", "TS2786"]);
const MISSING_API_CODES = new Set(["TS2550", "TS2339", "TS2304", "TS2307", "TS2305", "TS2724", "TS2551", "TS2552", "TS2694", "TS2720", "TS2420"]);
function categoryOf(d) {
  if (SUBSET_BANS_D2C.has(d.code)) return "a";
  if (JSX_CODES.has(d.code) || /\bJSX\b|jsx/i.test(d.message) || d.code === "TSS0011") return "b";
  if (MISSING_API_CODES.has(d.code)) return "c";
  return "d";
}
function shortMessage(d) {
  return String(d.message)
    .replace(/'[^']*'/g, "'…'")
    .replace(/type .* \[([^\]]*)\] is outside the supported type model.*/, "type outside the supported type model: [$1]")
    .replace(/recursive anonymous type .* is not supported yet/, "recursive anonymous type is not supported yet")
    .slice(0, 140);
}

const nodeFs = createNodeReadonlyFs();
const archive = opt("--lib");
const host = createNodeDriverHost();
const abiRows = archive ? archiveManifest(readFileSync(resolve(archive)), archive)
  : installedIndex(host, { prefix }, "plain").declarationRows;
const appDir = mkdtempSync(join(tmpdir(), "lith-census-"));
const client = openChecker(dirname(tsconfig));
try {
  const appModules = writeAppModules(host, appDir, appModulesOf(abiRows));
  const input = { tsconfigPath: tsconfig, stdRoot: STD_ROOT, appModules };
  const config = await client.projectConfig({ tsconfigPath: tsconfig, libDir: stdRootsOf(STD_ROOT, nodeFs).stdLibDir, defaultLibs: DEFAULT_LIB_FILES });
  const built = buildProjectSpec(input, config, config.options ?? {}, nodeFs);
  const configDiags = [...config.errors, ...checkRequiredCompilerOptions(config), ...built.diagnostics];
  if (configDiags.length > 0) {
    for (const d of configDiags) console.log(`config: ${d.code} ${d.message}`);
    throw new Error("the project configuration has diagnostics");
  }
  const spec = built.spec;
  const reader = new SourceFileReader(nodeFs);
  const snapshot = await client.syncSnapshot(spec);
  const project = client.currentProject;
  const graph = await resolveModuleGraph(spec, spec.entryFiles, nodeFs, reader, client, snapshot, project);
  const moduleKeys = {};
  for (const m of graph.modules) moduleKeys[m.filePath] = m.moduleKey;

  const diags = [...graph.diagnostics.map((d) => ({ ...d, stage: "graph" }))];
  const modules = graph.modules.filter((m) => m.role !== "std");
  let clean = 0;
  let failedBeforeEmit = 0;
  for (const m of modules) {
    const [res] = await client.emitModulesTir({
      snapshot, project, moduleKeys, stdRoot: STD_ROOT,
      modules: [{ file: m.filePath, moduleKey: m.moduleKey, role: m.role, allowTopLevelAwait: m.allowTopLevelAwait, origLineStarts: m.origLineStarts, origBytes: m.origBytes }],
    });
    if (res.ok) clean++;
    else {
      if (res.diagnostics.some((d) => !d.code.startsWith("TSS8"))) failedBeforeEmit++;
      for (const d of res.diagnostics) diags.push({ ...d, stage: "tir", module: m.filePath });
    }
  }

  const rows = diags.map((d) => ({
    category: categoryOf(d), code: d.code, file: relative(root, d.file ?? d.module ?? ""), line: d.line, message: d.message, bucket: `${d.code} ${shortMessage(d)}`,
  }));
  const count = (key) => {
    const m = new Map();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  };
  console.log(`tsconfig: ${relative(root, tsconfig)}`);
  console.log(`modules (non-std): ${modules.length}, TIR-clean: ${clean}, with diagnostics: ${modules.length - clean} (stopped before the emit phase: ${failedBeforeEmit}); diagnostics: ${rows.length}`);
  console.log("by category:", Object.fromEntries(count((r) => r.category)));
  console.log("\nby category / code:");
  for (const [k, n] of count((r) => `${r.category} ${r.code}`)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  console.log("\nby bucket:");
  for (const [k, n] of count((r) => `${r.category} ${r.bucket}`)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  console.log("\nby file:");
  for (const [k, n] of count((r) => `${r.file}`)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  const out = opt("--json");
  if (out !== undefined) writeFileSync(out, JSON.stringify({ tsconfig: relative(root, tsconfig), modules: modules.length, clean, failedBeforeEmit, rows }, null, 1));
} finally {
  await client.close();
  rmSync(appDir, { recursive: true, force: true });
}

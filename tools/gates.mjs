#!/usr/bin/env node
// Scheduler of the gates: tiers, two lines (core and lapis) and pruning by the dependency graph.
//   --tier check       (default; fast read-only checks: oxlint, tsc of all packages, AST and structure rules; never pruned)
//   --tier mr          (merge request / delivery gate; --changed <base> prunes by the package/crate dependency closure; --full means this)
//   --tier daily       (full regression, no pruning: adds corpus-release, bootstrap, WPT/Wycheproof, differential fuzz and soak; --full --bootstrap means this)
//   --tier release     (release acceptance, no pruning)
//   --tier windows-e2e (runs tests/windows/*.mjs; a non-Windows host exits 2, not run)
//   --lane all|core|lapis   (default all)
//   --changed <base>   (check/mr only: skips unaffected heavy gates and filters unit tests by affected package/crate, see tools/gates/scope.mjs)
//   --host-only        (local development: exempts a missing formal-lean and marks it as not run; not for CI)
//   --step <name>      (run one step); --step node-tests --files <file>… runs only those Node tests with the same lease, pinning, serial group and report
//   --explain          (read-only: prints changed domains, the affected package/crate closure and what each step would do)
//   --ratchet-only [release-dir]  (instruction count ratchet only)
// Any step that fails or cannot run makes the whole run exit non-zero: not being able to run is not a pass.

import { hostTriple as targetOfHost } from "../packages/compiler/src/util/target.ts";
import { checkCleanup, cleanupNames } from "./gates/cleanup.mjs";
import { capacity } from "./lib/joblock.mjs";
import { admitGateStep } from "./gates/admission.mjs";
import { atWidth, needsLith, widthEnv } from "./gates/node-prepare.mjs";
import { ensureArchives } from "./build/archive-check.mjs";
import { outputsBuilt } from "./build/package-outputs.mjs";
import { prepareChecker } from "./build/checker-archive.mjs";
import { archiveSources, CHECKER_CRATE, shardsProblem } from "./build/liblith-cas.mjs";
import { parseShard, shardGroups, timeWeights } from "./gates/shard.mjs";
import { SUITES, suiteById, table } from "./gates/catalogue.mjs";
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  snapshotSurface, surfaceDiff, sourceFiles, topLevelLets, topLevelMutableSlots, letRatchet,
  stripComments, checkNoCoreJson, checkCoreJsonExemptList, checkNoCompilerFfiImports, checkFormalOwned, checkTypeEntryParity,
} from './gates/surface.mjs';
import { brokenLinks, linksOf, mdFiles, missingDocs } from './gates/docs-files.mjs';
import { crossRootEscapes } from './gates/repo-boundary.mjs';
import { canaries, canaryFile, cargoTests, discover, discoverCargo, filterCargoGroup, nodePlan, selectedTests, testDiscovery } from './gates/test-files.mjs';
import { gateResultOf } from '../formal/budget.mjs';
import { childCpuSeconds, formatCost } from './gates/cost.mjs';
import { runNodeFiles } from './gates/node-files.mjs';
import { inspectorSuite } from './inspector/inspector-e2e.mjs';
import { redsText } from './gates/test-reds.mjs';
import { LAPIS_PROJECTS, LAPIS_CRATE_DIRS as LAPIS_CRATES, REPO_ROOT, analyzeImpact, changedFiles, mergeBase, needsLapisDist, nodeFileInScope, workspaceImpactGraph } from './gates/scope.mjs';
import { checkBoundaries } from './gates/boundaries.mjs';
import { checkCapabilityPlatforms } from './gates/capability-platforms.mjs';
import { checkDbusDescriptions } from './gates/dbus-descriptions.mjs';
import { ISOLATE_ENTRIES, OBJECT_DIR, objectIsolateReport } from './gates/object-isolate.mjs';
import { lapisHits, ratchetReport, walkFiles } from './gates/ratchet.mjs';
import { passListHistory } from './corpus/passlist.mjs';
import { checkEmitAbiLiterals } from './gates/emit-abi-literals.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

function run(name, cmd, args, env = process.env) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env });
  if (r.error) return { name, ok: false, why: `cannot run ${cmd}: ${r.error.message}` };
  return { name, ok: r.status === 0, status: r.status, why: `exit code ${r.status}` };
}

function workspaceLinks() {
  const fix = 'run pnpm install --frozen-lockfile --offline at the root of this checkout (do not link node_modules to another checkout)';
  const problems = [];
  const nm = join(root, 'node_modules');
  if (!existsSync(nm)) problems.push('missing lith/node_modules');
  else if (!realpathSync(nm).startsWith(realpathSync(root) + '/')) problems.push(`lith/node_modules points into another checkout (${realpathSync(nm)})`);
  const packages = join(root, 'packages');
  const workspace = new Map();
  for (const dir of readdirSync(packages)) {
    const manifest = join(packages, dir, 'package.json');
    if (existsSync(manifest)) workspace.set(JSON.parse(readFileSync(manifest, 'utf8')).name, join(packages, dir));
  }
  const checkDeps = (holder, manifestPath) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const [dep, spec] of Object.entries(manifest[field] ?? {})) {
        if (!String(spec).startsWith('workspace:')) continue;
        const expected = workspace.get(dep);
        const link = join(holder, 'node_modules', dep);
        if (!existsSync(link)) problems.push(`${relative(root, link)} is missing (${dep})`);
        else if (realpathSync(link) !== realpathSync(expected)) {
          problems.push(`${relative(root, link)} -> ${realpathSync(link)} (expected ${realpathSync(expected)})`);
        }
      }
    }
  };
  checkDeps(root, join(root, 'package.json'));
  for (const dir of workspace.values()) checkDeps(dir, join(dir, 'package.json'));
  for (const m of problems) console.error(m);
  return { name: 'workspace-links', ok: problems.length === 0, why: problems.length === 0 ? '' : `${problems.length} problems; ${fix}` };
}

// Sub-second AST linter over all .ts and .mjs files in packages/ and tools/.
function oxlintGate() {
  const bin = join(root, 'node_modules/.bin/oxlint');
  if (!existsSync(bin)) return { name: 'oxlint', ok: false, why: `missing ${relative(root, bin)}; run pnpm install first` };
  return run('oxlint', bin, ['packages', 'tools']);
}

// Packages whose tsconfig requires prebuilt native lapis-core.a / db-archive declarations (checked during package build in heavy tiers)
// or are base config / internal std raw sources covered by std-corpus & tsconfig.declarations.json.
const ARCHIVE_BOUND_TSCONFIGS = new Set(['tsconfig', 'std', 'camera', 'db', 'lapis', 'lapis-editor', 'lapis-primitives', 'lapis-kit', 'i18n', 'window']);

const tscBin = join(root, 'node_modules/typescript7/bin/tsc');
async function tsc({ threads }) {
  if (!existsSync(tscBin)) return { name: 'tsc', ok: false, why: `missing ${relative(root, tscBin)}; run pnpm install first` };
  const gen = run('tsc', process.execPath, [join(root, 'tools/gen.mjs'), '--only', 'rt,dts']);
  if (!gen.ok) return { ...gen, why: `tools/gen.mjs --only rt,dts: ${gen.why}` };
  const styleGen = run('tsc', process.execPath, [join(root, 'tools/lapis/gen-style-fields.mjs')]);
  if (!styleGen.ok) return { ...styleGen, why: `tools/lapis/gen-style-fields.mjs: ${styleGen.why}` };

  const projects = ['tsconfig.json', 'tsconfig.erasable.json', 'tsconfig.hosts.json', 'tsconfig.hosts-web.json', 'packages/std/tsconfig.declarations.json'];
  for (const pkg of readdirSync(join(root, 'packages')).sort()) {
    if (ARCHIVE_BOUND_TSCONFIGS.has(pkg)) continue;
    // a changed test file is type checked with its package
    if (impact && !impact.fullFallback && !impact.affectedPackages.has(pkg) && ![...impact.changedTests].some(file => file.startsWith(`packages/${pkg}/`))) continue;
    const cfg = `packages/${pkg}/tsconfig.json`;
    if (existsSync(join(root, cfg))) projects.push(cfg);
  }
  // tsc uses about two threads. Every project is checked, also after a red one; its output stays in one piece.
  const failed = [];
  const queue = projects.values();
  await Promise.all(Array.from({ length: Math.max(1, threads >> 1) }, async () => {
    for (const project of queue) {
      const r = await execFileAsync(process.execPath, [tscBin, '-p', project, '--noEmit'], { cwd: root, maxBuffer: 64 << 20 }).catch(e => e);
      process.stdout.write(r.stdout ?? '');
      process.stderr.write(r.stderr ?? '');
      if (r instanceof Error) failed.push(`${project}: ${typeof r.code === 'number' ? `exit code ${r.code}` : r.message}`);
    }
  }));
  return { name: 'tsc', ok: failed.length === 0, why: failed.sort().join('; ') };
}

/** Clippy over the workspace, and over the checker, which is a workspace of its own and uses the crates of this one. */
function cargoClippy() {
  prepareChecker(root);
  let result;
  for (const args of [cargoClippyArgs(), ['clippy', '--manifest-path', join(CHECKER_CRATE, 'Cargo.toml'), '--all-targets', '--locked']]) {
    result = run('cargo-clippy', 'cargo', args);
    if (!result.ok) break;
  }
  return result;
}

function cargoClippyArgs() {
  if (impact && !impact.fullFallback && impact.affectedCrates.size > 0) {
    const pkgArgs = [...impact.affectedCrates].sort().flatMap((c) => ['-p', c]);
    return ['clippy', ...pkgArgs, '--all-targets', '--locked'];
  }
  return ['clippy', '--workspace', '--all-targets', '--locked'];
}

function docs() {
  const files = mdFiles(root);
  const problems = brokenLinks(root, files);
  const indexPath = join(root, 'docs/README.md');
  if (!existsSync(indexPath)) problems.push('missing docs/README.md');
  else {
    const indexed = new Set(linksOf(readFileSync(indexPath, 'utf8')).map(l => resolve(dirname(indexPath), l.split('#')[0])));
    for (const f of files) {
      if (f.startsWith(join(root, 'docs') + sep) && f !== indexPath && !indexed.has(f)) problems.push(`not indexed: ${relative(root, f)}`);
    }
  }
  problems.push(...missingDocs(root));
  for (const p of problems) console.error(p);
  return { name: 'docs', ok: problems.length === 0, why: `${problems.length} problems` };
}

function noCoreJson() {
  const problems = [...checkNoCoreJson(root), ...checkCoreJsonExemptList(root)];
  for (const p of problems) console.error(p);
  return { name: 'no-core-json', ok: problems.length === 0, why: `${problems.length} problems` };
}

function noCompilerFfiImports() {
  const problems = checkNoCompilerFfiImports(root);
  for (const p of problems) console.error(p);
  return { name: 'no-compiler-ffi-imports', ok: problems.length === 0, why: `${problems.length} problems` };
}

function typeEntryParity() {
  const problems = checkTypeEntryParity(
    readFileSync(join(root, 'packages/compiler/src/hir/types/types.ts'), 'utf8'),
    readFileSync(join(root, 'formal/LithFormal/EngineTypes/TypeEntry.lean'), 'utf8'),
  );
  for (const p of problems) console.error(p);
  return { name: 'type-entry-parity', ok: problems.length === 0, why: `${problems.length} problems` };
}

function crossRoot() {
  const hits = crossRootEscapes(root);
  for (const h of hits) console.error(`${h} (must not leave the repository)`);
  return { name: 'repo-boundary', ok: hits.length === 0, why: `${hits.length} relative imports leave the repository` };
}

function capabilityPlatforms() {
  const problems = checkCapabilityPlatforms(root);
  for (const p of problems) console.error(p);
  return { name: 'capability-platforms', ok: problems.length === 0, why: `${problems.length} problems` };
}

function dbusDescriptions() {
  const problems = checkDbusDescriptions(root);
  for (const p of problems) console.error(p);
  return { name: 'dbus-descriptions', ok: problems.length === 0, why: `${problems.length} problems` };
}

function boundaries() {
  const problems = checkBoundaries(root);
  for (const p of problems) console.error(p);
  return { name: 'boundaries', ok: problems.length === 0, why: `${problems.length} problems` };
}

function lapisRatchet() {
  try {
    const r = ratchetReport('lapis-ratchet', lapisHits(root), {});
    for (const p of r.problems) console.error(`${p} (the driver and host must not know Lapis)`);
    console.log(`lapis-ratchet: ${r.total} hit(s) in ${r.files} file(s) (must be 0)`);
    return { name: 'lapis-ratchet', ok: r.problems.length === 0, why: `${r.problems.length} problems; ${r.total} existing` };
  } catch (e) { return { name: 'lapis-ratchet', ok: false, why: e.message }; }
}

function objectIsolate() {
  try {
    const dir = join(root, OBJECT_DIR);
    const files = new Map(walkFiles(dir, n => n.endsWith('.rs')).map(f => [relative(root, f), readFileSync(f, 'utf8')]));
    for (const path of ISOLATE_ENTRIES) files.set(path, readFileSync(join(root, path), 'utf8'));
    const r = objectIsolateReport(files, {});
    for (const p of r.problems) console.error(p);
    console.log(`object-isolate: ${r.total} isolate::current read(s) in object/, reflection and output (must be 0)`);
    return { name: 'object-isolate', ok: r.problems.length === 0, why: `${r.problems.length} problems; ${r.total} existing` };
  } catch (e) { return { name: 'object-isolate', ok: false, why: e.message }; }
}

function passlistHistory() {
  let base;
  try { base = mergeBase(REPO_ROOT, changedBase); } catch (e) {
    return { name: 'passlist-history', ok: false, notRun: true, why: `cannot find the merge base (${e.message})` };
  }
  const { since, problems } = passListHistory(REPO_ROOT, base);
  console.log(`passlist-history merge base: ${since}`);
  for (const p of problems) console.error(p);
  return { name: 'passlist-history', ok: problems.length === 0, why: `${problems.length} unrecorded removals` };
}

function reference(heavy) {
  const args = [join(root, 'tools/corpus/reference.mjs'), '--check', ...(heavy ? ['--node', '--base', changedBase ?? 'origin/main'] : [])];
  return run('corpus-reference', process.execPath, args);
}

const DECL_PATH_RULES = [
  [/\bdeclPath\s*\??\.\s*(?:slice|substring|substr|startsWith|endsWith|split|indexOf|lastIndexOf|includes|match|replace)\b/, 'splitting / prefix or suffix test on declPath'],
  [/["'`](?:get|set)\$/, '`get$` / `set$` accessor name convention'],
  [/@static\./, '`@static.` member path convention'],
  [/["'`.]@super\b/, '`@super` path convention'],
  [/@iface\b/, '`@iface.` type space prefix'],
  [/AnonClass\\d|=== *["'`]\$class["'`]/, 'recognizing anonymous classes by name'],
  [/\bname\s*\.\s*startsWith\(\s*["'`][$@<]/, 'recognizing synthesized / anonymous declarations by the first character of the name'],
  [/\b(?:classMemberPath|classPathOfMember|accessorMemberName|ifaceTypePathOf|IFACE_DECL_PREFIX|STATIC_MEMBER_SEGMENT)\b/, 'deleted path splitting / joining functions'],
];

function noDeclPathParsing() {
  const problems = [];
  // The one module of the front end that writes declaration paths
  const spelling = join(root, 'packages/compiler/src/fe/checker/tir/names.ts');
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.tsx?$/.test(e.name) || p === spelling) continue;
      const lines = stripComments(readFileSync(p, 'utf8')).split('\n');
      lines.forEach((line, i) => {
        for (const [re, what] of DECL_PATH_RULES) if (re.test(line)) problems.push(`${relative(root, p)}:${i + 1}: ${what}`);
      });
    }
  };
  walk(join(root, 'packages/compiler/src'));
  for (const p of problems) console.error(p);
  return { name: 'no-decl-path-parsing', ok: problems.length === 0, why: `${problems.length} problems` };
}

function emitAbiLiterals() {
  const problems = checkEmitAbiLiterals(root);
  for (const p of problems) console.error(p);
  return { name: 'emit-abi-literals', ok: problems.length === 0, why: `${problems.length} problems` };
}

function formalOwned() {
  const problems = checkFormalOwned(root);
  for (const p of problems) console.error(p);
  return { name: 'formal-owned', ok: problems.length === 0, why: `${problems.length} problems` };
}

function privilegedSurface() {
  try {
    const expected = JSON.parse(readFileSync(join(root, 'tools/gates/privileged-surface.json'), 'utf8'));
    const differences = surfaceDiff(expected, snapshotSurface());
    for (const difference of differences) console.error(difference);
    return { name: 'privileged-surface', ok: differences.length === 0, why: 'Review and update tools/gates/privileged-surface.json in the same commit' };
  } catch (e) { return { name: 'privileged-surface', ok: false, why: e.message }; }
}

function stdLetRatchet() {
  try {
    const allow = Object.keys(JSON.parse(readFileSync(join(root, 'tools/gates/std-mutable-allow.json'), 'utf8')));
    const counts = sourceFiles(join(root, 'packages/std/src')).reduce((n, f) => {
      const source = readFileSync(f, 'utf8');
      n.lets += topLevelLets(source);
      n.mutable += topLevelMutableSlots(source, allow);
      return n;
    }, { lets: 0, mutable: 0 });
    const letResult = letRatchet(counts.lets, JSON.parse(readFileSync(join(root, 'tools/gates/std-let-baseline.json'), 'utf8')));
    const mutableResult = letRatchet(counts.mutable, JSON.parse(readFileSync(join(root, 'tools/gates/std-mutable-baseline.json'), 'utf8')), 'std-mutable-baseline.json');
    if (letResult.hint) console.log(letResult.hint);
    if (mutableResult.hint) console.log(mutableResult.hint);
    return { name: 'std-top-level-let', ok: letResult.ok && mutableResult.ok, why: `${letResult.why}; mutable slots: ${mutableResult.why}` };
  } catch (e) { return { name: 'std-top-level-let', ok: false, why: e.message }; }
}

// ---- CLI Flag Parsing (4 Tiers × 2 Parallel Pipelines + Legacy --full/--bootstrap Compatibility) ----
const USAGE = `Usage:
  node tools/gates.mjs [--tier check|mr|daily|release|windows-e2e] [--lane all|core|lapis] [--changed <base>] [--step <name>] [--host-only] [--explain]
  node tools/gates.mjs [--full [--bootstrap]] [--changed <base>]
  node tools/gates.mjs --step node-tests --files <test file>...      only these, with the lease, the serial group and the report of the full step
  --list            the catalogue: every suite, what it needs, where and when it runs
  --step <name>     a step, or the id of a suite (--list)
  --shard <i>/<n>   with a step or suite that the catalogue splits: one of n parts, for n machines
  --explain --json  the planned steps as one line of JSON, the last line of the output
  node tools/gates.mjs --ratchet-only [release-dir]`;

const flags = process.argv.slice(2);
// (sys1): print the full-set test discovery (every tracked test file in exactly one group) and stop.
if (flags.length === 2 && flags.includes("--full") && flags.includes("--discover")) {
  discover(root);
  // A piped stdout may still have the Cargo commands queued behind Node
  // assignments. Wait for those writes before terminating the scheduler.
  await new Promise(resolve => process.stdout.write("", resolve));
  process.exit(0);
}
if (flags.length === 1 && flags[0] === "--list") {
  console.log(table());
  await new Promise(resolve => process.stdout.write("", resolve));
  process.exit(0);
}
const ratchetOnly = flags[0] === "--ratchet-only" && flags.length <= 2 && !flags[1]?.startsWith("-");

function parseCliFlags(argv) {
  let tier;
  let lane = "all";
  let base;
  let step;
  let files;
  let legacyFull = false;
  let legacyBootstrap = false;
  let hostOnly = false;
  let explain = false;
  let shard;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === "--full") legacyFull = true;
    else if (f === "--bootstrap") legacyBootstrap = true;
    else if (f === "--host-only") hostOnly = true;
    else if (f === "--explain") explain = true;
    else if (f === "--json") json = true;
    else if (f === "--shard") { shard = parseShard(argv[++i]); if (!shard) return null; }
    else if (f === "--tier") { tier = argv[++i]; if (!tier) return null; }
    else if (f === "--lane") { lane = argv[++i]; }
    else if (f === "--step") { step = argv[++i]; if (!step || step.startsWith("-")) return null; }
    else if (f === "--changed") { base = argv[++i]; if (!base || base.startsWith("-")) return null; }
    else if (f === "--files") { files = argv.slice(i + 1); i = argv.length; }
    else return null;
  }
  if (legacyBootstrap && !legacyFull) return null;
  if (files !== undefined) {
    if (files.length === 0 || step !== "node-tests" || lane !== "all" || base !== undefined || legacyFull) return null;
    tier ??= "mr";
  }
  if (tier !== undefined && (legacyFull || legacyBootstrap)) return null;
  if (tier === undefined) {
    tier = legacyBootstrap ? "daily" : legacyFull ? "mr" : "check";
  }
  if (!["check", "mr", "daily", "release", "windows-e2e"].includes(tier)) return null;
  if (!["all", "core", "lapis"].includes(lane)) return null;
  if (hostOnly && (tier === "daily" || tier === "release")) {
    console.error(`gates: --tier ${tier} cannot be used with --host-only`);
    return null;
  }
  if (base !== undefined && (tier === "daily" || tier === "release")) {
    console.error(`gates: --tier ${tier} must run in full and cannot be used with --changed`);
    return null;
  }
  if (json && !explain) return null;
  // a suite's id stands for its step; a part of node-tests also says which files
  const suite = suiteById(step);
  if (suite) step = suite.step;
  if (suite && suite.files && step === "node-tests" && files !== undefined) return null;
  if (shard !== undefined && (files !== undefined || !SUITES.some(row => row.step === step && row.shards > 1))) return null;
  return { tier, lane, changedBase: base, step, suite, files, legacyFull, legacyBootstrap, hostOnly, explain, shard, json };
}

const cli = ratchetOnly ? { tier: "check", lane: "all", changedBase: undefined, step: undefined, legacyFull: false, legacyBootstrap: false, hostOnly: false, explain: false } : parseCliFlags(flags);
if (!cli) {
  console.error(USAGE);
  process.exit(2);
}

const { tier, lane, changedBase, step: onlyStep, suite: onlySuite, files: namedFiles, hostOnly, explain, shard, json } = cli;
const inSuite = onlySuite?.step === "node-tests" ? file => onlySuite.files.test(file) : () => true;
let onlyFiles;
try { onlyFiles = namedFiles && selectedTests(root, namedFiles); } catch (e) {
  console.error(`gates --files: ${e.message}`);
  process.exit(2);
}
const isHeavyTier = tier !== "check" && tier !== "windows-e2e";
const budget = Number(process.env.LITH_MAX_JOBS || (isHeavyTier ? Math.min(16, capacity ?? 4) : 4));

let impact;
let changedInfo;
if (changedBase !== undefined) {
  try {
    changedInfo = changedFiles(REPO_ROOT, changedBase);
    // what tools/gates/built.mjs found between the builds of a base and of this checkout; it holds for that base only
    const verdict = process.env.LITH_BUILD_VERDICT ? JSON.parse(readFileSync(process.env.LITH_BUILD_VERDICT, "utf8")) : undefined;
    impact = analyzeImpact(changedInfo.files, root, changedInfo.mergeBase, verdict?.base === changedInfo.mergeBase ? verdict : undefined);
    console.log(`--changed ${changedBase}: merge base ${changedInfo.mergeBase.slice(0, 12)}, ${changedInfo.files.length} changed files; ` +
      `affected packages ${impact.fullFallback ? "all" : impact.affectedPackages.size}, affected crates ${impact.fullFallback ? "all" : impact.affectedCrates.size}`);
    if (impact.fullFallback) console.log(`cannot tell which gates are unaffected, running all: ${impact.fallbackReason}`);
  } catch (e) {
    console.error(`gates --changed: cannot compute the set of changes (${e.message})`);
    process.exit(2);
  }
}

const named = (gateName, fn) => Object.assign((...a) => fn(...a), { gateName });

function scoped(kind, name, gate) {
  const d = impact?.domains[kind];
  if (d !== undefined && !d.run) return { name, ok: true, pathSkipped: true, why: d.why };
  return typeof gate === "function" ? named(name, gate) : gate;
}

function laneScoped(targetLane, name, gate) {
  if (lane !== "all" && lane !== targetLane) {
    return { name, ok: true, tierSkipped: true, why: `--lane ${lane} skips the ${targetLane} line` };
  }
  return typeof gate === "function" && !gate.gateName ? named(name, gate) : gate;
}

const hostTriple = targetOfHost(process.platform, process.arch);

function filterNodeFiles(relFiles) {
  if (onlyFiles) return relFiles.filter(rel => onlyFiles.has(rel));
  return relFiles.filter(rel => inSuite(rel) && nodeFileInScope(rel, lane, impact));
}

// Every file must report its own summary, and every skip needs a reason this host accounts for (tools/gates/test-results.mjs):
// a file that crashes before its tests run, or runs none, fails the step instead of vanishing from it.
function nodeFiles(name, relFiles, workers, extraEnv = {}, pattern, limitMs) {
  const r = runNodeFiles(root, relFiles, { workers, env: extraEnv, pattern, limitMs });
  if (r.error) return { name, ok: false, why: `cannot run node: ${r.error.message}` };
  const reds = redsText(r.reds);
  return { name, ok: r.status === 0, status: r.status, why: `exit code ${r.status}${reds ? `; ${reds}` : ""}`, notRunTests: r.notRun };
}

// The per-file limit only stops a hang: the whole differential and aliased-value matrices are one file each and take far longer
// than a file of node-tests (fe-differential: 22 min on a loaded machine).
const WHOLE = 3 * 60 * 60_000;

/** Tests not run, in the summary line: they neither pass nor look as if they had run. */
function notRunText(n) {
  if (!n) return "";
  const kinds = [["platform not applicable", n.platform], ["missing environment", n.environment], ["missing browser", n.browser], ["benchmark run by hand", n.benchmark]].filter(([, count]) => count > 0);
  if (kinds.length === 0) return "";
  const total = kinds.reduce((sum, [, count]) => sum + count, 0);
  return `; NOT RUN ${total} tests (${kinds.map(k => k.join(" ")).join(", ")})${n.files > 0 ? `, ${n.files} files entirely not run` : ""}`;
}

let lapisPackagesBuilt = false;
/** Builds the Lapis packages once. Their generated sources enter the stamp of the native lith, so they have to exist before it is built. */
function lapisPackages(gate) {
  if (lapisPackagesBuilt || outputsBuilt(root)) return;
  const built = run(gate, process.execPath, [join(root, "tools/build/package-outputs.mjs")]);
  if (!built.ok) return built;
  lapisPackagesBuilt = true;
}

/** Builds the native lith unless it is that of the checkout; costs a look at the times of its inputs when it is. */
function currentLith() {
  if (!hostTriple || process.env.LITH_STALE_ARCHIVES === "fail") return;
  const built = run("node-tests", process.execPath, ["--no-warnings", join(root, "tools/lib/native-lith.mjs")]);
  if (!built.ok) return built;
}

function nodeTests({ workers }) {
  if (!onlyFiles) {
    const shardsErr = atWidth(workers, ensureShardsIfNeeded);
    if (shardsErr) return shardsErr;
  }
  const gen = run("node-tests", process.execPath, [join(root, "tools/gen.mjs"), "--only", "rt,dts"]);
  if (!gen.ok) return { ...gen, why: `tools/gen.mjs --only rt,dts: ${gen.why}` };

  const plan = nodePlan(root);
  let rest = filterNodeFiles(plan["node-tests"]);
  let watch = filterNodeFiles(plan["node-watch"]), alone = filterNodeFiles(plan["node-serial"]);
  if (shard) {
    const times = JSON.parse(readFileSync(join(root, "tools/gates/test-times.json"), "utf8"));
    const mine = new Set(shardGroups([{ files: rest }, { files: watch }, { files: alone, alone: true }], timeWeights(times), shard));
    [rest, watch, alone] = [rest, watch, alone].map(group => group.filter(file => mine.has(file)));
  }
  const files = [...rest, ...watch, ...alone];
  if (files.length === 0) return !onlyFiles && impact && !impact.fullFallback
    ? { name: "node-tests", ok: true, pathSkipped: true, why: "no affected Node test suite" }
    : { name: "node-tests", ok: false, why: "no Node test file selected" };

  const lith = needsLith(files);
  if (!onlyFiles || lith || files.some(needsLapisDist)) {
    // Programs of the compiler's tests use them too. Their declarations are read out of the shards, which a fresh checkout does not have.
    // All of it before the first file, and with every core of the step: a test that needs it would build it with one job
    const failed = atWidth(workers, () => ensureShardsIfNeeded() ?? lapisPackages("node-tests") ?? (lith ? currentLith() : undefined));
    if (failed) return failed;
  }
  if (files.some(needsLapisDist)) {
    // These import the archive-derived lapis declarations: the UI fixture (and lapis-primitives/dist), the editor's native tests,
    // the camera's preview contract, and Writer over the Web editor and the SQLite driver its Node tests use.
    for (const project of LAPIS_PROJECTS) {
      const types = run("node-tests", process.execPath, [tscBin, "-p", project]);
      if (!types.ok) return types;
    }
  }

  // Each group also runs after a red one: a known red there must not hide that the others never ran.
  const results = [["parallel group", rest, workers, {}], ["watch group", watch, workers, {}]]
    .filter(([, group]) => group.length > 0).map(([name, group, width, env]) => [name, nodeFiles("node-tests", group, width, env)]);
  if (alone.length > 0) {
    // One file at a time; hand the full pinned lease width to the checker / compiler workers.
    results.push(["serial group", nodeFiles("node-tests", alone, 1, widthEnv(workers))]);
  }
  const bad = results.filter(([, r]) => !r.ok), counts = results.map(([, r]) => r.notRunTests).filter(Boolean);
  const notRunTests = counts.length === 0 ? undefined : Object.fromEntries(Object.keys(counts[0]).map(k => [k, counts.reduce((n, c) => n + c[k], 0)]));
  return { ...(bad[0] ?? results[0])[1], notRunTests, why: bad.map(([name, r]) => `${name}: ${r.why}`).join("; ") };
}

function instructionRatchet() {
  const args = ["tools/bench.mjs", "--ratchet"];
  if (ratchetOnly && flags[1]) args.push("--prebuilt", resolve(flags[1]));
  const r = run("instruction-ratchet", process.execPath, args);
  return r.status === 2 ? { ...r, notRun: true, why: "NOT-RUN, see the output above" } : r;
}

const VERIFY_IR_ENV = () => ({ ...process.env, LITH_VERIFY_MIR: "1", LITH_VERIFY_HIR: "1" });

function irSpine(filter) {
  const args = ["--no-warnings", "--import", "./packages/host-node/src/ts-loader.mjs", join(root, "tools/ir-spine.mjs"), "--check"];
  if (filter) args.push("--filter", filter);
  const r = run("ir-spine", process.execPath, args, VERIFY_IR_ENV());
  return r.status === 2 ? { ...r, ok: false, notRun: true, why: "missing tools, see the output above" } : r;
}

/** The Linux cases that need a display server or desktop services: node-tests and the Cargo steps skip them. */
function linuxReal() {
  const environment = join(process.env.LITH_LINUX_DESKTOP ?? join(homedir(), "toolchains/linux-desktop"), "linux-desktop-env.sh");
  if (process.platform !== "linux" || !existsSync(environment)) return { ok: false, notRun: true, why: `NOT RUN: no ${environment} (tools/platform-env/linux-desktop.sh)` };
  // Without a set of its own the script takes the last CPUs of the machine, which are not ours
  const cpus = /^Cpus_allowed_list:\s*(\S+)/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
  return run("linux-real", "bash", ["tests/linux-env/real.sh"], { ...process.env, LITH_REAL_CPUS: cpus });
}

// The declarations of lith:native:checker are read from the checker archive, which a build of the native lith alone does not leave.
function checkerModule() {
  const shards = ensureShardsIfNeeded();
  if (shards) return shards;
  const archive = run("checker-module", process.execPath, [join(root, "tools/build/checker-archive.mjs")]);
  return archive.ok ? run("checker-module", process.execPath, [join(root, "tools/gen.mjs"), "--only", "checker-module", "--check"]) : archive;
}

/** `build` is the native compiler, by the previous generation; `gate` all three stages. */
function nativeLith(name, command) {
  const r = run(name, process.execPath, ["--no-warnings", join(root, "tools/lith-native.mjs"), command]);
  return r.why === "exit code 2" ? { ...r, ok: false, notRun: true, why: "no previous generation (LITH_BOOTSTRAP) or missing tools, see the output above" } : r;
}

function missingLake(name) {
  const probe = spawnSync("lake", ["--version"], { stdio: "ignore" });
  if (probe.error?.code !== "ENOENT") return null;
  if (hostOnly) return { name, ok: true, tierSkipped: true, why: "--host-only local exemption for the missing lake" };
  return { name, ok: false, notRun: true, why: "missing lake: this machine has no Lean; run on a machine with Lean (local development may add --host-only)" };
}

function compareTyps() {
  const skip = missingLake("compare-typs");
  if (skip) return skip;
  // It asks a program of the model, which the proofs leave behind only on the machine that ran them
  const model = spawnSync("lake", ["build", "lith-formal-gen"], { cwd: join(root, "formal"), stdio: "inherit" });
  if (model.status !== 0) return { name: "compare-typs", ok: false, why: `lake build lith-formal-gen: exit code ${model.status}` };
  const r = run("compare-typs", process.execPath, ["--no-warnings", join(root, "tools/corpus/check-corpus.mjs"), "--compare-typs"]);
  return r.why === "exit code 2" ? { ...r, ok: false, notRun: true, why: "missing tools, see the output above" } : r;
}

function corpusDev({ threads }) {
  const args = ["--no-warnings", join(root, "tools/corpus-run.mjs"), "--check", "--listed", ...(tier === "mr" ? ["--bundled"] : []), ...corpusShard(), "--jobs", String(threads)];
  const r = run("corpus-dev", process.execPath, args, VERIFY_IR_ENV());
  return r.why === "exit code 2" ? { ...r, ok: false, notRun: true, why: "missing tools, see the output above" } : r;
}

/** The seeds 1..n, or the part of them that this shard runs. */
function seedsOf(n) {
  const { index, count } = shard ?? { index: 1, count: 1 };
  return `${Math.floor(n * (index - 1) / count) + 1}..${Math.floor(n * index / count)}`;
}

const corpusShard = () => shard ? ["--shard", `${shard.index}/${shard.count}`] : [];

function corpusRelease({ threads }) {
  const r = run("corpus-release", process.execPath, ["--no-warnings", join(root, "tools/corpus-run.mjs"), "--release", "--check", "--listed", ...corpusShard(), "--jobs", String(threads)], VERIFY_IR_ENV());
  return r.why === "exit code 2" ? { ...r, ok: false, notRun: true, why: "missing tools, see the output above" } : r;
}

async function cacheVerifyCanary({ threads }) {
  const slice = "awfy/json,own/this-probes,own/wpt-streams,own/unit-migrations/mir-emit";
  const env = { ...VERIFY_IR_ENV(), LITH_CACHE_VERIFY: "1" };
  // dev and release side by side: four programs each, and neither fills the lease alone. Their output stays in one piece.
  const bad = [];
  await Promise.all([["dev"], ["release", "--release"]].map(async ([mode, ...extra]) => {
    const r = await execFileAsync(process.execPath, ["--no-warnings", join(root, "tools/corpus-run.mjs"), ...extra, "--check", "--only", slice, "--jobs", String(threads)],
      { cwd: root, env, maxBuffer: 64 << 20 }).catch(e => e);
    process.stdout.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    if (r instanceof Error) bad.push({ code: r.code, why: `${mode}: ${typeof r.code === "number" ? `exit code ${r.code}` : r.message}` });
  }));
  if (bad.length === 0) return { name: "cache-verify-canary", ok: true, why: "" };
  const notRun = bad.every(b => b.code === 2);
  return { name: "cache-verify-canary", ok: false, notRun, why: notRun ? "missing tools, see the output above" : bad.map(b => b.why).sort().join("; ") };
}

function wptCorpus(mode) {
  return () => {
    const r = run(`wpt-corpus-${mode}`, process.execPath, ["--no-warnings", join(root, "tests/wpt/temporal/run-corpus.mjs"), "--mode", mode]);
    return r.status === 2 ? { ...r, ok: false, notRun: true, why: "missing tools, see the output above" } : r;
  };
}

// Both CLI commands call installShards, including the inspector std. A scoped
// or core-only run can skip the Lapis gate, so reuse only an actual success.
let inspectorArchiveReady = false;
/** Whether the prefix has the shards of this checkout, built here or taken from a release of the same sources. */
function shardsCurrent() {
  if (!hostTriple) return false;
  const shards = join(root, "out/toolchain", hostTriple, "lib/lith", hostTriple);
  return existsSync(join(shards, "abi-manifest.json")) && existsSync(join(shards, "manifest.json")) && !shardsProblem(shards, archiveSources(root));
}
function lapisArchive() {
  const result = run("liblith-lapis", process.execPath, ["--no-warnings", join(root, "tools/lith-native.mjs"), "lapis-archive"]);
  inspectorArchiveReady = result.ok;
  return result;
}

function inspectorArchive() {
  if (inspectorArchiveReady || shardsCurrent()) return;
  const arch = run("inspect-archive", process.execPath, ["--no-warnings", join(root, "tools/lith-native.mjs"), "inspect-archive"]);
  inspectorArchiveReady = arch.ok;
  if (!arch.ok) return arch.status === 2 ? { ...arch, ok: false, notRun: true, why: "missing tools, see the output above" } : arch;
}

function ensureShardsIfNeeded() {
  if (inspectorArchiveReady || !hostTriple) return;
  if (impact && !impact.fullFallback && !impact.domains.cargo.run && !impact.domains.compiler.run && !impact.changedTests.size && !impact.corpusChanged && !impact.changedSuites.length) return;
  return inspectorArchive();
}

function inspectorE2e({ threads }) {
  const failed = inspectorArchive();
  if (failed) return failed;
  const r = inspectorSuite(threads);
  return { name: "inspector-e2e", ok: r.status === 0, status: r.status, why: r.error ? `cannot run node: ${r.error.message}` : `exit code ${r.status}`, notRunTests: r.notRun };
}

function warmCheck() {
  return inspectorArchive() ?? nodeFiles("warm-check", ["tools/test/inspector-session.test.mjs"], 1,
    { LITH_HOME: join(root, "out/toolchain", hostTriple), LITH_INSPECT_E2E: "1", LITH_WARM_CHECK_CLOCK: "1" }, "warm check");
}

function windowsE2e() {
  if (process.platform !== "win32") {
    return { name: "windows-e2e", ok: false, notRun: true, why: "runs only on a Windows host (tests/windows/*.mjs and packages/*/test/windows*.test.mjs; over SSH use tools/platform-env/winvm-interactive.ps1)" };
  }
  const dir = join(root, "tests/windows");
  if (!existsSync(dir)) return { name: "windows-e2e", ok: false, why: "missing tests/windows/" };
  const scripts = readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
  if (scripts.length === 0) return { name: "windows-e2e", ok: false, why: "no .mjs test script under tests/windows/" };
  const pkgTests = [];
  const pkgRoot = join(root, "packages");
  for (const pkg of readdirSync(pkgRoot).sort()) {
    const tdir = join(pkgRoot, pkg, "test");
    if (!existsSync(tdir)) continue;
    for (const f of readdirSync(tdir).filter((x) => /^windows.*\.test\.mjs$/.test(x)).sort()) {
      pkgTests.push(`packages/${pkg}/test/${f}`);
    }
  }
  const failed = [];
  const notRun = [];
  for (const script of scripts) {
    const label = `tests/windows/${script}`;
    console.log(`\n=== [windows-e2e] ${label} ===`);
    const r = run(label, process.execPath, ["--no-warnings", join(dir, script)]);
    if (r.ok) continue;
    if (r.status === 2) notRun.push(label);
    else failed.push(`${label} (${r.why})`);
  }
  for (const label of pkgTests) {
    console.log(`\n=== [windows-e2e] ${label} ===`);
    const r = nodeFiles(label, [label], 1);
    if (r.ok) continue;
    if (r.status === 2) notRun.push(label);
    else failed.push(`${label} (${r.why})`);
  }
  if (failed.length > 0) return { name: "windows-e2e", ok: false, why: `failed: ${failed.join(", ")}${notRun.length ? `; NOT RUN: ${notRun.join(", ")}` : ""}` };
  if (notRun.length > 0) return { name: "windows-e2e", ok: false, notRun: true, why: `NOT RUN: ${notRun.join(", ")}` };
  return { name: "windows-e2e", ok: true, why: "" };
}

function formalLean() {
  const skip = missingLake("formal-lean");
  if (skip) return skip;
  const r = spawnSync("bash", ["formal/check.sh"], { cwd: root, stdio: "inherit" });
  if (r.error) return { name: "formal-lean", ok: false, why: `cannot run bash: ${r.error.message}` };
  return { name: "formal-lean", ...gateResultOf(r.status) };
}

function cargoStepsForTier() {
  const { cargo } = discoverCargo(root);
  const crateDirToName = impact && !impact.fullFallback ? workspaceImpactGraph(root).crateDirToName : undefined;
  const steps = [];
  for (const [name, group] of Object.entries(cargo)) {
    const allLapis = group.packages.length > 0 && group.packages.every((p) => LAPIS_CRATES.has(p));
    const anyLapis = group.packages.some((p) => LAPIS_CRATES.has(p));
    const targetLane = allLapis ? "lapis" : anyLapis ? "all" : "core";
    const domain = allLapis ? "lapis" : "cargo";

    if (group.tier === "daily" && tier === "mr") {
      steps.push({ name, ok: true, tierSkipped: true, why: "needs --tier daily|release (or --full --bootstrap)" });
      continue;
    }

    const wrap = (gate) => {
      const domainScoped = scoped(domain, name, gate);
      return targetLane === "all" ? domainScoped : laneScoped(targetLane, name, domainScoped);
    };

    if (impact && !impact.fullFallback) {
      const filtered = filterCargoGroup(group, impact.affectedCrates, changedInfo.files, crateDirToName);
      if (!filtered) {
        steps.push({ name, ok: true, pathSkipped: true, why: "no affected crate" });
        continue;
      }
      steps.push(wrap(() => cargoTests(root, name, filtered)));
    } else {
      steps.push(wrap(() => cargoTests(root, name, group)));
    }
  }
  return steps;
}

/** What runs each step; which steps there are, and when, says catalogue.mjs. */
const STEPS = {
  "formal-lean": formalLean,
  "cargo-clippy": cargoClippy,
  "liblith": () => run("liblith", "cargo", ["build", "--locked", "-p", "lith-prebuild", "--profile", "lith", "--target", hostTriple, "--config", "crates/lith-prebuild/liblith.toml"]),
  "liblith-lapis": lapisArchive,
  "lith-native": () => ensureShardsIfNeeded() ?? nativeLith("lith-native", "build"),
  "internal-system": () => ensureShardsIfNeeded() ?? run("internal-system", process.execPath, [join(root, "tools/gen.mjs"), "--only", "internal-system", "--check"]),
  "checker-module": checkerModule,
  "compare-typs": compareTyps,
  "std-corpus": () => run("std-corpus", process.execPath, [join(root, "tools/corpus/std-corpus.mjs")]),
  ...Object.fromEntries(Object.keys(canaries).map(name => [name, () => nodeFiles(name, [canaryFile(name)], 1)])),
  "guard-admission": () => missingLake("guard-admission") ?? run("guard-admission", "bash", ["formal/canaries/guard.sh"]),
  "instruction-ratchet": instructionRatchet,
  "lapis-ir-audit": () => run("lapis-ir-audit", process.execPath, ["--no-warnings", join(root, "tools/lapis/lapis-ir-audit.mjs"), "--escape", "--check", "--baseline", join(root, "tools/lapis/ir-audit-baseline.json")]),
  "node-tests": nodeTests,
  "cache-verify-canary": cacheVerifyCanary,
  "corpus-dev": corpusDev,
  "wpt-corpus-dev": wptCorpus("dev"),
  "inspector-e2e": inspectorE2e,
  "corpus-release": corpusRelease,
  "wpt-corpus-release": wptCorpus("release"),
  "bootstrap": () => nativeLith("bootstrap", "gate"),
  "lapis-traces": () => run("lapis-traces", process.execPath, ["tests/lapis-probe/run-traces.mjs"]),
  "crates": () => run("crates", process.execPath, ["--no-warnings", join(root, "tools/ci/crates-try.mjs")]),
  "npm-packages": () => run("npm-packages", process.execPath, ["--no-warnings", join(root, "tools/ci/npm-try.mjs")]),
  "linux-real": linuxReal,
  "installed-lapis": () => nodeFiles("installed-lapis", nodePlan(root)["installed-lapis"], 1, {}, undefined, WHOLE),
  // nodeFiles, not a bare `node --test`: a pattern that matches nothing and a test that skips are red there
  "editor-random": () => nodeFiles("editor-random", ["packages/lapis-editor/test/engine.test.mjs"], 1,
    { LAPIS_EDITOR_SEED: String(1 + Date.now() % 2147483646), LAPIS_EDITOR_ROUNDS: tier === "release" ? "2000" : "400" }, "edited at random"),
  "embedded32": () => {
    const r = run("embedded32", "bash", ["tests/embedded32/run.sh"]);
    return r.status === 2 ? { ...r, notRun: true, why: "NOT-RUN, see the output above" } : r;
  },
  "fuzz-mir": ({ threads }) => run("fuzz-mir", process.execPath, ["--no-warnings", join(root, "tools/fuzz/fuzz-mir.mjs"), "--seeds", seedsOf(tier === "release" ? 10000 : 2000), "--jobs", String(threads)], VERIFY_IR_ENV()),
  "gc-count-ratchet": () => run("gc-count-ratchet", process.execPath, ["--no-warnings", join(root, "tools/gates/gc-count-gate.mjs")]),
  "stress-gc-sab": () => {
    console.log('stress-gc-sab: node tools/stress/stress-gc-sab.mjs --seeds 0..3');
    return run('stress-gc-sab', process.execPath, ['--no-warnings', join(root, 'tools/stress/stress-gc-sab.mjs'), '--seeds', '0..3']);
  },
  "warm-check": warmCheck,
  "hot-soak": () => run("hot-soak", process.execPath, ["--no-warnings", join(root, "tools/stress/hot-soak.mjs"), tier === "release" ? "10000" : "1000"]),
  // every value, container and way to use it after an alias has replaced it; the merge tier runs a part
  "aliased-values": () => nodeFiles("aliased-values", ["packages/compiler/test/e2e-aliased-value.test.mjs"], 1, { ALIASED_FULL: "1" }, undefined, WHOLE),
  // every form of every feature alone, in new orders each day; the log prints the seed that replays one
  "fe-differential": () => nodeFiles("fe-differential", ["packages/compiler/test/fe-incremental-differential.test.mjs"], 1,
    { LITH_DIFF_ORDERS: "8", LITH_DIFF_SEED: new Date().toISOString().slice(0, 10).replaceAll("-", "") }, undefined, WHOLE),
  // The archive check does not know the inspected standard library, a copy of packages/std
  "release-oci": () => inspectorArchive() ?? run("release-oci", process.execPath, ["tools/build/release-oci.mjs", "--check"]),
  "windows-e2e": windowsE2e,
};

const MERGE_TIERS = ["pr"], DAILY_TIERS = ["pr", "daily", "own"];
const tiersRun = { mr: MERGE_TIERS, daily: DAILY_TIERS, release: [...DAILY_TIERS, "release"] };
// "own": on machines of ours, which run the daily tier; the Windows suite is part of every heavy tier there is on Windows
const inTier = row => row.step === "windows-e2e" ? process.platform === "win32" : (tiersRun[tier] ?? []).includes(row.tier);

/** A row's step as this run takes it: left out by the lane, by what changed, or to be run. */
function gateOf(row, gate = STEPS[row.step]) {
  if (!gate) throw new Error(`gates: nothing runs the step ${row.step} of ${row.id}`);
  if (row.light) return named(row.step, gate);
  // a step that is a test file of its own also runs when that file changed
  const itself = impact?.changedSuites.some(suite => suite.step === row.step) || (row.files && [...impact?.changedTests ?? []].some(file => row.files.test(file)));
  const byChange = row.domain && !itself ? scoped(row.domain, row.step, gate) : gate;
  return row.lane ? laneScoped(row.lane, row.step, byChange) : typeof byChange === "function" ? named(row.step, byChange) : byChange;
}

function irSpineGate(row) {
  const wantCore = lane !== "lapis" && (!impact || impact.fullFallback || impact.domains.compiler.run || impact.affectedPackages.has("lapis-compiler"));
  const wantLapisOnly = lane === "lapis" && (!impact || impact.fullFallback || impact.affectedPackages.has("lapis-compiler") || impact.affectedPackages.has("i18n"));
  if (!wantCore && !wantLapisOnly) {
    return { name: row.step, ok: true, pathSkipped: true, why: lane === "lapis" ? "lapis-compiler / i18n macros unchanged" : impact.domains.compiler.why };
  }
  return named(row.step, () => irSpine(wantLapisOnly ? "10-lapis-tsx" : undefined));
}

function heavyGatesForTier() {
  if (!hostTriple) return [named(tier, () => ({ name: tier, ok: false, why: `no triple for this host: ${process.platform}-${process.arch}` }))];
  const cargo = new Map(cargoStepsForTier().map(step => [step.gateName || step.name, step]));
  const unlisted = [...cargo.keys()].filter(name => !SUITES.some(row => row.cargo && row.step === name));
  if (unlisted.length) throw new Error(`gates: cargo steps without a row in catalogue.mjs: ${unlisted.join(", ")}`);
  const steps = [], seen = new Set();
  for (const row of SUITES) {
    if (row.light || seen.has(row.step)) continue;
    seen.add(row.step);
    // the merge tier says that the bootstrap is left out
    if (row.step === "bootstrap" && tier === "mr") steps.push({ name: row.step, ok: true, tierSkipped: true, why: "needs --tier daily|release (or --full --bootstrap)" });
    else if (row.cargo) { if (cargo.has(row.step)) steps.push(cargo.get(row.step)); }
    else if (inTier(row)) steps.push(row.step === "ir-spine" ? irSpineGate(row) : gateOf(row));
  }
  return steps;
}

let cleanupIssues;
const LIGHT = {
  ...Object.fromEntries(cleanupNames.map(name => [name, () => {
    const problems = (cleanupIssues ??= checkCleanup(root))[name];
    for (const problem of problems) console.error(name + ": " + problem);
    return { name, ok: problems.length === 0, why: problems.length + " problems" };
  }])),
  "macro-keys": () => run("macro-keys", process.execPath, ["tools/lapis/gen-macro-keys.mjs", "--check"]),
  "formal-stamp": () => run("formal-stamp", process.execPath, ["formal/stamp.mjs", "--check"]),
  // (sys1): every tracked test file belongs to exactly one suite and the acceptance records match (test-files.mjs).
  "test-discovery": () => testDiscovery(root),
  "workspace-links": workspaceLinks,
  "oxlint": oxlintGate,
  "tsc": tsc,
  "docs": docs,
  "std-bindings": () => run("std-bindings", process.execPath, [join(root, "tools/codegen/std-bindings.mjs")]),
  "sab-generated": () => run("sab-generated", process.execPath, [join(root, "tools/gen.mjs"), "--only", "sab", "--check"]),
  "checker-generated": () => run("checker-generated", process.execPath, [join(root, "tools/gen.mjs"), "--only", "checker", "--check"]),
  "unsafe-boundary": () => run("unsafe-boundary", process.execPath, [join(root, "tools/gates/unsafe-boundary.mjs")]),
  "file-size": () => run("file-size", process.execPath, [join(root, "tools/gates/file-size.mjs")]),
  "rt-entries": () => run("rt-entries", process.execPath, [join(root, "tools/gates/rt-entries.mjs")]),
  "no-core-json": noCoreJson,
  "no-compiler-ffi-imports": noCompilerFfiImports,
  "boundaries": boundaries,
  "capability-platforms": capabilityPlatforms,
  "dbus-descriptions": dbusDescriptions,
  "lapis-ratchet": lapisRatchet,
  "object-isolate": objectIsolate,
  "passlist-history": passlistHistory,
  "corpus-reference": () => reference(isHeavyTier),
  "no-decl-path-parsing": noDeclPathParsing,
  "emit-abi-literals": emitAbiLiterals,
  "type-entry-parity": typeEntryParity,
  "formal-owned": formalOwned,
  "privileged-surface": privilegedSurface,
  "std-top-level-let": stdLetRatchet,
  "repo-boundary": crossRoot,
};
const lightGates = SUITES.filter(row => row.light).map(row => gateOf(row, LIGHT[row.step]));

const allGates = ratchetOnly ? [named("instruction-ratchet", instructionRatchet)] : tier === "windows-e2e" ? [named("windows-e2e", windowsE2e)] : [
  ...lightGates,
  ...(isHeavyTier ? heavyGatesForTier() : []),
];

const firstHeavy = isHeavyTier ? lightGates.length : allGates.length;
const stepNameOf = (g, idx) => {
  const name = typeof g === "object" ? g.name : g.gateName;
  if (!name) throw new Error(`gates: step #${idx + 1} is missing a gateName`);
  return name;
};

let selectedEntries = allGates.map((gate, idx) => ({ gate, light: idx < firstHeavy }));
if (onlyStep !== undefined) {
  selectedEntries = selectedEntries.filter(({ gate }, idx) => stepNameOf(gate, idx) === onlyStep);
  if (selectedEntries.length === 0) {
    console.error(`gates: --tier ${tier} has no step named ${onlyStep}`);
    process.exit(2);
  }
}
const gates = selectedEntries.map(({ gate }) => gate);

/** The suites a step stands for: their ids, for those of node-tests the ones that have a file in scope. */
function idsOf(step) {
  const rows = SUITES.filter(row => row.step === step);
  if (step !== "node-tests") return rows.map(row => row.id);
  const files = filterNodeFiles(nodeTestFiles());
  return rows.filter(row => files.some(file => row.files.test(file))).map(row => row.id);
}

function nodeTestFiles() {
  const plan = nodePlan(root);
  return [...plan["node-tests"], ...plan["node-watch"], ...plan["node-serial"]];
}

/** Of each suite the number of machines for what is in scope: its shards in the catalogue are for all of its files. */
function shardsOf(ids) {
  const weight = timeWeights(JSON.parse(readFileSync(join(root, "tools/gates/test-times.json"), "utf8")));
  const sum = files => files.reduce((total, file) => total + weight(file), 0);
  return Object.fromEntries(ids.map(id => {
    const suite = suiteById(id);
    if (suite.step !== "node-tests" || suite.shards === 1) return [id, suite.shards];
    const all = nodeTestFiles().filter(file => suite.files.test(file)), mine = filterNodeFiles(all);
    return [id, Math.max(1, Math.min(suite.shards, mine.length, Math.ceil(sum(mine) / (sum(all) / suite.shards))))];
  }));
}

/** Of each suite of node-tests how many of its files are in scope, and how many it has. */
function filesOf(ids) {
  const all = nodeTestFiles();
  return Object.fromEntries(ids.map(suiteById).filter(suite => suite.step === "node-tests").map(suite => {
    const files = all.filter(file => suite.files.test(file));
    return [suite.id, [filterNodeFiles(files).length, files.length]];
  }));
}

if (explain && json) {
  console.log(JSON.stringify({ tier, steps: gates.map((g, idx) => {
    const name = typeof g === "object" ? g.name : stepNameOf(g, idx);
    return typeof g === "object" ? { name, ids: idsOf(name), run: false, why: g.why }
      : { name, ids: idsOf(name), run: true, shards: shardsOf(idsOf(name)), files: filesOf(idsOf(name)) };
  }) }));
  process.exit(0);
}

if (explain) {
  console.log(`\n[gates --explain] tier=${tier} lane=${lane} changed=${changedBase ?? "(no pruning / full)"}${onlyStep ? ` step=${onlyStep}` : ""} hostOnly=${hostOnly}`);
  if (impact) {
    console.log(`  fullFallback : ${impact.fullFallback}${impact.fallbackReason ? ` (${impact.fallbackReason})` : ""}`);
    console.log(`  docsOnly     : ${impact.docsOnly}`);
    console.log(`  packages(${impact.affectedPackages.size}) : ${[...impact.affectedPackages].sort().join(", ") || "(none)"}`);
    console.log(`  crates(${impact.affectedCrates.size})   : ${[...impact.affectedCrates].sort().join(", ") || "(none)"}`);
    for (const [k, v] of Object.entries(impact.domains)) {
      console.log(`  domain:${k.padEnd(9)} -> ${v.run ? "RUN " : "SKIP"} (${v.why})`);
    }
  }
  if (onlyFiles) {
    const plan = nodePlan(root);
    console.log(`  files        : parallel ${filterNodeFiles(plan["node-tests"]).join(" ") || "(none)"}; watch ${filterNodeFiles(plan["node-watch"]).join(" ") || "(none)"}; serial ${filterNodeFiles(plan["node-serial"]).join(" ") || "(none)"}`);
  }
  console.log(`\n  planned steps (${gates.length}):`);
  gates.forEach((g, idx) => {
    if (typeof g === "object") {
      console.log(`    ${String(idx + 1).padStart(2)}. SKIP  ${g.name} (${g.why})`);
    } else {
      console.log(`    ${String(idx + 1).padStart(2)}. RUN   ${stepNameOf(g, idx)}  [${idsOf(stepNameOf(g, idx)).join(" ")}]`);
    }
  });
  process.exit(0);
}

async function timed({ gate, light }, index) {
  if (gate.pathSkipped || gate.tierSkipped) return gate;
  const requested = performance.now();
  const rawName = stepNameOf(gate, index);
  // A step that throws, or whose lease cannot be taken or given back, is a red step. The others and the summary still run.
  let lease, r, t0 = requested, cpu0;
  try {
    lease = admitGateStep(rawName, { budget, light });
    t0 = performance.now();
    cpu0 = childCpuSeconds();
    // Before the first step that links programs. The steps in front of it build the archives or need none.
    if (!light && !/^(formal-|guard-admission|cargo-|liblith|embedded32)/.test(rawName)) atWidth(lease.workers * lease.threads || budget, () => ensureArchives(root));
    r = await gate(lease);
  } catch (e) {
    console.error(e);
    r = { ok: false, why: `the step threw: ${e.message}` };
  }
  const cpu1 = childCpuSeconds();
  const wallSeconds = (performance.now() - t0) / 1000;
  try { lease?.release(); } catch (e) {
    console.error(e);
    r = { ...r, ok: false, notRun: false, pending: undefined, why: `${r.ok ? "" : `${r.why}; `}returning the lease failed: ${e.message}` };
  }
  const result = { ...r, name: r.name || rawName, admissionSeconds: (t0 - requested) / 1000, wallSeconds, cpuSeconds: cpu0 === undefined || cpu1 === undefined ? undefined : cpu1 - cpu0 };
  if (isHeavyTier) console.error(`[gates] ${new Date().toISOString()} ${index + 1}/${gates.length} ${result.name} ${formatCost(result)}`);
  return result;
}

const results = [];
for (const [index, entry] of selectedEntries.entries()) results.push(await timed(entry, index));
console.log(`\ngate summary (tier=${tier}, lane=${lane}${onlyStep ? `, step=${onlyStep}` : ""}${onlyFiles ? `, only the ${onlyFiles.size} given files` : ""})`);
for (const r of results) {
  if (r.pending) console.log(`${r.ok ? "" : "FAIL  "}${r.name}  PENDING: ${r.pending}`);
  else if (r.pathSkipped) console.log(`NOT RUN (unaffected path)  ${r.name} (${r.why})`);
  else if (r.tierSkipped) console.log(`NOT RUN (${r.why})  ${r.name}`);
  else console.log(`${r.ok ? 'PASS' : r.notRun ? 'NOT RUN' : 'FAIL'}  ${r.name}  ${formatCost(r)}${r.ok ? '' : ` (${r.why})`}${notRunText(r.notRunTests)}`);
}
const failures = results.filter(r => !r.ok);
process.exit(!failures.length ? 0 : failures.every(r => r.notRun) ? 2 : 1);

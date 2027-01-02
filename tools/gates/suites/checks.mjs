// The checks that compile nothing. They run for every change, so nobody asks what they read. The types that a module imports and
// does not load count for `tsc` alone, which reads all of them here.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { archiveSources, shardsProblem } from "../../build/liblith-cas.mjs";
import { toolchain } from "../../lib/toolchain.mjs";
import { passListHistory } from "../../corpus/passlist.mjs";
import { checkBoundaries } from "../boundaries.mjs";
import { checkCapabilityPlatforms } from "../capability-platforms.mjs";
import { checkCleanup, cleanupNames } from "../cleanup.mjs";
import { checkDbusDescriptions } from "../dbus-descriptions.mjs";
import { brokenLinks, linksOf, mdFiles, missingDocs } from "../docs-files.mjs";
import { checkEmitAbiLiterals } from "../emit-abi-literals.mjs";
import { ISOLATE_ENTRIES, OBJECT_DIR, objectIsolateReport } from "../object-isolate.mjs";
import { lapisHits, ratchetReport, walkFiles } from "../ratchet.mjs";
import { crossRootEscapes } from "../repo-boundary.mjs";
import { mergeBase } from "../change.mjs";
import { stripTsComments } from "../lex-strip.mjs";
import { linksUnbuilt, unfollowed, unread } from "../scope.mjs";
import {
  checkCoreJsonExemptList, checkFormalOwned, checkNoCompilerFfiImports, checkNoCoreJson, checkTypeEntryParity,
  letRatchet, snapshotSurface, sourceFiles, surfaceDiff, topLevelLets, topLevelMutableSlots,
} from "../surface.mjs";
import { testDiscovery } from "../test-files.mjs";
import { macrosInWebGraph } from "../web-graph.mjs";
import { root, run } from "./shared.mjs";

const execFileAsync = promisify(execFile);

/** A check that lists what is wrong. */
const lists = (find, what = "problems") => () => {
  const problems = find(root);
  for (const problem of problems) console.error(problem);
  return { ok: problems.length === 0, why: `${problems.length} ${what}` };
};
/** What a build makes is what git ignores: a fresh checkout does not have it yet. */
function webGraph(root) {
  const packages = readdirSync(join(root, "packages")).map(name => join(root, "packages", name));
  const { found, unbuilt } = macrosInWebGraph(root, packages, file => spawnSync("git", ["check-ignore", "-q", file], { cwd: root }).status === 0);
  for (const file of unbuilt) console.log(`web-graph: ${file} is not built yet, so nobody looked into it`);
  return found;
}
const node = (file, ...args) => () => run(process.execPath, [join(root, file), ...args]);

function workspaceLinks() {
  const fix = 'run pnpm install --frozen-lockfile --offline at the root of this checkout (do not link node_modules to another checkout)';
  const problems = [];
  const nm = join(root, 'node_modules');
  if (!existsSync(nm)) problems.push('missing node_modules');
  else if (!realpathSync(nm).startsWith(realpathSync(root) + '/')) problems.push(`node_modules points into another checkout (${realpathSync(nm)})`);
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
  return { ok: problems.length === 0, why: problems.length === 0 ? '' : `${problems.length} problems; ${fix}` };
}

// Sub-second AST linter over all .ts and .mjs files in packages/ and tools/.
function oxlintGate() {
  const bin = join(root, 'node_modules/.bin/oxlint');
  if (!existsSync(bin)) return { ok: false, why: `missing ${relative(root, bin)}; run pnpm install first` };
  return run(bin, ['packages', 'tools']);
}

// Packages whose tsconfig requires prebuilt native Lapis / db-archive declarations (checked during package build in heavy tiers)
// or are base config / internal std raw sources covered by std-corpus & tsconfig.declarations.json.
const ARCHIVE_BOUND_TSCONFIGS = new Set(['tsconfig', 'std', 'camera', 'db', 'lapis', 'lapis-editor', 'lapis-primitives', 'lapis-kit', 'i18n', 'window']);

// packages/std/src does not type check as a whole (its own classes meet the DOM's in the declarations), so only its
// declarations are a project below. A name that does not exist, or a type used as a value, is wrong either way: lith
// refuses every program that reaches such a module. This says so before anything is built.
const UNBOUND_NAMES = /error TS(?:2304|2305|2307|2552|2693|2724):/;
const tscBin = join(root, 'node_modules/typescript7/bin/tsc');
async function tsc({ threads }) {
  if (!existsSync(tscBin)) return { ok: false, why: `missing ${relative(root, tscBin)}; run pnpm install first` };
  const gen = run(process.execPath, [join(root, 'tools/gen.mjs'), '--only', 'rt,dts']);
  if (!gen.ok) return { ...gen, why: `tools/gen.mjs --only rt,dts: ${gen.why}` };
  const styleGen = run(process.execPath, [join(root, 'tools/lapis/gen-style-fields.mjs')]);
  if (!styleGen.ok) return { ...styleGen, why: `tools/lapis/gen-style-fields.mjs: ${styleGen.why}` };

  const projects = ['tsconfig.json', 'tsconfig.erasable.json', 'tsconfig.hosts.json', 'tsconfig.hosts-web.json', 'packages/std/tsconfig.declarations.json', 'packages/std/macros/tsconfig.json'];
  for (const pkg of readdirSync(join(root, 'packages')).sort()) {
    if (ARCHIVE_BOUND_TSCONFIGS.has(pkg)) continue;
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
  const std = 'packages/std/tsconfig.json';
  const sources = await execFileAsync(process.execPath, [tscBin, '-p', std, '--noEmit'], { cwd: root, maxBuffer: 64 << 20 }).catch(e => e);
  const unbound = (sources.stdout ?? '').split('\n').filter(line => UNBOUND_NAMES.test(line));
  for (const line of unbound) console.error(line);
  // 2: tsc ran and reported; anything else than that or success means that it did not check.
  if (sources instanceof Error && sources.code !== 2) failed.push(`${std}: ${sources.message}`);
  if (unbound.length > 0) failed.push(`${std}: ${unbound.length} names that bind to nothing`);
  return { ok: failed.length === 0, why: failed.sort().join('; ') };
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
  return { ok: problems.length === 0, why: `${problems.length} problems` };
}

function typeEntryParity() {
  const problems = checkTypeEntryParity(
    readFileSync(join(root, 'packages/compiler/src/hir/types/types.ts'), 'utf8'),
    readFileSync(join(root, 'formal/LithFormal/EngineTypes/TypeEntry.lean'), 'utf8'),
  );
  for (const p of problems) console.error(p);
  return { ok: problems.length === 0, why: `${problems.length} problems` };
}

function lapisRatchet() {
  try {
    const r = ratchetReport('lapis-ratchet', lapisHits(root), {});
    for (const p of r.problems) console.error(`${p} (the driver and host must not know Lapis)`);
    console.log(`lapis-ratchet: ${r.total} hit(s) in ${r.files} file(s) (must be 0)`);
    return { ok: r.problems.length === 0, why: `${r.problems.length} problems; ${r.total} existing` };
  } catch (e) { return { ok: false, why: e.message }; }
}

function objectIsolate() {
  try {
    const dir = join(root, OBJECT_DIR);
    const files = new Map(walkFiles(dir, n => n.endsWith('.rs')).map(f => [relative(root, f), readFileSync(f, 'utf8')]));
    for (const path of ISOLATE_ENTRIES) files.set(path, readFileSync(join(root, path), 'utf8'));
    const r = objectIsolateReport(files, {});
    for (const p of r.problems) console.error(p);
    console.log(`object-isolate: ${r.total} isolate::current read(s) in object/, reflection and output (must be 0)`);
    return { ok: r.problems.length === 0, why: `${r.problems.length} problems; ${r.total} existing` };
  } catch (e) { return { ok: false, why: e.message }; }
}

function passlistHistory({ changedBase }) {
  let base;
  try { base = mergeBase(root, changedBase); } catch (e) {
    return { ok: false, notRun: true, why: `cannot find the merge base (${e.message})` };
  }
  const { since, problems } = passListHistory(root, base);
  console.log(`passlist-history merge base: ${since}`);
  for (const p of problems) console.error(p);
  return { ok: problems.length === 0, why: `${problems.length} unrecorded removals` };
}

function reference({ tier, changedBase }) {
  const args = [join(root, 'tools/corpus/reference.mjs'), '--check', ...(tier !== 'check' ? ['--node', '--base', changedBase ?? 'origin/main'] : [])];
  return run(process.execPath, args);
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
      const lines = stripTsComments(readFileSync(p, 'utf8')).split('\n');
      lines.forEach((line, i) => {
        for (const [re, what] of DECL_PATH_RULES) if (re.test(line)) problems.push(`${relative(root, p)}:${i + 1}: ${what}`);
      });
    }
  };
  walk(join(root, 'packages/compiler/src'));
  for (const p of problems) console.error(p);
  return { ok: problems.length === 0, why: `${problems.length} problems` };
}

function privilegedSurface() {
  try {
    const expected = JSON.parse(readFileSync(join(root, 'tools/gates/privileged-surface.json'), 'utf8'));
    const differences = surfaceDiff(expected, snapshotSurface());
    for (const difference of differences) console.error(difference);
    return { ok: differences.length === 0, why: 'Review and update tools/gates/privileged-surface.json in the same commit' };
  } catch (e) { return { ok: false, why: e.message }; }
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
    // 22nd and 23rd: one word for the job that runs, written for each job, and the reader of it that the job runner installs in errors.ts
    const letResult = letRatchet(counts.lets, JSON.parse(readFileSync(join(root, 'tools/gates/std-let-baseline.json'), 'utf8')));
    const mutableResult = letRatchet(counts.mutable, JSON.parse(readFileSync(join(root, 'tools/gates/std-mutable-baseline.json'), 'utf8')), 'std-mutable-baseline.json');
    if (letResult.hint) console.log(letResult.hint);
    if (mutableResult.hint) console.log(mutableResult.hint);
    return { ok: letResult.ok && mutableResult.ok, why: `${letResult.why}; mutable slots: ${mutableResult.why}` };
  } catch (e) { return { ok: false, why: e.message }; }
}

/** packages/std/internal-system.d.ts is made of the runtime's archive, which this tier does not build. */
function systemDeclarations() {
  const { triple, libDir } = toolchain(), stale = existsSync(join(libDir, "manifest.json")) ? shardsProblem(libDir, archiveSources(root), { lapis: true }) : `no runtime archive for ${triple}`;
  if (stale) return { ok: true, leftOut: `packages/std/internal-system.d.ts is not compared, ${stale}; node tools/lith-native.mjs build` };
  return node("tools/gen.mjs", "--only", "internal-system", "--check")();
}

let cleanup;
export const suites = Object.fromEntries(Object.entries({
  ...Object.fromEntries(cleanupNames.map(name => [name, lists(() => (cleanup ??= checkCleanup(root))[name])])),
  "formal-stamp": node("formal/stamp.mjs", "--check"),
  "test-discovery": () => testDiscovery(root),
  "inputs": lists(() => [...linksUnbuilt().map(({ suite, file }) => `${file}: it links programs, and its suite ${suite} does not need the runtime (tools/gates/catalogue.mjs)`), ...unread().map(file => `${file}: no suite reads it. Let one name it, or say in tools/gates/scope.mjs that nobody does`),
    ...unfollowed().map(({ file, path }) => `${file}: only the start of a path is known, ${path || "the whole repository"}. Write more of it in one piece, or say in tools/gates/inputs.mjs what it means`)]),
  "workspace-links": workspaceLinks,
  "oxlint": oxlintGate,
  "tsc": tsc,
  "docs": docs,
  "std-bindings": node("tools/codegen/std-bindings.mjs"),
  "system-declarations": systemDeclarations,
  "sab-generated": node("tools/gen.mjs", "--only", "sab,lapis-wire", "--check"),
  "checker-generated": node("tools/gen.mjs", "--only", "checker", "--check"),
  "unsafe-boundary": node("tools/gates/unsafe-boundary.mjs"),
  "file-size": node("tools/gates/file-size.mjs"),
  "rt-entries": node("tools/gates/rt-entries.mjs"),
  "no-core-json": lists(root => [...checkNoCoreJson(root), ...checkCoreJsonExemptList(root)]),
  "web-graph": lists(webGraph),
  "no-compiler-ffi-imports": lists(checkNoCompilerFfiImports),
  "boundaries": lists(checkBoundaries),
  "capability-platforms": lists(checkCapabilityPlatforms),
  "dbus-descriptions": lists(checkDbusDescriptions),
  "lapis-ratchet": lapisRatchet,
  "object-isolate": objectIsolate,
  "passlist-history": passlistHistory,
  "corpus-reference": reference,
  "no-decl-path-parsing": noDeclPathParsing,
  "emit-abi-literals": lists(checkEmitAbiLiterals),
  "type-entry-parity": typeEntryParity,
  "formal-owned": lists(checkFormalOwned),
  "privileged-surface": privilegedSurface,
  "std-top-level-let": stdLetRatchet,
  "repo-boundary": lists(crossRootEscapes, "relative imports leave the repository"),
}).map(([name, body]) => ["check/" + name, body]));

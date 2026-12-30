#!/usr/bin/env node
// Path and dependency graph based classification of gates (coarse buckets + domain routing + reverse dependency closure of packages / crates).
// Only for incremental MR checks; the full MR / daily / release runs before merging never pass --changed.
//
//   node tools/gates/scope.mjs <cargo|tests|release|formal|types|compiler|std-wpt|lapis|inspect> --changed <base>
//     Exit code 0: this class of gates must run (prints the reason: the first file hit); 3: unaffected path, prints "NOT RUN (unaffected path)"; 2: the change set cannot be computed (no guessing).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTsComments } from "./lex-strip.mjs";
import { SOURCE_DIRS } from "../build/native-stamp.mjs";
import { readByProofs, readByTypes } from "./reads.mjs";
import { baseDependents, basePackages, changedSuites, lockChanges } from "./base.mjs";

/** The repository. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const CARGO_PREFIXES = ["crates/", ".cargo/"];
/** Files outside crates/ that crate sources include_str! / include_bytes! → the crate reading them (checked by a scan in gates-scope.test.mjs). */
const CRATE_INPUTS = new Map([
  // crates/lith-intl/tests/collator_ascii.rs: the comparison of std's ASCII collation table with ICU4X is a cargo test
  ["packages/std/src/intl/text.ts", "lith-intl"],
  // crates/lapis/src/gesture_tests.rs: the drag decision table shared by T0 and TS
  ["packages/lapis/test/fixtures/gesture-cases.json", "lapis"],
  // crates/lapis-edit/src/filter.rs: the input mask decision table shared with TS
  ["packages/lapis/test/fixtures/mask-cases.tsv", "lapis-edit"],
  ["packages/lapis/test/fixtures/mask-edits.tsv", "lapis-edit"],
  ["packages/lapis/test/fixtures/charset-cases.tsv", "lapis-edit"],
  // crates/lith-abi/tests/manifest.rs: the runtime layout hash recorded by the compiler must equal the one build.rs generates
  ["packages/compiler/src/driver/toolchain/layout-hash.gen.ts", "lith-abi"],
]);
const CARGO_FILES = new Set([
  "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "clippy.toml",
  ...CRATE_INPUTS.keys(),
]);

const RELEASE_PREFIXES = [
  "packages/compiler/src/mir/",
  "packages/compiler/src/emit/",
  "packages/compiler/src/driver/",
  "packages/compiler/src/hir/",
  "packages/llvm/",
  "packages/host-node/",
  "packages/host-native/",
  "packages/std/",
  "packages/db/",
  "packages/lapis",
  "packages/i18n/",
  "crates/",
  ".cargo/",
  "tests/",
  "tools/",
];
const RELEASE_FILES = new Set([
  ...CARGO_FILES, "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
]);

const INFRA_FILES = new Set([
  "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "clippy.toml",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".oxlintrc.json",
  "tsconfig.json", "tsconfig.subset.json", "tsconfig.erasable.json", "tsconfig.hosts.json", "tsconfig.hosts-web.json",
  "tools/gates.mjs", "tools/lith-native.mjs", "tools/gen.mjs",
]);

export const LAPIS_PACKAGE_DIRS = new Set(["lapis", "lapis-compiler", "lapis-primitives", "lapis-kit", "lapis-capability-types", "i18n", "os-tester"]);
export const LAPIS_CRATE_DIRS = new Set(["lapis", "lapis-gpu", "lapis-path", "lapis-edit", "lapis-host", "lapis-os-tester"]);
/**
 * What every program is built with: the packages that the build of lith reads, and those that the support code of the compiler's
 * tests imports. Tests of any package build programs, so a change of one of these can turn any of them red.
 */
const COMPILER_PACKAGE_DIRS = new Set([...SOURCE_DIRS, ...readdirSync(join(REPO_ROOT, "packages/compiler/test/support"))
  .flatMap(file => [...readFileSync(join(REPO_ROOT, "packages/compiler/test/support", file), "utf8").matchAll(/["'](?:\.\.\/){3}([a-z0-9-]+)\//g)].map(m => "packages/" + m[1]))]
  .flatMap(dir => /^packages\/([^/]+)/.exec(dir)?.[1] ?? []));
/** Parts of tools/ that no build and no test outside tools/ reads (gates-scope-base.test.mjs checks that none imports them). */
export const TOOLS_APART = ["tools/test/", "tools/ci/", "tools/ext-source/", "tests/ext/"];

/**
 * A test file of a package or of the tools. No build reads it, so a change of it affects itself and the tests that import it.
 */
export function isTestFile(p) {
  return /^(?:packages\/[^/]+\/test|tools\/test)\/.*\.test\.mjs$/.test(p);
}

/** A program of the trace corpus or a module of one. */
const isCorpusPath = p => p.startsWith("tests/trace/");
// How a test reaches the corpus: by its directory, or through the tools that run it
const CORPUS_RE = /tests\/trace|["'`]trace["'`]|corpus-run|tools\/corpus/;
const corpusReaders = new Map();

/** Whether a module, or one that it imports from its own tree, names the corpus. */
export function readsCorpus(rel, seen = new Set()) {
  if (corpusReaders.has(rel)) return corpusReaders.get(rel);
  seen.add(rel);
  const file = join(REPO_ROOT, rel);
  if (!existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  const reads = CORPUS_RE.test(text) || [...text.matchAll(IMPORT_RE)].some(m => {
    const next = relative(REPO_ROOT, resolve(dirname(file), m[1])).split(sep).join("/");
    return CORPUS_RE.test(next) || (/(?:^|\/)test\//.test(next) && !seen.has(next) && readsCorpus(next, seen));
  });
  if (reads || seen.size === 1) corpusReaders.set(rel, reads);
  return reads;
}

/** What tests read beside the sources of packages: their helpers and data, and the examples. The corpus has its own readers. */
const isSupportPath = p => /^(?:tests\/(?!trace\/)|examples\/|packages\/[^/]+\/test(?:-support)?\/)/.test(p);
/** A directory of such files, in which an import is followed further. */
const SUPPORT_DIR = /(?:^|\/)(?:tests?|test-support|examples)\//;

/** Whether a module imports one of `files`, itself or through what it imports from its own tree. */
function importsOneOf(rel, files, seen = new Set()) {
  seen.add(rel);
  const file = join(REPO_ROOT, rel);
  return existsSync(file) && [...readFileSync(file, "utf8").matchAll(IMPORT_RE)].some(m => {
    const next = relative(REPO_ROOT, resolve(dirname(file), m[1])).split(sep).join("/");
    return files.has(next) || (SUPPORT_DIR.test(next) && !seen.has(next) && importsOneOf(next, files, seen));
  });
}

/** Whether a test file, or one that it imports from its own tree, contains one of `words`. */
function mentions(rel, words, seen = new Set()) {
  seen.add(rel);
  const file = join(REPO_ROOT, rel);
  if (!words.length || !existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  return words.some(word => text.includes(word)) || [...text.matchAll(IMPORT_RE)].some(m => {
    const next = relative(REPO_ROOT, resolve(dirname(file), m[1])).split(sep).join("/");
    return SUPPORT_DIR.test(next) && !seen.has(next) && mentions(next, words, seen);
  });
}

export function nodeFileInScope(rel, lane, impact) {
  // selected for what it is, imports or reads, whether or not its package is affected
  const selected = impact !== undefined && (impact.changedTests.has(rel) || (impact.changedSupport.size > 0 && importsOneOf(rel, impact.changedSupport)) || (impact.corpusChanged && readsCorpus(rel)) ||
    impact.changedSuites.some(suite => suite.files && new RegExp(suite.files).test(rel)) || mentions(rel, impact.mentioned) ||
    impact.programPackages.has(rel.split("/")[1]));
  if (rel.startsWith("packages/")) {
    const pkg = rel.split("/")[1];
    if (lane === "core" && LAPIS_PACKAGE_DIRS.has(pkg)) return false;
    if (lane === "lapis" && !LAPIS_PACKAGE_DIRS.has(pkg) && ["compiler", "llvm", "host-node", "host-native", "std"].includes(pkg)) return false;
    return !impact || impact.fullFallback || selected || impact.affectedPackages.has(pkg);
  }
  // A test outside packages/ also runs when a package it imports is affected.
  const imports = () => [...readFileSync(join(REPO_ROOT, rel), "utf8").matchAll(IMPORT_RE)]
    // the product sources only: a host triple or a test helper is not what such a test checks
    .some((m) => impact.affectedPackages.has(/\/packages\/([^/]+)\/src\/(?!util\/)/.exec(m[1])?.[1]));
  return lane !== "lapis" && (!impact || impact.fullFallback || impact.toolsChanged || selected || imports());
}

export const LAPIS_PROJECTS = ["packages/lapis/test/ui/tsconfig.json", "packages/lapis-editor/tsconfig.json", "packages/camera/tsconfig.json"];

export function needsLapisDist(rel) {
  const pkg = rel.startsWith("packages/") ? rel.split("/")[1] : "";
  return LAPIS_PACKAGE_DIRS.has(pkg) || pkg === "loro" || LAPIS_PROJECTS.some(project => rel.startsWith(dirname(project) + "/")) ||
    rel.includes("e2e-app-lapis") || rel.includes("e2e-lapis");
}

// Cargo does not know which JS packages exercise a native component.
const CRATE_TO_PACKAGES = new Map();
for (const name of ["lith", "lith-core", "lith-core-napi", "lith-runtime", "lith-abi", "lith-macros", "lith-prebuild",
  "lith-hot", "lith-dev-transport", "lith-io", "lith-http23", "lith-http23-base", "lith-crypto", "lith-crypto-rt", "lith-bytes-rt", "lith-intl", "lith-intl-rt", "lith-intl-datagen"]) {
  CRATE_TO_PACKAGES.set(name, ["compiler", "std", "host-node", "host-native"]);
}
for (const name of LAPIS_CRATE_DIRS) CRATE_TO_PACKAGES.set(name, ["lapis", "lapis-compiler"]);
CRATE_TO_PACKAGES.set("lith-presentation", ["lapis", "lapis-compiler"]);
for (const name of ["lith-db", "lith-db-mysql", "lith-db-postgres", "lith-db-sqlite"]) CRATE_TO_PACKAGES.set(name, ["db"]);
CRATE_TO_PACKAGES.set("lith-inspector", ["compiler", "host-node"]);
CRATE_TO_PACKAGES.set("lith-dbus", ["bindgen-dbus"]);
CRATE_TO_PACKAGES.set("lith-jni", ["bindgen-android"]);
CRATE_TO_PACKAGES.set("lith-winrt", ["bindgen-windows"]);
CRATE_TO_PACKAGES.set("lith-swift", ["bindgen-darwin"]);
CRATE_TO_PACKAGES.set("lith-loro", ["loro"]);
CRATE_TO_PACKAGES.set("lith-image", ["image"]);
CRATE_TO_PACKAGES.set("lith-barcode", ["barcode"]);
CRATE_TO_PACKAGES.set("lapis-av", ["av"]);
CRATE_TO_PACKAGES.set("lapis-camera", ["camera"]);
CRATE_TO_PACKAGES.set("lith-bindgen-conformance", ["compiler"]);

const NON_WORKSPACE_CRATE_DIRS = new Map([
  ["crates/lith-image", "lith-image"],
  ["crates/lith-barcode", "lith-barcode"],
  ["crates/lapis-av", "lapis-av"],
  ["crates/lapis-camera", "lapis-camera"],
]);
const CAPABILITY_CRATE_DIRS = new Set([
  "lith-dbus", "lith-jni", "lith-winrt", "lith-swift", "lith-loro",
  "lith-db", "lith-db-mysql", "lith-db-postgres", "lith-db-sqlite",
  "lith-image", "lith-barcode", "lapis-av", "lapis-camera",
]);

let backendImportCache;
const IMPORT_RE = /(?:\bfrom\s+|^\s*import\s+|^\s*export\s+[^;'"]*?\bfrom\s+|\bimport\s*\(\s*)["'](\.[^"']+)["']/gm;

/**
 * Modules of the frontend (fe/) imported directly or indirectly by mir/ and emit/ (relative to the repository root).
 */
export function frontendImportedByBackend() {
  if (backendImportCache !== undefined) return backendImportCache;
  const src = resolve(REPO_ROOT, "packages/compiler/src");
  const seen = new Set();
  const found = new Set();
  const queue = [];
  const seed = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) seed(p);
      else if (e.name.endsWith(".ts")) queue.push(p);
    }
  };
  for (const d of ["mir", "emit"]) if (existsSync(join(src, d))) seed(join(src, d));
  while (queue.length > 0) {
    const p = queue.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    const cleaned = stripTsComments(readFileSync(p, "utf8"));
    for (const m of cleaned.matchAll(IMPORT_RE)) {
      const abs = resolve(dirname(p), m[1].replace(/\.js$/, ".ts"));
      if (!abs.endsWith(".ts") || !existsSync(abs)) continue;
      const target = relative(REPO_ROOT, abs).split(sep).join("/");
      if (target.startsWith("packages/compiler/src/fe/")) found.add(target);
      queue.push(abs);
    }
  }
  backendImportCache = found;
  return found;
}

/** Documentation changes: docs/** or any .md (note: tests/spine/*.spine.md is an executable IR probe, not pure documentation) */
export function isDocsPath(p) {
  if (p.startsWith("tests/spine/")) return false;
  return p.startsWith("docs/") || p.endsWith(".md");
}

/** Lists of the gates themselves: they say how tests are spread over machines and which files are run by hand, not what a build does. */
const GATE_DATA = new Set(["tools/gates/test-times.json", "tools/gates/stray-tests.mjs"]);

function isInfraPath(p) {
  return INFRA_FILES.has(p) || p.startsWith("tools/gates/");
}

/** How a job with Lean is started. */
const LEAN_RUN = new Set(["tools/gates.mjs", ".github/workflows/pr.yml", ".github/actions/setup/action.yml", ".github/actions/llvm/action.yml", ".github/actions/lean/action.yml"]);

/** The checker that only the native compiler links: a workspace of its own, no part of the runtime */
function isCheckerPath(p) {
  return p.startsWith("tsrs/") || p.startsWith("crates/lith-checker/");
}

const KNOWN_KINDS = new Set(["cargo", "tests", "release", "formal", "types", "compiler", "std-wpt", "lapis", "inspect", "cache-verify", "npm", "crates"]);

/**
 * Whether a class of gates needs to run for this change set.
 * @param {string} kind
 * @param {readonly string[]} changed  paths relative to the repository root
 * @returns {{ run: boolean, why: string }}
 */
export function scopeDecision(kind, changed) {
  if (!KNOWN_KINDS.has(kind)) throw new Error(`scope: unknown gate kind ${kind}`);
  if (changed.length === 0) return { run: true, why: "empty change set: no pruning, run" };
  let hit;
  if (kind === "cargo") {
    hit = changed.find((p) => CARGO_FILES.has(p) || CARGO_PREFIXES.some((d) => p.startsWith(d)));
  } else if (kind === "tests") {
    hit = changed.find((p) => !isDocsPath(p));
  } else if (kind === "release") {
    hit = changed.find((p) => !isDocsPath(p) && (RELEASE_FILES.has(p) || frontendImportedByBackend().has(p) || RELEASE_PREFIXES.some((d) => p.startsWith(d))));
  } else if (kind === "formal") {
    // gc/ is copied and compiled as a directory. The consumers of the generated files are a light check, for every change
    hit = changed.find((p) => !isDocsPath(p) && (LEAN_RUN.has(p) || p.startsWith("formal/") || readByProofs(REPO_ROOT).has(p) ||
      p.startsWith("crates/lith-abi/") || p.startsWith("crates/lith-runtime/src/gc/")));
  } else if (kind === "types") {
    hit = changed.find((p) => !isDocsPath(p) && (LEAN_RUN.has(p) || p.startsWith("formal/") || readByTypes(REPO_ROOT).has(p) ||
      isCheckerPath(p) || p.startsWith("packages/compiler/src/fe/checker/")));
  } else if (kind === "compiler") {
    hit = changed.find((p) => !isDocsPath(p) && (
      isInfraPath(p) || isCheckerPath(p) || p.startsWith("formal/") ||
      (p.startsWith("crates/") && CRATE_TO_PACKAGES.get(p.split("/")[1])?.includes("std")) ||
      p.startsWith("tests/trace/") || p.startsWith("tests/spine/") ||
      p === "tests/pass-dev.txt" || p === "tests/expect-reject.txt" || p === "tests/known-red.txt" ||
      p.startsWith("tools/corpus") || ["tools/ir-spine.mjs", "tools/bench.mjs"].includes(p) ||
      (/^packages\/([^/]+)\//.test(p) && COMPILER_PACKAGE_DIRS.has(p.split("/")[1]))
    ));
  } else if (kind === "std-wpt") {
    hit = changed.find((p) => !isDocsPath(p) && (
      isInfraPath(p) || p.startsWith("packages/std/") ||
      p.startsWith("crates/lith-runtime/") || p.startsWith("crates/lith-io/") || p.startsWith("crates/lith-http23/") ||
      p.startsWith("crates/lith-crypto") || p.startsWith("crates/lith-bytes-rt/") || p.startsWith("crates/lith-intl") ||
      p.startsWith("tests/wpt/") || p.startsWith("tests/network/") ||
      p.startsWith("tests/webcrypto/") || p.startsWith("tests/prune/") || p.startsWith("tests/corpus-ext/") || p.startsWith("tools/corpus")
    ));
  } else if (kind === "lapis") {
    hit = changed.find((p) => !isDocsPath(p) && (
      isInfraPath(p) || p.startsWith("examples/") || p.startsWith("tests/lapis") ||
      p.startsWith("tools/lapis/") ||
      (/^packages\/([^/]+)\//.test(p) && (LAPIS_PACKAGE_DIRS.has(p.split("/")[1]) || !COMPILER_PACKAGE_DIRS.has(p.split("/")[1]))) ||
      (/^crates\/([^/]+)\//.test(p) && (LAPIS_CRATE_DIRS.has(p.split("/")[1]) || CAPABILITY_CRATE_DIRS.has(p.split("/")[1]))) ||
      p.startsWith("crates/lith-prebuild/presentation/")
    ));
  } else if (kind === "inspect") {
    hit = changed.find((p) => !isDocsPath(p) && (
      // cfg(lith_inspect) code is in many crates
      isInfraPath(p) || p.startsWith("crates/") ||
      p.startsWith("packages/compiler/src/driver/inspector") ||
      p.startsWith("packages/compiler/src/driver/watch") ||
      p.startsWith("packages/host-node/src/commands/") ||
      p === "packages/compiler/test/inspector-record-e2e.test.mjs" ||
      p.startsWith("tools/test/inspector-") || p.startsWith("tools/inspector/") || p === "tools/stress/commands-e2e.mjs"
    ));
  } else if (kind === "crates") {
    // what is packed, what packs it, and how the compiler takes such a library
    hit = changed.find((p) => /^crates\/lith(?:-core|-abi|-macros)?\//.test(p) || /^tools\/(?:build|ci)\/crates[^/]*\.mjs$/.test(p) || CARGO_FILES.has(p) ||
      /^packages\/compiler\/src\/driver\/toolchain\/(?:archive|native-library)\.ts$/.test(p) || p === "packages/compiler/src/driver/project/prefix.ts");
  } else if (kind === "npm") {
    // what is packed and how; whether the packages work is what their own tests say
    hit = changed.find((p) => /^packages\/[^/]+\/package\.json$/.test(p) || /^tools\/(?:build|ci)\/npm-[^/]*\.mjs$/.test(p) || p === "pnpm-workspace.yaml" || p === "packages/compiler/src/driver/commands/run.ts");
  } else if (kind === "cache-verify") {
    hit = changed.find((p) => !isDocsPath(p) && (
      isInfraPath(p) || p.startsWith("tools/corpus") ||
      // what the keys are made of (fe) and what stops an invalidation early (the checker surface)
      /^packages\/compiler\/src\/(fe\/(checker\/tir\/surface|plan|session|session-graph|tir-round|spec\/module-keys)|driver\/(frontend|workers\/macro-worker-program|project\/plugin-command))\.ts$/.test(p) ||
      p.startsWith("packages/compiler/src/driver/cache/") ||
      p === "packages/compiler/src/driver/codegen/llvm-task.ts" ||
      p === "packages/host-node/src/cache-inputs.mjs" ||
      p === "packages/host-node/src/cache-root.mjs" ||
      p === "packages/host-node/src/file-hash.mjs"
    ));
  }
  return hit !== undefined ? { run: true, why: `${hit} changed (${changed.length} files in all)` } : { run: false, why: `none of the ${changed.length} changed files is related` };
}

let wsGraphCache;

/**
 * Computes the reverse dependency graph of packages/* and crates/** automatically (no hand-written list).
 */
export function workspaceImpactGraph(lithRoot = REPO_ROOT) {
  if (wsGraphCache && wsGraphCache.lithRoot === lithRoot) return wsGraphCache;

  // 1. JS/TS packages
  const pkgNameToDir = new Map();
  const pkgRevDeps = new Map(); // dir -> Set<dependent dir>
  const pkgRawDeps = new Map();
  const pkgsDir = join(lithRoot, "packages");
  if (existsSync(pkgsDir)) {
    for (const dir of readdirSync(pkgsDir)) {
      const pj = join(pkgsDir, dir, "package.json");
      if (!existsSync(pj)) continue;
      const meta = JSON.parse(readFileSync(pj, "utf8"));
      const name = meta.name ?? dir;
      pkgNameToDir.set(name, dir);
      pkgRevDeps.set(dir, new Set());
      pkgRawDeps.set(dir, [
        ...Object.keys(meta.dependencies ?? {}),
        ...Object.keys(meta.devDependencies ?? {}),
        ...Object.keys(meta.peerDependencies ?? {}),
        ...Object.keys(meta.optionalDependencies ?? {}),
      ]);
    }
    for (const [dir, deps] of pkgRawDeps) {
      for (const depName of deps) {
        const depDir = pkgNameToDir.get(depName);
        if (depDir && depDir !== dir) pkgRevDeps.get(depDir).add(dir);
      }
    }
  }

  // 1b. Cross-package contract test hosts (`packages/<host>/test/tsconfig.json` including `../../<target>/src/...`)
  // Tracked separately from pkgRevDeps so touching `clipboard` runs `lapis-capability-types/test` (1 hop) without transitively
  // fanning out through every package that depends on `@lapisui/capability-types`.
  const testHostOf = new Map();
  if (existsSync(pkgsDir)) {
    for (const hostDir of readdirSync(pkgsDir)) {
      const testTsconfig = join(pkgsDir, hostDir, "test", "tsconfig.json");
      if (!existsSync(testTsconfig)) continue;
      const raw = readFileSync(testTsconfig, "utf8");
      for (const m of raw.matchAll(/\.\.\/\.\.\/([a-z0-9-]+)\//g)) {
        const targetDir = m[1];
        if (targetDir !== hostDir && pkgRevDeps.has(targetDir)) {
          if (!testHostOf.has(targetDir)) testHostOf.set(targetDir, new Set());
          testHostOf.get(targetDir).add(hostDir);
        }
      }
    }
  }

  // The platform programs (packages/*/test/{android,linux,windows}/) are type-checked by lapis-capability-types/test/programs.test.mjs.
  const programHost = "lapis-capability-types";
  for (const dir of pkgRevDeps.keys()) {
    if (dir === programHost || !pkgRevDeps.has(programHost)) continue;
    if (!["android", "linux", "windows"].some((os) => existsSync(join(pkgsDir, dir, "test", os)))) continue;
    testHostOf.set(dir, (testHostOf.get(dir) ?? new Set()).add(programHost));
  }

  // 2. Rust crates: the members of the root workspace. Cargo makes a crate a member also when a member names it by path
  const crateDirToName = new Map(); // "crates/..." -> cargo pkg name
  const crateRevDeps = new Map();   // pkgName -> Set<dependent pkgName>
  const crateTomls = new Map();
  const rootCargo = join(lithRoot, "Cargo.toml");
  if (existsSync(rootCargo)) {
    const text = readFileSync(rootCargo, "utf8");
    const list = key => [...(text.match(new RegExp(`^${key}\\s*=\\s*\\[([^\\]]+)\\]`, "m"))?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    const excluded = list("exclude"), queue = list("members"), pathDeps = new Map();
    for (const mDir of queue) { // grows while it is walked
      const tomlPath = join(lithRoot, mDir, "Cargo.toml");
      if (pathDeps.has(mDir) || !existsSync(tomlPath)) continue;
      const t = readFileSync(tomlPath, "utf8");
      const nm = t.match(/^\s*name\s*=\s*"([^"]+)"/m);
      const pkgName = nm ? nm[1] : mDir.split("/").pop();
      crateDirToName.set(mDir, pkgName);
      crateRevDeps.set(pkgName, new Set());
      crateTomls.set(pkgName, { dir: mDir, text: t });
      const deps = [...t.matchAll(/path\s*=\s*"([^"]+)"/g)].map(pm => relative(lithRoot, resolve(lithRoot, mDir, pm[1])).split(sep).join("/"));
      pathDeps.set(mDir, deps);
      queue.push(...deps.filter(dep => !dep.startsWith("..") && !excluded.some(out => dep === out || dep.startsWith(out + "/"))));
    }
    for (const [pkgName, { dir }] of crateTomls) {
      for (const depRel of pathDeps.get(dir)) {
        const depPkg = crateDirToName.get(depRel);
        if (depPkg && depPkg !== pkgName) crateRevDeps.get(depPkg)?.add(pkgName);
      }
    }
  }

  wsGraphCache = { lithRoot, pkgRevDeps, testHostOf, crateDirToName, crateRevDeps };
  return wsGraphCache;
}

function transitiveClosure(seeds, revMap) {
  const out = new Set(seeds);
  const q = [...seeds];
  while (q.length > 0) {
    const cur = q.pop();
    for (const next of revMap.get(cur) ?? []) {
      if (!out.has(next)) { out.add(next); q.push(next); }
    }
  }
  return out;
}

const quoted = word => [`"${word}"`, `'${word}'`];

/** The words by which a test reaches a workspace package: an import or a path, whether or not its package.json says so. */
function packageWords(lithRoot, dir) {
  const { name = dir } = JSON.parse(readFileSync(join(lithRoot, "packages", dir, "package.json"), "utf8"));
  return [...quoted(name), `"${name}/`, `'${name}/`, `/${dir}/src/`, `/${dir}/dist/`, `packages/${dir}/`];
}

/** Files below `dirs` of the repository that contain one of `words`. */
function filesWith(lithRoot, words, dirs) {
  const r = spawnSync("git", ["-C", lithRoot, "grep", "-l", "-z", "-F", ...words.flatMap(word => ["-e", word]), "--", ...dirs], { encoding: "utf8" });
  if (r.status > 1 || r.error) throw new Error(`git grep: ${r.stderr || r.error.message}`);
  return r.stdout.split("\0").filter(Boolean);
}

/**
 * The packages with a program in a test tree that contains one of `words`, and those whose test trees import such a program.
 * A test builds such a program by a name that no word leads to: through another program, a tsconfig or a joined path.
 */
function packagesOfPrograms(lithRoot, words) {
  const found = new Set(filesWith(lithRoot, words, ["packages/*/test/*"]).filter(file => !isTestFile(file)));
  const tree = found.size ? git(lithRoot, "ls-files", "-z", "--", "packages/*/test/*").split("\0").filter(file => /\.[cm]?[jt]sx?$/.test(file)) : [];
  const imports = tree.filter(file => existsSync(join(lithRoot, file))).map(file => [file, [...readFileSync(join(lithRoot, file), "utf8").matchAll(IMPORT_RE)]
    .map(m => relative(lithRoot, resolve(lithRoot, dirname(file), m[1])).split(sep).join("/"))]);
  // an import of `x.js` is one of the source `x.ts` or `x.tsx`
  const holds = to => [to, ...[".ts", ".tsx"].map(ext => to.replace(/\.jsx?$/, ext))].some(file => found.has(file));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const [file, targets] of imports) if (targets.some(holds)) found.add(file);
  }
  return new Set([...found].map(file => file.split("/")[1]));
}

/**
 * What the build proved about the crates (tools/gates/built.mjs): the paths that need no rule of their own, the packages that
 * import a native module whose implementation differs, and the words by which a test names what changed.
 */
function againstBuild(changed, lithRoot, built, graph) {
  const judged = new Set(), packages = new Set(), crates = new Set(), mentioned = [];
  const none = { judged, packages, crates, mentioned, corpus: false };
  if (!built || built.all !== null) return none;
  // the crates that a native package of a user is built with: the build of the toolchain does not show all they do
  const sdk = [...graph.crateRevDeps.keys()].filter(name => transitiveClosure([name], graph.crateRevDeps).has("lith"));
  const dirs = new Set();
  for (const p of changed) {
    const dir = [...graph.crateDirToName.keys()].filter(d => p.startsWith(d + "/")).sort((a, b) => b.length - a.length)[0];
    // only compiled sources: whatever else a crate holds is read by someone as it is
    if (dir && p.slice(dir.length).includes("/src/") && p.endsWith(".rs") && !sdk.includes(graph.crateDirToName.get(dir))) {
      judged.add(p);
      dirs.add(dir);
      crates.add(graph.crateDirToName.get(dir));
    }
  }
  if (judged.size === 0) return none;
  const imported = built.keys.flatMap(quoted);
  const importers = imported.length ? filesWith(lithRoot, imported, ["packages/*/src/*", "packages/*/lib/*"]) : [];
  for (const file of importers) packages.add(file.split("/")[1]);
  // every program may import the standard library
  if (packages.has("std") || packages.has("compiler")) return none;
  const names = [...packages].map(dir => JSON.parse(readFileSync(join(lithRoot, "packages", dir, "package.json"), "utf8")).name);
  mentioned.push(...built.keys, ...names, ...dirs, ...(built.licenses ? ["licenses.json"] : []));
  return { judged, packages, crates, mentioned, corpus: mentioned.length > 0 && filesWith(lithRoot, mentioned, ["tests/trace"]).length > 0 };
}

/**
 * The changes that are judged against `base`: what they stand for is returned as changed packages and rows of the catalogue,
 * and `judged` are their paths. What cannot be told is left to the rules on paths.
 */
function againstBase(changed, lithRoot, base, graph) {
  const judged = new Set(), packages = new Set(), gone = new Set();
  let suites = [];
  if (base === undefined) return { judged, packages, gone, suites };
  const removed = changed.filter(p => p.startsWith("packages/") && !graph.pkgRevDeps.has(p.split("/")[1]) && !existsSync(join(lithRoot, "packages", p.split("/")[1], "package.json")));
  if (removed.length) {
    const before = basePackages(lithRoot, base);
    for (const p of removed) {
      const dir = p.split("/")[1];
      if (!before.has(dir)) continue;
      judged.add(p);
      gone.add(dir);
      for (const user of baseDependents(before, dir)) if (graph.pkgRevDeps.has(user)) packages.add(user);
    }
  }
  if (changed.includes("pnpm-lock.yaml") && existsSync(join(lithRoot, "pnpm-lock.yaml"))) {
    const importers = lockChanges(lithRoot, base, readFileSync(join(lithRoot, "pnpm-lock.yaml"), "utf8"))?.map(path => ({ path, dir: /^packages\/([^/]+)$/.exec(path)?.[1] }));
    // the root's own dependencies are the tools of every check
    if (importers?.every(({ dir }) => dir !== undefined)) {
      judged.add("pnpm-lock.yaml");
      for (const { dir } of importers) if (graph.pkgRevDeps.has(dir)) packages.add(dir);
    }
  }
  if (changed.includes("tools/gates/catalogue.mjs")) {
    const rows = changedSuites(lithRoot, base);
    // the steps of cargo are not selected by their rows
    if (rows && !rows.some(row => row.cargo)) {
      judged.add("tools/gates/catalogue.mjs");
      suites = rows;
    }
  }
  return { judged, packages, gone, suites };
}

/**
 * Computes a fine-grained impact report for a set of changed files (affected TS package closure, Rust crate closure, domain switches and whether to escalate to full).
 * With `base`, the commit the change is compared with, some files are read as data instead of judged by their names. With
 * `built`, the verdict of tools/gates/built.mjs on the builds of the base and of this checkout, the crates are judged by those.
 */
export function analyzeImpact(changed, lithRoot = REPO_ROOT, base = undefined, built = undefined) {
  const graph = workspaceImpactGraph(lithRoot);
  const allPackages = new Set(graph.pkgRevDeps.keys());
  const allCrates = new Set(graph.crateRevDeps.keys());
  const docsOnly = changed.length > 0 && changed.every(isDocsPath);

  let fullFallback = changed.length === 0;
  let fallbackReason = changed.length === 0 ? "empty change set" : "";
  const directPkgs = new Set();
  const directCrates = new Set();
  let toolsChanged = false;
  const read = againstBase(changed, lithRoot, base, graph);
  for (const pkg of read.packages) directPkgs.add(pkg);
  const proved = againstBuild(changed, lithRoot, built, graph);
  for (const pkg of proved.packages) directPkgs.add(pkg);
  const judged = new Set([...read.judged, ...proved.judged]);

  const sortedCrateDirs = [...graph.crateDirToName.keys()].sort((a, b) => b.length - a.length);

  for (const p of changed) {
    // what a test file or a corpus program selects is in changedTests and corpusChanged
    if (isDocsPath(p) || isTestFile(p) || isCorpusPath(p)) continue;
    if (judged.has(p) || GATE_DATA.has(p)) {
      toolsChanged ||= p.startsWith("tools/");
      continue;
    }
    if (isInfraPath(p)) {
      fullFallback = true;
      fallbackReason ||= `touches root infrastructure ${p}`;
      continue;
    }
    if (isCheckerPath(p)) {
      directPkgs.add("compiler").add("host-native");
      continue;
    }
    if (p.startsWith("packages/")) {
      const seg = p.split("/")[1];
      if (graph.pkgRevDeps.has(seg)) directPkgs.add(seg);
      else { fullFallback = true; fallbackReason ||= `unrecognized package path ${p}`; }
      if (CRATE_INPUTS.has(p)) directCrates.add(CRATE_INPUTS.get(p));
      continue;
    }
    if (p.startsWith("crates/")) {
      const rel = p;
      const hitDir = sortedCrateDirs.find((d) => rel === d || rel.startsWith(d + "/"));
      if (hitDir) directCrates.add(graph.crateDirToName.get(hitDir));
      else {
        const extraDir = [...NON_WORKSPACE_CRATE_DIRS.keys()].find((d) => rel === d || rel.startsWith(d + "/"));
        if (extraDir) {
          for (const pkg of CRATE_TO_PACKAGES.get(NON_WORKSPACE_CRATE_DIRS.get(extraDir)) ?? []) directPkgs.add(pkg);
          if (graph.crateDirToName.has("crates/lith-prebuild")) directCrates.add("lith-prebuild");
        } else { fullFallback = true; fallbackReason ||= `unrecognized crate path ${p}`; }
      }
      continue;
    }
    if (p.startsWith("tools/") || p.startsWith("tests/ext/")) {
      toolsChanged = true;
      // builds and the tests of packages import the rest, or run it by its path
      if (!TOOLS_APART.some(dir => p.startsWith(dir))) {
        fullFallback = true;
        fallbackReason ||= `touches a tool that builds or tests use: ${p}`;
      }
      continue;
    }
    if (p.startsWith("examples/") || p.startsWith("tests/lapis/")) {
      directPkgs.add("lapis");
      continue;
    }
    if (p.startsWith("formal/") || p.startsWith("tests/")) {
      directPkgs.add("compiler");
      continue;
    }
    fullFallback = true;
    fallbackReason ||= `unknown top-level path ${p}`;
  }

  const changedByPath = fullFallback ? allCrates : transitiveClosure(directCrates, graph.crateRevDeps);
  // cargo tests a crate for its sources, whatever the build of the toolchain made of them
  const affectedCrates = new Set([...changedByPath, ...transitiveClosure(proved.crates, graph.crateRevDeps)]);
  for (const crate of changedByPath) {
    for (const pkg of CRATE_TO_PACKAGES.get(crate) ?? allPackages) directPkgs.add(pkg);
  }
  // package.json does not say that a program is built with these; `tests/` and `formal/` put `compiler` there too, but change no build
  const toolchain = !fullFallback && ([...changedByPath].some(crate => (CRATE_TO_PACKAGES.get(crate) ?? ["compiler"]).includes("compiler")) ||
    changed.some(p => !isDocsPath(p) && !isTestFile(p) && !read.judged.has(p) && (isCheckerPath(p) || COMPILER_PACKAGE_DIRS.has(/^packages\/([^/]+)\//.exec(p)?.[1]))) ||
    [...read.packages].some(dir => COMPILER_PACKAGE_DIRS.has(dir)));
  const affectedPackages = fullFallback || toolchain ? allPackages : transitiveClosure(directPkgs, graph.pkgRevDeps);
  if (!fullFallback && !toolchain) {
    for (const pkg of [...affectedPackages]) {
      for (const hostPkg of graph.testHostOf.get(pkg) ?? []) affectedPackages.add(hostPkg);
    }
  }


  // Tests reach packages that package.json does not name, and build crates of their own with cargo. With everything affected
  // there is nothing to add.
  const reached = fullFallback || toolchain ? [] : [...affectedPackages].filter(dir => graph.pkgRevDeps.has(dir)).flatMap(dir => packageWords(lithRoot, dir));
  // a program in a test tree is built by a test of its package or of one that imports it
  const words = [...proved.mentioned, ...reached];
  const programPackages = words.length ? packagesOfPrograms(lithRoot, words) : new Set();
  // a test builds an example by the name of its directory
  const examples = words.length ? [...new Set(filesWith(lithRoot, words, ["examples/*/*"]).map(file => file.split("/")[1]))] : [];
  const cargoBuilt = fullFallback ? [] : [...affectedCrates].flatMap(quoted);

  // a test outside packages/ may still import what is gone
  for (const dir of read.gone) affectedPackages.add(dir);

  const domains = {}, LEAN_KINDS = new Set(["formal", "types"]);
  // A package that resolves differently counts like a change of its manifest
  const paths = [...changed.filter(p => !judged.has(p) && !GATE_DATA.has(p)), ...[...new Set([...read.packages, ...proved.packages])].map(dir => `packages/${dir}/package.json`)];
  // Test files are no input of a build. Two kinds name them: the Node tests themselves, and the inspector's suite of its own
  const inputs = paths.filter(p => !isTestFile(p));
  for (const k of KNOWN_KINDS) {
    // which of the Node tests run is nodeFileInScope's decision: the step itself runs for any change that is not a document.
    // What cargo checks and what the model covers is in the sources, whatever the build made of them
    const of = k === "tests" ? changed : k === "inspect" ? paths : k === "cargo" || LEAN_KINDS.has(k) ? [...inputs, ...proved.judged] : inputs;
    // what Lean reads is known from its scripts, so a path that no rule knows is none of it
    domains[k] = fullFallback && !(LEAN_KINDS.has(k) && changed.length) ? { run: true, why: `run all: ${fallbackReason}` }
      : of.length ? scopeDecision(k, of) : { run: false, why: "no changed file is an input of it" };
  }
  // what is built or run with the toolchain follows it, whichever paths changed
  if (toolchain) for (const k of ["compiler", "release", "lapis", "std-wpt", "inspect"]) domains[k] = { run: true, why: "what every program is built with changed" };

  return {
    fullFallback,
    fallbackReason,
    docsOnly,
    toolsChanged: fullFallback || toolsChanged,
    changedTests: new Set(changed.filter(isTestFile)),
    changedSupport: new Set(changed.filter(isSupportPath)),
    corpusChanged: proved.corpus || changed.some(isCorpusPath),
    // a test that reads a file of a crate, of tests/ or of the examples names it, whatever package it is in
    mentioned: [...proved.mentioned, ...reached, ...examples, ...cargoBuilt, ...changed.filter(p => /^(?:crates|tests|examples)\//.test(p) && !isCorpusPath(p) && !isDocsPath(p)).map(p => basename(p))],
    programPackages,
    changedSuites: read.suites,
    affectedPackages,
    affectedCrates,
    domains,
  };
}

function git(repoRoot, ...args) {
  const r = spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.error?.message || `exit code ${r.status}`).trim()}`);
  return r.stdout;
}

const trunkRefs = ["refs/remotes/origin/main", "refs/heads/main"];

export function mergeBase(repoRoot, base) {
  if (base === undefined) {
    const refs = new Set(git(repoRoot, "for-each-ref", "--format=%(refname)", ...trunkRefs).split("\n"));
    base = trunkRefs.find((ref) => refs.has(ref));
    if (!base) throw new Error(`no trunk ref found: ${trunkRefs.join(", ")}`);
  }
  return git(repoRoot, "merge-base", base, "HEAD").trim();
}

export function changedFiles(repoRoot, base) {
  const sha = mergeBase(repoRoot, base);
  // -z: without it git quotes a non-ASCII name, and no prefix rule matches it
  const lines = [
    ...git(repoRoot, "diff", "--name-only", "--no-renames", "-z", sha).split("\0"),
    ...git(repoRoot, "ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ];
  return { mergeBase: sha, files: [...new Set(lines.filter((l) => l !== ""))].sort() };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [kind, flag, base] = process.argv.slice(2);
  if (!KNOWN_KINDS.has(kind) || flag !== "--changed" || !base) {
    console.error(`usage: node tools/gates/scope.mjs <${[...KNOWN_KINDS].join("|")}> --changed <base>`);
    process.exit(2);
  }
  let changed;
  try {
    changed = changedFiles(REPO_ROOT, base);
  } catch (e) {
    console.error(`scope: cannot compute the change set (${e.message})`);
    process.exit(2);
  }
  const d = analyzeImpact(changed.files, REPO_ROOT, changed.mergeBase).domains[kind];
  console.log(`${kind}: ${d.run ? "run" : "NOT RUN (unaffected path)"}: ${d.why}; base ${base} merge base ${changed.mergeBase.slice(0, 12)}`);
  process.exit(d.run ? 0 : 3);
}

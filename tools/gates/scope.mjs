#!/usr/bin/env node
// Which suites a change concerns: those with a changed file in what they read (inputs.mjs), and nothing else.
//
//   node tools/gates/scope.mjs --explain <path>    one line for each suite that reads the file: the way that leads there
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { basePackages, cargoChanges, changedSuites, lockChanges, onlyScripts, resolvesAlike } from "./base.mjs";
import { inTier, MACHINES, REPOSITORY, SUITES } from "./catalogue.mjs";
import { Inputs, reached, within } from "./inputs.mjs";
import { nodePlan } from "./test-files.mjs";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");

/** What the gates load into every process of Node that they start. */
export const LOADED = ["code:packages/host-node/src/ts-loader.mjs", "code:tools/gates/test-process.mjs"];
/**
 * How suites are started, in a pull request and by hand. A change here can break the start of any suite and the result of none, so
 * it runs its own tests and one suite of every kind.
 */
const WORKFLOW = "run:.github/workflows/pr.yml";
const HARNESS = [...LOADED, "run:tools/gates.mjs", "run:tools/ci/plan.mjs", "run:tools/ci/verdict.mjs", WORKFLOW];
/** Its modules. A suite that shares one is none the worse for it, but the tests that load one test it. */
export const HARNESS_FILE = /^tools\/(?:gates\.mjs$|gates\/|ci\/)/;
/** Old numbers here cost balance between machines, never a result. */
const HARMLESS = new Set(["tools/gates/test-times.json"]);

/** Read by no suite: by people, by GitHub, by an editor, by git, or by a check that runs for every change. */
export const NOBODY = [/\.md$/, /^docs\//, /(?:^|\/)\.git(?:ignore|attributes)$/, /^\.oxlintrc\.json$/, /^\.github\/(?:ISSUE_TEMPLATE|workflows|actions\/runtime-list)\//,
  // tools that a person starts, most of them on a device or with sources from elsewhere
  /^tools\/(?:ext-source|ext-select|platform-env|ui-soak|bench\/operations|intl-dfz|regex-dfz|inspector)\//, /^tools\/(?:dfz|stress\/measure-resident-check|corpus\/corpus-fetch|fuzz\/fuzz-graph|fuzz\/fuzz-mutate|lapis\/gen-ui-(?:font|icons))\.mjs$/,
  /^packages\/(?:http\/test\/(?:bench\.mjs|size\/)|lapis-editor\/test\/(?:web|native)\/|(?:i18n|lapis-compiler)\/test\/vite-build\.mjs|db\/test\/server\/|loro\/test\/sync|camera\/test\/android\/scene\.png|bindgen-android\/test-support\/(?:gen\.sh|lith-native\.json)|bindgen-windows\/bindgen\/windows\/win32\.roots$)/, /^tools\/darwin\/audit\.mjs$/, /^examples\/ios-todolist\//];
/** The type check of every change reads these; suites that run code know no types. */
const TYPE_CHECKED = /^packages\/[^/]+\/(?:src\/.*\.tsx?|tsconfig\.json)$/;
/** What every import of every module is resolved with. */
export const RESOLUTION = ["pnpm-lock.yaml", "package.json", "pnpm-workspace.yaml"];
/** What every suite runs on. */
const MACHINE = ["mise.toml"];

const isTest = file => file.endsWith(".test.mjs");
let shared;
/** The graph of the checkout, with the files `gone` that a change removes. The last one is kept. */
export const inputsOf = (root = REPO_ROOT, gone = []) => shared?.root === root && shared.gone.size === gone.length && gone.every(file => shared.gone.has(file)) ? shared : shared = new Inputs(root, gone);

/** Where a suite, or a test file of one, starts to read. */
export function startsOf(suite, inputs) {
  const nodes = (suite.reads ?? []).flatMap(path => {
    if (path === "crates/") return [...[...inputs.crates.keys()].map(crate => "crate:" + crate), LINTS];
    return path.endsWith("/") ? ["project:" + path] : inputs.files.has(path) ? ["run:" + path] : [path];
  });
  const args = suite.args?.({ tier: suite.when, threads: 1, seeds: () => "" }) ?? [];
  // a body can be that of several suites: what each of them reads stands in its row
  return [...nodes, ...args.filter(arg => inputs.files.has(arg)), ...suite.script ? ["run:" + suite.script] : [], ...suite.body ? ["loads:" + suite.body] : []];
}

/** The lints of the root manifest: a program is the same with others, but the crates may no longer compile. */
const LINTS = "cargo:lints";

const known = new WeakMap();
/** Everything that runs by itself: each test file, and each other suite. The checks of every change are not among them. */
export function units(inputs) {
  if (known.has(inputs)) return known.get(inputs);
  const all = [], plan = nodePlan(inputs.root, [...inputs.files].filter(file => !inputs.gone.has(file)));
  known.set(inputs, all);
  for (const suite of SUITES) {
    if (suite.when === "check") continue;
    if (suite.tests) for (const file of plan[suite.id] ?? []) all.push({ suite, file, starts: ["run:" + file] });
    if (!suite.tests || suite.body) all.push({ suite, starts: [...startsOf(suite, inputs), ...suite.tests ? [] : (plan[suite.id] ?? []).map(file => "run:" + file)], apart: new Set(suite.apart) });
  }
  return all;
}

/** What a unit reads: its nodes, each with the one before it, and those of them that stand for many files. */
function closureOf(inputs, unit, untilRuntime) {
  const key = untilRuntime ? "untilRuntime" : "whole";
  if (!unit[key]) {
    const from = reached(inputs, unit.starts, node => unit.apart?.has(node) || (untilRuntime && (node === "runtime" || node.startsWith("module:"))));
    unit[key] = { from, many: [...from.keys()].filter(node => /^(?:below|project):/.test(node) && !unit.apart?.has(node)) };
  }
  return unit[key];
}

/**
 * What a change concerns. `changed`: paths from the root; `base`: the commit they are compared with, which lets some files be
 * read as data; `built`: the verdict of built.mjs on the runtime of both sides, which then says what a change of a crate reaches.
 * Returns `{ all, suites, files, crates, packages, why }`: `all` is a reason to run everything, or undefined; `packages` the
 * crates that the root workspace has; `why` the changed file that
 * chose a suite or a test file.
 */
export function select(changed, { root = REPO_ROOT, base, built } = {}) {
  const now = inputsOf(root), removed = changed.filter(path => !now.files.has(path) || now.gone.has(path));
  const inputs = inputsOf(root, removed), seeds = new Map(), rows = new Set();
  const suites = new Set(), files = new Set(), crates = new Set(), why = new Map();
  let all = changed.length ? undefined : "nothing is changed, so there is nothing to choose by";
  // it speaks of native modules only: for anything else that a shard provides, the paths decide
  const verdict = built?.all === null && built.keys.every(key => key.startsWith("lith:native:")) ? built : undefined;
  for (const path of changed) if (!HARMLESS.has(path)) {
    seeds.set(path, path);
    if (path.endsWith("/package.json") && !(base !== undefined && resolvesAlike(root, base, path))) seeds.set("manifest:" + path, path);
  }
  if (base !== undefined) {
    // a lock file, a manifest and the catalogue are lists: what differs in them concerns those that an entry is for
    if (seeds.has("pnpm-lock.yaml")) {
      const importers = lockChanges(root, base);
      if (importers) {
        seeds.delete("pnpm-lock.yaml");
        for (const importer of importers) seeds.set(importer === "." ? "package.json" : `manifest:${importer}/package.json`, "pnpm-lock.yaml");
      }
    }
    const cargo = seeds.has("Cargo.toml") ? cargoChanges(root, base) : undefined;
    if (cargo) {
      seeds.delete("Cargo.toml");
      if (cargo.length) seeds.set(LINTS, "Cargo.toml");
    }
    if (seeds.has("package.json") && onlyScripts(root, base)) seeds.delete("package.json");
    if (seeds.has("tools/gates/catalogue.mjs")) {
      const differ = changedSuites(root, base);
      if (differ) for (const row of differ) rows.add(row.id);
      else all ??= "tools/gates/catalogue.mjs changed in more than its rows";
    }
    const gone = changed.filter(path => /^packages\/[^/]+\/package\.json$/.test(path) && inputs.gone.has(path));
    if (gone.length) for (const [dir, { name }] of basePackages(root, base)) if (gone.includes(`packages/${dir}/package.json`)) seeds.set("npm:" + name, `packages/${dir}/package.json`);
  }
  for (const path of RESOLUTION) if (seeds.has(path)) all ??= `${path} decides what every module resolves to`;
  for (const path of MACHINE) if (seeds.has(path)) all ??= `${path} says which Node runs every suite`;
  if (verdict) for (const key of verdict.keys) seeds.set("module:" + key.slice(12), "the built runtime");
  if (verdict?.licenses) seeds.set("tools/build/licenses.mjs", "the built runtime");

  /** The first changed input of a unit. With a verdict the sources of the runtime say nothing: what was built of them does. */
  const cause = unit => {
    const { from, many } = closureOf(inputs, unit, verdict !== undefined);
    for (const [seed, path] of seeds) if (!(unit.suite && !unit.file && HARNESS_FILE.test(seed) && seed !== unit.suite.body && seed !== unit.suite.script) && ((from.has(seed) && !unit.apart?.has(seed)) || many.some(node => within(node, seed)))) return path;
  };
  const take = (unit, reason) => {
    suites.add(unit.suite.id);
    if (unit.file) files.add(unit.file);
    why.set(unit.file ?? unit.suite.id, reason);
  };
  const every = units(inputs);
  for (const unit of every) {
    if (all) { take(unit, all); continue; }
    if (rows.has(unit.suite.id)) { take(unit, "its row in the catalogue"); continue; }
    const found = unit.suite.reads?.includes(REPOSITORY) ? changed[0] : cause(unit);
    if (found) take(unit, found);
  }
  // cargo tests a crate for its sources, whatever was built of them
  for (const crate of inputs.crates.keys()) if (all || cause({ starts: ["crate:" + crate] })) crates.add(crate);

  // One suite of every kind: how it is started, whether it waits for the build, and what a machine installs for it
  const started = all ? undefined : cause({ starts: HARNESS, apart: new Set(BUILT_BEFORE) });
  // what sets a machine up is read by the workflow, but not through the scripts that choose and start the suites
  const machine = started && cause({ starts: [WORKFLOW], apart: new Set([...BUILT_BEFORE, ...HARNESS.filter(node => node !== WORKFLOW)]) });
  if (started) for (const unit of oneOfEachKind(every, suites, machine !== undefined)) take(unit, `${started}, which starts every suite`);
  inputs.save();
  return { all, suites, files, crates, packages: [...crates].filter(crate => inputs.workspace.has(crate)).sort(), why };
}

/**
 * The suites that read something changed and that `tier` does not have: whoever makes the change has to know that nobody runs them before
 * it is merged. None when everything is chosen, which says nothing about a suite.
 */
export const laterThan = (tier, { all, suites }) => all ? [] : SUITES.filter(suite => !inTier(suite, tier) && suites.has(suite.id));

const BUILT_BEFORE = ["lith", "runtime"];
/** The shortest units that, with the `chosen` suites, make one of each kind; with `machine`, one for each thing a machine installs. */
function oneOfEachKind(units, chosen, machine) {
  const times = JSON.parse(readFileSync(join(import.meta.dirname, "test-times.json"), "utf8"));
  const seconds = ({ suite, file }) => times[file ?? suite.id] ?? Infinity;
  const kindsOf = suite => [`${suite.tests ? "tests" : suite.script ? "script" : "body"}${suite.needs.some(need => BUILT_BEFORE.includes(need)) ? " with lith" : ""}`, ...machine ? suite.needs : []];
  const here = units.filter(({ suite }) => inTier(suite, "mr") && suite.needs.every(need => [...BUILT_BEFORE, ...MACHINES["linux-x64"]].includes(need)));
  const have = new Set(here.filter(({ suite }) => chosen.has(suite.id)).flatMap(({ suite }) => kindsOf(suite))), more = [];
  for (const unit of here.toSorted((a, b) => seconds(a) - seconds(b))) {
    const kinds = kindsOf(unit.suite).filter(kind => !have.has(kind));
    if (!kinds.length || unit.suite.id.startsWith("build/")) continue;
    more.push(unit);
    for (const kind of kinds) have.add(kind);
  }
  return more;
}

/** The tracked files that no suite reads and that NOBODY does not name. */
export function unread(root = REPO_ROOT) {
  const inputs = inputsOf(root), seen = new Set(), starts = [...HARNESS, ...units(inputs).flatMap(({ starts }) => starts), ...SUITES.filter(({ when }) => when === "check").map(({ body }) => "run:" + body), ...RESOLUTION];
  for (const node of reached(inputs, starts).keys()) seen.add(node.replace(/^(?:run|program|loads|code|config|manifest):/, ""));
  inputs.save();
  return [...inputs.files].filter(file => !seen.has(file) && !TYPE_CHECKED.test(file) && !NOBODY.some(pattern => pattern.test(file))).sort();
}

/** The paths that lead into too much, `{ file, path }`, once for each module that has one. */
export function unfollowed(root = REPO_ROOT) {
  unread(root); // it goes through the whole graph
  return [...new Map(inputsOf(root).vague.map(found => [found.file + "\0" + found.path, found])).values()];
}

/**
 * The test files that link programs in a suite that does not say it needs the runtime. Nothing would build it for them, and suites/node.mjs
 * does not compare an archive that happens to be there with its sources. What chooses and
 * starts the suites hashes the sources of the runtime and links nothing.
 */
export function linksUnbuilt(root = REPO_ROOT, all = units(inputsOf(root))) {
  return all.filter(({ suite, file, starts }) => file && !suite.needs.includes("runtime") && reached(inputsOf(root), starts, node => HARNESS_FILE.test(node.replace(/^\w+:/, ""))).has("runtime")).map(({ suite, file }) => ({ suite: suite.id, file }));
}

if (import.meta.main) {
  const [flag, path] = process.argv.slice(2);
  if (flag !== "--explain" || !path) {
    console.error("usage: node tools/gates/scope.mjs --explain <path>");
    process.exit(2);
  }
  const inputs = inputsOf(), ways = new Map();
  for (const { suite, file, starts, apart } of units(inputs)) {
    const from = reached(inputs, starts, node => apart?.has(node) ?? false);
    const node = [...from.keys()].find(node => node === path || node === "manifest:" + path || within(node, path));
    if (!node) continue;
    const way = [];
    for (let at = node; at !== undefined; at = from.get(at)) way.unshift(at);
    const known = ways.get(suite.id) ?? ways.set(suite.id, { files: 0, way }).get(suite.id);
    known.files += file ? 1 : 0;
    if (way.length < known.way.length) known.way = way;
  }
  inputs.save();
  for (const [id, { files, way }] of ways) console.log(`${id}${files ? ` (${files} files)` : ""}: ${way.join(" → ")}`);
  if (!ways.size) console.log(NOBODY.some(pattern => pattern.test(path)) ? "read by no suite, on purpose (NOBODY)" : inputs.files.has(path) ? "read by no suite" : "not a tracked file");
}

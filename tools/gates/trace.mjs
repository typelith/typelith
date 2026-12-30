#!/usr/bin/env node
// Checks the inputs of suites against what they open (inputs.mjs). A preloaded library writes down every file of the repository that
// a process of the run opens, lists or looks for; each tracked file among them has to be in what the graph says the unit reads. A
// file that is not is a hole: a change of it would not run the unit. Linux only, and
// what a machine cannot run it cannot check; nor what a body (suites/) reads in the process of the gates, which is little.
//
//   node tools/gates/trace.mjs [--tier mr|daily] [<suite>…]     without a suite: all of the tier
//
// Exit code 1: holes. The build of the toolchain has to be current, or its own reads would count for the first suite.
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempDisposableSync, openSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize } from "node:path";
import { inTier, SUITES, suiteById } from "./catalogue.mjs";
import { reached } from "./inputs.mjs";
import { HARNESS_FILE, inputsOf, LOADED, NOBODY, REPO_ROOT as root, RESOLUTION, units } from "./scope.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

/** A process that lists one of these walks the repository, to look at names or to find what it reads: only what it opens is compared. */
const WIDE = ["packages", "crates", "tools", "tests"];
const walks = lines => WIDE.find(dir => lines.includes(`D+${dir}`) || lines.includes(`D+${dir}/`));

/** Whoever opens more than these of the sources of the toolchain, and has no use for them, looked whether it is current. */
const HASHED = 30;

/** What `lines` of the library say was read, each with how: tracked files that were opened, or are in a directory that was listed, and
 *  names that were looked for in a directory of the repository and are not there: a new file of that name would be read. */
export function readsOf(lines, inputs) {
  const found = new Map(), wide = walks(lines) !== undefined;
  for (const line of new Set(lines)) {
    const path = normalize(line.slice(2) || ".").replace(/\/$/, ""), kind = line[0];
    if (line[1] !== "+") {
      // the nearest package.json is looked for in each directory above a module, and the graph finds a new one in the same way
      if (basename(path) !== "package.json" && !/^(?:out|target|\.git)(?:\/|$)|(?:^|\/)(?:node_modules|dist)(?:\/|$)/.test(path) && inputs.below(dirname(path) + "/").length) found.set(path, "looked for");
      continue;
    }
    if (kind === "O" && inputs.files.has(path)) found.set(path, "opened");
    // a name in a directory that is listed is read, the content only when it is opened
    if (kind === "D" && path !== "." && !wide) for (const file of inputs.below(path + "/")) if (!file.slice(path.length + 1).includes("/") && !found.has(file)) found.set(file, `listed with ${path}/`);
  }
  return found;
}

/** What of `reads` is not in the closure of `unit`. The tests in a directory are no input of who lists or
 *  copies it (`within`), what a unit reads through `apart` its row says itself,
 *  and what it reads through a check of every change (surface.mjs) is checked there. */
export function holesOf(unit, reads, inputs) {
  const own = reached(inputs, [...unit.starts, ...LOADED]), checks = [...own.keys()].filter(node => node.startsWith("run:")).flatMap(node => inputs.readByCheck(node.slice(4)));
  const from = reached(inputs, [...own.keys(), ...unit.apart ?? [], ...checks]), many = [...from.keys()].filter(node => /^(?:below|project):/.test(node)), nodes = new Set([...from.keys()].map(node => node.replace(/^(?:run|program|loads|code|config|manifest):/, "")));
  return [...reads].filter(([file, how]) => !nodes.has(file) && !HARNESS_FILE.test(file) && !RESOLUTION.includes(file) && !NOBODY.some(pattern => pattern.test(file)) && !many.some(node => file.startsWith(node.slice(node.indexOf(":") + 1))) && !(how !== "opened" && file.endsWith(".test.mjs")));
}

if (import.meta.main) {
  if (process.platform !== "linux") throw Error("only on Linux");
  const args = process.argv.slice(2), tier = args[0] === "--tier" ? args.splice(0, 2)[1] : "mr";
  const chosen = args.length ? args.map(id => suiteById(id) ?? (() => { throw Error(`no suite ${id}`); })()) : SUITES.filter(suite => suite.when !== "check" && inTier(suite, tier) && !suite.id.startsWith("build/"));
  nativeLith();
  using dir = mkdtempDisposableSync(join(tmpdir(), "gates-trace-"));
  const library = join(dir.path, "trace.so");
  const built = spawnSync(process.env.CC ?? "cc", ["-shared", "-fPIC", "-O1", "-o", library, join(import.meta.dirname, "trace.c"), "-ldl"], { stdio: "inherit" });
  if (built.status !== 0) throw Error("cannot build the library that traces");
  const inputs = inputsOf(), all = units(inputs), notCovered = [], toolchain = new Set(Object.values(inputs.component).flat());
  let holes = 0;
  for (const suite of chosen) {
    const out = mkdtempDisposableSync(join(dir.path, "run-"));
    const log = join(root, "out/trace", suite.id.replace("/", "-") + ".log");
    mkdirSync(dirname(log), { recursive: true });
    const output = openSync(log, "w");
    const run = spawnSync(process.execPath, ["--no-warnings", join(root, "tools/gates.mjs"), "--tier", tier, "--step", suite.id], { cwd: root, stdio: ["ignore", output, output],
      env: { ...process.env, LD_PRELOAD: library, LITH_TRACE_ROOT: root, LITH_TRACE_OUT: out.path, LITH_TRACE_UNIT: "gates", LITH_STALE_ARCHIVES: "fail" } });
    closeSync(output);
    const logs = new Map(readdirSync(out.path).filter(name => name !== "gates").map(name => [name.replaceAll("+", "/"), readFileSync(join(out.path, name), "utf8").split("\n").filter(Boolean)]));
    const mine = all.filter(unit => unit.suite === suite), files = mine.filter(({ file }) => file);
    if (run.status === 2) notCovered.push(`${suite.id}: could not run here`);
    let count = 0;
    for (const unit of mine) {
      const lines = unit.file ? logs.get(unit.file) : [...logs.values()].flat();
      if (!lines) { if (run.status !== 2) notCovered.push(`${unit.file}: left no trace`); continue; }
      const reads = readsOf(lines, inputs), walked = walks(lines);
      if (walked) notCovered.push(`${unit.file ?? suite.id}: it lists all of ${walked}/, so only the files it opens are compared`);
      count += reads.size;
      let found = holesOf(unit, reads, inputs);
      const made = found.filter(([file, how]) => how === "opened" && toolchain.has(file));
      if (made.length > HASHED) {
        found = found.filter(([file]) => !toolchain.has(file));
        notCovered.push(`${unit.file ?? suite.id}: it hashed the sources of the toolchain, to see whether that is current, so what it reads of them besides is not known`);
      }
      for (const [file, how] of found) { holes++; console.log(`HOLE ${unit.file ?? suite.id} reads ${file} (${how})`); }
    }
    console.log(`${suite.id}: ${files.length ? `${files.length} test files, ` : ""}${count} reads of tracked files${run.status ? ` (the suite ended with ${run.status}: ${log})` : ""}`);
    out[Symbol.dispose]();
  }
  inputs.save();
  for (const line of notCovered) console.log(`NOT COVERED ${line}`);
  console.log(`${holes} holes, ${notCovered.length} not covered`);
  process.exitCode = holes ? 1 : 0;
}

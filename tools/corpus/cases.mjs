// Case discovery of corpus-run over tests/trace (this file only reads the corpus).
//   - every directory with suite.json is a suite; the directory of a suite's manifest (default expected.jsonl) is the root of case names;
//     files in a sub-suite directory belong only to the sub-suite (tests/trace/own/unit-migrations/native-only has its own expected.jsonl).
//   - cases: *.ts (not .d.ts); a directory with main.ts is one case (named by the directory), other .ts files in it are not separate cases.
//   - expected stdout: <stem>.dev.expected (dev configuration wins), otherwise <stem>.expected.
//   - expected outcome: the manifest row's expect, otherwise exit 1 → uncaught, otherwise ok.
//   - directives (the contiguous // comments at the file head): @tz, @include, @isolate, @deviation, @lith-internals;
//     @max-vm-mb N: the lith program runs under an address space limit of N MiB (Linux RLIMIT_AS, see runExe in worker.mjs).
//   - io cases: the source contains "out/tmp/"; run in a temporary cwd with out/tmp/<basename> created beforehand.
// A program's global name = its path relative to tests/trace (without extension; the directory for directory cases); the pass list uses it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const slash = (p) => p.split(sep).join("/");

function readSuite(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  return {
    kind: "run",
    reference: "node",
    manifest: "expected.jsonl",
    timeoutMs: 30000,
    ...data,
  };
}

function scan(dir, visit) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const p = join(dir, e.name);
    if (e.isDirectory() && !e.name.startsWith(".")) {
      if (visit(p, e) !== false) scan(p, visit);
    } else if (e.isFile()) visit(p, e);
  }
}

/** Manifest row table; rows with a repeated name are not silently overwritten: recorded in rows.duplicates (reference --check reports them). */
export function readManifest(file) {
  const rows = new Map();
  rows.duplicates = [];
  if (file === null || !existsSync(file)) return rows;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.name === undefined) continue;
    if (rows.has(row.name)) rows.duplicates.push(row.name);
    rows.set(row.name, row);
  }
  return rows;
}

/** Directives in the contiguous // comments at the file head (only the values the runner uses). */
export function parseDirectives(source) {
  const d = { tz: null, isolate: null, deviation: null, internals: false, includes: [], maxVmMb: null, nodeFlags: [] };
  for (const raw of source.split(/\r\n|[\r\n\u2028\u2029]/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith("//")) break;
    const m = /^\/\/\s*@([\w-]+)(.*)$/.exec(line);
    if (!m) continue;
    const [, tag, arg] = m;
    const value = arg.trim();
    if (tag === "include") d.includes.push(value);
    else if (tag === "lith-internals") d.internals = true;
    else if (tag === "max-vm-mb") {
      const mb = Number(value);
      if (!Number.isSafeInteger(mb) || mb < 1) throw new Error(`@max-vm-mb needs a positive integer in MiB: ${value}`);
      d.maxVmMb = mb;
    }
    // the Node reference run's extra flags (an API Node ships behind a flag, e.g. --experimental-eventsource); lith ignores them
    else if (tag === "node-flags") {
      const flags = (value.startsWith(":") ? value.slice(1) : value).trim().split(/\s+/).filter(Boolean);
      if (flags.length === 0 || flags.some((f) => !/^--experimental-[a-z-]+$/.test(f))) throw new Error(`@node-flags accepts only --experimental-<name>: ${value}`);
      d.nodeFlags.push(...flags);
    }
    else if (["tz", "isolate", "deviation"].includes(tag)) d[tag] = value.startsWith(":") ? value.slice(1).trim() : value;
  }
  return d;
}

export function expectedOutcome(row) {
  return row?.expect ?? (row?.exit === 1 ? "uncaught" : "ok");
}

/**
 * The programs of `all` to run: those named in `only` (a Set), else those whose name contains `filter`, as far as `keep` wants them.
 * A name that is no program and a selection without programs are a `problem`, not a run in which nothing failed.
 */
export function selectCases(all, { only, filter = "", keep = () => true }) {
  const unknown = [...(only ?? [])].filter((n) => !all.some((c) => c.name === n));
  if (unknown.length > 0) return { selected: [], problem: `not in tests/trace: ${unknown.join(", ")}` };
  const selected = all.filter((c) => (only ? only.has(c.name) : c.name.includes(filter)) && keep(c));
  return selected.length > 0 ? { selected } : { selected, problem: "no program selected" };
}

/** All programs under tests/trace, sorted by global name (deterministic). */
export function discoverCases(traceRoot) {
  const suiteDirs = [];
  scan(traceRoot, (p, e) => {
    if (e.isDirectory() && ["node_modules", "out", "build", "target"].includes(e.name)) return false;
    if (e.isFile() && e.name === "suite.json") suiteDirs.push(dirname(p));
  });
  const owned = new Set(suiteDirs);
  const cases = [];
  const manifestProblems = [];
  for (const dir of suiteDirs) {
    const suite = readSuite(join(dir, "suite.json"));
    const manifest = suite.manifest === null ? null : resolve(dir, suite.manifest);
    const nameRoot = manifest === null ? dir : dirname(manifest);
    const rows = readManifest(manifest);
    for (const name of rows.duplicates) manifestProblems.push(`${slash(relative(traceRoot, manifest))}: program ${name} has several rows (duplicate name; the old row is a merge leftover: delete it)`);
    const seen = new Set();
    const files = [];
    const mains = new Map();
    scan(dir, (p, e) => {
      if (e.isDirectory()) return !owned.has(p) && !["node_modules", "out", "build", "target"].includes(e.name);
      if (!/(?<!\.d)\.tsx?$/.test(e.name)) return;
      if (dirname(p) !== dir && /^main\.tsx?$/.test(e.name)) mains.set(dirname(p), p);
      files.push(p);
    });
    const entries = new Map();
    for (const [d, f] of mains) entries.set(f, d);
    for (const f of files) if (!entries.has(f)) entries.set(f, null);
    for (const [f, d] of [...entries]) {
      let parent = dirname(d ?? f);
      while (parent !== dir && !mains.has(parent)) parent = dirname(parent);
      if (parent !== dir) entries.delete(f);
    }
    for (const [file, directory] of entries) {
      const stem = file.replace(/\.tsx?$/, "");
      const suiteName = slash(relative(nameRoot, directory ?? stem));
      const name = slash(relative(traceRoot, directory ?? stem));
      const source = readFileSync(file, "utf8");
      const row = rows.get(suiteName);
      seen.add(suiteName);
      const dev = `${stem}.dev.expected`;
      cases.push({
        name,
        suiteName,
        ffiLibrary: suite.ffiLibrary ? resolve(dir, suite.ffiLibrary) : undefined,
        suite: slash(relative(traceRoot, dir)) || ".",
        file,
        expectedFile: existsSync(dev) ? dev : `${stem}.expected`,
        row: row ?? null,
        outcome: expectedOutcome(row),
        directives: parseDirectives(source),
        io: source.includes("out/tmp/"),
        ioDir: basename(suiteName),
        timeoutMs: suite.timeoutMs,
        manifestMissing: manifest !== null && row === undefined,
      });
    }
    if (manifest !== null) {
      for (const name of rows.keys()) {
        if (!seen.has(name)) manifestProblems.push(`${slash(relative(traceRoot, manifest))}: program ${name} is in the manifest but not on disk (orphan row: delete it)`);
      }
    }
  }
  cases.manifestProblems = manifestProblems;
  cases.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return cases;
}

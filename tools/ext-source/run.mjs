// Runs an external test source on demand. Never part of a gate.
//   node tools/ext-source/run.mjs <source> [--limit N] [--mode dev,release] [--jobs 4] [--case id] [--self-test] [--fetch]
//   swc-exec and v8-mjsunit, in batches: [--skip <files already tried>] [--files <files in this batch>]; v8-mjsunit: [--debug]
// tools/ext-source/convert/<source>.mjs exports
//   convert(dir, { limit, skip, batch, debug }) -> [{ id, files: { "main.ts": text, … }, expected?, inputs?: [{ id, text, expected? }] }]
// A program with `inputs` is built once per mode and run once per input: it reads the file named by the environment variable
// LITH_EXT_INPUT (lith:process env, lith:fs readFileSync). Vectors belong there, not in the source of many programs.
//   selfTest()                 throws when the converter is wrong
//   accounting()               after convert: { source, converted, skipped: { reason: n } }, source = converted + skipped
//   sabotage(program, input)   the same program with one checked value made wrong: { files?, text? }
// A green run says nothing about checks that never ran, so these are required:
//   - `checks` of a program (or of an input): how many checks the source has there, counted by the converter from the source.
//     The program counts the checks it executes and prints "checks <n>" as its last line.
//   - accounting() adds up.
//   - `--sabotage` runs the broken variant of every program against the right expectation, and each has to turn red.
// A program prints one line per check, "<check id> <result>". `expected` is the text an official vector demands. Without
// it Node's output is the expectation. Node's output is recorded in both cases, so a wrong vector or converter shows.
// Categories: pass, rejected (outside the subset, by diagnostic code), reference (Node fails or contradicts the vector),
// ice, build, crash, timeout, mismatch, unchecked (the last line is not "checks <n>" with the number the source has).
// With --sabotage: red (as it must be), green (the comparison cannot see a wrong value), or one of the above.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseDirectives } from "../corpus/cases.mjs";
import { locateLith, lithCheck, lithEnv } from "../corpus/lith.mjs";
import { pooled } from "../corpus/program.mjs";
import { nodeRun } from "../corpus/reference.mjs";
import * as shims from "../corpus/shims.mjs";
import { admit } from "../lib/joblock.mjs";
import { fetchSource, root } from "./fetch.mjs";

const str = { type: "string" }, bool = { type: "boolean" };
const { values: args, positionals: [name] } = parseArgs({ allowPositionals: true, options: {
  limit: str, skip: str, files: str, debug: bool, mode: str, jobs: str, case: str, "self-test": bool, fetch: bool, sabotage: bool } });
if (!name || !existsSync(join(root, "tests/ext", name, "source.json"))) throw Error("usage: run.mjs <source>, a directory of tests/ext with source.json");
const { source, dir } = fetchSource(name);
if (args.fetch) { console.log(dir); process.exit(0); }

// Nothing below needs the network or a credential: run in a namespace that has only loopback.
if (!process.env.LITH_EXT_ISOLATED) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/TOKEN|SECRET|PASSW|CREDENTIAL|API_?KEY|^SSH_|^GIT_|DISPLAY|^DBUS_|^XDG_RUNTIME|^XAUTH/i.test(k)));
  const wrap = ["-rn", "sh", "-c", 'ip link set lo up 2>/dev/null; exec "$@"', "sh"];
  const isolated = spawnSync("unshare", [...wrap, "true"]).status === 0;
  if (!isolated && source.code) throw Error("this source runs upstream code, and unshare -rn does not work here");
  if (!isolated) console.log("note: no network namespace here, the source has data only");
  // Asked here: inside the namespace the checkout belongs to another user, and git refuses it.
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const argv = [process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  const r = spawnSync(isolated ? "unshare" : argv[0], isolated ? [...wrap, ...argv] : argv.slice(1),
    { stdio: "inherit", env: { ...env, LITH_EXT_ISOLATED: "1", LITH_EXT_COMMIT: commit, TZ: "UTC", LC_ALL: "C.UTF-8" } });
  process.exit(r.status ?? 1);
}

const converter = await import(pathToFileURL(join(import.meta.dirname, "convert", name + ".mjs")).href);
await converter.selfTest();
if (args["self-test"]) { console.log("self-test ok"); process.exit(0); }
const modes = (args.mode ?? "dev,release").split(",");
if (modes.some(m => !["dev", "release"].includes(m))) throw Error("--mode dev,release");
const limit = args.limit === undefined ? Infinity : Number(args.limit);
const { workers } = admit({ workers: Number(args.jobs ?? 4), threads: 1 });
const all = await converter.convert(dir, { limit, skip: Number(args.skip ?? 0), batch: Number(args.files ?? Infinity), debug: args.debug });
if (new Set(all.map(c => c.id)).size !== all.length) throw Error("duplicate program ids");
const { source: total, converted, skipped } = converter.accounting();
if (![total, converted, ...Object.values(skipped)].every(Number.isSafeInteger) || total !== converted + Object.values(skipped).reduce((a, b) => a + b, 0)) {
  throw Error(`accounting does not add up: ${JSON.stringify({ total, converted, skipped })}`);
}
const cases = args.case ? all.filter(c => c.id === args.case) : all.slice(0, limit);
if (!cases.length) throw Error("no programs");

const out = join(root, "out/ext-source", name);
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(out, "run-"));
for (const [i, c] of cases.entries()) {
  c.dir = join(scratch, String(i));
  for (const [file, text] of Object.entries(c.files)) {
    const path = resolve(c.dir, file);
    if (!path.startsWith(c.dir + "/")) throw Error(`${c.id}: ${file} is outside the program`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  c.main = join(c.dir, "main.ts");
  // A package of its own: the build takes no tsconfig of the checkout.
  if (!("package.json" in c.files)) writeFileSync(join(c.dir, "package.json"), '{"type":"module"}\n');
}
writeFileSync(join(scratch, "suite.json"), JSON.stringify({ reference: "node" }));
const commit = process.env.LITH_EXT_COMMIT;
const reports = [];
/** The program ran to its end and executed as many checks as the source has. */
const complete = (c, stdout) => Number.isSafeInteger(c.checks) && c.checks > 0 && stdout.endsWith(`\nchecks ${c.checks}\n`);
const record = (c, mode, category, detail = "") => {
  reports.push({ id: c.id, mode, category, detail: String(detail).slice(0, 4000), dir: c.dir });
  if (!["pass", "rejected", "red"].includes(category)) console.error(mode, category, c.id, String(detail).slice(0, 300));
};

const lith = locateLith();
if (lith.problem !== undefined) throw Error(lith.problem);
const front = await pooled(cases, workers, c => lithCheck(lith, c.main));

/** Lines that differ, by position: a check prints exactly one line. */
function difference(want, got) {
  const a = want.split("\n"), b = got.split("\n"), rows = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) rows.push(`want ${JSON.stringify(a[i])} got ${JSON.stringify(b[i])}`);
  return { count: rows.length, text: rows.slice(0, 20).join("\n") };
}
const exec = (file, argv, options) => new Promise(done =>
  execFile(file, argv, { maxBuffer: 256 << 20, ...options }, (error, stdout, stderr) => done({ error, stdout, stderr })));
// At most `workers` builds and runs at a time, over all programs: the inputs of one program run side by side.
let active = 0;
const waiting = [];
async function limited(...call) {
  if (active === workers) await new Promise(go => waiting.push(go));
  else active++;
  try { return await exec(...call); } finally {
    // The place passes straight to the next one, so nobody can take it in between.
    if (waiting.length) waiting.shift()();
    else active--;
  }
}
let lines = 0;
const nodeDiffers = [];
/** What Node prints, or why it is no reference. nodeRun is synchronous, so the variable belongs to this run alone. */
function reference(c, input) {
  if (input) process.env.LITH_EXT_INPUT = input.path;
  try {
    const node = nodeRun({ file: c.main, name: c.id, suite: ".", directives: parseDirectives(c.files["main.ts"]), timeoutMs: 60000 }, shims, c.dir, scratch);
    if (node.skip !== undefined) return { problem: node.skip };
    return node.code === 0 && !node.signal ? { stdout: node.stdout.toString() } : { problem: `Node exited ${node.signal ?? node.code}` };
  } catch (e) { return { problem: e.message }; } finally { delete process.env.LITH_EXT_INPUT; }
}
async function one(c, fe) {
  if (fe.outcome !== "ok") {
    const codes = [...new Set((fe.diags ?? []).map(d => d.code))].sort().join(" ");
    for (const m of modes) record(c, m, fe.outcome === "rejected" ? "rejected" : "ice", codes ? codes + "\n" + JSON.stringify(fe.diags.slice(0, 3)) : fe.error);
    return;
  }
  const runs = [];
  for (const [i, input] of (c.inputs ?? [undefined]).entries()) {
    const r = { id: input ? c.id + ":" + input.id : c.id, dir: c.dir, checks: (input ?? c).checks };
    if (input) {
      r.path = join(c.dir, "input-" + i);
      writeFileSync(r.path, input.text);
    }
    const official = input ? input.expected : c.expected;
    const node = reference(c, input && r);
    if (node.stdout === undefined && official === undefined) {
      for (const m of modes) record(r, m, "reference", node.problem);
      continue;
    }
    r.want = official ?? node.stdout;
    // An official vector that Node contradicts is looked at by hand, whatever the program does.
    if (node.stdout === undefined) nodeDiffers.push({ id: r.id, text: node.problem });
    else if (node.stdout !== r.want) nodeDiffers.push({ id: r.id, ...difference(r.want, node.stdout) });
    if (!complete(r, r.want)) {
      for (const m of modes) record(r, m, "unchecked", `the source has ${r.checks} checks, the expectation ends with ${JSON.stringify(r.want.slice(-60))}`);
      continue;
    }
    lines += r.want.split("\n").length - 1;
    runs.push(r);
  }
  if (!runs.length) return;
  if (args.sabotage) {
    // One input is enough: the comparison is the same for all of them.
    runs.length = 1;
    const broken = converter.sabotage(c, c.inputs?.find(i => runs[0].id === c.id + ":" + i.id));
    if (!broken?.files === !broken?.text) throw Error(c.id + ": sabotage() returns files or text");
    for (const [file, text] of Object.entries(broken.files ?? {})) writeFileSync(join(c.dir, file), text);
    if (broken.text !== undefined) writeFileSync(runs[0].path, broken.text);
  }
  for (const m of modes) {
    const bin = join(c.dir, m);
    const build = await limited(lith.bin, ["build", c.main, "--" + m, "--jobs", "1", "-o", bin], { timeout: 600000, env: lithEnv(lith) });
    if (build.error) {
      for (const r of runs) record(r, m, /\bICE\b/.test(build.stderr) ? "ice" : "build", build.stderr || build.error.message);
      continue;
    }
    let keep = false;
    await Promise.all(runs.map(async x => {
      const r = await limited(bin, [], { cwd: c.dir, timeout: 60000, env: { TZ: "UTC", LC_ALL: "C.UTF-8", HOME: c.dir, PATH: "/nonexistent", ...(x.path && { LITH_EXT_INPUT: x.path }) } });
      if (r.stdout === x.want && !r.error) return record(x, m, args.sabotage ? "green" : "pass");
      // A broken program that dies proves nothing about the comparison: it has to finish and print another value.
      if (args.sabotage && !r.error && complete(x, r.stdout)) return record(x, m, "red", difference(x.want, r.stdout).text);
      // Exit 0 with the end of the output missing: the binary stays, to be run again by hand.
      const lost = !r.error && x.want.startsWith(r.stdout);
      keep ||= lost;
      const d = difference(x.want, r.stdout);
      record(x, m, r.error?.killed ? "timeout" : r.error ? "crash" : "mismatch", `${d.count} lines differ, exit ${r.error?.signal ?? r.error?.code ?? 0}${lost ? `, output cut short, binary kept at ${bin}` : ""}\n${r.stderr.slice(0, 500)}\n${d.text}`);
    }));
    if (!keep) rmSync(bin, { force: true });
  }
}
const queue = cases.entries();
await Promise.all(Array.from({ length: workers }, async () => { for (const [i, c] of queue) await one(c, front[i]); }));

const count = (rows, key) => Object.fromEntries(Object.entries(Object.groupBy(rows, key)).map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]));
const report = {
  source: name, commit, sabotage: !!args.sabotage, accounting: { source: total, converted, skipped }, programs: cases.length, lines, seconds: Math.round(performance.now() / 1000),
  categories: Object.fromEntries(modes.map(m => [m, count(reports.filter(r => r.mode === m), r => r.category)])),
  rejectedBy: count(reports.filter(r => r.category === "rejected" && r.mode === modes[0]).flatMap(r => r.detail.split("\n")[0].split(" ")), x => x),
  nodeDiffers,
  reports,
};
writeFileSync(join(out, (args.sabotage ? "sabotage" : args.case ? "case" : "report") + ".json"), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, nodeDiffers: report.nodeDiffers.length, reports: undefined }));
console.log("programs in", scratch);
if (reports.some(r => !["pass", "rejected", "red"].includes(r.category))) process.exitCode = 1;

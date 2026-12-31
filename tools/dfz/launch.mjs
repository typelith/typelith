// Optional launchers. Each trial has its own project and cache history.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { admit } from "../lib/joblock.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { verifying } from "../lib/verify.mjs";

const root = resolve(import.meta.dirname, "../..");
const str = { type: "string" };

export function options(extra = {}, args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: { seeds: str, duration: str, jobs: str,
    "save-dir": str, "no-reduce": { type: "boolean" }, ...extra } });
  const range = /^(\d+)(?:\.\.(\d+))?$/.exec(v.seeds ?? (v.duration ? "4294967296" : "1"));
  if (!range) throw Error("expected --seeds N or A..B");
  const first = range[2] ? Number(range[1]) : 0;
  const last = range[2] ? Number(range[2]) : Number(range[1]) - 1;
  const duration = Number(v.duration ?? Infinity);
  const jobs = Number(v.jobs ?? 4);
  if (first > last || last > 0xffffffff || !(duration > 0) || (v.duration !== undefined && !Number.isFinite(duration))
      || !Number.isSafeInteger(jobs) || jobs < 1) throw Error("invalid seed range, duration or jobs");
  delete v.seeds;
  return { ...v, first, last, jobs, duration };
}

// Remove chunks, then single elements. Re-test against the same failure in the same phase.
export async function minimize(items, fails) {
  for (let width = items.length; width; width = Math.floor(width / 2)) {
    for (let i = 0; i < items.length;) {
      const rest = items.slice(0, i).concat(items.slice(i + width));
      if (await fails(rest)) items = rest;
      else i += width;
    }
  }
  return items;
}

function write(dir, files) {
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
}
function run(cmd, args, cwd, env, timeout = 30000) {
  const r = spawnSync(cmd, args, { cwd, env, timeout, killSignal: "SIGKILL", maxBuffer: 32 << 20 });
  if (r.error && r.error.code !== "ETIMEDOUT") throw r.error;
  return r;
}

async function judge(dir, sequence, spec, threads) {
  const env = { ...process.env, TZ: "UTC", LC_ALL: "C.UTF-8" };
  const expected = [];
  const oracle = join(dir, "node");
  const binary = join(dir, "program");
  const entry = join(dir, "main.ts");
  for (const [index, files] of sequence.entries()) {
    write(dir, files);
    write(oracle, spec.node ? spec.node(files) : files);
    const ref = run(process.execPath, ["main.ts"], oracle, { ...env, ...spec.env });
    if (ref.status !== 0 || !ref.stdout.length)
      return { kind: "oracle", detail: String(ref.signal ?? ref.stderr), expected };
    expected.push(ref.stdout);
    for (const mode of spec.modes ?? ["dev", "release"]) {
      const cold = mode.endsWith("-cold");
      const flags = cold ? ["--no-cache"] : spec.cache ? ["--cache-dir", join(dir, "cache")] : [];
      const phase = index + "-" + mode;
      const build = run(nativeLith(), ["build", entry, "--" + mode.split("-")[0],
        "--jobs", String(threads), "-o", binary, ...flags], dir,
        spec.cache ? { ...env, ...verifying(["cache"], env) } : env, 300000);
      const log = String(build.stdout) + build.stderr;
      const mismatch = /cache-mismatch|tier0 VERIFY mismatch/i.test(log);
      if (build.status !== 0 || mismatch) {
        const kind = build.signal ? "compile-crash" : mismatch ? "cache" :
          /certificate|\bICE\b|MirIce|internal error/i.test(log) ? "cert" : "reject";
        return { kind, phase, detail: build.signal ?? log, expected };
      }
      const actual = run(binary, [], dir, { ...env, ...spec.env });
      if (actual.status !== 0 || !actual.stdout.equals(ref.stdout))
        return { kind: actual.status === 0 ? "mismatch" : "crash", phase,
          detail: actual.signal ?? String(actual.stderr) + actual.stdout, expected };
    }
  }
  return (await spec.hot?.(dir, sequence, expected, threads)) ?? { kind: "pass" };
}

export async function launch(opts, generate) {
  if (process.version !== "v26.12.1") throw Error("requires Node 26.12.1");
  const lease = admit({ threads: opts.jobs });
  const deadline = performance.now() + opts.duration * 1000;
  const out = join(root, "out");
  mkdirSync(out, { recursive: true });
  let passed = 0;
  try {
    for (let seed = opts.first; seed <= opts.last; seed++) {
      if (passed && performance.now() >= deadline) break;
      const spec = generate(seed, opts.last);
      const end = spec.end ?? seed;
      const range = end === seed ? String(seed) : seed + ".." + end;
      const trial = async seq => {
        const dir = mkdtempSync(join(out, "hunt-"));
        try { return await judge(dir, seq, spec, lease.threads); }
        finally { rmSync(dir, { recursive: true, force: true }); }
      };
      let seq = spec.sequence;
      let result = await trial(seq);
      if (result.kind === "pass") {
        console.log("PASS", range);
        passed += end - seed + 1;
        seed = end;
        continue;
      }
      const base = resolve(opts["save-dir"] ?? join(out, "fuzz-findings"));
      mkdirSync(base, { recursive: true });
      const saved = mkdtempSync(join(base, result.kind + "-" + seed + "-"));
      const save = () => {
        seq.slice(0, result.expected.length + (result.kind === "oracle" ? 1 : 0)).forEach((files, i) => {
          const folder = join(saved, "v" + i);
          rmSync(folder, { recursive: true, force: true });
          write(folder, files);
          if (result.expected[i]) writeFileSync(join(folder, "main.expected"), result.expected[i]);
        });
        const args = [process.argv[1], "--seeds", seed + ".." + end, "--jobs", String(opts.jobs)];
        for (const key of ["domain", "mode"]) if (opts[key]) args.push("--" + key, opts[key]);
        writeFileSync(join(saved, "replay.json"), JSON.stringify({ args, phase: result.phase, env: spec.env, detail: result.detail }, null, 2));
      };
      console.error("FAIL", range, result.kind, result.phase, saved, result.detail.slice(0, 1000));
      process.exitCode = 1;
      save();
      if (!opts["no-reduce"] && !["oracle", "reject"].includes(result.kind)) {
        const keep = async candidate => {
          const r = await trial(candidate);
          if (r.kind !== result.kind || r.phase !== result.phase) return false;
          result = r;
          seq = candidate;
          save();
          return true;
        };
        const names = Object.keys(seq[0]);
        await minimize(names.filter(n => n !== "main.ts"), rest =>
          keep(seq.map(files => Object.fromEntries(Object.entries(files).filter(([n]) => n === "main.ts" || rest.includes(n))))));
        for (const name of Object.keys(seq[0])) {
          const lines = seq.map(files => files[name].split("\n"));
          const ids = Array.from({ length: Math.max(...lines.map(a => a.length)) }, (_, i) => i);
          await minimize(ids, rest => keep(seq.map((files, i) => ({ ...files,
            [name]: rest.map(j => lines[i][j]).join("\n") }))));
        }
      }
      break;
    }
  } finally { lease.release(); }
}

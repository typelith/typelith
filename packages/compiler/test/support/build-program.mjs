// How a test builds a program and how it runs one. The two have limits of their own, and an error says which one was reached.
//
// The build runs under a watcher, which is this file started as a program: a test waits for its build synchronously, so it can neither
// report a slow one nor end what the build started. The watcher writes to the test's own stderr, which it gets as fd 3.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { writeSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { machineLoad } from "../../../../tools/lib/machine-load.mjs";
import { nativeLith } from "../../../../tools/lib/native-lith.mjs";

// It only ends a hang. Measured on an arm64 server with an empty cache: 194-215 s alone, 296-346 s with eight builds at once (24 samples, load
// 53-78). Twice the slowest.
export const BUILD_LIMIT_MS = 12 * 60_000;
const SLOW_MS = 4 * 60_000;
const TIMED_OUT = 124; // no exit code of `lith`
const GRACE_MS = 5000; // for `lith` to remove its directories

export class BuildTimeout extends Error {}

/**
 * `lith build ...args`; returns what it printed. Throws `BuildTimeout` past the limit, and an error with `status`, `stdout` and `stderr`
 * when the build fails. `cli` (a command), `limitMs` and `slowMs` are for the test of this file.
 */
export function buildProgram(args, options) {
  return printed(spawnSync(...watched(args, options)));
}

/** The same without blocking, for builds side by side. */
export function buildProgramAsync(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(...watched(args, options)), texts = { stdout: "", stderr: "" };
    for (const name in texts) child[name].setEncoding("utf8").on("data", text => { texts[name] += text; });
    child.on("error", reject);
    child.on("close", (status, signal) => {
      try { resolve(printed({ status, signal, ...texts })); } catch (error) { reject(error); }
    });
  });
}

function watched(args, { cwd, env = process.env, cli = [nativeLith()], limitMs = BUILD_LIMIT_MS, slowMs = SLOW_MS } = {}) {
  return [process.execPath, ["--no-warnings", import.meta.filename, String(limitMs), String(slowMs), ...cli, "build", ...args],
    { cwd, env, encoding: "utf8", maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe", 2] }];
}

function printed({ status, signal, error, stdout, stderr }) {
  if (error) throw error;
  if (status === TIMED_OUT) throw new BuildTimeout(stderr);
  if (status !== 0) throw Object.assign(new Error(`the build failed (${signal ?? "exit " + status}):\n${stdout}${stderr}`), { status, stdout, stderr });
  return stdout;
}

/** `execFileSync` of a built program. */
export function runProgram(exe, args = [], options = {}) {
  const timeout = options.timeout ?? 60_000;
  try {
    return execFileSync(exe, args, { encoding: "utf8", maxBuffer: 32 << 20, ...options, timeout });
  } catch (error) {
    if (error.code === "ETIMEDOUT") error.message = `the program (not its build) ran past its limit of ${timeout / 1000} s: ${basename(exe)} ${args.join(" ")}`;
    throw error;
  }
}

/** What the build is at: the tools it runs, with their CPU time, and the last line it wrote (LITH_TIMING: the last step that ended). */
function at(pid, last) {
  const rows = process.platform === "win32" ? [] : execFileSync("ps", ["-Ao", "pid=,ppid=,time=,args="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .trim().split("\n").map(line => line.trim().split(/\s+/));
  const tree = new Set([String(pid)]);
  for (let grown = 0; grown !== tree.size;) {
    grown = tree.size;
    for (const [p, parent] of rows) if (tree.has(parent)) tree.add(p);
  }
  const running = rows.filter(r => tree.has(r[0])).map(([p, , time, exe]) => `${p === String(pid) ? "lith" : basename(exe)} (CPU ${time})`);
  const { load, io } = machineLoad();
  return `running: ${running.join(", ") || "unknown"}; last line: ${last || "none"}; load ${load.toFixed(0)} on ${availableParallelism()} CPUs${io === undefined ? "" : `, ${io} % of the time all waited for the disk`}`;
}

function watch([limitMs, slowMs, ...command]) {
  const start = performance.now(), test = process.ppid, windows = process.platform === "win32";
  const child = spawn(command[0], command.slice(1),
    { detached: !windows, stdio: ["ignore", "inherit", "pipe"], env: { ...process.env, LITH_TIMING: "1" } });
  let last = "", ended, reported = false;
  child.stderr.setEncoding("utf8").on("data", text => {
    process.stderr.write(text);
    last = text.trimEnd().split("\n").at(-1).slice(0, 200) || last;
  });
  const kill = name => {
    try {
      if (windows) execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-child.pid, name);
    } catch {} // it has ended
  };
  const end = code => {
    if (ended !== undefined) return;
    ended = code;
    clearInterval(timer);
    kill("SIGTERM");
    setTimeout(finish, GRACE_MS);
  };
  const finish = () => { kill("SIGKILL"); process.exit(ended); };
  child.on("error", error => { console.error(error.message); process.exit(1); });
  child.on("close", (code, signal) => {
    if (ended !== undefined) return finish();
    if (signal) console.error("the build was ended by " + signal);
    process.exit(code ?? 1);
  });
  const timer = setInterval(() => {
    const ms = performance.now() - start;
    if (ms >= limitMs) {
      process.stderr.write(`\nthe build (not the program) ran past its limit of ${limitMs / 1000} s; ${at(child.pid, last)}\n`);
      end(TIMED_OUT);
    } else if (process.ppid !== test) end(1);
    else if (ms >= slowMs && !reported) {
      reported = true;
      const text = `slow build: ${Math.round(ms / 1000)} s so far, ended at ${limitMs / 1000} s; ${at(child.pid, last)}; ${command.join(" ")}\n`;
      try { writeSync(3, text); } catch {} // nobody reads the test's output any more
    }
  }, Math.min(1000, limitMs / 10));
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => end(1));
}

if (import.meta.main) watch(process.argv.slice(2).map((arg, i) => i < 2 ? Number(arg) : arg));

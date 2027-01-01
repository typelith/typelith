// One queue per Linux build account, independent of checkout and TMPDIR.
// FIFO among feasible requests. While the head cannot run, the first fitting
// non-quiet waiter can backfill until the head's LITH_JOBLOCK_BACKFILL_SECONDS
// since enqueue (default 600, zero drains immediately). After drainAt, a quiet
// or full-width head drains the box; a wide non-quiet head reserves only the
// cores (and restricted-mask CPUs) it needs so narrower non-quiet waiters can
// still backfill onto slack CPUs without delaying or starving the head. Quiet
// stays exclusive.
// Requests wider than their entire mask or machine wait for cancellation
// without reserving a drain. Inspect live leases with node tools/lib/joblock.mjs --status.
// From the box nix-shell: node tools/lib/joblock.mjs WORKERS THREADS [--quiet] COMMAND ...
// e.g. node tools/lib/joblock.mjs 1 4 cargo test --locked
//      node tools/lib/joblock.mjs 4 1 node --test --test-concurrency=4 ...
// Direct entry points acquire pmu.lock themselves.
// joblock.history beside the queue (LITH_JOBLOCK_DIR, default ~/.cache/lith) says who held what: one JSON line when a lease is granted and one when its process ends it (a
// killed process writes none); past 4 MiB the file moves to joblock.history.1.
// Each lease lasts for the owner's /proc lifetime. No wall-time expiry:
// a long synchronous cargo or lake build cannot heartbeat.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpus, homedir } from "node:os";
import { join } from "node:path";

import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";

const work = process.env.LITH_JOBLOCK_DIR || join(homedir(), ".cache/lith");
const state = join(work, "joblock.json");
const history = join(work, "joblock.history");
const HISTORY_BYTES = 4 << 20;
const env = process.env;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Only Linux has the queue. Elsewhere a request is granted at once, at the width that it asks for.
export const queued = process.platform === "linux";
// The cores of the machine, or LITH_JOBLOCK_CORES where it is shared with other work.
export const capacity = Number(queued && env.LITH_JOBLOCK_CORES || cpus().length);
export const nativeBuildThreads = () => Number(env.LITH_MAX_JOBS || Math.min(8, capacity));

function identity(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // comm may contain spaces and ')'. Field 3 is state, 4 ppid, 22 start ticks.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] !== "Z") return { parent: Number(fields[1]), start: fields[19] };
  } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "ESRCH") throw e;
  }
}

function queue() {
  try {
    return JSON.parse(readFileSync(state, "utf8")).filter(r => identity(r.pid)?.start === r.start);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    // A crash before the state was written durably left it empty or cut (a reboot, "Unexpected end of JSON
    // input"). Leases live only as long as their owners' processes, which a crash ended, so the queue restarts empty.
    if (e instanceof SyntaxError) {
      console.error(`[joblock] ${state} is unreadable (${e.message}); starting from an empty queue`);
      return [];
    }
    throw e;
  }
}

// flock(2) locks the open file description shared with the child on fd 3.
// Closing our fd releases it, even on SIGKILL. Never rename the lock inode.
function lock(name, shared = false) {
  const fd = openSync(join(work, name), "a", 0o600);
  const r = spawnSync("flock", ["-n", shared ? "-s" : "-x", "3"], { stdio: ["ignore", "ignore", "inherit", fd] });
  if (r.status === 0) return fd;
  closeSync(fd);
  if (r.status !== 1) throw r.error ?? new Error(`flock ${name} failed: ${r.status}`);
}

function transaction(change) {
  for (let n = 0; ; n++) {
    const fd = lock("joblock.lock");
    if (fd === undefined) {
      if (n % 50 === 0) console.error("[joblock] waiting for queue mutex");
      sleep(100);
      continue;
    }
    try {
      const rows = queue();
      const before = JSON.stringify(rows);
      const result = change(rows);
      const after = JSON.stringify(rows);
      if (after !== before) writeFileAtomicSync(state, after, 0o600);
      return result;
    } finally {
      closeSync(fd);
    }
  }
}

// The start of a command line without what may be a secret: no value of an environment assignment, of an option or a header
// that names one, no bearer token and no password in a URL.
export function shownCommand(args) {
  const secret = "(?:token|secret|passw(?:or)?d|pass|key|auth(?:orization)?|cookie|credential)";
  const value = `(?:"[^"]*"|'[^']*'|[^\\s"';&|]+)`;
  return args.join(" ")
    .replace(new RegExp(`\\b([A-Za-z_]\\w*=)${value}`, "g"), (all, name) => (/^[A-Z_][A-Z0-9_]*=$/.test(name) || new RegExp(secret, "i").test(name) ? name + "…" : all))
    .replace(/\b(bearer|basic)\s+[^\s"']+/gi, "$1 …")
    .replace(new RegExp(`(--?[\\w-]*${secret}[\\w-]*(?:=|\\s+)|[\\w-]*${secret}[\\w-]*:\\s*)${value}`, "gi"), "$1…")
    .replace(/(sshpass\s+-p\s*|\s(?:-u|--user)[\s=]+(?=[^\s:]+:))[^\s"']+/g, "$1…")
    .replace(/(:\/\/)[^\s/@"']+@/g, "$1…@")
    .slice(0, 200);
}

// Called inside a transaction, so the move to .1 has one writer. A history that cannot be written stops no job.
function record(entry) {
  try {
    if (statSync(history, { throwIfNoEntry: false })?.size >= HISTORY_BYTES) renameSync(history, history + ".1");
    appendFileSync(history, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
  } catch (e) {
    console.error(`[joblock] no history: ${e.message}`);
  }
}

// Pids from this process up to init. A lease is inherited only through ancestry, never by name alone.
function ancestry() {
  const chain = [];
  for (let pid = process.pid; pid > 1 && !chain.includes(pid); pid = identity(pid)?.parent) chain.push(pid);
  return chain;
}

// A holder that spawns a nested admission (gates.mjs -> corpus-run) must never queue behind the cores its own
// ancestor holds. LITH_LEASE names the reservation, but any intermediate that rebuilds the environment (env -i, an explicit
// env object, a launcher that scrubs LITH_*) loses it, and the child then waited for tokens held by its synchronous caller
// (a 34 minute stall). So the reservation is also found by walking the ancestors and matching a granted ticket
// whose pid and start ticks are unchanged (pid reuse cannot forge it). A token that is present but wrong still throws.
function inherited() {
  const chain = ancestry();
  const rows = queue().filter(r => r.cpus);
  let lease;
  if (env.LITH_LEASE) {
    lease = rows.find(r => r.id === env.LITH_LEASE);
    if (!lease) throw new Error("expired LITH_LEASE");
    if (!chain.includes(lease.pid)) throw new Error("LITH_LEASE owner is not an ancestor");
  } else {
    // Nearest ancestor first: a nested holder's own reservation is the narrower one.
    for (const pid of chain) if ((lease = rows.find(r => r.pid === pid))) break;
    if (!lease) return;
  }
  const cores = env.LITH_LEASE && env.LITH_LEASE_SIZE !== undefined ? Number(env.LITH_LEASE_SIZE) : lease.cores;
  if (!Number.isSafeInteger(cores) || cores < 1 || cores > lease.cores) throw new Error("invalid nested reservation");
  return { ...lease, cores };
}

// Legacy launchers use "flock pmu.lock node ...". That exclusive
// window has already started. Verify the actual inherited open description,
// never a pathname alone or an environment flag. Its owner handles release.
function ownsWindow() {
  const pmu = statSync(join(work, "pmu.lock"), { throwIfNoEntry: false });
  if (!pmu) return false;
  for (const name of readdirSync("/proc/self/fdinfo")) {
    try {
      const file = fstatSync(Number(name));
      if (file.dev !== pmu.dev || file.ino !== pmu.ino) continue;
      if (/FLOCK\s+ADVISORY\s+WRITE/.test(readFileSync("/proc/self/fdinfo/" + name, "utf8"))) return true;
    } catch (e) {
      if (e.code !== "EBADF" && e.code !== "ENOENT") throw e;
    }
  }
  return false;
}

// Linux CLOCK_MONOTONIC is shared across processes and immune to wall clock changes.
const now = () => Number(process.hrtime.bigint() / 1000000n);

// Maximum subset sum of `sizes` not exceeding `limit`.
// After a non-quiet head's drainAt, a waiter whose width fits in `limit - maxSubsetSum(...)`
// cannot delay `head` under any completion order of currently running leases.
function maxSubsetSum(sizes, limit) {
  if (limit <= 0) return 0;
  let reachable = 1n;
  const bound = (1n << BigInt(limit + 1)) - 1n;
  for (const s of sizes) {
    if (s > 0 && s <= limit) reachable = (reachable | (reachable << BigInt(s))) & bound;
  }
  return reachable.toString(2).length - 1;
}

export function pickCpus(mask, cores, busy, avoid) {
  if (!avoid) return mask.filter(cpu => !busy.has(cpu)).slice(0, cores);
  const preferred = [];
  const fallback = [];
  for (const cpu of mask) {
    if (busy.has(cpu)) continue;
    (avoid.has(cpu) ? fallback : preferred).push(cpu);
  }
  return preferred.length >= cores
    ? preferred.slice(0, cores)
    : preferred.concat(fallback).slice(0, cores);
}

export function nextRequest(waiting, running, { cap = capacity, at = now() } = {}) {
  // A pre-upgrade ticket has no mask or deadline. Respect its FIFO position.
  const head = waiting.find(r => r.cores <= cap && (!r.mask || r.cores <= r.mask.length));
  if (!head) return;
  const busy = new Set(running.flatMap(r => r.cpus));
  const fits = r => (!r.quiet || !busy.size) && busy.size + r.cores <= cap &&
    r.mask.filter(cpu => !busy.has(cpu)).length >= r.cores;
  if (!head.mask || fits(head)) return head;
  if (at < head.drainAt) return waiting.find(r => !r.quiet && r.mask && fits(r));
  // After drainAt: a quiet or full-width head needs the whole machine drained; a wide non-quiet
  // head reserves only the cores (and restricted-mask CPUs) it needs so narrower waiters can
  // backfill onto slack CPUs without delaying or starving the head.
  if (head.quiet) return;
  const globalLimit = cap - head.cores;
  const globalSlack = globalLimit - maxSubsetSum(running.map(r => r.cpus.length), globalLimit);
  if (globalSlack <= 0) return;
  const restricted = head.mask.length < cap;
  const headMask = restricted ? new Set(head.mask) : undefined;
  const maskLimit = restricted ? head.mask.length - head.cores : 0;
  const maskSlack = restricted
    ? maskLimit - maxSubsetSum(
      running.filter(r => r.cpus.length <= globalLimit).map(r => r.cpus.filter(c => headMask.has(c)).length),
      maskLimit,
    )
    : 0;
  return waiting.find(r => {
    if (r.id === head.id || r.quiet || !r.mask || !fits(r) || r.cores > globalSlack) return false;
    if (!restricted) return true;
    const chosen = pickCpus(r.mask, r.cores, busy, headMask);
    const inHeadMask = chosen.filter(c => headMask.has(c)).length;
    return inHeadMask <= maskSlack;
  });
}

function status() {
  return queue().map(({ pid, cores, quiet, cpus, queuedAt, admittedAt }) => {
    let cmd;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      cmd = args.slice(0, args.includes("-e") ? 2 : 8).join(" ").trim();
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ESRCH") return null;
      throw e;
    }
    const waitedSeconds = queuedAt === undefined ? null : Math.floor(((admittedAt ?? now()) - queuedAt) / 1000);
    return { pid, cmd, cores, quiet, waitedSeconds, cpus: cpus ?? null };
  }).filter(Boolean);
}

function acquire(cores, quiet, command) {
  mkdirSync(work, { recursive: true });
  const external = ownsWindow();
  quiet ||= external;
  const pid = process.pid;
  const seconds = Number(env.LITH_JOBLOCK_BACKFILL_SECONDS ?? 600);
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error("invalid LITH_JOBLOCK_BACKFILL_SECONDS");
  const allowed = /^Cpus_allowed_list:\s*(.+)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
  const mask = allowed.split(",").flatMap(range => {
    const [lo, hi = lo] = range.split("-").map(Number);
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  });
  const queuedAt = now();
  const ticket = { id: randomUUID(), pid, start: identity(pid).start, cores, quiet, external,
    mask, queuedAt, drainAt: queuedAt + seconds * 1000 };
  const pin = list => execFileSync("taskset", ["-apc", list, String(pid)], { stdio: ["ignore", "ignore", "inherit"] });
  for (let attempt = 0; ; attempt++) {
    // Only who may start takes the mutex. With 35 waiters each taking it four times a second, a job that had ended waited
    // for minutes to give its cores back. The state is replaced whole, so it can be read without the mutex.
    if (attempt % 40 !== 0) {
      const rows = queue();
      if (nextRequest(rows.filter(r => !r.cpus && (!external || r.external)), rows.filter(r => r.cpus))?.id !== ticket.id) {
        sleep(250);
        continue;
      }
    }
    const grant = transaction(rows => {
      if (!attempt) rows.push(ticket);
      // A pre-existing exclusive owner must finish before ordinary waiters
      // can acquire pmu.lock. Queue its children in order inside that window.
      const waiting = rows.filter(r => !r.cpus && (!external || r.external));
      const position = waiting.findIndex(r => r.id === ticket.id);
      if (position < 0) throw new Error("lost joblock ticket");
      const running = rows.filter(r => r.cpus);
      const busy = new Set(running.flatMap(r => r.cpus));
      const status = `pid=${pid} request=${cores} used=${busy.size}/${capacity} quiet=${quiet}`;
      if (nextRequest(waiting, running)?.id === ticket.id) {
        const fd = external ? null : lock("pmu.lock", !quiet);
        if (fd !== undefined) {
          const row = waiting[position];
          const head = waiting.find(r => r.cores <= capacity && (!r.mask || r.cores <= r.mask.length));
          const avoid = head && head.id !== ticket.id && head.mask && head.mask.length < capacity
            ? new Set(head.mask)
            : undefined;
          row.cpus = pickCpus(mask, cores, busy, avoid);
          row.admittedAt = now();
          delete row.mask;
          console.error(`[joblock] admitted ${status} cpus=${row.cpus}`);
          record({ event: "start", id: row.id, pid, cores, quiet, cwd: process.cwd(), command: shownCommand(command) });
          return { fd, row };
        }
      }
      if (attempt % 40 === 0) console.error(`[joblock] queued #${position + 1} ${status}`);
    });
    if (grant) {
      const release = code => {
        if (grant.fd !== null) closeSync(grant.fd);
        transaction(rows => {
          const i = rows.findIndex(r => r.id === ticket.id);
          if (i >= 0) rows.splice(i, 1);
          // No code: the process goes on and only gives the lease back.
          record({ event: "end", id: ticket.id, pid, code });
        });
      };
      process.once("exit", release);
      pin(grant.row.cpus.join(","));
      return { ...grant.row, release() {
        // The reservation ends even when the mask cannot be restored (no process to spare for taskset).
        try { pin(allowed); } finally {
          process.off("exit", release);
          release();
        }
      } };
    }
    sleep(250);
  }
}

// A nested tool runs inside the parent's affinity mask. Split its existing
// reservation instead of waiting for tokens held by its own synchronous caller.
export function admit({ workers = 1, threads = 1, quiet = false, command = process.argv.slice(1) } = {}) {
  const cores = workers * threads;
  if (![workers, threads, cores].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("invalid core request");
  const lease = queued ? inherited() ?? acquire(cores, quiet, command) : undefined;
  if (quiet && lease && !lease.quiet) throw new Error("timing-sensitive child requires a quiet parent (--quiet)");
  if (lease) {
    workers = Math.min(workers, lease.cores);
    threads = Math.min(threads, Math.floor(lease.cores / workers));
  }
  // Without the widths each of the workers would take the whole machine.
  const settings = {
    LITH_MAX_JOBS: threads, CARGO_BUILD_JOBS: threads, GOMAXPROCS: threads,
    LEAN_NUM_THREADS: threads, RUST_TEST_THREADS: threads, RAYON_NUM_THREADS: threads,
    // Preserve explicit per-test roots, including bootstrap's cold cache.
    ...(lease && { LITH_LEASE: lease.id, LITH_LEASE_SIZE: threads, LITH_CACHE_DIR: env.LITH_CACHE_DIR || join(work, "compile") }),
  };
  const saved = Object.entries(settings).map(([k]) => [k, env[k]]);
  Object.assign(env, settings);
  return { workers, threads, release() {
    for (const [k, v] of saved) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    lease?.release?.();
  } };
}

function main() {
  const [workers, threads, ...args] = process.argv.slice(2);
  if (workers === "--status" && threads === undefined) {
    console.log(JSON.stringify(status()));
    return;
  }
  const quiet = args[0] === "--quiet";
  if (quiet) args.shift();
  if (!args.length) throw new Error("usage: joblock.mjs --status | WORKERS THREADS [--quiet] COMMAND ...");
  admit({ workers: Number(workers), threads: Number(threads), quiet, command: args });
  const child = spawn(args[0], args.slice(1), { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1); });
}

if (import.meta.main) main();

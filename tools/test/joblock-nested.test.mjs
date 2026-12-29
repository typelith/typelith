// A holder that spawns a nested admission (gates.mjs -> corpus-run, both asking the
// pool) must never wait for the cores its own ancestor holds. Hermetic: every child gets its own
// HOME (so its own ~/.cache/lith queue and pmu.lock) and no LITH_* variables, so it neither disturbs nor
// is disturbed by the real machine queue, and it can run inside a leased gates.mjs run.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { capacity } from "../lib/joblock.mjs";

const moduleURL = new URL("../lib/joblock.mjs", import.meta.url).href;
const skip = capacity && process.platform === "linux" ? false : "joblock is a no-op here (Linux only)";

function cleanEnv(home, extra = {}) {
  const env = { ...process.env, HOME: home };
  for (const k of Object.keys(env)) if (k.startsWith("LITH_") || k === "SLOT_CMD") delete env[k];
  return { ...env, ...extra };
}
// Holder: takes every CPU of the (private) queue, then runs `inner` as a child.
// childEnv "keep" passes the environment on; "strip" removes the lease variables.
const holder = (opts, strip, inner) => `
  import { admit } from "${moduleURL}";
  import { spawnSync } from "node:child_process";
  import { availableParallelism } from "node:os";
  // Every core this process may use, never more than the machine capacity: the nested request then has nothing left to take.
  const lease = admit({ threads: Math.min(availableParallelism(), ${capacity ?? 1}), quiet: ${JSON.stringify(opts.quiet ?? false)} });
  const env = { ...process.env };
  ${strip ? 'for (const k of Object.keys(env)) if (k.startsWith("LITH_LEASE")) delete env[k];' : ""}
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(inner)}], { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 20000 });
  console.log(JSON.stringify({ status: r.status, signal: r.signal, out: r.stdout }));
  lease.release();
`;
const child = (request, ...more) => `
  import { admit } from "${moduleURL}";
  const lease = admit(${JSON.stringify(request)});
  ${more.join("\n")}
  console.log(JSON.stringify({ jobs: process.env.LITH_MAX_JOBS, workers: lease.workers, threads: lease.threads }));
  lease.release();
`;

function runHolder(program, home) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", program], { env: cleanEnv(home), encoding: "utf8", timeout: 40000, stdio: ["ignore", "pipe", "inherit"] });
  assert.equal(r.status, 0, `holder status=${r.status} signal=${r.signal}`);
  const row = JSON.parse(r.stdout.trim().split("\n").at(-1));
  assert.equal(row.signal, null, "nested admission was killed by the timeout: it stalled behind its own ancestor");
  assert.equal(row.status, 0);
  return JSON.parse(row.out.trim().split("\n").at(-1));
}

function withHome(fn) {
  return async t => {
    const home = mkdtempSync(join(tmpdir(), "joblock-nested-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    await fn(home, t);
  };
}

test("a child with the lease environment inherits the parent reservation", { skip, timeout: 60000 }, withHome(home => {
  const out = runHolder(holder({ cores: 1 }, false, child({ threads: 2 })), home);
  assert.equal(out.jobs, "2");
}));

test("a child whose lease variables were stripped still inherits through its ancestor", { skip, timeout: 60000 }, withHome(home => {
  const out = runHolder(holder({ cores: 1 }, true, child({ threads: 2 })), home);
  assert.equal(out.jobs, "2");
}));

test("a nested request never exceeds the parent's cores", { skip, timeout: 60000 }, withHome(home => {
  const out = runHolder(holder({ cores: 1 }, true, child({ workers: 1000, threads: 1000 })), home);
  assert.ok(Number(out.workers) * Number(out.threads) <= capacity);
}));

test("a quiet parent hands its exclusive window to a stripped-env child", { skip, timeout: 60000 }, withHome(home => {
  const out = runHolder(holder({ cores: 1, quiet: true }, true, child({ threads: 1, quiet: true })), home);
  assert.equal(out.jobs, "1");
}));

test("a non-quiet parent still refuses a quiet nested child", { skip, timeout: 60000 }, withHome(home => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", holder({ cores: 1 }, true, child({ threads: 1, quiet: true }))],
    { env: cleanEnv(home), encoding: "utf8", timeout: 40000, stdio: ["ignore", "pipe", "pipe"] });
  const row = JSON.parse(r.stdout.trim().split("\n").at(-1));
  assert.notEqual(row.status, 0);
  assert.match(row.out + r.stderr, /quiet parent|timing-sensitive/);
}));

test("an unrelated process still queues behind the holder (inheritance is ancestry only)", { skip, timeout: 60000 }, withHome(async (home, t) => {
  const program = `
    import { admit } from "${moduleURL}";
    import { spawnSync } from "node:child_process";
    import { availableParallelism } from "node:os";
    admit({ threads: Math.min(availableParallelism(), ${capacity ?? 1}) });
    console.log("held");
    process.stdin.once("data", () => {
      const { LITH_LEASE, LITH_LEASE_SIZE, ...env } = process.env;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(child({ threads: 1 }))}],
        { env, encoding: "utf8", timeout: 10000 });
      console.log(JSON.stringify({ status: r.status, out: r.stdout }));
    });
    process.stdin.resume();
  `;
  const env = cleanEnv(home, { LITH_JOBLOCK_BACKFILL_SECONDS: "0" });
  const a = spawn(process.execPath, ["--input-type=module", "-e", program], { env, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { if (a.exitCode === null) a.kill("SIGKILL"); });
  await once(a.stdout, "data");
  let out = "";
  const b = spawn(process.execPath, ["--input-type=module", "-e", child({ threads: 1 })], { env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (b.exitCode === null) b.kill("SIGKILL"); });
  b.stdout.on("data", d => { out += d; });
  await delay(1500);
  assert.equal(out, "", "a non-descendant was admitted while the machine was fully reserved");
  assert.equal(b.exitCode, null);
  // A stripped-env descendant still inherits even when an unrelated waiter has requested immediate drain.
  const nested = once(a.stdout, "data");
  a.stdin.write("nest");
  const result = JSON.parse((await nested)[0]);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.out).threads, 1);
  assert.equal(out, "");
  a.stdin.end();
  const [code] = await once(b, "exit");
  assert.equal(code, 0);
}));

test("a bogus LITH_LEASE token is rejected loudly, never trusted", { skip, timeout: 60000 }, withHome(home => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", child({ threads: 1 })],
    { env: cleanEnv(home, { LITH_LEASE: "not-a-lease" }), encoding: "utf8", timeout: 20000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /expired LITH_LEASE/);
}));

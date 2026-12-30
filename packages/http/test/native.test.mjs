import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { program, run, serve } from "./build.mjs";

const linux = process.platform === "linux";
/** Peak resident memory of a process, in bytes. */
const peak = pid => Number(/VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) * 1024;

for (const mode of ["dev", "release"]) {
  const { exe, dir, done } = program(mode);
  after(done);
  let n = 0;
  const path = () => join(dir, `${n++}.sock`);

  test(`a handshake timeout cancels an idle stream input (${mode})`, () => run(exe, ["stream-timeout"], { timeout: 10000 }));
  test(`a Unix socket passes the conformance suite (${mode})`, async () => {
    const { out } = await run(exe, ["local-conformance", path()]);
    assert.match(out, /1000 requests at once\ndone\n$/);
  });
  test(`QUIC passes it too, and keeps to the pinned key (${mode})`, async () => {
    const { out } = await run(exe, ["quic-conformance"]);
    assert.match(out, /1000 requests at once\ndone\n$/);
  });
  test(`the list of admitted clients changes while the server runs (${mode})`, () => run(exe, ["quic-admit"]));
  test(`a closed QUIC server has given its port back (${mode})`, () => run(exe, ["quic-relisten"]));
  test(`a child's stdio passes it too, whatever the child prints (${mode})`, async () => {
    const { out, err } = await run(exe, ["stdio-client"]);
    assert.match(out, /1000 requests at once\ndone\n$/);
    assert.match(err, /printed after stdio\(\) was called\n/);
    assert.ok(err.split("a log line from the handler\n").length > 1000);
    assert.match(err, /server finished\n/);
  });
  test(`both sides learn the other's uid and pid (${mode})`, async () => {
    const at = path(), server = await serve(exe, ["local-server", at]);
    try { await run(exe, ["local-peer", at, String(process.getuid()), String(server.pid)]); }
    finally { assert.deepEqual(await server.stop(), { code: 0, out: "ready\nstopped\n" }); }
  });
  test(`a server without a free descriptor waits for one (${mode})`, async () => {
    const at = path();
    const child = spawn("sh", ["-c", `ulimit -n 64; exec "$0" "$@"`, exe, "local-starved", at], { timeout: 45000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    let released = false;
    const recovered = new Promise(done => child.stderr.on("data", d => {
      err += d;
      if (!released && err.includes("trying again\n")) released = child.kill("SIGUSR1");
      if (err.includes("accepts again\n")) done();
    }));
    const closed = new Promise(done => child.on("close", (code, signal) => done(code ?? signal)));
    await new Promise(done => { child.stdout.on("data", d => { out += d; if (out.includes("ready")) done(); }); void closed.then(done); });
    try {
      await run(exe, ["local-peer", at, String(process.getuid()), String(child.pid)], { timeout: 30000 });
      await Promise.race([recovered, closed]);
    }
    finally { child.kill("SIGTERM"); }
    assert.deepEqual([await closed, out], [0, "ready\nstopped\n"], err);
    // once for the whole shortage, once for its end
    assert.match(err, /^@typelith\/http: \S+ cannot accept: [^\n]*os error 24[^\n]*\n@typelith\/http: \S+ accepts again\n$/);
    assert.ok(err.includes(at));
  });
  test(`100 connections at a time (${mode})`, async () => {
    const at = path(), server = await serve(exe, ["local-server", at]);
    try { await run(exe, ["local-connections", at, "100"]); }
    finally { assert.equal((await server.stop()).code, 0); }
  });
  for (const [carrier, name] of [["local", "Unix socket"], ["quic", "QUIC"]]) {
    test(`clients that do not read cannot make the server buffer: ${name} (${mode})`, { skip: !linux && "Linux only" }, async () => {
      const at = path(), server = await serve(exe, [carrier + "-server", at]);
      const to = carrier === "quic" ? /ready (\d+)/.exec(server.out())[1] : at;
      try {
        await run(exe, [carrier + "-slow-readers", to, "1", "4000000"]);
        const before = peak(server.pid);
        // 8 responses of 200 MB each
        await run(exe, [carrier + "-slow-readers", to, "8", "200000000"]);
        const grown = peak(server.pid) - before;
        console.log(`# ${name}: server peak memory grew by ${(grown / 1e6).toFixed(1)} MB for 1600 MB of unread responses (${mode})`);
        assert.ok(grown < 48e6, `${grown} bytes`);
      } finally { assert.equal((await server.stop()).code, 0); }
    });
  }
  test(`more requests than a server takes at a time wait: QUIC (${mode})`, () => run(exe, ["quic-queue"]));
  test(`graceful and forced close (${mode})`, () => run(exe, ["local-closing", path()]));
  test(`only orderly close waits for a pending handler (${mode})`, () => run(exe, ["local-close-handlers", path()]));
  test(`a killed server is a broken connection, and its socket file is replaced (${mode})`, async () => {
    const at = path(), server = await serve(exe, ["local-server", at]);
    await run(exe, ["local-crash", at, String(server.pid)]);
    assert.equal(await server.closed, "SIGKILL");
  });
  test(`a killed QUIC server is noticed by the idle timeout, and its successor reached (${mode})`, async () => {
    const server = await serve(exe, ["quic-server"]);
    await run(exe, ["quic-crash", /ready (\d+)/.exec(server.out())[1], String(server.pid)]);
    assert.equal(await server.closed, "SIGKILL");
  });
  test(`a frozen server is given up by the keepalive (${mode})`, async () => {
    const at = path(), server = await serve(exe, ["local-server", at]);
    try { await run(exe, ["local-frozen", at, String(server.pid)]); }
    finally { assert.equal((await server.stop()).code, 0); }
  });
  test(`a path in use stays with its server (${mode})`, () => run(exe, ["local-taken", path()]));
}

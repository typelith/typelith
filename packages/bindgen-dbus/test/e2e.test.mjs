import "../../host-node/src/ts-loader.mjs";
import { registerHooks } from "node:module";
// End to end: a program built with `lith build` (dev and release) whose `lith bindgen dbus` modules run through
// @typelith/bindgen-dbus's DBusTransport and lith:native:dbus (crates/lith-dbus, in the toolchain's Linux liblith.a) against a
// private dbus-daemon as its session bus: ListNames / GetId / a property / an error reply, NameOwnerChanged for a name it
// takes, an execBatch program, and the XDG portal request shape (FileChooser.OpenFile with handle_token → the
// Request.Response signal) against crates/lith-dbus examples/fake_portal.rs. Needs dbus-daemon on PATH and
// cargo; without dbus-daemon the tests are reported as skipped (not run), never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// @requires-archives
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { runLith } from "../../compiler/test/support/lith.mjs";
import { startBus } from "../../../tools/platform-env/bus.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DBUS_XML = join(LITH, "tests/bindgen/dbus");
const URI = "file:///tmp/lith-e2e.txt";

test("cancellation waits for the Close write on the returned path, bounded to one second", async t => {
  const { createPortalRequest } = await import("../src/portal.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  for (const stalled of [false, true]) {
    const abort = new AbortController();
    const handle = Promise.withResolvers(), write = Promise.withResolvers();
    const log = [];
    const request = createPortalRequest({ uniqueName: () => ":1.2" }, (_bus, _name, path) => ({
      async onResponse() { return { async close() { log.push("unmatched"); } }; },
      dbusClose() { log.push(path); return write.promise; },
    }));
    const pending = request(async () => {
      abort.abort();
      return handle.promise;
    }, { signal: abort.signal });
    await turn();
    assert.deepEqual(log, []);
    handle.resolve("/actual");
    await turn();
    assert.deepEqual(log, ["/actual"]);
    if (stalled) {
      t.mock.timers.tick(999);
      await turn();
      assert.deepEqual(log, ["/actual"]);
      t.mock.timers.tick(1);
    } else write.resolve();
    await turn();
    assert.deepEqual(log, ["/actual", "unmatched"]);
    assert.equal((await pending).code, 1);
    assert.equal((await request(() => assert.fail("already cancelled"), { signal: abort.signal })).code, 1);
  }
});

test("a portal request that times out closes its dialog", async () => {
  const { createPortalRequest } = await import("../src/portal.ts");
  const log = [];
  const request = createPortalRequest({ uniqueName: () => ":1.2" }, () => ({
    async onResponse() { return { async close() {} }; },
    async dbusClose() { log.push("closed"); },
  }), e => e);
  await assert.rejects(request(async () => {}, { timeoutMs: 1 }), /did not answer/);
  assert.deepEqual(log, ["closed"]);
});

function findDaemon() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, "dbus-daemon");
    if (dir !== "" && existsSync(p)) return p;
  }
  return undefined;
}
const DAEMON = findDaemon();
const skip = process.platform !== "linux" ? "Linux only (lith:native:dbus is in the Linux liblith.a)"
  : DAEMON === undefined ? "NOT RUN: no dbus-daemon (put it on PATH)" : false;

/** Builds and starts the fake portal; resolves once it owns org.freedesktop.portal.Desktop. */
async function startPortal(address) {
  const built = spawnSync("cargo", ["build", "--locked", "-p", "lith-dbus", "--example", "fake_portal", "--message-format=short"], { cwd: LITH, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const exe = join(LITH, "target/debug/examples/fake_portal");
  const child = spawn(exe, [address, URI], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((res, rej) => {
    let out = "";
    child.stdout.on("data", (d) => { out += d; if (out.includes("ready\n")) res(); });
    child.on("exit", (code) => rej(new Error(`fake_portal exited (${code}) before it was ready`)));
  });
  return child;
}

/** Runs the program; a line it prints that names a step runs that step. */
async function runWithBus(exe, env, steps) {
  const child = spawn(exe, [], { env, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
  const run = { status: null, stdout: "", stderr: "" };
  const started = [];
  child.stderr.on("data", (d) => { run.stderr += d; });
  child.stdout.on("data", (d) => {
    const seen = run.stdout.length;
    run.stdout += d;
    for (const [line, step] of Object.entries(steps)) {
      const at = run.stdout.indexOf(line + "\n");
      if (at >= 0 && at + line.length >= seen) started.push(step().catch((e) => { run.stderr += String(e); child.kill(); }));
    }
  });
  [run.status] = await once(child, "close");
  // The program may end before the step that restarted the bus has its new daemon in hand; left behind, it keeps this process alive
  await Promise.all(started);
  return run;
}

const EXPECTED = `unique name true
ListNames has me true has the portal true
GetId 32 true
Features is a list true
GetNameOwner INTERNAL true
RequestName 1
NameOwnerChanged org.lith.E2E old="" new=me:true
batch true true
unanswered true
read stopped
OpenFile request path true
Response 0 uris=[${URI}] title=Pick a file
stop the bus
start the bus
RequestName 1
NameOwnerChanged org.lith.Again true
done
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program talks to a private session bus and a fake portal through DBusTransport (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(LITH, "lith-dbus-e2e-"));
    const busDir = mkdtempSync(join(tmpdir(), "lith-dbus-e2e-bus-"));
    let bus;
    let portal;
    try {
      const gen = join(root, "gen");
      for (const [xml, module, roots] of [["org.freedesktop.DBus.xml", "bus", "DBus"], ["xdg-portal.xml", "portal", "FileChooser,Request"]]) {
        const { code, output } = await runLith(["bindgen", "dbus", join(DBUS_XML, xml), "--module", module, "--roots", roots, "-o", gen, "--name", `${module}.gen.ts`]);
        assert.equal(code, 0, output);
      }
      cpSync(join(LITH, "packages/bindgen-dbus/test/e2e/main.ts"), join(root, "main.ts"));
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "dbus-e2e", type: "module" }));
      const project = join(root, "tsconfig.json");
      writeFileSync(project, JSON.stringify({
        extends: join(LITH, "packages/tsconfig/tsconfig.json"),
        compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
      }));
      const exe = join(root, "e2e");
      buildProgram(["--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);

      mkdirSync(busDir, { recursive: true });
      bus = await startBus(DAEMON, busDir);
      portal = await startPortal(bus.address);
      const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus.address };
      const run = await runWithBus(exe, env, {
        "stop the bus": async () => {
          // Before the kill: the program asks for the new bus as soon as the old one is gone, and the socket there then is the new one
          rmSync(join(busDir, "bus"), { force: true });
          bus.child.kill("SIGKILL");
          await once(bus.child, "exit");
        },
        "start the bus": async () => { bus = await startBus(DAEMON, busDir); },
      });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      assert.equal(run.stdout, EXPECTED, run.stderr);
    } finally {
      portal?.kill();
      bus?.child.kill();
      rmSync(root, { recursive: true, force: true });
      rmSync(busDir, { recursive: true, force: true });
    }
  });
}

async function dbusFixture() {
  const url = "data:text/javascript," + encodeURIComponent(`
    export const events = { log: [], owners: new Map() };
    const str = (b, s) => { const out = new Uint8Array(9 + s.length); out[0] = b; out[1] = s.length; out.set(new TextEncoder().encode(s), 9); return out; };
    export const DBusConnection = { open: () => ({ close() {}, closed: () => false }),
      addMatch: (c, rule) => { events.log.push("add:" + rule); return new Uint8Array(1); },
      removeMatch: (c, rule) => { events.log.push("rem:" + rule); return new Uint8Array(1); },
      call: (c, d, p, i, member, sig, body) => {
        if (member === "FailMe") return str(1, "org.example.Boom");
        const owner = events.owners.get(new TextDecoder().decode(body.subarray(8)));
        return owner === undefined ? str(1, "org.freedesktop.DBus.Error.NameHasNoOwner") : str(0, owner);
      } };
    export const DBusListener = { open(conn, deliver) {
      events.deliver = deliver;
      return { close() { events.log.push("listener-close"); }, claim(i) {
        if (events.failClaim === i) throw new Error("claim-failed-" + i);
        events.log.push("claim" + i); return new Uint8Array(4);
      }, finish(i) { events.log.push("finish" + i); } };
    } }, DBusFd = { close(h) { events.log.push("fd-close:" + h); } }, DBusExporter = {}, DBusSecretSession = {};`);
  const hook = registerHooks({ resolve(s, c, next) {
    return s === "lith:native:dbus" ? { url, shortCircuit: true } : next(s, c);
  } });
  try {
    const { DBusTransport, Cursor, Out } = await import("../src/index.ts");
    return { DBusTransport, Cursor, Out, events: (await import(url)).events };
  } finally { hook.deregister(); }
}

const { DBusTransport, Cursor, Out, events } = await dbusFixture();
test("N-05c released and closed D-Bus signal registrations cannot be reused", async (ctx) => {
  const t = new DBusTransport({ proxy: { kind: "proxy" }, signal: { kind: "signal", interface: "a.Test", member: "Done", in: "h" } });
  const proxy = () => {
    const p = new Out();
    p.u32(0); p.str(""); p.str("/");
    return new Cursor(t.call("proxy", p.finish(), []).bytes, 2).u64();
  };
  const subscribe = async (handle, id) => {
    const p = new Out();
    p.u8(0); p.u64(handle); p.u64(id);
    return (await t.callAsync("signal", p.finish(), [], false)).bytes;
  };
  const h = proxy(), id = t.callback("async", () => ({ bytes: Uint8Array.of(0), attachments: [] }));
  const match = await subscribe(h, id);
  assert.equal(match[0], 0);
  await ctx.test("N-05a only matching subscriptions claim descriptors", () => {
    events.log.length = 0;
    const event = { signature: "h", interface: "a.Test", member: "Done", path: "/", error: "" };
    events.deliver({ ...event, path: "/other", ticket: 1 });
    events.deliver({ ...event, ticket: 2 });
    assert.deepEqual(events.log, ["finish1", "claim2", "finish2"]);
  });
  await t.release(new Cursor(match, 2).u64(), false);
  const released = await subscribe(h, id);
  const pending = t.callback("async", () => {});
  await t.close();
  const closed = await subscribe(proxy(), pending);
  assert.deepEqual([released[0], closed[0]], [1, 1]);
  await t.close();
});

test("a signal handler that fails is reported once and does not stop the next subscription", async () => {
  const t = new DBusTransport({ proxy: { kind: "proxy" }, signal: { kind: "signal", interface: "a.Test", member: "Failed", in: "u" } });
  const p = new Out();
  p.u32(0); p.str(""); p.str("/");
  const h = new Cursor(t.call("proxy", p.finish(), []).bytes, 2).u64();
  const seen = [], reported = [];
  const failure = Uint8Array.of(1, 1, 0, 0, 0, 0, 0, 0, 0, 69, 2, 0, 0, 0, 0, 0, 0, 0, 110, 111); // an error envelope: code "E", message "no"
  const handlers = [() => ({ bytes: failure, attachments: [] }), async () => ({ bytes: failure, attachments: [] }), () => { throw new Error("raw"); },
    () => { seen.push("delivered"); return { bytes: Uint8Array.of(0), attachments: [] }; }];
  for (const f of handlers) {
    const s = new Out();
    s.u8(0); s.u64(h); s.u64(t.callback("deferred", f));
    assert.equal((await t.callAsync("signal", s.finish(), [], false)).bytes[0], 0);
  }
  const error = console.error;
  console.error = (...a) => reported.push(a.map(String).join(" "));
  try {
    events.deliver({ signature: "u", interface: "a.Test", member: "Failed", path: "/", error: "", ticket: 0, body: [1, 0, 0, 0] });
    await new Promise((r) => setTimeout(r, 0));
  } finally { console.error = error; }
  assert.deepEqual(seen, ["delivered"]);
  assert.deepEqual(reported.sort(), ["dbus callback failed: E: no", "dbus callback failed: E: no", "dbus callback failed: Error: raw"]);
  await t.close();
});

test("a signal reaches only the proxy whose destination sent it", async () => {
  const t = new DBusTransport({ proxy: { kind: "proxy" }, signal: { kind: "signal", interface: "a.Test", member: "Changed", in: "u" } });
  const seen = [];
  const subscribe = async (name) => {
    const p = new Out();
    p.u32(0); p.str(name); p.str("/player");
    const s = new Out();
    s.u8(0); s.u64(new Cursor(t.call("proxy", p.finish(), []).bytes, 2).u64());
    s.u64(t.callback("deferred", () => { seen.push(name); return { bytes: Uint8Array.of(0), attachments: [] }; }));
    assert.equal((await t.callAsync("signal", s.finish(), [], false)).bytes[0], 0);
  };
  events.owners.set("org.vlc", ":1.5").set("org.spotify", ":1.6");
  for (const name of ["org.vlc", "org.spotify", "org.later"]) await subscribe(name);
  const from = (sender) => {
    events.deliver({ sender, signature: "u", interface: "a.Test", member: "Changed", path: "/player", error: "", ticket: 0, body: [1, 0, 0, 0] });
    return seen.splice(0);
  };
  // :1.9 sends to us directly: a match rule does not stand in its way
  assert.deepEqual([from(":1.5"), from(":1.6"), from(":1.9")], [["org.vlc"], ["org.spotify"], []]);
  const body = new Out();
  body.str("org.later"); body.str(""); body.str(":1.9");
  events.deliver({ sender: "org.freedesktop.DBus", signature: "sss", interface: "org.freedesktop.DBus", member: "NameOwnerChanged", path: "/org/freedesktop/DBus", error: "", ticket: 0, body: body.finish() });
  assert.deepEqual(from(":1.9"), ["org.later"]);
  await t.close();
});

test("execBatch rolls back earlier signal matches and unconsumed callbacks when a later op fails", async () => {
  events.log.length = 0;
  const t = new DBusTransport({
    proxy: { kind: "proxy", interface: "", member: "", in: "", out: "" },
    sig: { kind: "signal", interface: "a.Batch", member: "Ping", in: "u", out: "" },
    fail: { kind: "call", interface: "a.Batch", member: "FailMe", in: "", out: "" },
  });
  const cb1 = t.callback("async", () => ({ bytes: Uint8Array.of(0), attachments: [] }));
  const cb2 = t.callback("async", () => ({ bytes: Uint8Array.of(0), attachments: [] }));
  const prog = new Out();
  // op 0: proxy(session, "", "/b")
  prog.u8(1); prog.str("proxy"); prog.u32(0); prog.str(""); prog.str("/b");
  // op 1: sig(slot 0, cb1) -> succeeds
  prog.u8(1); prog.str("sig"); prog.u8(1); prog.u32(0); prog.u64(cb1);
  // op 2: fail(slot 0) -> returns error envelope
  prog.u8(1); prog.str("fail"); prog.u8(1); prog.u32(0);
  // op 3: sig(slot 0, cb2) -> unreached, cb2 must still be cleaned up
  prog.u8(1); prog.str("sig"); prog.u8(1); prog.u32(0); prog.u64(cb2);
  prog.u8(0);

  const res = await t.execBatch(prog.finish(), [], false);
  assert.equal(res.bytes[0], 1, "batch failed with error envelope");
  assert.ok(events.log.some((l) => l.startsWith("rem:")), "earlier match rule removed on batch rollback");
  assert.ok(events.log.includes("listener-close"), "listener closed once rolled-back match detached");

  // Unreached cb2 must also have been removed from CallbackRegistry.
  const p = new Out(); p.u32(0); p.str(""); p.str("/b");
  const ph = new Cursor(t.call("proxy", p.finish(), []).bytes, 2).u64();
  const s2 = new Out(); s2.u8(0); s2.u64(ph); s2.u64(cb2);
  assert.equal((await t.callAsync("sig", s2.finish(), [], false)).bytes[0], 1, "unreached batch callback must be purged");
  await t.close();
});

test("deliver isolates claim failures, portal closes transient request proxies, and transient proxies stay bounded", async () => {
  const { createPortalRequest } = await import("../src/portal.ts");
  const closedProxies = [];
  const req = createPortalRequest({ uniqueName: () => ":1.7" }, (_b, _n, path) => {
    let handler;
    return {
      async onResponse(h) { handler = h; queueMicrotask(() => handler(0, new Map())); return { async close() {} }; },
      async dbusClose() {},
      async close() { closedProxies.push(path); },
    };
  });
  assert.equal((await req(async () => "/org/freedesktop/portal/desktop/request/other")).code, 0);
  assert.equal(closedProxies.length, 2, "both initial and redirected portal request proxies are closed");

  const t = new DBusTransport({
    proxy: { kind: "proxy", interface: "", member: "", in: "", out: "" },
    sig: { kind: "signal", interface: "a.Claim", member: "Fd", in: "h", out: "" },
  });
  const mkProxy = (path) => {
    const p = new Out(); p.u32(0); p.str(""); p.str(path);
    return new Cursor(t.call("proxy", p.finish(), []).bytes, 2).u64();
  };
  const liveProxy = mkProxy("/keep");
  let hits = 0;
  for (let i = 0; i < 2; i++) {
    const s = new Out(); s.u8(0); s.u64(liveProxy);
    s.u64(t.callback("deferred", () => { hits++; return { bytes: Uint8Array.of(0), attachments: [] }; }));
    assert.equal((await t.callAsync("sig", s.finish(), [], false)).bytes[0], 0);
  }
  // Allocate > 4096 transient unclosed proxies; liveProxy (pinned by active match) must remain usable.
  for (let i = 0; i < 4200; i++) mkProxy("/transient/" + i);
  const s3 = new Out(); s3.u8(0); s3.u64(liveProxy);
  s3.u64(t.callback("deferred", () => { hits++; return { bytes: Uint8Array.of(0), attachments: [] }; }));
  assert.equal((await t.callAsync("sig", s3.finish(), [], false)).bytes[0], 0);

  // If claim throws on ticket 99, error is isolated and finish(99) still runs.
  const origErr = console.error;
  console.error = () => {};
  events.failClaim = 99;
  try {
    events.deliver({ signature: "h", interface: "a.Claim", member: "Fd", path: "/keep", error: "", ticket: 99 });
  } finally {
    events.failClaim = 0;
    console.error = origErr;
  }
  assert.equal(hits, 0);
  events.deliver({ signature: "h", interface: "a.Claim", member: "Fd", path: "/keep", error: "", ticket: 3 });
  assert.equal(hits, 3);
  await t.close();
});

test("DBusExport closes inbound FDs when closed, unhandled, or when handler throws", async () => {
  const { DBusExport } = await import("../src/index.ts");
  events.log.length = 0;
  let pushEvent;
  const exp = new DBusExport(
    (cb) => { pushEvent = cb; return { register() {}, unregister() {}, setProperty() {}, emit() {}, complete() {}, close() {} }; },
    {
      call() { throw new Error("handler boom"); },
    },
  );
  exp.register("/svc", "interface org.example.S\nmethod Take h -\nproperty Pipe h rw");
  const fdBody = (id) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, id, true); return b.buffer; };
  // 1) Properties.Set without handler.setProperty -> closes fd 51
  pushEvent({ kind: 1, id: 0, path: "/svc", interface: "org.example.S", member: "Pipe", sender: ":1.1", signature: "h", body: fdBody(51), error: "" });
  // 2) Call whose handler throws -> closes fd 52
  pushEvent({ kind: 0, id: 1, path: "/svc", interface: "org.example.S", member: "Take", sender: ":1.1", signature: "h", body: fdBody(52), error: "" });
  await new Promise((r) => setTimeout(r, 0));
  // 3) Call arriving after close() -> closes fd 53
  exp.close();
  pushEvent({ kind: 0, id: 2, path: "/svc", interface: "org.example.S", member: "Take", sender: ":1.1", signature: "h", body: fdBody(53), error: "" });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(events.log, ["fd-close:51", "fd-close:52", "fd-close:53"]);
});

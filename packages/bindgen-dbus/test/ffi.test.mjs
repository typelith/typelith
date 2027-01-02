// Unit tests for src/{bus,errors,portal}.ts over a stubbed `lith:ffi` `dbus` surface.
import "../../host-node/src/ts-loader.mjs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError } from "@typelith/bindgen-runtime/transport";

const ffiUrl = "data:text/javascript," + encodeURIComponent(`
  class DBusError extends Error {
    constructor(name, message) { super(message); this.name = name; }
  }
  class Variant {
    constructor(signature, value) { this.signature = signature; this.value = value; }
    get(signature) {
      if (signature !== this.signature) throw new TypeError("wrong variant signature");
      return this.value;
    }
  }
  export const connect = { system: () => { throw new Error("unset"); }, session: () => { throw new Error("unset"); } };
  export const dbus = {
    DBusError, Variant, variant: (sig, val) => new Variant(sig, val),
    system: () => connect.system(),
    session: () => connect.session(),
  };
`);

const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "lith:ffi" ? { url: ffiUrl, shortCircuit: true } : next(specifier, context);
  },
});

const { connect, dbus } = await import(ffiUrl);
const { listen, sessionBus, systemBus } = await import("../src/bus.ts");
const { busError, dbusErrorName, dbusServiceAbsent } = await import("../src/errors.ts");
const { PORTAL, PORTAL_PATH, portalRequest, responseError } = await import("../src/portal.ts");
hook.deregister();

/** A minimal `dbus.Signals` stand-in driven by `push(tuple)` / `fail(err)` and ended by its `AbortSignal`. */
function fakeSignals(signal, onStop = () => {}) {
  const queued = [];
  let wait;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    onStop();
    wait?.resolve({ done: true, value: undefined });
    wait = undefined;
  };
  if (signal?.aborted) finish();
  else signal?.addEventListener("abort", finish, { once: true });
  return {
    push(value) {
      if (done) return;
      if (wait) { const r = wait; wait = undefined; r.resolve({ done: false, value }); }
      else queued.push({ value });
    },
    fail(error) {
      if (done) return;
      done = true;
      onStop();
      if (wait) { const r = wait; wait = undefined; r.reject(error); }
      else queued.push({ error });
    },
    async next() {
      if (queued.length) {
        const item = queued.shift();
        if ("error" in item) throw item.error;
        return { done: false, value: item.value };
      }
      if (done) return { done: true, value: undefined };
      wait = Promise.withResolvers();
      return wait.promise;
    },
    async return() { finish(); return { done: true, value: undefined }; },
    [Symbol.dispose]() { finish(); },
    [Symbol.asyncIterator]() { return this; },
  };
}

let activeSession;
function useSession(bus) {
  if (activeSession) activeSession.closed = true;
  activeSession = bus;
  connect.session = async () => bus;
}

test("ffi/errors maps DBusError names, supports extra names, and preserves PlatformError", () => {
  const serviceUnknown = new dbus.DBusError("org.freedesktop.DBus.Error.ServiceUnknown", "none");
  const accessDenied = new dbus.DBusError("org.freedesktop.DBus.Error.AccessDenied", "no");
  const authFailed = new dbus.DBusError("org.freedesktop.DBus.Error.AuthFailed", "no");
  const noServer = new dbus.DBusError("org.freedesktop.DBus.Error.NoServer", "no bus");
  const unknownMethod = new dbus.DBusError("org.freedesktop.DBus.Error.UnknownMethod", "missing");
  const notReady = new dbus.DBusError("org.bluez.Error.NotReady", "off");
  const other = new dbus.DBusError("org.freedesktop.DBus.Error.Failed", "boom");
  const timedOut = new dbus.DBusError("org.freedesktop.DBus.Error.TimedOut", "slow");

  assert.equal(dbusErrorName(serviceUnknown), "org.freedesktop.DBus.Error.ServiceUnknown");
  assert.equal(dbusErrorName(new Error("plain")), null);
  assert.equal(dbusServiceAbsent(serviceUnknown), true);
  assert.equal(dbusServiceAbsent(timedOut), true);
  assert.equal(dbusServiceAbsent(accessDenied), false);
  assert.equal(busError(serviceUnknown).code, "UNSUPPORTED_OS");
  assert.equal(busError(noServer).code, "UNSUPPORTED_OS");
  assert.equal(busError(timedOut).code, "UNSUPPORTED_OS");
  assert.equal(busError(unknownMethod).code, "UNSUPPORTED_OS");
  assert.equal(busError(unknownMethod, { "org.freedesktop.DBus.Error.UnknownMethod": "INTERNAL" }).code, "INTERNAL");
  assert.equal(busError(notReady, { "org.bluez.Error.NotReady": "HARDWARE_UNAVAILABLE" }).code, "HARDWARE_UNAVAILABLE");
  assert.equal(busError(accessDenied).code, "PERMISSION_DENIED");
  assert.equal(busError(authFailed).code, "PERMISSION_DENIED");
  assert.equal(busError(other).code, "INTERNAL");
  const existing = new PlatformError("HARDWARE_UNAVAILABLE", "missing");
  assert.equal(busError(existing), existing);
});

test("ffi/portal subscribes before calling, handles redirect, and disposes signals", async () => {
  const log = [];
  const redirected = PORTAL_PATH + "/request/other";
  const bus = {
    uniqueName: ":1.7",
    closed: false,
    object(service, path) {
      assert.equal(service, PORTAL);
      return {
        interface(name) {
          assert.equal(name, "org.freedesktop.portal.Request");
          return {
            signal(member, sig, opts) {
              assert.deepEqual([member, sig], ["Response", "ua{sv}"]);
              log.push("sub:" + path);
              const s = fakeSignals(opts?.signal, () => log.push("unsub:" + path));
              if (path === redirected) queueMicrotask(() => s.push([0, new Map([["uri", dbus.variant("s", "https://example.org")]])]));
              return s;
            },
            method(member, def) {
              assert.deepEqual([member, def], ["Close", { arguments: [], return: "", noReply: true }]);
              return async () => { log.push("close:" + path); };
            },
          };
        },
      };
    },
  };
  useSession(bus);
  const result = await portalRequest(async (gotBus, options) => {
    assert.equal(gotBus, bus);
    const token = options.get("handle_token").get("s");
    assert.ok(log.includes(`sub:${PORTAL_PATH}/request/1_7/${token}`), "subscribed before call");
    return redirected;
  });
  assert.equal(result.code, 0);
  assert.equal(result.results.get("uri")?.get("s"), "https://example.org");
  assert.equal(log.filter(x => x.startsWith("unsub:")).length, 2, "both initial and redirected subscriptions end");
  assert.equal(responseError(0), undefined);
  assert.equal(responseError(1)?.code, "USER_CANCELLED");
  assert.equal(responseError(2)?.code, "INTERNAL");
});

test("ffi/portal maps a missing session bus to PlatformError UNSUPPORTED_OS", async () => {
  if (activeSession) activeSession.closed = true;
  activeSession = undefined;
  connect.session = () => Promise.reject(new dbus.DBusError("org.freedesktop.DBus.Error.NoServer", "no session bus"));
  await assert.rejects(portalRequest(() => assert.fail("should not call without a bus")), { code: "UNSUPPORTED_OS" });
});

test("ffi/portal cancellation waits for Close on the returned path, bounded to one second", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  for (const stalled of [false, true]) {
    const abort = new AbortController();
    const handle = Promise.withResolvers(), write = Promise.withResolvers();
    const log = [];
    useSession({
      uniqueName: ":1.2",
      closed: false,
      object(_service, path) {
        return {
          interface() {
            return {
              signal(_m, _s, opts) { return fakeSignals(opts?.signal, () => log.push("unmatched")); },
              method() { return () => { log.push(path); return write.promise; }; },
            };
          },
        };
      },
    });
    const pending = portalRequest(async () => {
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
    assert.equal((await portalRequest(() => assert.fail("already cancelled"), { signal: abort.signal })).code, 1);
  }
});

test("ffi/portal closes its dialog on timeout", async () => {
  const log = [];
  useSession({
    uniqueName: ":1.2",
    closed: false,
    object() {
      return {
        interface() {
          return {
            signal(_m, _s, opts) { return fakeSignals(opts?.signal, () => log.push("unmatched")); },
            method() { return async () => { log.push("closed"); }; },
          };
        },
      };
    },
  });
  await assert.rejects(portalRequest(async () => {}, { timeoutMs: 1, mapError: e => e }), /did not answer/);
  assert.deepEqual(log, ["closed", "unmatched"]);
});

test("bus listen logs sync throws and async rejections once each and keeps receiving later signals, ending quietly on bus close", async () => {
  const seen = [], reported = [];
  let disposed = 0;
  const signals = fakeSignals(undefined, () => { disposed++; });
  const orig = console.error;
  console.error = (...args) => reported.push(args);
  try {
    const running = listen(signals, ([n]) => {
      seen.push(n);
      if (n === 1) throw new Error("sync boom");
      if (n === 2) return Promise.reject(new Error("async boom"));
    });
    signals.push([1]);
    signals.push([2]);
    signals.push([3]);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen, [1, 2, 3], "a handler that throws or rejects still gets later signals");
    assert.equal(reported.length, 2);
    assert.match(String(reported[0][1]), /sync boom/);
    assert.match(String(reported[1][1]), /async boom/);
    signals.fail(new dbus.DBusError("org.freedesktop.DBus.Error.Disconnected", "bus closed"));
    await running;
    assert.equal(disposed, 1);
  } finally {
    console.error = orig;
  }
});

test("ffi/bus shares one connection per kind, retries after failure, and coalesces reconnect after close", async () => {
  let opens = 0;
  let nextBus = Promise.withResolvers();
  connect.system = () => {
    opens++;
    if (opens === 1) return Promise.reject(new dbus.DBusError("org.freedesktop.DBus.Error.NoServer", "down"));
    return nextBus.promise;
  };
  await assert.rejects(systemBus(), /down/);
  const p1 = systemBus();
  const p2 = systemBus();
  assert.equal(opens, 2, "concurrent callers share the first connect");
  const first = { closed: false, id: 1 };
  nextBus.resolve(first);
  assert.equal(await p1, first);
  assert.equal(await p2, first);
  assert.equal(await systemBus(), first);
  assert.equal(opens, 2);

  // When closed, two concurrent callers must get the same new connection.
  first.closed = true;
  nextBus = Promise.withResolvers();
  const r1 = systemBus();
  const r2 = systemBus();
  assert.equal(opens, 3, "concurrent callers after close trigger only one reconnect");
  const second = { closed: false, id: 2 };
  nextBus.resolve(second);
  assert.equal(await r1, second);
  assert.equal(await r2, second);

  if (activeSession) activeSession.closed = true;
  activeSession = undefined;
  let sessionOpens = 0;
  const sess = { closed: false, id: "s" };
  connect.session = async () => { sessionOpens++; return sess; };
  assert.equal(await sessionBus(), sess);
  assert.equal(await sessionBus(), sess);
  assert.equal(sessionOpens, 1);
});

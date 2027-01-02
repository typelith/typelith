// @lapisui/device/power on Linux:
// 1. the UPower / power-profiles-daemon value mapping (no bus);
// 2. end to end: test/linux/power-main.ts built with `lith build` (dev and release, platform condition lith-linux), run
//    against the host's real UPower and power-profiles-daemon on the system bus; status / watch must equal what
//    busctl reads from the same properties, and keepAwake must reach the XDG Inhibit portal of a private session
//    (xdg-desktop-portal + the gtk backend; a `busctl monitor` of that bus shows Inhibit(flags 8) and the Request Close).
//    Needs Linux, busctl, UPower on the system bus and the linux-desktop tools; otherwise reported NOT RUN, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chargingOf, levelOf, thermalOf } from "../src/host/power/linux-map.ts";
import { buildLinuxProgram, busMonitor, until } from "../../../tests/linux-env/harness.mjs";
import { hwSkip, startUPower } from "../../../tools/platform-env/linux-hw.mjs";
import { isolatedEnv, sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UPOWER = ["org.freedesktop.UPower", "/org/freedesktop/UPower/devices/DisplayDevice", "org.freedesktop.UPower.Device"];
const PPD = ["net.hadess.PowerProfiles", "/net/hadess/PowerProfiles", "net.hadess.PowerProfiles"];

test("UPower and power-profiles-daemon values map onto the contract", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map(s => chargingOf(true, s)), [null, true, false, false, true, true, false, null]);
  assert.equal(chargingOf(false, 1), null, "no battery: unknown, not false");
  assert.equal(levelOf(true, 57), 0.57);
  assert.equal(levelOf(true, 140), 1);
  assert.equal(levelOf(false, 0), null);
  assert.equal(levelOf(true, Number.NaN), null);
  assert.equal(thermalOf(undefined), "unknown");
  assert.equal(thermalOf(""), "nominal");
  assert.equal(thermalOf("lap-detected"), "nominal");
  assert.equal(thermalOf("high-operating-temperature"), "serious");
});

/** busctl get-property on the system bus (or the private one at `address`) → scalar; undefined when it cannot be read. */
function property([dest, path, iface], name, address) {
  const r = spawnSync("busctl", [address === undefined ? "--system" : `--address=${address}`, "get-property", dest, path, iface, name], { encoding: "utf8" });
  if (r.status !== 0) return undefined;
  const [sig, ...rest] = r.stdout.trim().split(" ");
  const value = rest.join(" ");
  return sig === "b" ? value === "true" : sig === "s" ? JSON.parse(value) : Number(value);
}

function expected(address) {
  const present = property(UPOWER, "IsPresent", address);
  const level = levelOf(present, property(UPOWER, "Percentage", address));
  const degraded = property(PPD, "PerformanceDegraded", address);
  return `${level === null ? "null" : level.toFixed(2)} ${String(chargingOf(present, property(UPOWER, "State", address)))} ${thermalOf(degraded)}`;
}

const upower = process.platform === "linux" ? property(UPOWER, "IsPresent") : undefined;
const skip = sessionSkip(["portal"]) || (upower === undefined ? "NOT RUN: no UPower on the system bus (busctl)" : false);

for (const mode of ["dev", "release"]) {
  test(`a lith program reads the real UPower and holds an Inhibit portal request (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/power-main.ts", mode, name: "power" });
    const session = await startSession(["portal"]);
    let monitor;
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      monitor = await busMonitor(session.env, "--json=short");
      const run = spawnSync(built.exe, [], { encoding: "utf8", timeout: 30000, env: session.env });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);

      const want = expected();
      assert.equal(run.stdout, `status ${want}\nwatch ${want}\nclosed true\nkeepAwake held\nkeepAwake released closed\n`, run.stderr);
      const calls = () => monitor.text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      const inhibit = await until("an Inhibit call on the bus", () => calls().find((c) => c.interface === "org.freedesktop.portal.Inhibit" && c.member === "Inhibit"));
      assert.ok(inhibit, "the portal saw an Inhibit call");
      assert.equal(inhibit.payload.data[1], 8, "idle inhibition (flags 8)");
      const request = inhibit.payload.data[2].handle_token.data;
      const close = await until("the Inhibit request to be closed", () => calls().find((c) => c.interface === "org.freedesktop.portal.Request" && c.member === "Close" && c.path.endsWith("/" + request)));
      assert.ok(close, "the Inhibit Request was closed when the lock was released");
    } finally {
      monitor?.stop();
      await session.stop();
      built.cleanup();
    }
  });
}

// The same program against the real upowerd of the UPower project running over a mocked battery (umockdev replaces only
// sysfs / udev): a machine with a battery, which a build machine rarely has. Ground truth: busctl on the same private system bus.
const mocked = hwSkip("upower") || sessionSkip(["portal"]);

test("a lith program reads a real upowerd with a 60 % discharging battery", { skip: mocked }, async () => {
  const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/power-main.ts", mode: "dev", name: "power" });
  const upower = await startUPower();
  const session = await startSession(["portal"]);
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    const want = expected(upower.address);
    assert.equal(want, "0.60 false unknown", "ground truth: 60 %, discharging, no power-profiles-daemon on this bus");
    const run = spawnSync(built.exe, [], { encoding: "utf8", timeout: 30000, env: { ...session.env, DBUS_SYSTEM_BUS_ADDRESS: upower.address } });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
    assert.equal(run.stdout, `status ${want}\nwatch ${want}\nclosed true\nkeepAwake held\nkeepAwake released closed\n`, run.stderr);
  } finally {
    await session.stop();
    await upower.stop();
    built.cleanup();
  }
});

test("watch follows the battery as the real upowerd sees it change", { skip: mocked }, async () => {
  const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/power-live-main.ts", mode: "dev", name: "live" });
  const upower = await startUPower();
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    const child = spawn(built.exe, [], { env: isolatedEnv({ DBUS_SYSTEM_BUS_ADDRESS: upower.address }) });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const exited = new Promise((r) => child.on("exit", r));
    const deadline = Date.now() + 30000;
    while (!out.includes("first") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(out.startsWith("first 0.60 false unknown\n"), `${out}${err}`);
    upower.setAttribute("BAT0", "energy_now", "18000000");
    upower.setAttribute("BAT0", "capacity", "30");
    upower.setAttribute("BAT0", "status", "Charging");
    assert.equal(await exited, 0, `${out}${err}`);
    assert.equal(out, "first 0.60 false unknown\nsecond 0.30 true unknown\n", err);
    assert.equal(expected(upower.address), "0.30 true unknown", "ground truth after the change");
  } finally {
    await upower.stop();
    built.cleanup();
  }
});

test("linux-keepawake cleans up timer, D-Bus match, and AbortSignal listeners on abort during setup and normal close", async () => {
  const { registerHooks } = await import("node:module");
  const state = { matchClosed: 0, dbusClosed: 0, answer: null };
  globalThis.__lithTestKeepAwake = state;
  const genStub = "data:text/javascript," + encodeURIComponent(`
    export class Request {
      async close() { globalThis.__lithTestKeepAwake.dbusClosed++; }
    }
    export class Inhibit {
      async inhibit() {}
    }
  `);
  const ffiStub = "data:text/javascript," + encodeURIComponent(`export const dbus = { variant: (s, v) => ({ signature: s, value: v }) };`);
  const busStub = "data:text/javascript," + encodeURIComponent(`
    export const sessionBus = async () => ({
      uniqueName: ":1.42",
      closed: false,
      object: () => ({
        interface: () => ({
          signal: (_name, _sig, opts) => {
            const queued = []; let wait; let done = false;
            const end = () => { if (done) return; done = true; globalThis.__lithTestKeepAwake.matchClosed++; wait?.resolve({ done: true, value: undefined }); wait = undefined; };
            if (opts?.signal?.aborted) end();
            else opts?.signal?.addEventListener("abort", end, { once: true });
            globalThis.__lithTestKeepAwake.answer = (code) => {
              if (done) return;
              const v = [code, new Map()];
              if (wait) { const r = wait; wait = undefined; r.resolve({ done: false, value: v }); }
              else queued.push(v);
            };
            return {
              async next() { if (queued.length) return { done: false, value: queued.shift() }; if (done) return { done: true, value: undefined }; wait = Promise.withResolvers(); return wait.promise; },
              async return() { end(); return { done: true, value: undefined }; },
              [Symbol.dispose]() { end(); },
              [Symbol.asyncIterator]() { return this; },
            };
          },
          method: () => async () => { globalThis.__lithTestKeepAwake.dbusClosed++; },
        }),
      }),
    });
  `);
  const errStub = "data:text/javascript," + encodeURIComponent(`export function busError(err) { return err; }`);
  const portalUrl = new URL("../../bindgen-dbus/src/portal.ts?test=wp20-4", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/device/src/host/power/linux-keepawake.ts")) {
        if (specifier === "lith:ffi") return { url: ffiStub, shortCircuit: true };
        if (specifier === "../../gen/linux.gen.js") return { url: genStub, shortCircuit: true };
        if (specifier === "@typelith/bindgen-dbus/errors") return { url: errStub, shortCircuit: true };
        if (specifier === "@typelith/bindgen-dbus/portal") return { url: portalUrl, shortCircuit: true };
      }
      if (context.parentURL?.includes("/bindgen-dbus/src/portal.ts?test=wp20-4")) {
        if (specifier === "lith:ffi") return { url: ffiStub, shortCircuit: true };
        if (specifier === "./bus.js") return { url: busStub, shortCircuit: true };
        if (specifier === "./errors.js") return { url: errStub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  const activeTimers = new Set();
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  globalThis.setTimeout = (...args) => { const t = origSet(...args); activeTimers.add(t); return t; };
  globalThis.clearTimeout = (t) => { activeTimers.delete(t); return origClear(t); };
  try {
    const mod = await import(new URL("../src/host/power/linux-keepawake.ts?test=wp20-4", import.meta.url).href);

    // 1) Aborting while waiting for Request.Response rejects promptly, clears the 15s timer, closes match & request.
    const ac1 = new AbortController();
    const p1 = mod.keepAwake({ signal: ac1.signal });
    await new Promise(r => origSet(r, 10));
    ac1.abort(new Error("cancelled"));
    const outcome = await Promise.race([
      p1.then(() => "resolved", (e) => e),
      new Promise(r => origSet(() => r("timeout"), 200)),
    ]);
    assert.notEqual(outcome, "timeout", "aborting during setup must not wait 15s");
    assert.equal(activeTimers.size, 0, `leaked ${activeTimers.size} timer(s) on setup abort`);
    assert.equal(state.matchClosed, 1, "match must be closed on setup abort");
    assert.equal(state.dbusClosed, 1, "request.dbusClose must be called on setup abort");

    // 2) Normal setup + close leaves 0 active timers and 0 leaked AbortSignal listeners, and closes match immediately.
    state.matchClosed = 0;
    state.dbusClosed = 0;
    const ac2 = new AbortController();
    let added = 0, removed = 0;
    const origAdd = ac2.signal.addEventListener.bind(ac2.signal);
    const origRem = ac2.signal.removeEventListener.bind(ac2.signal);
    ac2.signal.addEventListener = (...a) => { if (a[0] === "abort") added++; return origAdd(...a); };
    ac2.signal.removeEventListener = (...a) => { if (a[0] === "abort") removed++; return origRem(...a); };
    const p2 = mod.keepAwake({ signal: ac2.signal });
    await new Promise(r => origSet(r, 10));
    state.answer(0);
    const lock = await p2;
    assert.equal(state.matchClosed, 1, "match should be closed once Response arrives");
    assert.equal(activeTimers.size, 0, "no leaked timer after setup");
    await lock.close();
    assert.equal(await lock.released, "closed");
    assert.equal(added, removed, `leaked AbortSignal listeners: added=${added}, removed=${removed}`);
  } finally {
    for (const t of activeTimers) origClear(t);
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
    hook.deregister();
    delete globalThis.__lithTestKeepAwake;
  }
});

// @lapisui/device/network on Linux:
// 1. the NetworkManager enum mapping (no bus);
// 2. end to end: test/linux/network-main.ts built with `lith build` (dev and release, platform condition lith-linux), run
//    against the host's real NetworkManager on the system bus; its output must equal what busctl reads from the same
//    properties. Needs Linux, busctl and NetworkManager on the system bus; otherwise reported NOT RUN, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "../../../tools/platform-env/linux-session.mjs";
import { startBus } from "../../../tools/platform-env/bus.mjs";
import { internetOf, meteredOf } from "../src/host/network/linux-map.ts";
// @requires-archives
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const NM = ["org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager"];

test("NetworkManager connectivity and metered values map onto the contract", () => {
  assert.deepEqual([0, 1, 2, 3].map(s => internetOf(s, true)), ["unknown", "none", "captive", "limited"]);
  assert.equal(internetOf(4, true), "validated");
  assert.equal(internetOf(4, false), "unknown", "FULL without NetworkManager's own check is a guess, not validation");
  assert.equal(internetOf(99, true), "unknown");
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(meteredOf), [null, true, false, true, false, null]);
});

/** A NetworkManager that says what the test wants; `change` tells of properties as the real one does. */
function fakeManager() {
  const at = { connectivity: 4, metered: 4, primary: "/a/1" };
  let told;
  return { at, change: (...names) => told("org.freedesktop.NetworkManager", new Map(names.map(n => [n, {}])), []), listen: f => { told = f; }, closed: 0 };
}
/** linux.ts with that in place of the bus. */
async function withFake(fake, work) {
  const { registerHooks } = await import("node:module");
  globalThis.__lithTestNm = fake;
  const js = text => ({ url: "data:text/javascript," + encodeURIComponent(text), shortCircuit: true });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/device/src/host/network/linux.ts")) {
        if (specifier === "../linux-dbus.js") return js(`export const SYSTEM = {}, busError = e => e;`);
        if (specifier === "../../gen/linux.gen.js") return js(`const nm = globalThis.__lithTestNm;
          export const NetworkManager = { proxy: () => ({ getConnectivity: async () => nm.at.connectivity, getMetered: async () => nm.at.metered, getPrimaryConnection: async () => nm.at.primary,
            getConnectivityCheckAvailable: async () => true, getConnectivityCheckEnabled: async () => true }) };
          export const Properties = { proxy: () => ({ onPropertiesChanged: async f => { nm.listen(f); return { close: async () => { nm.closed++; } }; } }) };`);
      }
      return next(specifier, context);
    },
  });
  try { await work(await import(new URL("../src/host/network/linux.ts?fake", import.meta.url).href)); }
  finally { hook.deregister(); delete globalThis.__lithTestNm; }
}
test("from one network to another with the same status: watchDefaultNetwork tells, once each", () => withFake(fakeManager(), async mod => {
  const nm = globalThis.__lithTestNm, feed = mod.watchDefaultNetwork(), seen = [];
  const reading = (async () => { for await (const name of feed) seen.push(name); })();
  const turn = () => new Promise(done => setImmediate(done));
  await turn();
  nm.change("Metered");
  nm.change("PrimaryConnection");
  await turn();
  assert.deepEqual(seen, ["/a/1"], "nothing changed");
  nm.at.primary = "/a/2";
  nm.change("PrimaryConnection", "PrimaryConnectionType");
  await turn();
  nm.at.primary = "/";
  nm.change("PrimaryConnection");
  await turn();
  nm.at.primary = "/a/3";
  nm.change("PrimaryConnection");
  await turn();
  await feed.close();
  await reading;
  assert.deepEqual([seen, nm.closed], [["/a/1", "/a/2", null, "/a/3"], 1]);
}));

/** busctl get-property → the scalar ("u 4" → 4, "b true" → true); undefined when it cannot be read. */
function property(name) {
  const r = spawnSync("busctl", ["--system", "get-property", ...NM, name], { encoding: "utf8" });
  if (r.status !== 0) return undefined;
  const [sig, value] = r.stdout.trim().split(" ");
  return sig === "b" ? value === "true" : Number(value);
}

const linux = process.platform === "linux";
const connectivity = linux ? property("Connectivity") : undefined;
const skip = !linux ? "Linux only" : connectivity === undefined ? "NOT RUN: no NetworkManager on the system bus (busctl); the test reads the host's system bus, and CI installs none: that could take the runner's network" : false;

for (const mode of ["dev", "release"]) {
  test(`a lith program reads the real NetworkManager through @lapisui/device/network (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    try {
      copyFileSync(join(PKG, "test/linux/network-main.ts"), join(root, "main.ts"));
      const project = join(root, "tsconfig.json");
      writeFileSync(project, JSON.stringify({
        extends: join(LITH, "packages/tsconfig/tsconfig.json"),
        compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
      }));
      const exe = join(root, "network");
      buildProgram(["--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);

      const run = spawnSync(exe, [], { env: isolatedEnv(), encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      // read after the run: the values the program saw (a change in between would show up as a mismatch, rerun)
      const checked = property("ConnectivityCheckAvailable") === true && property("ConnectivityCheckEnabled") === true;
      const expected = `${internetOf(property("Connectivity"), checked)} ${String(meteredOf(property("Metered")))}`;
      const primary = JSON.parse(spawnSync("busctl", ["--system", "--json=short", "get-property", ...NM, "PrimaryConnection"], { encoding: "utf8" }).stdout).data;
      assert.equal(run.stdout, `status ${expected}\nwatch ${expected}\nclosed true\ndefault ${primary === "/" ? "null" : primary}\n`, run.stderr);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

/** The system bus of a host with systemd-networkd or the like: there, and nobody on it has NetworkManager's name. Or there is no bus at all. */
for (const [what, bus] of [["no NetworkManager", true], ["no system bus", false]]) {
  test(`a lith program where there is ${what} is told so once, and goes on (release)`, { skip: !linux ? "Linux only" : false }, async t => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, "main.ts"), `import { watchDefaultNetwork } from "@lapisui/device/network";
      const feed = watchDefaultNetwork();
      try { for await (const name of feed) console.log("default " + String(name)); } catch (e) { console.log("told " + String((e as { code?: string }).code)); }
      console.log("goes on " + String((await feed[Symbol.asyncIterator]().next()).done));`);
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
    }));
    const exe = join(root, "network");
    buildProgram(["--project", join(root, "tsconfig.json"), "--release", "-o", exe, "--jobs", "4"]);
    let address = "unix:path=" + join(root, "none");
    if (bus) {
      const daemon = await startBus("dbus-daemon", root);
      t.after(() => daemon.child.kill());
      address = daemon.address;
    }
    const run = spawnSync(exe, [], { env: { ...isolatedEnv(), DBUS_SYSTEM_BUS_ADDRESS: address }, encoding: "utf8", timeout: 30000 });
    assert.deepEqual([run.status, run.stdout, run.stderr], [0, "told UNSUPPORTED_OS\ngoes on true\n", ""]);
  });
}

test("network/linux maps D-Bus errors via busError()", async () => {
  const { registerHooks } = await import("node:module");
  const { DBusRemoteError } = await import("@typelith/bindgen-runtime/transport");
  globalThis.__lithTestNmErr = new DBusRemoteError("org.freedesktop.DBus.Error.ServiceUnknown", "no NetworkManager");
  const errorsUrl = new URL("../../bindgen-dbus/src/errors.ts", import.meta.url).href;
  const dbusStub = "data:text/javascript," + encodeURIComponent(`
    export { SYSTEM, busError } from ${JSON.stringify(errorsUrl)};
  `);
  const genStub = "data:text/javascript," + encodeURIComponent(`
    export const NetworkManager = {
      proxy: () => ({
        async getConnectivity() { throw globalThis.__lithTestNmErr; },
        async getMetered() { return 0; },
        async getConnectivityCheckAvailable() { return false; },
        async getConnectivityCheckEnabled() { return false; },
      }),
    };
    export const Properties = {
      proxy: () => ({
        async onPropertiesChanged() { throw globalThis.__lithTestNmErr; },
      }),
    };
  `);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/device/src/host/network/linux.ts")) {
        if (specifier === "../linux-dbus.js") return { url: dbusStub, shortCircuit: true };
        if (specifier === "../../gen/linux.gen.js") return { url: genStub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    const mod = await import(new URL("../src/host/network/linux.ts?test=wp20-4", import.meta.url).href);
    await assert.rejects(mod.networkStatus(), { code: "UNSUPPORTED_OS" });
    for (const feed of [mod.watchNetwork(), mod.watchDefaultNetwork()]) await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
    globalThis.__lithTestNmErr = new DBusRemoteError("org.freedesktop.DBus.Error.AccessDenied", "denied");
    await assert.rejects(mod.networkStatus(), { code: "PERMISSION_DENIED" });
    globalThis.__lithTestNmErr = new DBusRemoteError("org.freedesktop.DBus.Error.UnknownMethod", "missing");
    await assert.rejects(mod.networkStatus(), { code: "UNSUPPORTED_OS" });
  } finally {
    hook.deregister();
    delete globalThis.__lithTestNmErr;
  }
});

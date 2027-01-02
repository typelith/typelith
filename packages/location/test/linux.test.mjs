// @lapisui/location on Linux: `lith build` programs (dev and release,
// platform condition lith-linux) run against
//  1. the REAL GeoClue2 on the machine's system bus (a read-mostly client: CreateClient / DesktopId / Start / Stop, which is what any
//     application does): the state is whatever GeoClue says (restricted: no accuracy level; denied: Start refused; granted), and the calls must agree with it;
//  2. a private bus with no GeoClue2 on it (DBUS_SYSTEM_BUS_ADDRESS): UNSUPPORTED_OS everywhere.
// Not covered: a position fix. geoclue 2.8.2 reads its configuration from /etc/geoclue/geoclue.conf and the static
// position from /etc/geolocation (both compiled in; the nix build's wrapper cannot be pointed elsewhere), and its other sources are
// Wi-Fi lookups on the internet and modems, so a private geoclue cannot produce a deterministic fix without editing system files.
// Command to run it on a machine with a configured GeoClue2 (static-source or a GPS) and an authorised app:
//   node --test packages/location/test/linux.test.mjs   (the "position" assertions run when permission is granted)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Session, build, find, missing } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const DAEMON = find("dbus-daemon");
const BUSCTL = find("busctl");

function systemLevel() {
  if (BUSCTL === undefined) return undefined;
  const r = spawnSync(BUSCTL, ["--system", "get-property", "org.freedesktop.GeoClue2", "/org/freedesktop/GeoClue2/Manager", "org.freedesktop.GeoClue2.Manager", "AvailableAccuracyLevel"], { encoding: "utf8" });
  return r.status === 0 ? Number(r.stdout.trim().split(" ")[1]) : undefined;
}
const level = process.platform === "linux" ? systemLevel() : undefined;
const skipSystem = missing([["busctl", BUSCTL, "systemd"], ["GeoClue2 on the system bus", level, "install geoclue; busctl --system status org.freedesktop.GeoClue2"]]);
const skipPrivate = missing([["dbus-daemon", DAEMON, "put it on PATH"]]);
const BACKGROUND = "background UNSUPPORTED_OS UNSUPPORTED_OS UNSUPPORTED_OS";

function lines(r) {
  assert.equal(r.status, 0, `${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim().split("\n");
}

for (const mode of ["dev", "release"]) {
  test(`a lith program asks the real system GeoClue2 (${mode})`, { skip: skipSystem }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    try {
      copyFileSync(join(PKG, "test/linux/location-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "location");
      const out = lines(spawnSync(exe, [], { encoding: "utf8", timeout: 60000 }));
      assert.equal(out.length, 5, out.join("\n"));
      assert.equal(out[4], BACKGROUND, "the background sub-entry is typed unsupported on Linux");
      // The state depends on the machine (its sources, the user's agent), so the test does not predict it: it checks that the
      // four calls agree with what permission.get() reported.
      {
        const m = /^permission (granted|denied|restricted) (foreground|none) (full|reduced)$/.exec(out[0]);
        assert.ok(m, out[0]);
        console.log("system GeoClue2 said:", out.slice(0, 4).join(" | "));
        if (m[1] === "restricted") {
          assert.deepEqual(out.slice(1, 4), ["request ok", "current PERMISSION_RESTRICTED", "watch PERMISSION_RESTRICTED"]);
        } else if (m[1] === "denied") {
          assert.deepEqual(out.slice(1, 4), ["request ok", "current PERMISSION_DENIED", "watch PERMISSION_DENIED"]);
        } else {
          assert.equal(out[1], "request ok");
          assert.ok(["current ok", "current HARDWARE_UNAVAILABLE"].includes(out[2]), `a fix, or no fix within 3 s: ${out[2]}`);
          assert.equal(out[3], "watch ok");
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`without a GeoClue2 on the bus every call is UNSUPPORTED_OS (${mode})`, { skip: skipPrivate }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/location-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "location");
      await session.startBus(DAEMON);
      const out = lines(session.run(exe, [], undefined, { DBUS_SYSTEM_BUS_ADDRESS: session.env.DBUS_SESSION_BUS_ADDRESS }));
      assert.deepEqual(out, ["permission UNSUPPORTED_OS", "request UNSUPPORTED_OS", "current UNSUPPORTED_OS", "watch UNSUPPORTED_OS", BACKGROUND]);
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("GeoClue2's refusals, its silence without an agent and its first moments map onto the contract", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const { dbus } = await import("lith:ffi");
  const refused = new dbus.DBusError("org.freedesktop.DBus.Error.AccessDenied", "access denied");
  const geoclue = { start: refused, levels: [8], agent: true, startLimit: undefined };
  const mod = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export const systemBus = async () => ({});`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "../gen/linux.gen.js": `
      import { dbus } from "lith:ffi";
      export class Manager {
        async getAvailableAccuracyLevel() { return state.levels.length > 1 ? state.levels.shift() : state.levels[0]; }
        async createClient(options) {
          if (state.agent) return "/org/freedesktop/GeoClue2/Client/1";
          if (options?.timeout === undefined) return new Promise(() => {}); // as the service does
          throw new dbus.DBusError("org.freedesktop.DBus.Error.NoReply", "no reply");
        }
        async deleteClient() {}
      }
      export class Client {
        async setDesktopId() {}
        async setRequestedAccuracyLevel() {}
        async start(options) { state.startLimit = options?.timeout; if (state.start) throw state.start; }
        async stop() {}
        onLocationUpdated() { return { async next() { return new Promise(() => {}); }, [Symbol.dispose]() {}, [Symbol.asyncIterator]() { return this; } }; }
      }
      export class Location {}
    `,
  }, geoclue);
  assert.deepEqual(await mod.permission.get(), { state: "denied", scope: "none", accuracy: "reduced" });
  await assert.rejects(mod.current(), { code: "PERMISSION_DENIED" });
  await assert.rejects(mod.watch()[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
  assert.equal(geoclue.startLimit, undefined, "Start may be waiting for the user's answer");
  geoclue.start = new dbus.DBusError("org.freedesktop.DBus.Error.UnknownMethod", "missing");
  await assert.rejects(mod.current(), { code: "INTERNAL" });
  geoclue.start = undefined;
  geoclue.levels = [0, 0, 8];
  assert.deepEqual(await mod.permission.get(), { state: "granted", scope: "foreground", accuracy: "full" }, "a service that has just started has not looked at its sources yet");
  geoclue.levels = [0];
  assert.deepEqual(await mod.permission.get(), { state: "restricted", scope: "none", accuracy: "reduced" });
  geoclue.levels = [8];
  geoclue.agent = false;
  assert.deepEqual(await mod.permission.get(), { state: "denied", scope: "none", accuracy: "reduced" });
  await assert.rejects(mod.current(), { code: "PERMISSION_DENIED" });
  await assert.rejects(mod.watch()[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
});

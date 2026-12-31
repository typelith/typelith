import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { buildLinuxProgram, find, missing } from "../../../tests/linux-env/harness.mjs";
import { sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";
import { resolve } from "node:path";

const skip = sessionSkip(["pipewire", "portal"]) || missing([
  ["gst-launch-1.0", find("gst-launch-1.0"), "gstreamer1 + pipewire plugin on PATH / GST_PLUGIN_PATH"],
]);

for (const mode of ["dev", "release"]) {
  test(`Camera portal returns a private PipeWire remote (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/main.ts", mode });
    const s = await startSession(["pipewire", "portal"]);
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      // Pre-authorize only the unconfined test application in this isolated permission store.
      const grant = spawnSync("busctl", ["--user", "call", "org.freedesktop.impl.portal.PermissionStore",
        "/org/freedesktop/impl/portal/PermissionStore", "org.freedesktop.impl.portal.PermissionStore",
        "SetPermission", "sbssas", "devices", "true", "camera", "", "1", "yes"], { env: s.env, encoding: "utf8" });
      assert.equal(grant.status, 0, grant.stderr);
      const result = spawnSync("cargo", ["run", "--locked", "-p", "lith-dbus", "--example", "camera_frame"],
        { env: { ...s.env, LITH_CAMERA_PROGRAM: built.exe, CARGO_HOME: process.env.CARGO_HOME ?? process.env.HOME + "/.cargo",
          RUSTUP_HOME: process.env.RUSTUP_HOME ?? process.env.HOME + "/.rustup" }, encoding: "utf8", timeout: 120000 });
      console.log(result.stdout);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /230400 bytes/);
    } finally { await s.stop(); built.cleanup(); }
  });
}

const turn = () => new Promise(resolve => setImmediate(resolve));

async function cameraHost(owner) {
  const state = { owner, calls: [], closed: [], matches: new Map(), remotes: 0 };
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const currentLifecycle = () => state.owner;",
    "@typelith/bindgen-dbus": `
      export const fds = {}, dbusErrorName = error => error.dbus ?? null, dbusServiceAbsent = () => false, platformCode = () => null;
      export class DBusTransport {
        constructor(table) { state.closeMember = table["camera:Request.dbusClose"]; }
        uniqueName() { return ":1.42"; }
      }`,
    "../gen/linux.gen.js": `
      export function installTransport() {}
      export const Camera = { proxy() {
        state.calls.push("portal");
        return {
          async getIsCameraPresent() { if (state.present) throw state.present; return true; },
          async accessCamera(options) {
            state.path = "/org/freedesktop/portal/desktop/request/1_42/" + options.get("handle_token").value;
            return state.path;
          },
          async openPipeWireRemote() { state.remotes++; return 37; }
        };
      } };
      export const Request = { proxy: (bus, name, path) => ({
        async onResponse(answer) {
          state.matches.set(path, answer);
          return { async close() { state.matches.delete(path); state.onUnmatch?.(); } };
        },
        async dbusClose() { state.closed.push(path); }
      }) };`,
  }, state);
  return { host, state };
}

test("N-07 unsupported texture import must not prompt for a camera grant", async () => {
  const { host, state } = await cameraHost();
  await assert.rejects(host.open(), { code: "NOT_IMPLEMENTED" });
  assert.deepEqual(state.calls, []);
});

test("a portal without the Camera interface is an unsupported system", async () => {
  const { host, state } = await cameraHost();
  state.present = Object.assign(new Error("No such interface"), { dbus: "org.freedesktop.DBus.Error.InvalidArgs" });
  await assert.rejects(host.getPermission(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(host.openRemote(), { code: "UNSUPPORTED_OS" });
});

for (const action of ["close", "close after grant", "timeout", 0, 1, 2]) {
  test(`Camera consent, ${action}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const window = new AbortController();
    const mounted = action === "close" || action === "close after grant";
    const { host, state } = await cameraHost(mounted ? { mounted, closing: window.signal } : undefined);
    const pending = host.openRemote().catch(error => error.code);
    state.owner = undefined; // The lifecycle is only current until the first await.
    await turn();
    t.mock.timers.tick(119999);
    await turn();
    assert.deepEqual(state.closed, []);
    assert.equal(typeof state.matches.get(state.path), "function");
    if (action === "close") window.abort();
    else if (action === "timeout") t.mock.timers.tick(1);
    else {
      if (action === "close after grant") state.onUnmatch = () => window.abort();
      state.matches.get(state.path)(mounted ? 0 : action, new Map());
    }
    await turn();
    const cancelled = action === "close" || action === "timeout";
    assert.deepEqual(state.closed, cancelled ? [state.path] : []);
    if (cancelled) assert.equal(state.closeMember.noReply, true);
    assert.equal(state.matches.size, 0);
    assert.equal(state.remotes, action === 0 ? 1 : 0);
    assert.equal(await pending, action === 0 ? 37 : action === 2 ? "PERMISSION_DENIED" : "USER_CANCELLED");
  });
}

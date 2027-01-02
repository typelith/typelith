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
  const bus = `export const sessionBus = async () => ({
    uniqueName: ":1.42", closed: false,
    object(_service, path) {
      return {
        interface() {
          return {
            signal(_member, _sig, opts) {
              const queued = []; let wait; let done = false;
              const end = () => { if (done) return; done = true; state.matches.delete(path); state.onUnmatch?.(); wait?.resolve({ done: true, value: undefined }); wait = undefined; };
              if (opts?.signal?.aborted) end();
              else opts?.signal?.addEventListener("abort", end, { once: true });
              state.matches.set(path, (code, results) => {
                if (done) return;
                const v = [code, results];
                if (wait) { const r = wait; wait = undefined; r.resolve({ done: false, value: v }); } else queued.push(v);
              });
              return {
                async next() { if (queued.length) return { done: false, value: queued.shift() }; if (done) return { done: true, value: undefined }; wait = Promise.withResolvers(); return wait.promise; },
                async return() { end(); return { done: true, value: undefined }; },
                [Symbol.dispose]() { end(); },
                [Symbol.asyncIterator]() { return this; },
              };
            },
            method(_member, def) {
              state.closeMember = def;
              return async () => { state.closed.push(path); };
            },
          };
        },
      };
    },
  });`;
  const transportUrl = new URL("../../bindgen-runtime/src/transport.ts", import.meta.url).href;
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const windowClosing = () => state.owner?.mounted ? state.owner.closing : undefined;",
    "@typelith/bindgen-dbus/bus": bus,
    "@typelith/bindgen-dbus/portal": true,
    "./bus.js": bus,
    "@typelith/bindgen-dbus/errors": `
      import { PlatformError } from ${JSON.stringify(transportUrl)};
      export const dbusErrorName = error => error?.dbus ?? (error?.name?.includes(".") ? error.name : null);
      export function busError(error, names) {
        if (error instanceof PlatformError) return error;
        const n = dbusErrorName(error);
        if (n !== null && names?.[n] !== undefined) return new PlatformError(names[n], error);
        return new PlatformError("INTERNAL", error);
      }`,
    "../gen/linux.gen.js": `
      export class Camera {
        constructor() { state.calls.push("portal"); }
        async getIsCameraPresent() { if (state.present) throw state.present; return true; }
        async accessCamera(options) {
          state.path = "/org/freedesktop/portal/desktop/request/1_42/" + options.get("handle_token").get("s");
          return state.path;
        }
        async openPipeWireRemote() { state.remotes++; return 37; }
      }`,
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
  await assert.rejects(host.permission.get(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(host.permission.request(), { code: "UNSUPPORTED_OS" });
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

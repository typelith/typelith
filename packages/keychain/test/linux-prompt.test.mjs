import test from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const stubs = {
  "@typelith/bindgen-dbus": `
    export class DBusTransport {
      async openSecretSession() { return { close() { state.sessions--; } }; }
    }
    export const SECRET_PLAIN = "plain", dbusErrorName = () => null, dbusServiceAbsent = () => false, platformCode = () => null;`,
  "@typelith/bindgen-dbus/service": 'export const sandboxId = () => null, programName = () => "app";',
  "../gen/linux.dbus.gen.js": "export const DBUS_MEMBERS = {};",
  "../gen/linux.gen.js": `
    export function installTransport() {}
    function lease(name) {
      state.opened.push(name);
      return { async [Symbol.asyncDispose]() { state.closed.push(name); } };
    }
    export const Item = {};
    export const Service = { proxy: () => ({
      ...lease("service"),
      async readAlias() { return "/collection"; },
      async unlock() { return { prompt: "/prompt" }; },
    }) };
    export const Collection = { proxy: () => ({ ...lease("collection"), async getLocked() { return true; } }) };
    export const DBus = { proxy: () => ({
      ...lease("bus"),
      async onNameOwnerChanged(handler) { state.changed = handler; return lease("owner"); },
    }) };
    export const Prompt = { proxy: () => ({
      ...lease("prompt"),
      async onCompleted(handler) { state.completed = handler; return lease("completion"); },
      async prompt() {
        if (state.action === "pending") {
          state.changed("org.freedesktop.secrets", ":1.1", "");
          return new Promise(() => {});
        }
        if (state.action === "failure") throw state.failure;
        state.changed("org.other", ":1.1", "");
        state.changed("org.freedesktop.secrets", "", ":1.1");
        if (state.action === "dismiss") state.completed(true, { kind: "string", value: "" });
        else setImmediate(() => state.changed("org.freedesktop.secrets", ":1.1", state.action));
      },
      async dismiss() { state.denied = true; },
    }) };`,
};

for (const [action, code] of [["", "UNSUPPORTED_OS"], ["pending", "UNSUPPORTED_OS"], [":1.2", "UNSUPPORTED_OS"], ["dismiss", "USER_CANCELLED"],
  ["deny", "PERMISSION_DENIED"], ["failure", "INTERNAL"]]) {
  test("Secret Service prompt ends and releases its matches on " + (action || "owner loss"), { timeout: 5000 }, async () => {
    const state = { action, opened: [], closed: [], sessions: 1, failure: new Error("failed") };
    const api = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), stubs, state);
    await assert.rejects(api.getBytes("a", { interaction: action === "deny" ? "deny" : "allow" }), error => {
      assert.equal(error.code, code);
      if (action === "failure") assert.equal(error.cause, state.failure);
      if (action === "deny") assert.equal(error.cause, "the keyring needs a prompt and interaction is denied");
      return true;
    });
    assert.equal(state.sessions, 0);
    assert.deepEqual(state.opened, ["service", "collection", "prompt", ...(action === "deny" ? [] : ["bus", "owner", "completion"])]);
    assert.deepEqual(state.closed, state.opened.toReversed());
    if (action === "deny") assert.equal(state.denied, true);
  });
}

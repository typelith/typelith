import test from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const stubs = {
  "lith:native:secret-service": `
    export function start() {
      return {
        publicKey() { return new Uint8Array(128); },
        finish() { return { close() { state.cipherClosed = true; } }; },
        close() { state.handshakeClosed = true; },
      };
    }`,
  "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({});`,
  "@typelith/bindgen-dbus/service": 'export const sandboxId = () => null, programName = () => "app";',
  "../gen/linux.gen.js": `
    import { dbus } from "lith:ffi";
    function stream(name, onEmit) {
      state.opened.push(name);
      let closed = false, wake;
      const queued = [];
      onEmit(value => {
        if (closed) return;
        if (wake) { const w = wake; wake = undefined; w({ done: false, value }); }
        else queued.push(value);
      });
      const close = () => {
        if (closed) return;
        closed = true;
        state.closed.push(name);
        if (wake) { const w = wake; wake = undefined; w({ done: true, value: undefined }); }
      };
      return {
        next() {
          if (queued.length) return Promise.resolve({ done: false, value: queued.shift() });
          if (closed) return Promise.resolve({ done: true, value: undefined });
          return new Promise(resolve => { wake = resolve; });
        },
        async return() { close(); return { done: true, value: undefined }; },
        [Symbol.dispose]() { close(); },
        [Symbol.asyncIterator]() { return this; },
      };
    }
    export class Item {}
    export class Session {
      async close() { state.sessions--; }
    }
    export class Service {
      async openSession() { return [dbus.variant("ay", new Uint8Array(128)), "/session"]; }
      async readAlias() { return "/collection"; }
      async unlock() { return [[], "/prompt"]; }
    }
    export class Collection {
      async getLocked() { return true; }
    }
    export class DBus {
      onNameOwnerChanged() { return stream("owner", push => { state.changed = (...args) => push(args); }); }
    }
    export class Prompt {
      onCompleted() { return stream("completion", push => { state.completed = (...args) => push(args); }); }
      async prompt() {
        if (state.action === "pending") {
          state.changed("org.freedesktop.secrets", ":1.1", "");
          return new Promise(() => {});
        }
        if (state.action === "failure") throw state.failure;
        state.changed("org.other", ":1.1", "");
        state.changed("org.freedesktop.secrets", "", ":1.1");
        if (state.action === "dismiss") state.completed(true, dbus.variant("s", ""));
        else setImmediate(() => state.changed("org.freedesktop.secrets", ":1.1", state.action));
      }
      async dismiss() { state.denied = true; }
    }`,
};

for (const [action, code] of [["", "UNSUPPORTED_OS"], ["pending", "UNSUPPORTED_OS"], [":1.2", "UNSUPPORTED_OS"], ["dismiss", "USER_CANCELLED"],
  ["deny", "PERMISSION_DENIED"], ["failure", "INTERNAL"]]) {
  test("Secret Service prompt ends and releases its matches on " + (action || "owner loss"), { timeout: 5000 }, async () => {
    const state = { action, opened: [], closed: [], sessions: 1, handshakeClosed: false, cipherClosed: false, failure: new Error("failed") };
    const api = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), stubs, state);
    await assert.rejects(api.getBytes("a", { interaction: action === "deny" ? "deny" : "allow" }), error => {
      assert.equal(error.code, code);
      if (action === "failure") assert.equal(error.cause, state.failure);
      if (action === "deny") assert.equal(error.cause, "the keyring needs a prompt and interaction is denied");
      return true;
    });
    assert.equal(state.sessions, 0);
    assert.equal(state.handshakeClosed, true);
    assert.equal(state.cipherClosed, true);
    assert.deepEqual(state.opened, action === "deny" ? [] : ["owner", "completion"]);
    assert.deepEqual(state.closed, state.opened.toReversed());
    if (action === "deny") assert.equal(state.denied, true);
  });
}

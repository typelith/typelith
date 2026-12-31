// The global shortcuts of an X11 session with the server played by the test: what the real one does in an order a test cannot force.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { parseAccelerator, triggerOf } from "../src/host/accel.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));

test("the wish told to the portal has the XKB names of the keys", () => {
  assert.deepEqual(["Ctrl+ArrowUp", "Alt+PageDown", "Ctrl+,", "Ctrl++", "Meta+Space", "Ctrl+Esc", "Ctrl+F5", "Ctrl+K"].map(a => triggerOf(parseAccelerator(a))),
    ["CTRL+Up", "ALT+Page_Down", "CTRL+comma", "CTRL+plus", "LOGO+space", "CTRL+Escape", "CTRL+F5", "CTRL+k"]);
});

async function x11Host() {
  const state = { connections: [], grabbed: [] };
  const host = await importWithStubs(new URL(`../src/host/linux.ts?x11=${Math.random()}`, import.meta.url), {
    "@lapisui/core/window-runtime": "export const currentLifecycle = () => undefined;",
    "lith:process": `export const env = { DISPLAY: ":99" };`,
    "./app.js": "export const registerAppShortcut = undefined;",
    "./portal.js": "export const portalHasGlobalShortcuts = undefined, registerPortal = undefined;",
    "./x11.js": `
      export const CONTROL = 4, SHIFT = 1, MOD1 = 8, MOD4 = 64, LOCKS = [0], LOCK_BITS = 18;
      export class X11Error extends Error {}
      export const displaySocket = () => ({ path: "", number: "99" });
      const later = () => new Promise(resolve => setImmediate(resolve));
      export class X11 {
        closed = false;
        static async connect() { const x = new X11(); state.connections.push(x); return x; }
        alive() { if (this.closed) throw new Error("used after close"); }
        async keycodeOf(sym) { await later(); this.alive(); return sym === 0xffd5 ? undefined : { keycode: sym & 255, shifted: sym === 43 }; }
        grab(keycode, modifiers) { this.alive(); state.grabbed.push(modifiers); return 1; }
        ungrab() {} errorOf() { return undefined; }
        async sync() { await later(); this.alive(); }
        close() { this.closed = true; }
      }`,
  }, state);
  return { state, register: accelerator => host.registerShortcut(accelerator, () => {}, { scope: "global" }) };
}

test("of two registrations of one combination at once one is refused, and one that fails leaves the other its connection", async () => {
  const { register } = await x11Host();
  const twice = await Promise.allSettled([register("Ctrl+K"), register("Ctrl+K")]);
  assert.deepEqual(twice.map(r => r.reason?.code ?? r.status), ["fulfilled", "SYSTEM_POLICY"]);
  await twice[0].value.close();
  const beside = await Promise.allSettled([register("Ctrl+F24"), register("Ctrl+J")]);
  assert.deepEqual(beside.map(r => r.reason?.code ?? r.status), ["UNSUPPORTED_OPTION", "fulfilled"]);
});

test("a key that needs Shift is grabbed with it, and a connection that died is not used again", async () => {
  const { state, register } = await x11Host();
  const first = await register("Ctrl++");
  assert.deepEqual(state.grabbed, [5]);
  const changed = first.changes()[Symbol.asyncIterator]().next();
  state.connections[0].closed = true;
  state.connections[0].onDead();
  assert.equal((await changed).done, true, "the registrations of a dead connection end");
  await first.close();
  await register("Ctrl+K");
  assert.equal(state.connections.length, 2);
});

test("a held key is one press, and a server that goes away is told", async () => {
  let server;
  const { X11 } = await importWithStubs(new URL("../src/host/x11.ts", import.meta.url), {
    "lith:fs": "export const readFileSync = () => { throw new Error(); };",
    "lith:process": "export const env = {};",
    "lith:sockets": `export const connect = () => ({
      opened: Promise.resolve({}),
      readable: new ReadableStream({ start(controller) { state.server = controller; } }),
      writable: new WritableStream(),
    });`,
  }, server = {});
  const connecting = X11.connect({ path: "", number: "0" });
  await tick();
  // the setup answer: accepted, no vendor, one screen, no pixmap format
  const setup = new Uint8Array(8 + 76);
  setup[0] = 1;
  new DataView(setup.buffer).setUint16(6, 19, true);
  setup[28] = 1;
  server.server.enqueue(setup);
  const x = await connecting;
  const presses = [];
  let dead = 0;
  x.onKey = press => presses.push(press.keycode);
  x.onDead = () => dead++;
  const key = (kind, time) => {
    const event = new Uint8Array(32);
    event[0] = kind;
    event[1] = 45;
    new DataView(event.buffer).setUint32(4, time, true);
    server.server.enqueue(event);
  };
  key(2, 100); key(3, 700); key(2, 700); key(3, 740); key(2, 740); key(3, 800); key(2, 900);
  await tick();
  assert.deepEqual(presses, [45, 45]);
  server.server.close();
  await tick();
  assert.equal(dead, 1);
  await assert.rejects(x.sync());
});

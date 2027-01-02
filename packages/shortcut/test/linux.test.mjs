// @lapisui/shortcut on Linux: `lith build` programs (dev and release, platform
// condition lith-linux) against REAL services:
//  - a real Xvfb + real Lapis X11 window: `scope: "app"` (the contract default) fires on Ctrl+Alt+K while the window is
//    focused (including with CapsLock and NumLock on), ignores key repeats, does not fire while unfocused, respects
//    `allowInTextInput` (false vs true when <Input> is focused), and stops firing after `close()`;
//  - a real Xvfb: `scope: "global"` grabs Ctrl+Alt+K (XGrabKey with every CapsLock / NumLock combination) and the test presses
//    the keys with xdotool (XTEST), so the activation is the X server's own key event; a second client grabbing the same key
//    gets a typed error (BadAccess), and after the first closes the key is free again;
//  - no display and no Wayland: `scope: "global"` is UNSUPPORTED_OS, while `scope: "app"` registers cleanly without X11/D-Bus;
//  - a Wayland session whose real xdg-desktop-portal (gtk backend, private bus) has no GlobalShortcuts interface: UNSUPPORTED_OS,
//    with busctl as ground truth that the interface and its version property are absent.
// Not covered: an activation through the portal, which takes a compositor's GlobalShortcuts backend (KDE has one; GNOME 46 none).
// Needs Xvfb, xdotool, dbus-daemon, the portal (xdg-desktop-portal) and busctl; with any missing the tests skip as NOT RUN, never pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

import { Session, build, find, missing, until } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const XVFB = find("Xvfb");
const XDOTOOL = find("xdotool");
const XWININFO = find("xwininfo");
const DAEMON = find("dbus-daemon");
const BUSCTL = find("busctl");
const PORTAL = find("xdg-desktop-portal");
const skipX = missing([["Xvfb", XVFB, "xorg-server"], ["xdotool", XDOTOOL, "xdotool"]]);
const skipAppWindow = missing([["Xvfb", XVFB, "xorg-server"], ["xdotool", XDOTOOL, "xdotool"], ["xwininfo", XWININFO, "xwininfo"]]);
const skipPortal = missing([["dbus-daemon", DAEMON, "put it on PATH"], ["xdg-desktop-portal", PORTAL, "put it on PATH"], ["busctl", BUSCTL, "systemd"]]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The lines a child prints, waitable. */
function lines(child) {
  const seen = [];
  const waiting = [];
  let rest = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    rest += chunk;
    let at;
    while ((at = rest.indexOf("\n")) >= 0) { seen.push(rest.slice(0, at)); rest = rest.slice(at + 1); }
    for (const w of waiting.splice(0)) w();
  });
  return {
    seen,
    async until(prefix, ms = 30000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = seen.find((l) => l.startsWith(prefix));
        if (hit !== undefined) return hit;
        if (Date.now() > deadline) throw new Error(`no "${prefix}" line in ${ms} ms; got ${JSON.stringify(seen)}`);
        await new Promise((r) => { waiting.push(r); setTimeout(r, 200); });
      }
    },
  };
}

for (const mode of ["dev", "release"]) {
  test(`app shortcuts fire in a real focused Lapis X11 window: CapsLock/NumLock, repeat, focus, text input, close (${mode})`, { skip: skipAppWindow }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-app-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/app-window-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "app-shortcut", {
        extends: join(LITH, "tests/lapis-probe/tsconfig.trace.json"),
      });
      await session.startXvfb(XVFB);
      const xdo = (...args) => {
        const r = session.run(XDOTOOL, args);
        assert.equal(r.status, 0, `xdotool ${args.join(" ")} failed: ${r.stderr}`);
        return r.stdout.trim();
      };
      const rootInfo = session.run(XWININFO, ["-root"]);
      assert.equal(rootInfo.status, 0, rootInfo.stderr);
      const rootWin = /Window id:\s+(0x[0-9a-fA-F]+)/.exec(rootInfo.stdout)?.[1];
      assert.ok(rootWin, `root window id not found in xwininfo output:\n${rootInfo.stdout}`);

      const child = spawn(exe, [], {
        env: { ...session.env, LITH_UI_WINDOW: "1", LITH_LINUX_DISPLAY: "x11", LITH_UI_GPU: "0", LITH_E2E_OUT: root },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (d) => { stderr += d; });
      session.children.push(child);
      const out = lines(child);
      assert.equal(await out.until("ready"), "ready Ctrl+Alt+K Ctrl+Alt+T", stderr);

      // Locate and focus the mapped Lapis X11 window: its title is the name of the program.
      const winId = await until(() => `the window on Xvfb\n${stderr}`, () => session.run(XDOTOOL, ["search", "--name", `^${basename(exe)}$`]).stdout.trim().split("\n")[0]);
      xdo("windowfocus", "--sync", winId);
      xdo("mousemove", "160", "50", "click", "1");
      assert.equal(await out.until("focus button"), "focus button");

      // Wrong key does not fire; exact combo fires.
      xdo("key", "ctrl+alt+j");
      xdo("key", "ctrl+alt+k");
      assert.equal(await out.until("activated k 1"), "activated k 1");

      // CapsLock and NumLock must be ignored.
      xdo("key", "Caps_Lock");
      xdo("key", "ctrl+alt+k");
      assert.equal(await out.until("activated k 2"), "activated k 2");
      xdo("key", "Caps_Lock");
      xdo("key", "Num_Lock");
      xdo("key", "ctrl+alt+k");
      assert.equal(await out.until("activated k 3"), "activated k 3");
      xdo("key", "Num_Lock");

      // Key repeat: holding Ctrl+Alt+K past X11 autorepeat delay fires only once.
      xdo("keydown", "ctrl", "alt", "k");
      await sleep(900); // the hold itself: Xvfb repeats after 660 ms
      xdo("keyup", "k", "alt", "ctrl");
      assert.equal(await out.until("activated k 4"), "activated k 4");
      xdo("key", "ctrl+alt+t");
      assert.equal(await out.until("activated t 1"), "activated t 1");
      assert.ok(!out.seen.includes("activated k 5"), `held key repeat must not trigger shortcut: ${JSON.stringify(out.seen)}`);

      // Unfocused window: move pointer outside and focus root window -> combo must NOT trigger (checked once a later event has arrived).
      xdo("mousemove", "600", "450");
      xdo("windowfocus", "--sync", rootWin);
      xdo("key", "ctrl+alt+k");

      // Refocus window and focus <Input>: allowInTextInput=false (K) is suppressed, allowInTextInput=true (T) fires.
      xdo("windowfocus", "--sync", winId);
      xdo("mousemove", "160", "150", "click", "1");
      assert.equal(await out.until("focus input"), "focus input");
      assert.ok(!out.seen.includes("activated k 5"), `unfocused window must not trigger shortcut: ${JSON.stringify(out.seen)}`);
      xdo("key", "ctrl+alt+k");
      xdo("key", "ctrl+alt+t");
      assert.equal(await out.until("activated t 2"), "activated t 2");
      assert.ok(!out.seen.includes("activated k 5"), `allowInTextInput=false must not fire in <Input>: ${JSON.stringify(out.seen)}`);

      // Closing regK stops delivery even after leaving <Input>, while regT still fires.
      writeFileSync(join(root, "close-k"), "");
      assert.equal(await out.until("closed k"), "closed k");
      xdo("mousemove", "160", "50", "click", "1");
      await until("the button to have the focus again", () => out.seen.filter(l => l === "focus button").length === 2);
      xdo("key", "ctrl+alt+k");
      xdo("key", "ctrl+alt+t");
      assert.equal(await out.until("activated t 3"), "activated t 3");

      writeFileSync(join(root, "stop"), "");
      assert.equal(await out.until("done"), "done 4 3");
      await new Promise((r) => child.once("exit", r));
      assert.equal(child.exitCode, 0, stderr);
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`global shortcuts are real X11 grabs: xdotool presses reach the program, a second grab is refused (${mode})`, { skip: skipX }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/shortcut-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "shortcut");
      await session.startXvfb(XVFB);
      const key = (...k) => { const r = session.run(XDOTOOL, ["key", ...k]); assert.equal(r.status, 0, r.stderr); };

      const holder = spawn(exe, ["hold"], { env: session.env, stdio: ["ignore", "pipe", "inherit"] });
      session.children.push(holder);
      const out = lines(holder);
      assert.equal(await out.until("ready"), "ready Ctrl+Alt+K");

      // another client is refused while it is held
      assert.equal(session.run(exe, ["grab"]).stdout, "grab SYSTEM_POLICY\n");

      key("ctrl+alt+j");            // another key: nothing
      key("ctrl+alt+k");
      assert.equal(await out.until("activated 1"), "activated 1");
      key("Caps_Lock");             // CapsLock on: the grab still matches
      key("ctrl+alt+k");
      assert.equal(await out.until("activated 2"), "activated 2");
      key("Caps_Lock");
      key("Num_Lock");              // NumLock toggled: still matches
      key("ctrl+alt+k");
      assert.equal(await out.until("activated 3"), "activated 3");
      assert.equal(await out.until("closed"), "closed after 3", "Ctrl+Alt+J never activated it; exactly three activations");
      await new Promise((r) => holder.once("exit", r));
      assert.equal(holder.exitCode, 0);

      // released: the key is free again
      assert.equal(session.run(exe, ["grab"]).stdout, "grab ok\n");
      assert.equal(session.run(exe, ["twice"]).stdout, "first Ctrl+Shift+F5\nsecond SYSTEM_POLICY\nagain ok\n");
      assert.equal(session.run(exe, ["errors"]).stdout,
        "app scope ok ok\nno key UNSUPPORTED_OPTION\nunknown key UNSUPPORTED_OPTION\nglobal ok\n");
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`no display and no Wayland session: UNSUPPORTED_OS (${mode})`, { skip: skipPortal }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/shortcut-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "shortcut");
      const r = session.run(exe, ["errors"]);
      assert.equal(r.stdout, "app scope ok ok\nno key UNSUPPORTED_OPTION\nunknown key UNSUPPORTED_OPTION\nglobal UNSUPPORTED_OS\n", r.stderr);
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`a Wayland session whose real portal has no GlobalShortcuts backend: UNSUPPORTED_OS (${mode})`, { skip: skipPortal }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/shortcut-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "shortcut");
      await session.startBus(DAEMON);
      session.start(PORTAL);
      await session.waitName("org.freedesktop.portal.Desktop");
      // ground truth: the real portal exposes no GlobalShortcuts interface, so its version property does not exist
      const tree = session.busctl("introspect", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop");
      assert.equal(tree.status, 0, tree.stderr);
      assert.ok(!tree.stdout.includes("org.freedesktop.portal.GlobalShortcuts"));
      const version = session.busctl("get-property", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.GlobalShortcuts", "version");
      assert.notEqual(version.status, 0);
      const r = session.run(exe, ["errors"], undefined, { WAYLAND_DISPLAY: "wayland-lith-test" });
      assert.equal(r.stdout, "app scope ok ok\nno key UNSUPPORTED_OPTION\nunknown key UNSUPPORTED_OPTION\nglobal UNSUPPORTED_OS\n", r.stderr);
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

const turn = () => new Promise(resolve => setImmediate(resolve));

async function waylandRegistration(window, between = false) {
  const state = {
    owner: window && { mounted: true, closing: window.signal },
    calls: [], closed: [], sessions: [], matches: new Map(), removed: [],
    async request(method, options) {
      const path = "/org/freedesktop/portal/desktop/request/1_42/" + options.get("handle_token").get("s");
      this.calls.push(method);
      this.path = path;
      return path;
    },
    onActivated(opts) {
      if (between) window.abort();
      let done = false;
      const end = () => { if (done) return; done = true; state.removed.push("activated"); };
      opts?.signal?.addEventListener("abort", end, { once: true });
      return {
        next: () => new Promise(resolve => { opts?.signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }); }),
        async return() { end(); return { done: true, value: undefined }; },
        [Symbol.dispose]() { end(); },
        [Symbol.asyncIterator]() { return this; },
      };
    },
  };
  const bus = `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)};
  export const sessionBus = async () => ({
    uniqueName: ":1.42", closed: false,
    object(_service, path) {
      return {
        interface() {
          return {
            signal(_member, _sig, opts) {
              const queued = []; let wait; let done = false;
              const end = () => { if (done) return; done = true; state.matches.delete(path); wait?.resolve({ done: true, value: undefined }); wait = undefined; };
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
  state.portal = await importWithStubs(new URL("../src/host/portal.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": bus,
    "@typelith/bindgen-dbus/portal": true,
    "./bus.js": bus,
    "@typelith/bindgen-dbus/errors": "export const UNKNOWN_IS_FAULT = {}, dbusErrorName = () => null, dbusServiceAbsent = () => false, busError = e => e;",
    "../gen/linux.gen.js": `
      export class GlobalShortcuts {
        async getVersion() { return 1; }
        createSession(options) { return state.request("create", options); }
        bindShortcuts(session, wanted, parent, options) { return state.request("bind", options); }
        onActivated(opts) { return state.onActivated(opts); }
        onShortcutsChanged(opts) {
          let done = false;
          const end = () => { if (done) return; done = true; state.removed.push("changed"); };
          opts?.signal?.addEventListener("abort", end, { once: true });
          return {
            next: () => new Promise(resolve => { opts?.signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }); }),
            async return() { end(); return { done: true, value: undefined }; },
            [Symbol.dispose]() { end(); },
            [Symbol.asyncIterator]() { return this; },
          };
        }
      }
      export class Session {
        constructor(_bus, _name, path) { this.path = path; }
        async close() { state.sessions.push(this.path); }
      }`,
  }, state);
  const linux = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const windowClosing = () => state.owner?.mounted ? state.owner.closing : undefined;",
    "lith:process": 'export const env = { WAYLAND_DISPLAY: "wayland-test" };',
    "./app.js": "export function openAppShortcut() {}",
    "./x11.js": "export const CONTROL=0, LOCKS=[], LOCK_BITS=0, MOD1=0, MOD4=0, SHIFT=0, X11={}, X11Error=Error, displaySocket=()=>undefined;",
    "./portal.js": "export const { portalHasGlobalShortcuts, openPortal } = state.portal;",
  }, state);
  state.pending = linux.open("Ctrl+K", { scope: "global" }).catch(error => error.code);
  state.owner = undefined; // The version probe yields before registerPortal runs.
  await turn();
  assert.deepEqual(state.calls, ["create"]);
  assert.equal(typeof state.matches.get(state.path), "function");
  return state;
}

const created = () => new Map([["session_handle", { signature: "o", value: "/session/1", get(s) { if (s !== "o") throw new TypeError(); return "/session/1"; } }]]);

for (const phase of ["create", "between", "bind", "registered"]) {
  test(`Wayland window closes during registration, ${phase}`, async () => {
    const window = new AbortController();
    const state = await waylandRegistration(window, phase === "between");
    if (phase !== "create") {
      state.matches.get(state.path)(0, created());
      await turn();
      assert.deepEqual(state.calls, phase === "between" ? ["create"] : ["create", "bind"]);
    }
    if (phase === "registered") {
      state.matches.get(state.path)(0, new Map());
      const registration = await state.pending;
      window.abort();
      await turn();
      assert.deepEqual(state.sessions, []);
      assert.deepEqual(state.removed, []);
      await registration.close();
    } else window.abort();
    await turn();
    const cancelled = phase === "create" || phase === "bind";
    assert.deepEqual(state.closed, cancelled ? [state.path] : []);
    if (cancelled) assert.equal(state.closeMember.noReply, true);
    assert.equal(state.matches.size, 0);
    if (phase !== "registered") assert.equal(await state.pending, "USER_CANCELLED");
    assert.deepEqual(state.sessions, phase === "create" ? [] : ["/session/1"]);
    assert.deepEqual(state.removed, phase === "create" ? [] : ["activated", "changed"]);
  });
}

for (const answers of [[1], [2], [0, 1], [0, 2], [0, 0]]) {
  test(`Wayland without a window waits for portal answers ${answers.join(", ")}`, async () => {
    const [create, bind] = answers;
    const state = await waylandRegistration();
    assert.deepEqual(state.closed, []);
    state.matches.get(state.path)(create, created());
    if (create === 0) {
      await turn();
      assert.deepEqual(state.calls, ["create", "bind"]);
      assert.deepEqual(state.closed, []);
      assert.equal(typeof state.matches.get(state.path), "function");
      state.matches.get(state.path)(bind, new Map());
    }
    const result = await state.pending;
    if (bind === 0) {
      assert.equal(result.accelerator, "Ctrl+K");
      await result.close();
    } else assert.equal(result, (create || bind) === 1 ? "USER_CANCELLED" : "INTERNAL");
    assert.deepEqual(state.closed, []);
    assert.equal(state.matches.size, 0);
    assert.deepEqual(state.sessions, create === 0 ? ["/session/1"] : []);
  });
}

test("Wayland global shortcut delivers presses and changes through feeds and ends them on signal or close", async () => {
  let pushActivated;
  const bus = `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)};
  export const sessionBus = async () => ({
    uniqueName: ":1.42", closed: false,
    object(_s, path) {
      return { interface() { return {
        signal(_m, _s, opts) {
          const q = []; let w; let done = false;
          const end = () => { if (done) return; done = true; w?.resolve({ done: true, value: undefined }); w = undefined; };
          opts?.signal?.addEventListener("abort", end, { once: true });
          state.matches.set(path, (c, r) => { const v = [c, r]; if (w) { const p = w; w = undefined; p.resolve({ done: false, value: v }); } else q.push(v); });
          return {
            async next() { if (q.length) return { done: false, value: q.shift() }; if (done) return { done: true, value: undefined }; w = Promise.withResolvers(); return w.promise; },
            async return() { end(); return { done: true, value: undefined }; },
            [Symbol.dispose]() { end(); }, [Symbol.asyncIterator]() { return this; },
          };
        },
        method() { return async () => {}; },
      }; } };
    },
  });`;
  const state = { matches: new Map(), path: "", push: f => { pushActivated = f; } };
  const portal = await importWithStubs(new URL("../src/host/portal.ts?throws", import.meta.url), {
    "@typelith/bindgen-dbus/bus": bus,
    "@typelith/bindgen-dbus/portal": true,
    "./bus.js": bus,
    "../gen/linux.gen.js": `
      const stream = (opts, bind) => {
        const q = []; let w; let done = false;
        const end = () => { if (done) return; done = true; w?.resolve({ done: true, value: undefined }); w = undefined; };
        opts?.signal?.addEventListener("abort", end, { once: true });
        bind?.((...v) => { if (done) return; if (w) { const p = w; w = undefined; p.resolve({ done: false, value: v }); } else q.push(v); });
        return {
          async next() { if (q.length) return { done: false, value: q.shift() }; if (done) return { done: true, value: undefined }; w = Promise.withResolvers(); return w.promise; },
          async return() { end(); return { done: true, value: undefined }; },
          [Symbol.dispose]() { end(); }, [Symbol.asyncIterator]() { return this; },
        };
      };
      export class GlobalShortcuts {
        async createSession(o) { state.path = "/org/freedesktop/portal/desktop/request/1_42/" + o.get("handle_token").get("s"); return state.path; }
        async bindShortcuts(_s, _w, _p, o) { state.path = "/org/freedesktop/portal/desktop/request/1_42/" + o.get("handle_token").get("s"); return state.path; }
        onActivated(opts) { return stream(opts, state.push); }
        onShortcutsChanged(opts) { return stream(opts); }
      }
      export class Session { async close() {} }`,
  }, state);
  const regPromise = portal.openPortal({ ctrl: true, alt: false, shift: false, meta: false, key: "K" }, "Test");
  await turn();
  state.matches.get(state.path)(0, created());
  await turn();
  state.matches.get(state.path)(0, new Map());
  const reg = await regPromise;
  const presses = reg.presses();
  const ac = new AbortController();
  const scoped = reg.presses({ signal: ac.signal });
  pushActivated("/session/1", "lapis-Ctrl+K");
  assert.deepEqual(await presses.next(), { done: false, value: undefined });
  assert.deepEqual(await scoped.next(), { done: false, value: undefined });
  ac.abort();
  assert.equal((await scoped.next()).done, true);
  pushActivated("/session/1", "lapis-Ctrl+K");
  assert.deepEqual(await presses.next(), { done: false, value: undefined });
  const end = presses.next();
  await reg.close();
  assert.equal((await end).done, true);
});

test("X11 error packet (kind 0) rejects pending reply and cleans errors", async () => {
  const { registerHooks } = await import("node:module");
  let serverPush;
  const writes = [];
  const fakeStream = {
    readable: new ReadableStream({
      start(controller) { serverPush = (chunk) => controller.enqueue(chunk); },
    }),
    writable: new WritableStream({
      write(chunk) { writes.push(new Uint8Array(chunk)); },
    }),
  };
  const netStub = "data:text/javascript," + encodeURIComponent(`
    export function connect() { return { ...globalThis.__lithTestX11Stream, opened: Promise.resolve({}) }; }
  `);
  const fsStub = "data:text/javascript," + encodeURIComponent(`
    export function readFileSync() { throw new Error("no xauth"); }
  `);
  const procStub = "data:text/javascript," + encodeURIComponent(`
    export const env = {};
  `);
  globalThis.__lithTestX11Stream = fakeStream;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "lith:sockets") return { url: netStub, shortCircuit: true };
      if (specifier === "lith:fs") return { url: fsStub, shortCircuit: true };
      if (specifier === "lith:process") return { url: procStub, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try {
    const x11Url = new URL("../src/host/x11.ts?test=wp20-4", import.meta.url);
    const { X11, X11Error } = await import(x11Url.href);
    // Build minimal X11 setup reply: 8-byte header + 32-byte body (vendor=0, roots=1, formats=0) + 4-byte root = 44 bytes (body = 36 bytes = 9 words)
    const setup = new Uint8Array(8 + 36);
    const sv = new DataView(setup.buffer);
    setup[0] = 1; // success
    sv.setUint16(6, 9, true); // additional length in 4-byte units
    setup[28] = 1; // roots
    setup[29] = 0; // formats
    setup[34] = 8; // minKeycode
    setup[35] = 10; // maxKeycode
    sv.setUint32(40, 0x1234, true); // root window
    serverPush(setup);

    const x = await X11.connect({ path: "/tmp/.X11-unix/X99", number: "99" });
    try {
      // 1) Pending reply (seq 1) receives an X11 error packet (kind=0, code=2 BadValue, seq=1): must reject promptly, not hang.
      const pending = x.sync();
      const errPkt = new Uint8Array(32);
      errPkt[0] = 0; // error kind 0
      errPkt[1] = 2; // BadValue
      new DataView(errPkt.buffer).setUint16(2, 1, true); // seq 1
      serverPush(errPkt);

      const outcome = await Promise.race([
        pending.then(() => "resolved", (e) => e),
        new Promise((r) => setTimeout(() => r("timeout"), 200)),
      ]);
      assert.ok(outcome instanceof X11Error, `expected X11Error rejection, got ${String(outcome)}`);
      assert.equal(outcome.code, 2);

      // 2) Fire-and-forget grab (seq 2) error is recorded and cleared once consumed by errorOf().
      const grabSeq = x.grab(8, 0);
      assert.equal(grabSeq, 2);
      const grabErr = new Uint8Array(32);
      grabErr[0] = 0;
      grabErr[1] = 10; // BadAccess
      new DataView(grabErr.buffer).setUint16(2, grabSeq, true);
      serverPush(grabErr);
      const sync2 = x.sync(); // seq 3
      const okReply = new Uint8Array(32);
      okReply[0] = 1;
      new DataView(okReply.buffer).setUint16(2, 3, true);
      serverPush(okReply);
      await sync2;
      assert.equal(x.errorOf(grabSeq), 10);
      assert.equal(x.errorOf(grabSeq), undefined, "error entry should be cleaned after consumption");
    } finally {
      x.close();
    }
  } finally {
    hook.deregister();
    delete globalThis.__lithTestX11Stream;
  }
});

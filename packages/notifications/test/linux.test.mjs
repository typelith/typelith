// @lapisui/notifications on Linux:
// 1. the Desktop Notifications mapping (no bus);
// 2. end to end: test/linux/notify-main.ts built with `lith build` (dev and release, platform condition lith-linux), run
//    against a real org.freedesktop.Notifications server (dunst, from the linux-desktop tools) on a private session bus.
//    Ground truth: a `busctl monitor` of that bus (the Notify arguments the server received, replaces_id of the second
//    show, the ActionInvoked signal), `dunstctl count displayed` (one notice, not two), and the default action
//    triggered by `dunstctl action 0` reaching the program's Interaction feed.
//    Needs Linux, busctl, dunst, Xvfb and dbus-daemon; otherwise reported NOT RUN, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

import { buildLinuxProgram, busMonitor, until } from "../../../tests/linux-env/harness.mjs";
import { icon } from "./icon-source.ts";
import { sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";

const { actionIdOf, actionList, bodyFor, hintsOf, urgencyOf } = await import("../src/host/linux-map.ts");

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PNG = Buffer.from(await new Response(await icon.openStream()).arrayBuffer());

test("channel importance, markup and actions map onto the Desktop Notifications spec", () => {
  assert.deepEqual(["low", "default", "high"].map(urgencyOf), [0, 1, 2]);
  assert.deepEqual([...hintsOf({ id: "a", title: "t", ongoing: true, progress: 0.42 }, "low")].map(([k, v]) => [k, v.signature, v.value]),
    [["urgency", "y", 0], ["value", "i", 42], ["resident", "b", true]]);
  assert.equal(hintsOf({ id: "a", title: "t", progress: "indeterminate" }, "low").has("value"), false);
  assert.equal(bodyFor("a<b>&c", ["body", "actions"]), "a<b>&c", "no body-markup capability: plain text");
  assert.equal(bodyFor("a<b>&c", ["body-markup"]), "a&lt;b&gt;&amp;c");
  assert.equal(bodyFor("a\ud800", []), "a\ufffd", "the bus is UTF-8");
  assert.deepEqual(actionList([{ id: "x", title: "\udc00" }]), ["default", "", "x", "\ufffd"]);
  assert.deepEqual(actionList(undefined), ["default", ""]);
  assert.deepEqual(actionList([{ id: "open", title: "Open", replyPlaceholder: "say" }, { id: "x", title: "X" }]), ["default", "", "open", "Open", "x", "X"]);
  assert.equal(actionIdOf("default"), null);
  assert.equal(actionIdOf("open"), "open");
});

test("a button called default is distinct from a click on the notice and from an escaped id", () => {
  const ids = ["default", ":default", "::default", "open"];
  const keys = actionList(ids.map(id => ({ id, title: "Go" }))).filter((_, i) => i % 2 === 0);
  assert.equal(new Set(keys).size, ids.length + 1);
  assert.deepEqual(keys.map(actionIdOf), [null, ...ids]);
});

const skip = sessionSkip(["notifications"]);

test("without a notification server every entry point is a typed UNSUPPORTED_OS", { skip: sessionSkip([]) }, async () => {
  const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/absent-main.ts", mode: "dev", name: "absent" });
  const session = await startSession([]);
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    assert.notEqual(session.busctl("status", "org.freedesktop.Notifications").status, 0, "ground truth: nobody owns the name");
    const run = spawnSync(built.exe, [], { env: session.env, encoding: "utf8", timeout: 30000 });
    assert.equal(run.stdout, "permission UNSUPPORTED_OS\nshow UNSUPPORTED_OS\ninteractions UNSUPPORTED_OS\n", run.stderr);
  } finally {
    await session.stop();
    built.cleanup();
  }
});

async function killChild(proc, ms = 3000) {
  if (!proc) return;
  for (const s of proc.stdio ?? []) s?.destroy();
  if (proc.exitCode === null && proc.signalCode === null) {
    const done = new Promise((r) => proc.once("exit", r));
    try { proc.kill("SIGTERM"); } catch {}
    let timer;
    await Promise.race([
      done,
      new Promise((r) => {
        timer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            try { proc.kill("SIGKILL"); } catch {}
          }
          r();
        }, ms);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
  }
}

for (const mode of ["dev", "release"]) {
  test(`a lith program notifies the real notification server and receives its action (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/notify-main.ts", mode, name: "notify" });
    const session = await startSession(["notifications"]);
    let monitor;
    let child;
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      monitor = await busMonitor(session.env, "--json=short");

      child = spawn(built.exe, [], { env: session.env });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      const exited = new Promise((r) => child.once("exit", r));
      const deadline = Date.now() + 30000;
      while (!out.includes("shown\n") && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 50));
      assert.ok(out.includes("shown\n"), `the program did not show its notices: ${out}${err}`);

      const dunstctl = (...args) => spawnSync("dunstctl", args, { env: session.env, encoding: "utf8" });
      assert.equal(dunstctl("count", "displayed").stdout.trim(), "1", "the second show replaced the first: one notice displayed");
      assert.equal(dunstctl("action", "0").status, 0);
      let exitTimer;
      const code = await Promise.race([
        exited,
        new Promise((_, rej) => {
          exitTimer = setTimeout(() => rej(new Error(`the program did not exit within 30s after action: ${out}${err}`)), 30000);
          exitTimer.unref();
        }),
      ]).finally(() => clearTimeout(exitTimer));
      assert.equal(code, 0, `${out}${err}`);
      await until("the monitor to report the action and the cancelled notice", () => monitor.text.includes('"ActionInvoked"') && /"NotificationClosed".*,3\]/.test(monitor.text));

      assert.equal(out, "permission granted granted\nauthentication false\nunknown channel UNSUPPORTED_OPTION\nno PNG UNSUPPORTED_OPTION\nshown\ninteraction n1 null null\nclosed true\ncancelled\n", err);
      const calls = monitor.text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      const notifies = calls.filter((c) => c.member === "Notify").map((c) => c.payload.data);
      assert.equal(notifies.length, 3);
      assert.deepEqual([notifies[2][6].value.data, notifies[2][7]], [40, 0], "the ongoing notice carries its progress and does not expire");
      const own = calls.filter((c) => c.member === "NotificationClosed").at(-1);
      assert.equal(own?.payload.data[1], 3, "cancel: the server reports closed by CloseNotification");
      const invoked = calls.find((c) => c.member === "ActionInvoked");
      assert.ok(invoked, "dunst emitted ActionInvoked");
      const [app, replaces, iconUrl, summary, body, actions, hints] = notifies[1];
      assert.deepEqual([notifies[0][1], replaces], [0, invoked.payload.data[0]], "the second Notify replaces the id the server gave the first");
      assert.equal(notifies[0][2], "", "no icon");
      assert.deepEqual(readFileSync(fileURLToPath(iconUrl)), PNG, "the server gets a file with the icon");
      assert.equal(statSync(dirname(fileURLToPath(iconUrl))).mode & 0o077, 0, "in a directory of the user alone");
      const { data: [capabilities] } = JSON.parse(session.busctl("--json=short", "call", "org.freedesktop.Notifications", "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "GetCapabilities").stdout);
      assert.deepEqual([app, summary, body], ["notify", "second <b>title</b>", capabilities.includes("body-markup") ? "a &amp; b" : "a & b"], "plain text, escaped for a server that reads markup");
      assert.deepEqual(actions, ["default", "", "open", "Open"], "without the button that needs the unlock");
      assert.equal(hints.urgency.data, 2, "channel importance high → urgency critical");
      assert.equal(invoked.payload.data[1], "default");
    } finally {
      await killChild(child);
      monitor?.stop();
      await session.stop();
      built.cleanup();
    }
  });
}

test("two shows of one id wait for each other, so the second replaces the first and cancel finds it", async () => {
  const state = { notified: [], closed: [], next: 0 };
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "../gen/linux.gen.js": `
      export class Notifications {
        async getCapabilities() { await new Promise(resolve => setImmediate(resolve)); return []; }
        async notify(app, replaces) { state.notified.push(replaces); return replaces || ++state.next; }
        async closeNotification(id) { state.closed.push(id); }
      }`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({ closed: false });`,
    "@typelith/bindgen-dbus/errors": "export const busError = e => e, withBusError = f => f();",
    "./icon-file.js": "export const iconUrl = undefined;",
    "./click.js": "export const clicked = 0, hasWindow = () => false, manual = new Set(), watchWindow = () => {};",
  }, state);
  await Promise.all([host.show({ id: "a", title: "1" }), host.show({ id: "a", title: "2" }), host.cancel("a")]);
  assert.deepEqual(state.notified, [0, 1]);
  assert.deepEqual(state.closed, [1]);
});

const signalStream = `function stream(opts, setPush, onOpen, onClose) {
  const queued = []; let wait; let done = false;
  onOpen?.();
  const end = () => { if (done) return; done = true; onClose?.(); wait?.resolve({ done: true, value: undefined }); wait = undefined; };
  if (opts?.signal?.aborted) end();
  else opts?.signal?.addEventListener("abort", end, { once: true });
  setPush?.((...v) => { if (done) return; if (wait) { const r = wait; wait = undefined; r.resolve({ done: false, value: v }); } else queued.push(v); });
  return {
    async next() { if (queued.length) return { done: false, value: queued.shift() }; if (done) return { done: true, value: undefined }; wait = Promise.withResolvers(); return wait.promise; },
    async return() { end(); return { done: true, value: undefined }; },
    [Symbol.dispose]() { end(); },
    [Symbol.asyncIterator]() { return this; },
  };
}`;

test("a notice the server has closed is forgotten: its id is neither replaced nor listened to", async () => {
  const state = { notified: [], next: 0 };
  const host = await importWithStubs(new URL("../src/host/linux.ts?closed", import.meta.url), {
    "../gen/linux.gen.js": `${signalStream}
      export class Notifications {
        async getServerInformation() {} async getCapabilities() { return []; }
        async notify(app, replaces, icon, title, body, actions) { state.actions = actions; state.notified.push(replaces); return replaces || ++state.next; }
        onActivationToken(opts) { return stream(opts); }
        onActionInvoked(opts) { return stream(opts, f => { state.invoked = f; }); }
        onNotificationClosed(opts) { return stream(opts, f => { state.closed = f; }); }
      }`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({ closed: false });`,
    "@typelith/bindgen-dbus/errors": "export const busError = e => e, withBusError = f => f();",
    "./icon-file.js": "export const iconUrl = undefined;",
    "./click.js": "export const clicked = () => {}, hasWindow = () => false, manual = new Set(), watchWindow = () => {};",
  }, state);
  await using feed = host.interactions();
  await host.show({ id: "a", title: "1" });
  state.closed(1, 2);
  state.invoked(1, "default"); // the server may have handed the id to another application
  await host.show({ id: "a", title: "2", actions: [{ id: "default", title: "Go" }] });
  assert.deepEqual(state.notified, [0, 0]);
  state.invoked(2, "default");
  const first = (await feed[Symbol.asyncIterator]().next()).value;
  assert.equal(first.deliveryId, "2:0");
  await first.finish();
  state.invoked(2, state.actions[2]);
  assert.equal((await feed[Symbol.asyncIterator]().next()).value.actionId, "default");
});

test("window-backed listener detaches D-Bus matches once NotificationClosed empties active notices", async () => {
  const state = { next: 0, openMatches: 0 };
  const host = await importWithStubs(new URL("../src/host/linux.ts?window-detach", import.meta.url), {
    "../gen/linux.gen.js": `${signalStream}
      const open = () => state.openMatches++, close = () => state.openMatches--;
      export class Notifications {
        async getServerInformation() {} async getCapabilities() { return []; }
        async notify(app, replaces) { return replaces || ++state.next; }
        onActivationToken(opts) { return stream(opts, undefined, open, close); }
        onActionInvoked(opts) { return stream(opts, undefined, open, close); }
        onNotificationClosed(opts) { return stream(opts, f => { state.closed = f; }, open, close); }
      }`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({ closed: false });`,
    "@typelith/bindgen-dbus/errors": "export const busError = e => e, withBusError = f => f();",
    "./icon-file.js": "export const iconUrl = undefined;",
    "./click.js": "export const clicked = () => {}, hasWindow = () => true, manual = new Set(), watchWindow = () => {};",
  }, state);
  await host.show({ id: "w1", title: "Window Notice" });
  assert.equal(state.openMatches, 3);
  state.closed(1, 2);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(state.openMatches, 0, "all 3 D-Bus matches detached once noticeIds became empty");
});

test("aborting signal ends interactions feed and detaches D-Bus matches", async () => {
  const state = { openMatches: 0 };
  const host = await importWithStubs(new URL("../src/host/linux.ts?signal-abort", import.meta.url), {
    "../gen/linux.gen.js": `${signalStream}
      const open = () => state.openMatches++, close = () => state.openMatches--;
      export class Notifications {
        async getServerInformation() {} async getCapabilities() { return []; }
        onActivationToken(opts) { return stream(opts, undefined, open, close); }
        onActionInvoked(opts) { return stream(opts, undefined, open, close); }
        onNotificationClosed(opts) { return stream(opts, undefined, open, close); }
      }`,
    "@typelith/bindgen-dbus/service": `export const programName = () => "app";`,
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({ closed: false });`,
    "@typelith/bindgen-dbus/errors": "export const busError = e => e, withBusError = f => f();",
    "./icon-file.js": "export const iconUrl = undefined;",
    "./click.js": "export const clicked = () => {}, hasWindow = () => false, manual = new Set(), watchWindow = () => {};",
  }, state);
  const stop = new AbortController();
  const feed = host.interactions({ signal: stop.signal });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(state.openMatches, 3);
  stop.abort();
  assert.equal((await feed[Symbol.asyncIterator]().next()).done, true);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(state.openMatches, 0);
});

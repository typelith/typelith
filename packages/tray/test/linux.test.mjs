// @lapisui/tray on Linux: a `lith build` program (dev and release, platform
// condition lith-linux) creates a StatusNotifierItem + dbusmenu tray on a private session bus with a private Xvfb, the REAL
// snixembed (StatusNotifierWatcher + host, XEmbed bridge) and the real stalonetray (the XEmbed tray). busctl is the independent
// ground truth: the watcher's RegisteredStatusNotifierItems, the item's properties, the dbusmenu layout, and the calls a
// host makes (Activate, Event "clicked") that the program must turn into events. Needs dbus-daemon, Xvfb, snixembed,
// stalonetray and busctl (tools/platform-env/linux-desktop-capl2.sh); otherwise NOT RUN (skipped, never passed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Session, build, busMonitor, find, missing, until } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const DAEMON = find("dbus-daemon");
const XVFB = find("Xvfb");
const SNIXEMBED = find("snixembed");
const STALONETRAY = find("stalonetray");
const XDOTOOL = find("xdotool");
const BUSCTL = find("busctl");
const skip = missing([
  ["dbus-daemon", DAEMON, "put it on PATH"], ["Xvfb", XVFB, "put it on PATH"], ["snixembed", SNIXEMBED, "nix build nixpkgs#snixembed, on PATH"],
  ["stalonetray", STALONETRAY, "nix build nixpkgs#stalonetray, on PATH"], ["xdotool", XDOTOOL, "xdotool"], ["busctl", BUSCTL, "systemd"],
]);
const WATCHER = ["org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher"];
const ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A running program whose stdout lines are collected; `until(text)` waits for a line. */
function launch(session, exe, args = []) {
  const child = spawn(exe, args, { env: session.env, stdio: ["ignore", "pipe", "inherit"] });
  const lines = [];
  let pending = "";
  child.stdout.on("data", (d) => {
    pending += d;
    const parts = pending.split("\n");
    pending = parts.pop();
    lines.push(...parts);
  });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  return {
    child, lines, exited,
    async until(text, ms = 20000) {
      const deadline = Date.now() + ms;
      while (!lines.includes(text)) {
        if (Date.now() > deadline) throw new Error(`the program never printed "${text}": ${JSON.stringify(lines)}`);
        await sleep(50);
      }
    },
  };
}

function json(session, ...args) {
  const r = session.busctl("--json=short", ...args);
  assert.equal(r.status, 0, `busctl ${args.join(" ")}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

for (const mode of ["dev", "release"]) {
  test(`a lith program is a StatusNotifierItem with a dbusmenu on the real snixembed watcher (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    let monitor, prog;
    try {
      copyFileSync(join(PKG, "test/linux/tray-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "tray");
      await session.startBus(DAEMON);
      await session.startXvfb(XVFB);
      session.start(STALONETRAY);
      await until("the stalonetray window", () => session.run(XDOTOOL, ["search", "--class", "stalonetray"]).stdout !== "");
      session.start(SNIXEMBED, ["--fallback"]);
      await session.waitName("org.kde.StatusNotifierWatcher");

      monitor = await busMonitor(session.env);
      prog = launch(session, exe);
      await prog.until("created");
      const name = `org.kde.StatusNotifierItem-${prog.child.pid}-0`;
      assert.equal(prog.lines.includes("second tray UNSUPPORTED_OPTION") || (await prog.until("second tray UNSUPPORTED_OPTION"), true), true);

      // 1. the program told the watcher and the host (snixembed, another process) came and read the item. snixembed keeps
      // no RegisteredStatusNotifierItems list and emits no ItemRegistered, so the bus traffic is the ground truth.
      const squeezed = () => monitor.text.replace(/\s+/g, " ");
      const read = /Sender=:1\.\d+ Destination=:1\.\d+ Path=\/StatusNotifierItem Interface=org\.freedesktop\.DBus\.Properties Member=GetAll/;
      await until("the host to read the item's properties", () => read.test(squeezed()));
      assert.ok(monitor.text.includes("Member=RegisterStatusNotifierItem"), "the program called RegisterStatusNotifierItem");
      assert.ok(monitor.text.includes(`STRING "${name}"`), "with its bus name");

      // 2. the item's properties as the host reads them
      const prop = (iface, path, p) => json(session, "get-property", name, path, iface, p).data;
      const SNI = "org.kde.StatusNotifierItem";
      assert.equal(prop(SNI, "/StatusNotifierItem", "Title"), "Lapis test");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Id"), "tray", "the same at every start: desktops remember by it whether the user hid the icon");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Category"), "ApplicationStatus");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Status"), "Active");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Menu"), "/MenuBar");
      assert.equal(prop(SNI, "/StatusNotifierItem", "ItemIsMenu"), false);
      assert.deepEqual(prop(SNI, "/StatusNotifierItem", "ToolTip"), ["", [], "Lapis tooltip", ""]);
      const dir = prop(SNI, "/StatusNotifierItem", "IconThemePath");
      const icon = prop(SNI, "/StatusNotifierItem", "IconName");
      assert.ok(existsSync(join(dir, `${icon}.png`)), "the icon is in the IconThemePath under IconName");
      assert.deepEqual(readFileSync(join(dir, `${icon}.png`)), ICON, "the Source's bytes");
      assert.equal(prop("com.canonical.dbusmenu", "/MenuBar", "Version"), 3);

      // 3. the menu as the host reads it
      const layout = json(session, "call", name, "/MenuBar", "com.canonical.dbusmenu", "GetLayout", "iias", 0, 10, 0).data;
      const [revision, [rootId, , children]] = layout;
      assert.equal(revision, 1);
      assert.equal(rootId, 0);
      const flat = children.map((c) => c.data ?? c);
      const label = (c) => c[1].label?.data;
      assert.deepEqual(flat.map((c) => c[0]), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(flat.map(label), ["Open__file", "Disabled", "Dark", "Rename", "Quit", "Swap"], "a literal underscore is escaped");
      assert.equal(flat[1][1].enabled.data, false);
      assert.equal(flat[2][1]["toggle-type"].data, "checkmark");
      assert.equal(flat[2][1]["toggle-state"].data, 1);
      const group = json(session, "call", name, "/MenuBar", "com.canonical.dbusmenu", "GetGroupProperties", "aias", 1, 4, 1, "label").data[0];
      assert.deepEqual(group.map((g) => [g[0], g[1].label.data]), [[4, "Rename"]]);

      // 4. what a host does: the program turns it into events
      const call = (path, iface, member, sig, ...args) => {
        const r = session.busctl("call", name, path, iface, member, sig, ...args);
        assert.equal(r.status, 0, `${member}: ${r.stderr}`);
      };
      call("/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", 1, "clicked", "s", "", 0);
      await prog.until("event menu-item open");
      call("/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", 2, "clicked", "s", "", 0);       // disabled: nothing
      call("/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", 3, "hovered", "s", "", 0);       // not a click
      call("/StatusNotifierItem", SNI, "Activate", "ii", 10, 20);
      await prog.until("event click left null");
      call("/StatusNotifierItem", SNI, "SecondaryActivate", "ii", 0, 0);
      await prog.until("event click middle null");
      call("/StatusNotifierItem", SNI, "ContextMenu", "ii", 0, 0);
      await prog.until("event click right null");
      const bad = session.busctl("call", name, "/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", 99, "clicked", "s", "", 0);
      assert.notEqual(bad.status, 0, "an unknown item is an error reply");
      assert.deepEqual(prog.lines.filter((l) => l.startsWith("event")), ["event menu-item open", "event click left null", "event click middle null", "event click right null"]);

      // 5. update({ title }): the property changes and NewTitle is emitted
      call("/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", 4, "clicked", "s", "", 0);
      await prog.until("title set");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Title"), "Renamed");
      await until("the NewTitle signal", () => squeezed().includes(`Interface=${SNI} Member=NewTitle`));

      // 6. update: a call that fails changes nothing; the next one changes the icon, the tooltip and the menu and tells the host, which reads the
      // new menu; the title stays
      const host = json(session, "call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetNameOwner", "s", WATCHER[0]).data[0];
      const reads = () => squeezed().split(`Sender=${host} `).filter((m) => /^Destination=\S+ Path=\/MenuBar Interface=com\.canonical\.dbusmenu Member=GetLayout/.test(m)).length;
      const clicked = (id) => session.busctl("call", name, "/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", id, "clicked", "s", "", 0);
      const signals = (member) => squeezed().split(`Member=${member} `).length - 1;
      const [icons, tips, before] = [signals("NewIcon"), signals("NewToolTip"), reads()];
      assert.equal(clicked(6).status, 0);
      await prog.until("broken icon INTERNAL");
      await prog.until("swapped ok ok");
      const next = prop(SNI, "/StatusNotifierItem", "IconName");
      assert.notEqual(next, icon, "a new name: hosts cache an icon by its name");
      assert.match(readFileSync(join(prop(SNI, "/StatusNotifierItem", "IconThemePath"), `${next}.svg`), "utf8"), /#f00/);
      assert.deepEqual(prop(SNI, "/StatusNotifierItem", "ToolTip"), ["", [], "Swapped", ""]);
      assert.equal(prop(SNI, "/StatusNotifierItem", "ItemIsMenu"), true);
      assert.equal(prop(SNI, "/StatusNotifierItem", "Title"), "Renamed");
      const [second, [, , left]] = json(session, "call", name, "/MenuBar", "com.canonical.dbusmenu", "GetLayout", "iias", 0, 10, 0).data;
      assert.equal(second, 2);
      assert.deepEqual(left.map((c) => c.data ?? c).map((c) => [c[0], label(c)]), [[5, "Quit"], [7, "Bare"]], "an item keeps its number, a new one gets a new number");
      assert.notEqual(clicked(1).status, 0, "an item of the old menu");
      await until("both NewIcon and NewToolTip signals", () => signals("NewIcon") >= icons + 2 && signals("NewToolTip") >= tips + 2);
      await until("the host to read the new menu", () => reads() > before);

      // 7. no menu: the item stops offering one
      assert.equal(clicked(7).status, 0);
      await prog.until("bare ok");
      assert.equal(prop(SNI, "/StatusNotifierItem", "Menu"), "/");
      assert.equal(prop(SNI, "/StatusNotifierItem", "ItemIsMenu"), false);
      await until("the NewMenu signal", () => signals("NewMenu") === 1);

      // 8. close: the registration goes away and the program exits; the icon's directory is gone
      call("/StatusNotifierItem", SNI, "SecondaryActivate", "ii", 0, 0);
      await prog.until("closed INTERNAL");
      assert.equal(await prog.exited, 0);
      assert.equal(existsSync(dir), false);
      assert.notEqual(session.busctl("status", name).status, 0, "the bus name is released");
      await until("the name to go", () => monitor.text.includes("Member=ReleaseName") || monitor.text.includes("NameOwnerChanged"));
    } finally {
      monitor?.stop();
      prog?.child.kill();
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

}

test("the tray waits for a host, and comes back when the host or the session bus is restarted", { skip }, async () => {
  const root = mkdtempSync(join(PKG, "test", ".e2e-"));
  const session = new Session();
  let monitor, prog;
  /** A new snixembed reads the item: its GetAll call on the bus. */
  const host = async (what) => {
    monitor = await busMonitor(session.env);
    const child = session.start(SNIXEMBED, ["--fallback"]);
    await session.waitName(WATCHER[0]);
    await until(what, () => /Path=\/StatusNotifierItem Interface=org\.freedesktop\.DBus\.Properties Member=GetAll/.test(monitor.text.replace(/\s+/g, " ")));
    monitor.stop();
    return child;
  };
  const ended = async (child) => {
    const exit = once(child, "exit");
    child.kill();
    await exit;
  };
  try {
    copyFileSync(join(PKG, "test/linux/tray-main.ts"), join(root, "main.ts"));
    const exe = await build(root, LITH, "dev", "tray");
    await session.startBus(DAEMON);
    await session.startXvfb(XVFB);
    session.start(STALONETRAY);
    await until("the stalonetray window", () => session.run(XDOTOOL, ["search", "--class", "stalonetray"]).stdout !== "");

    prog = launch(session, exe);
    await prog.until("created");
    const first = await host("the first host to read the item");
    await ended(first);
    const second = await host("the restarted host to read the item");

    const name = `org.kde.StatusNotifierItem-${prog.child.pid}-0`;
    const click = (id) => session.busctl("call", name, "/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", id, "clicked", "s", "", 0);
    assert.equal(click(4).status, 0);
    await prog.until("title set");
    const gone = second.exitCode === null ? once(second, "exit") : undefined;
    await session.stopBus();
    second.kill();
    await gone;
    await session.startBus(DAEMON);
    await host("the host on the new bus to read the item");
    const title = json(session, "get-property", name, "/StatusNotifierItem", "org.kde.StatusNotifierItem", "Title").data;
    assert.equal(title, "Renamed", "the item as it was last set");
    assert.equal(click(5).status, 0);
    await prog.until("closed INTERNAL");
    assert.equal(await prog.exited, 0);
  } finally {
    monitor?.stop();
    prog?.child.kill();
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("without a session bus open is UNSUPPORTED_OS", { skip }, async () => {
  const root = mkdtempSync(join(PKG, "test", ".e2e-"));
  const session = new Session();
  try {
    copyFileSync(join(PKG, "test/linux/tray-main.ts"), join(root, "main.ts"));
    const exe = await build(root, LITH, "dev", "tray");
    session.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${session.work}/no-bus`;
    const prog = launch(session, exe, ["nobus"]);
    assert.equal(await prog.exited, 0);
    assert.deepEqual(prog.lines, ["no bus UNSUPPORTED_OS"]);
  } finally {
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

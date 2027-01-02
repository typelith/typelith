// @lapisui/picker on Linux: a `lith build` program (dev and release, platform
// condition lith-linux) runs one step per invocation against the REAL xdg-desktop-portal with the REAL xdg-desktop-portal-gtk
// file chooser on a private session bus under Xvfb; the test drives the GTK dialog with xdotool (focus, ctrl+L, type the path,
// Return) and checks the outcome independently: files it created itself, and the file system after a save.
// Needs dbus-daemon, xdg-desktop-portal, xdg-desktop-portal-gtk, Xvfb, xdotool, busctl;
// otherwise NOT RUN (skipped, never passed). With the environment of tools/platform-env/linux-desktop.sh and linux-desktop-capl2.sh:
//   source the files that tools/platform-env/linux-desktop.sh and linux-desktop-capl2.sh write
//   node --test packages/picker/test/linux.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Session, build, find, missing, until } from "../../../tests/linux-env/harness.mjs";
import { answerDialog, portalTools, runAsync, startPortal } from "../../../tests/linux-env/portal.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const DAEMON = find("dbus-daemon");
const tools = portalTools();
const skip = missing([["dbus-daemon", DAEMON, "put it on PATH"], ...tools.needs, ["busctl", find("busctl"), "systemd"]]);

const windowSkip = missing([["dbus-daemon", DAEMON, "put it on PATH"], ["Xvfb", tools.xvfb, "put it on PATH"], ["busctl", find("busctl"), "systemd"]]);

function launch(session, exe, args) {
  const { child, done } = runAsync(session, exe, args);
  session.children.push(child);
  const lines = [];
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  createInterface({ input: child.stdout }).on("line", line => lines.push(line));
  const diagnostics = () => `${exe}: ${lines.join("\n")}\n${errors}`;
  return { child, lines, diagnostics, done };
}

test("a pending FileChooser request belongs to the Lapis window that opened it", { skip: windowSkip }, async t => {
  const root = mkdtempSync(join(PKG, "test", ".e2e-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync(join(PKG, "test/linux/pending-portal.ts"), join(root, "main.ts"));
  const portal = await build(root, LITH, "dev", "pending-portal");
  copyFileSync(join(PKG, "test/linux/window-main.ts"), join(root, "main.ts"));
  const exe = await build(root, LITH, "dev", "window-picker", { extends: join(LITH, "tests/lapis-probe/tsconfig.trace.json") });

  for (const mode of ["open", "save", "headless"]) await t.test(mode, async t => {
    const session = new Session();
    t.after(() => session.stop());
    await session.startBus(DAEMON);
    const fake = launch(session, portal, []);
    await until(fake.diagnostics, () => fake.lines.includes("ready"));
    const control = method => {
      const r = session.busctl("call", "org.freedesktop.portal.Desktop", "/test", "org.lapis.Test", method);
      assert.equal(r.status, 0, r.stderr + fake.diagnostics());
      return r.stdout.trim();
    };
    if (mode !== "headless") {
      await session.startXvfb(tools.xvfb);
      Object.assign(session.env, { LITH_UI_WINDOW: "1", LITH_LINUX_DISPLAY: "x11", LITH_UI_GPU: "0" });
    }
    const close = join(session.work, "close");
    const app = launch(session, exe, [mode, close]);
    const line = await until(() => fake.diagnostics() + app.diagnostics(), () => fake.lines.find(l => /^(Open|Save)File /.test(l)));
    const [method, path] = line.split(" ");
    assert.equal(method, mode === "save" ? "SaveFile" : "OpenFile");
    assert.match(path, /^\/org\/freedesktop\/portal\/desktop\/request\/\w+\/\w+$/);
    let deadline;
    if (mode === "headless") {
      await sleep(1200);
      assert.equal(app.child.exitCode, null);
      assert.equal(app.child.signalCode, null);
      assert.deepEqual(app.lines, []);
      assert.equal(control("Closes"), 's ""');
      control("Answer");
      deadline = performance.now() + 3000;
    } else {
      deadline = performance.now() + 3000;
      writeFileSync(close, "");
      await until(app.diagnostics, () => app.lines.includes("closed"), 3000);
      if (mode === "save") control("Release");
    }
    const { status } = await Promise.race([app.done, sleep(Math.max(1, deadline - performance.now()), { status: "timeout" }, { ref: false })]);
    assert.equal(status, 0, app.diagnostics());
    assert.ok(performance.now() <= deadline, "the picker process must exit within three seconds");
    assert.ok(app.lines.includes("null true"), app.diagnostics());
    assert.equal(control("Closes"), mode === "headless" ? 's ""' : `s "${path}"`);
  });
});

async function program(root, mode) {
  copyFileSync(join(PKG, "test/linux/picker-main.ts"), join(root, "main.ts"));
  return build(root, LITH, mode, "picker");
}

for (const mode of ["dev", "release"]) {
  test(`a lith program picks, saves and cancels through the real portal and GTK chooser (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      const exe = await program(root, mode);
      await session.startBus(DAEMON);
      await startPortal(session, tools);
      const home = session.env.HOME;
      const doc = join(home, "doc.txt");
      writeFileSync(doc, "hello picker");
      mkdirSync(join(home, "multi"));
      for (const n of ["one.txt", "two.txt"]) writeFileSync(join(home, "multi", n), n);
      mkdirSync(join(home, "dir/sub"), { recursive: true });
      writeFileSync(join(home, "dir/a.txt"), "inside a directory");
      mkdirSync(join(home, "media"));
      for (const n of ["alpha.png", "beta.jpg", "note.txt"]) writeFileSync(join(home, "media", n), n);
      mkdirSync(join(home, "out"));

      /** Runs one step of the program; `answers` are the dialogs it opens, in order. */
      const step = async (name, answers) => {
        const run = runAsync(session, exe, [name]);
        for (const [title, how] of answers) { await answerDialog(session, tools, title, how); }
        const r = await run.done;
        assert.equal(r.status, 0, `${name}: ${r.stdout}\n${r.stderr}`);
        return r.stdout;
      };

      assert.equal(await step("open", [["Open", { path: doc }]]),
        "count 1\nfile doc.txt text/plain 12 reopen\nbytes hello picker\ntoo large TOO_LARGE\nstream hello picker\nasFile hello picker\n");
      chmodSync(doc, 0o755);
      symlinkSync("doc.txt", join(home, "link.txt"));
      assert.equal(await step("edit", [["Open", { path: join(home, "link.txt") }]]), "saved 21 changed: hello picker\n");
      assert.equal(readFileSync(doc, "utf8"), "changed: hello picker");
      assert.equal(statSync(doc).mode & 0o777, 0o755, "the permission bits stay");
      assert.ok(lstatSync(join(home, "link.txt")).isSymbolicLink(), "the link stays");
      assert.equal(await step("multiple", [["Open", { path: join(home, "multi") + "/", after: ["ctrl+a", "Return"] }]]), "count 2 one.txt,two.txt\n");
      assert.equal(await step("directory", [["Open Folder", { home: true, path: join(home, "dir"), enter: 0, accept: true }]]),
        "entries directory:sub,file:a.txt\nread a.txt inside a directory\n");
      assert.equal(await step("media", [["Choose Media", { path: join(home, "media") + "/", after: ["ctrl+a", "Return"] }]]),
        "media alpha.png:image/png,beta.jpg:image/jpeg\n");

      const out = join(home, "out");
      assert.equal(await step("save", [["Save", { keys: ["ctrl+a"], path: join(out, "saved.txt") }]]), "name saved.txt\ncommitted\n");
      assert.equal(readFileSync(join(out, "saved.txt"), "utf8"), "written by lith");
      assert.equal(await step("export", [["Save", { keys: ["ctrl+a"], path: join(out, "exported.txt") }]]), "export written\n");
      assert.equal(readFileSync(join(out, "exported.txt"), "utf8"), "exported blob");
      assert.equal(await step("rollback", [["Save", { keys: ["ctrl+a"], path: join(out, "rolled.txt") }]]), "rolled back\n");
      assert.ok(!existsSync(join(out, "rolled.txt")), "an unfinished lease leaves nothing at the target");
      assert.deepEqual(readdirSync(out).sort(), ["exported.txt", "saved.txt"], "no temporary file is left behind");

      // Escape closes the dialog (the GTK backend answers response 2), the Cancel button answers 1: both are "no choice"
      const esc = { keys: ["Escape"], enter: 0 };
      const cancel = { keys: [], enter: 0, cancel: true };
      assert.equal(await step("cancel", [["Open", esc], ["Open", esc], ["Open Folder", esc], ["Save", cancel], ["Save", cancel]]),
        "cancelled file null\ncancelled files null\ncancelled directory null\ncancelled save null\ncancelled export null\n");
      assert.equal(await step("options", []), "bad media UNSUPPORTED_OPTION\n");
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`without a portal, or a portal without a FileChooser backend, the program gets UNSUPPORTED_OS (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      const exe = await program(root, mode);
      await session.startBus(DAEMON);
      let r = session.run(exe, ["absent"]);
      assert.equal(r.status, 0, `${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
      assert.equal(r.stdout, "no portal UNSUPPORTED_OS\n");
      // the real portal on the bus, no backend registered for it to forward FileChooser to
      session.env.XDG_DESKTOP_PORTAL_DIR = join(session.work, "no-portals");
      mkdirSync(session.env.XDG_DESKTOP_PORTAL_DIR);
      session.start(tools.portal, []);
      await session.waitName("org.freedesktop.portal.Desktop");
      r = session.run(exe, ["absent"]);
      assert.equal(r.status, 0, `${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
      assert.equal(r.stdout, "no portal UNSUPPORTED_OS\n");
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

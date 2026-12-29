// @lapisui/window on Linux: a real Lapis X11 window under Xvfb. xdotool finds it by the title the program sets, moves the
// focus away and back and resizes it, upon which the program closes it; the program prints what events() says. The same on Wayland
// under a headless sway, where swaymsg is the user and wtype holds the seat's keyboard. Skips as NOT RUN without the tools.
// crates/lapis-host/tests/linux_x11_fake.rs covers the window itself on any machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { Session, build, find, missing, until } from "../../../tests/linux-env/harness.mjs";
import { windowAtSize } from "../../../tests/lapis-probe/linux-window/wayland.mjs";

const PKG = resolve(import.meta.dirname, "..");
const LITH = resolve(PKG, "../..");
const XVFB = find("Xvfb");
const XDOTOOL = find("xdotool");
const [SWAY, SWAYMSG, WTYPE] = ["sway", "swaymsg", "wtype"].map((name) => find(name));
const x11Skip = missing([["Xvfb", XVFB, "xorg-server"], ["xdotool", XDOTOOL, "xdotool"]]);
const waylandSkip = missing([["sway", SWAY, "sway"], ["swaymsg", SWAYMSG, "sway"], ["wtype", WTYPE, "wtype"]]);

test("a floating window stuck at an earlier frame does not satisfy the final resize", async () => {
  const screen = { window: async () => ({ width: 360, height: 180 }) };
  await assert.rejects(windowAtSize(screen, { width: 400, height: 160 }, 0), /expected 400x160, sway shows 360x180/);
});

test("a private display cannot register on inherited buses", { skip: process.platform !== "linux" && "Linux only" }, async t => {
  for (const key of ["AT_SPI_BUS_ADDRESS", "DBUS_SESSION_BUS_ADDRESS"]) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = "unix:path=/user/bus";
  }
  const session = new Session();
  try {
    assert.equal(session.env.AT_SPI_BUS_ADDRESS, undefined);
    assert.equal(session.env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${session.work}/bus`);
  } finally { await session.stop(); }
});

/** Runs window-main.ts in the display session that `start(session)` makes. It returns what a user does to the window: `title` reads
 *  the title it has there (undefined: no such window), `focus(on)` gives it the keyboard or takes it away, `resize` gives it another size. */
async function scenario(protocol, start) {
  const root = mkdtempSync(join(PKG, "test", ".e2e-window-"));
  const session = new Session();
  try {
    copyFileSync(join(PKG, "test/linux/window-main.ts"), join(root, "main.ts"));
    const exe = await build(root, LITH, "dev", "window", { extends: join(LITH, "tests/lapis-probe/tsconfig.trace.json") });
    const user = await start(session);
    const poll = (what, check) => until(() => `${what}; the program printed ${JSON.stringify(seen)}\n${stderr}`, check);
    const seen = [];
    let stderr = "";

    const child = spawn(exe, ["会话 1"], {
      env: { ...session.env, LITH_UI_WINDOW: "1", LITH_LINUX_DISPLAY: protocol, LITH_UI_GPU: "0" }, stdio: ["ignore", "pipe", "pipe"],
    });
    session.children.push(child);
    child.stderr.on("data", (d) => { stderr += d; });
    createInterface({ input: child.stdout }).on("line", (line) => seen.push(line));
    await poll("the program", () => seen.includes("ready"));
    await poll("the title", () => user.title()?.startsWith("会话 1"));
    const count = (type) => seen.filter((line) => line === type).length;
    await user.focus(true);
    const [focus, blur] = [count("focus"), count("blur")];
    await user.focus(false);
    await poll("blur", () => count("blur") > blur);
    await user.focus(true);
    await poll("focus", () => count("focus") > focus);
    await poll("the title set on focus", () => user.title() === "会话 1 focused");
    assert.equal(count("resize"), 0);
    user.resize();
    await poll("resize", () => count("resize") > 0);
    await poll("closed", () => count("closed") === 1);
    if (child.exitCode === null) await once(child, "exit");
    assert.equal(child.exitCode, 0, stderr);
    assert.equal(seen.at(-1), "closed");
  } finally {
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

test("title, focus, blur, resize and close of a real X11 window", { skip: x11Skip }, () => scenario("x11", async (session) => {
  await session.startXvfb(XVFB);
  const xdo = (...args) => session.run(XDOTOOL, args).stdout.trim();
  let id = "";
  return {
    title() {
      id ||= xdo("search", "--name", "^会话 1");
      return id === "" ? undefined : xdo("getwindowname", id);
    },
    async focus(on) {
      const target = on ? id : xdo("search", "--maxdepth", "0", "--name", ".*").split("\n")[0];
      xdo("windowfocus", target);
      if (on) await until("the X server to focus it", () => xdo("getwindowfocus") === id);
    },
    resize: () => xdo("windowsize", id, "400", "300"),
  };
}));

test("title, focus, blur, resize and close of a real Wayland window", { skip: waylandSkip }, () => scenario("wayland", async (session) => {
  await session.startSway(SWAY, 'for_window [title=".*"] floating enable\n');
  session.start(WTYPE, ["-s", "600000"]);
  const sway = (...args) => JSON.parse(session.run(SWAYMSG, ["-r", ...args]).stdout);
  await until("the keyboard", () => sway("-t", "get_seats")[0]?.devices.some((d) => d.type === "keyboard"));
  const window = (node = sway("-t", "get_tree")) => node.pid ? node : [...node.nodes, ...node.floating_nodes].map((n) => window(n)).find(Boolean);
  return {
    title: () => window()?.name,
    async focus(on) {
      sway("workspace", on ? "1" : "2");
      await until("sway to move the focus", () => (window()?.focused ?? false) === on);
    },
    resize: () => sway("[title=.*] resize set 400 300"),
  };
}));

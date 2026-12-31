// A click on a notice brings the window of @lapisui/window to the front, on real desktops: Xvfb with openbox and dunst (which gives no
// activation token), a headless sway with mako and a headless GNOME Shell (which both give one). Each has its own bus, home and
// runtime directory. The window is minimized or on another workspace and the user works in another window. Skips as NOT RUN without the tools.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { Session, build, find, library, missing, until } from "../../../tests/linux-env/harness.mjs";
import { noticeService, startGnome } from "../../../tests/linux-env/gnome.mjs";
import { VirtualPointer } from "../../../tests/lapis-probe/linux-window/wayland.mjs";
import { X11 } from "../../../tests/lapis-probe/linux-window/x11.mjs";

const PKG = resolve(import.meta.dirname, "..");
const LITH = resolve(PKG, "../..");
const tool = Object.fromEntries(["dbus-daemon", "busctl", "Xvfb", "xdotool", "xprop", "openbox", "dunst", "dunstctl", "sway", "swaymsg", "mako", "makoctl", "gnome-shell"]
  .map((name) => [name, find(name)]));
tool["libwayland-client"] = library("libwayland-client.so.0");
const skip = (...names) => missing(["dbus-daemon", "busctl", ...names].map((name) => [name, tool[name], name]));

// Named as packaged applications are: by the id of the application, which is also the name of its .desktop file.
const ID = "dev.typelith.Activate";
let program;
after(() => program?.then(({ root }) => rmSync(root, { recursive: true, force: true }), () => {}));
function built() {
  return program ??= (async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-activate-"));
    copyFileSync(join(PKG, "test/linux/activate-main.ts"), join(root, "main.ts"));
    return { root, exe: await build(root, LITH, "dev", ID, { extends: join(LITH, "tests/lapis-probe/tsconfig.trace.json") }) };
  })();
}

/** `start(session, exe)` makes a desktop: `active()` is the title of the window with the keyboard, `leave()` hides "app" and gives "other" the
 *  keyboard, `click()` clicks the notice, `attention()` is whether "app" asks for attention. Where a test can: `button()` presses the button
 *  of the notice, `quit()` closes "app" as its user does. */
async function scenario(protocol, tokens, start) {
  const { exe } = await built();
  const session = new Session();
  try {
    await session.startBus(tool["dbus-daemon"]);
    const desktop = await start(session, exe);
    async function run(title, mode) {
      const child = spawn(exe, [title, mode], {
        env: { ...session.env, LITH_UI_WINDOW: "1", LITH_LINUX_DISPLAY: protocol, LITH_UI_GPU: "0" }, stdio: ["ignore", "pipe", "pipe"], detached: true,
      });
      session.children.push(child);
      const seen = [];
      let stderr = "";
      child.stderr.on("data", (d) => { stderr += d; });
      createInterface({ input: child.stdout }).on("line", (line) => seen.push(line));
      const line = (text) => until(() => `"${text}"; ${title} printed ${JSON.stringify(seen)}\n${stderr}`, () => seen.includes(text));
      await line("ready");
      const ended = () => until(title + " to end", () => child.exitCode !== null || child.signalCode !== null);
      return { line, ended, stop: async () => { child.kill(); await ended(); } };
    }
    const active = (title) => until(() => `${title} to be the active window, not ${desktop.active()}`, async () => await desktop.active() === title);
    const other = await run("other", "other");
    let app = await run("app", desktop.button ? "buttons" : "default");
    await desktop.leave();
    await active("other");
    if (desktop.button) {
      await desktop.button();
      await app.line("pressed later");
      assert.equal(await desktop.active(), "other", "a button leaves the windows as they are");
      assert.equal(await desktop.attention(), false);
      await app.stop();
      app = await run("app", "default");
      await desktop.leave();
      await active("other");
    }
    await desktop.click();
    await active("app");
    if (desktop.quit) {
      await desktop.quit();
      await app.ended();
    } else await app.stop();

    app = await run("app", "manual");
    await desktop.leave();
    await active("other");
    const said = (n) => app.line(`click ${n} null ${tokens ? "token" : "no token"}`).then(() => app.line(`shown ${n}`));
    await desktop.click();
    await said(1);
    assert.equal(await desktop.active(), "other", "the program switched the default off");
    assert.equal(await desktop.attention(), false);
    await desktop.click();
    await said(2);
    await until("the window to ask for attention", () => desktop.attention());
    assert.equal(await desktop.active(), "other", "without a user action it does not take the keyboard");
    await desktop.click();
    await said(3);
    await active("app");
    await app.stop();
    await other.stop();
  } finally {
    await session.stop();
  }
}

test("a click on a notice brings a minimized X11 window to the front", { skip: skip("Xvfb", "xdotool", "xprop", "openbox", "dunst", "dunstctl") }, () => scenario("x11", false, async (session) => {
  await session.startXvfb(tool.Xvfb);
  session.start(tool.openbox, ["--sm-disable"]);
  const xdo = (...args) => session.run(tool.xdotool, args).stdout.trim();
  await until("openbox", () => session.run(tool.xprop, ["-root", "_NET_SUPPORTING_WM_CHECK"]).stdout.includes("window id"));
  session.start(tool.dunst);
  await session.waitName("org.freedesktop.Notifications");
  const id = (title) => until(title, () => xdo("search", "--name", `^${title}$`));
  const active = () => { const w = xdo("getactivewindow"); return w === "" ? "" : xdo("getwindowname", w); };
  return {
    active,
    async leave() {
      const app = await id("app");
      xdo("windowminimize", app);
      xdo("windowactivate", await id("other"));
      await until("app to be minimized", () => session.run(tool.xprop, ["-id", app, "WM_STATE"]).stdout.includes("Iconic"));
    },
    async click() {
      await until("the notice", () => session.run(tool.dunstctl, ["count", "displayed"]).stdout.trim() === "1");
      session.run(tool.dunstctl, ["action", "0"]);
    },
    // as a window manager asks a window to close; `xdotool windowquit` is not in every release of it
    async quit() {
      const x = await X11.open(session.env.DISPLAY);
      await x.closeWindow(Number(await id("app")));
      x.close();
    },
    attention: async () => session.run(tool.xprop, ["-id", await id("app"), "_NET_WM_STATE"]).stdout.includes("DEMANDS_ATTENTION"),
  };
}));

test("a click on a notice brings a Wayland window to the front (sway, mako)", { skip: skip("sway", "swaymsg", "mako", "makoctl", "libwayland-client") }, () => scenario("wayland", true, async (session) => {
  await session.startSway(tool.sway, "focus_on_window_activation focus\n");
  session.start(tool.mako, ["--anchor", "top-left", "--default-timeout", "0"]);
  await session.waitName("org.freedesktop.Notifications");
  const pointer = await VirtualPointer.open(session.env, 1280, 720); // 1280x720: the headless output
  const sway = (...args) => JSON.parse(session.run(tool.swaymsg, ["-r", ...args]).stdout);
  const windows = (node = sway("-t", "get_tree")) => [...(node.pid ? [node] : []), ...[...node.nodes, ...node.floating_nodes].flatMap((n) => windows(n))];
  const window = (title) => windows().find((w) => w.name === title);
  return {
    active: () => windows().find((w) => w.focused)?.name,
    async leave() {
      await until("both windows", () => window("app") && window("other"));
      sway('[title="^app$"] move container to workspace 1');
      sway('[title="^other$"] move container to workspace 2');
      sway('[title="^other$"] focus');
    },
    async click() {
      await until("the notice", () => session.busctl("call", "org.freedesktop.Notifications", "/fr/emersion/Mako", "fr.emersion.Mako", "ListNotifications").stdout.includes("done"));
      await pointer.click(60, 40);
    },
    button: () => until("the button", () => session.run(tool.makoctl, ["invoke", "later"]).status === 0),
    attention: () => window("app").urgent,
  };
}));

/** As `skip`, and the program that the shell's notification service starts with. */
function skipGnome() {
  const missed = skip("gnome-shell", "libwayland-client");
  if (missed) return missed;
  const [program] = noticeService(tool["gnome-shell"]);
  return missing([[basename(program), existsSync(program) ? program : undefined, program]]);
}

// GNOME gives a token only to an application that is installed.
test("a click on a notice brings a minimized window to the front (GNOME)", { skip: skipGnome() }, () => scenario("wayland", true, (session, exe) => {
  const applications = join(session.env.XDG_DATA_HOME, "applications");
  mkdirSync(applications, { recursive: true });
  writeFileSync(join(applications, ID + ".desktop"), `[Desktop Entry]\nType=Application\nName=Activate\nExec=${exe}\n`);
  return startGnome(session, tool["gnome-shell"]);
}));

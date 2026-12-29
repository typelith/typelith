// The real xdg-desktop-portal with the real GTK backend (xdg-desktop-portal-gtk) on a Session's private bus, under Xvfb, and a driver
// of the GTK dialogs with xdotool (picker). No window manager: the dialog is focused with `xdotool windowfocus`.
// On PATH: xdg-desktop-portal, xdg-desktop-portal-gtk (the share/xdg-desktop-portal/portals of its package holds gtk.portal),
// Xvfb and xdotool.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { find, until } from "./harness.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a service of the session whose (very chatty) stderr is dropped
function quiet(session, cmd, args = []) {
  const child = spawn(cmd, args, { env: session.env, stdio: "ignore" });
  session.children.push(child);
  return child;
}

export function portalTools() {
  const [portal, gtk, xvfb, xdotool] = ["xdg-desktop-portal", "xdg-desktop-portal-gtk", "Xvfb", "xdotool"].map(find);
  return {
    portal, gtk, xvfb, xdotool,
    needs: [["xdg-desktop-portal", portal], ["xdg-desktop-portal-gtk", gtk], ["Xvfb", xvfb], ["xdotool", xdotool]].map(n => [...n, "put it on PATH"]),
  };
}

/** Xvfb + the portal and its GTK backend on `session`'s bus; resolves when both are on the bus. `session.env.DISPLAY` is set. */
export async function startPortal(session, tools) {
  await session.startXvfb(tools.xvfb, "1600x1200x24");
  session.env.XDG_CURRENT_DESKTOP = "GNOME";
  // gtk.portal is `UseIn=gnome`; portals.conf names the implementation explicitly as the current spec wants
  const conf = join(session.env.XDG_CONFIG_HOME, "xdg-desktop-portal");
  mkdirSync(conf, { recursive: true });
  writeFileSync(join(conf, "portals.conf"), "[preferred]\ndefault=gtk\n");
  session.env.XDG_DESKTOP_PORTAL_DIR = join(dirname(dirname(tools.gtk)), "share/xdg-desktop-portal/portals");
  quiet(session, tools.gtk);
  await session.waitName("org.freedesktop.impl.portal.desktop.gtk");
  quiet(session, tools.portal);
  await session.waitName("org.freedesktop.portal.Desktop");
}

/** The id of the visible window named exactly `name`, once it exists. */
export async function waitWindow(session, tools, name, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const r = session.run(tools.xdotool, ["search", "--onlyvisible", "--name", `^${name}$`]);
    const id = r.stdout.split("\n").find((l) => l !== "");
    if (id !== undefined) return id;
    if (Date.now() > deadline) throw new Error(`no window named "${name}" appeared`);
    await sleep(100);
  }
}

/** Runs a program without blocking: its output and status settle in `done`. */
export function runAsync(session, cmd, args) {
  const child = spawn(cmd, args, { env: session.env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d; });
  child.stderr.on("data", (d) => { stderr += d; });
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 90000);
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  return { child, done };
}

/**
 * Drives a GTK3 chooser dialog (no window manager: the dialog is focused with `xdotool windowfocus`, and it is taller than a
 * small screen, hence the 1600x1200 Xvfb). Steps, in order: `home` clicks the Home place of the sidebar (a folder chooser opens in
 * "Recent", where a typed path does not navigate); `keys` (xdotool key names, default ctrl+L = the location entry); `path` typed;
 * `enter` times Return; `after` keys; `accept` clicks the dialog's accept button (bottom right), `cancel` its Cancel button next to it.
 * Resolves when the dialog is gone. The pauses between the steps stay: nothing outside GTK shows that a dialog has taken a key or listed a folder.
 */
export async function answerDialog(session, tools, name, { home = false, path, keys = ["ctrl+l"], enter = 1, after = [], accept = false, cancel = false }) {
  const win = await waitWindow(session, tools, name);
  await sleep(700); // the dialog maps before it takes input
  const x = (...args) => session.run(tools.xdotool, args);
  x("windowfocus", "--sync", win);
  if (home) { x("mousemove", "--window", win, "58", "59", "click", "1"); await sleep(800); }
  for (const k of keys) { x("key", "--window", win, k); await sleep(150); }
  if (path !== undefined) { x("type", "--delay", "15", path); await sleep(300); }
  for (let i = 0; i < enter; i++) { x("key", "Return"); if (after.length > 0 || accept || cancel) await sleep(500); }
  for (const k of after) { x("key", k); await sleep(100); }
  if (accept || cancel) {
    const g = Object.fromEntries(x("getwindowgeometry", "--shell", win).stdout.split("\n").filter(Boolean).map((l) => l.split("=")));
    x("mousemove", "--window", win, String(Number(g.WIDTH) - (accept ? 51 : 145)), String(Number(g.HEIGHT) - 24), "click", "1");
  }
  await until(`the dialog "${name}" to close`, () => !x("search", "--onlyvisible", "--name", `^${name}$`).stdout.split("\n").includes(win));
  // A key that closed the dialog may stay down in the X server, xdotool fails on the window that is gone; the next press of it would be lost.
  for (const k of keys) x("keyup", k);
}

// Private Linux desktop session for the @lapisui/* capability tests: a private
// dbus-daemon as the session bus, Xvfb, dunst (a real org.freedesktop.Notifications server), xdg-permission-store,
// xdg-desktop-portal-gtk and xdg-desktop-portal, with the http / https / mailto handler registered as a script that
// appends the URIs it is launched with to <dir>/opened.log. The tools come from ~/toolchains/linux-desktop
// (LITH_LINUX_DESKTOP; tools/platform-env/linux-desktop.sh plus the dunst gcroot, see the doc). `sessionSkip()` says why
// a session cannot start (the tests then report NOT RUN, never pass).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { startBus } from "./bus.mjs";
import { spawnOwned } from "./owned.mjs";
import { startXvfb } from "./xvfb.mjs";

const PREFIX = process.env.LITH_LINUX_DESKTOP ?? join(homedir(), "toolchains/linux-desktop");
const gcroot = (...p) => join(PREFIX, "gcroots", ...p);

function which(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir !== "" && existsSync(p)) return p;
  }
  return undefined;
}

function tools() {
  return {
    "dbus-daemon": which("dbus-daemon"),
    "Xvfb": which("Xvfb"),
    "dunst (gcroot linux-desktop/gcroots/dunst)": existsSync(gcroot("dunst/bin/dunst")) ? gcroot("dunst/bin/dunst") : which("dunst"),
    "xdg-desktop-portal": which("xdg-desktop-portal"),
    "xdg-desktop-portal-gtk": which("xdg-desktop-portal-gtk"),
    "xdg-permission-store": which("xdg-permission-store"),
    "busctl": which("busctl"),
    "pipewire": which("pipewire"),
    "wireplumber": which("wireplumber"),
    "pw-dump": which("pw-dump"),
  };
}

/** Why a session with `services` ("notifications", "portal", "pipewire") cannot start here, or false when it can. */
export function sessionSkip(services = ["notifications", "portal"]) {
  if (process.platform !== "linux") return "Linux only";
  const t = tools();
  const names = ["dbus-daemon", "Xvfb", "busctl"];
  if (services.includes("notifications")) names.push("dunst (gcroot linux-desktop/gcroots/dunst)");
  if (services.includes("portal")) names.push("xdg-desktop-portal", "xdg-desktop-portal-gtk", "xdg-permission-store");
  if (services.includes("pipewire")) names.push("pipewire", "wireplumber", "pw-dump");
  const missing = names.filter((n) => t[n] === undefined || !existsSync(t[n]));
  return missing.length > 0 ? `NOT RUN: no ${missing.join(", ")} (source ~/toolchains/linux-desktop/linux-desktop-env.sh)` : false;
}

// The portals' own data where the gcroots hold them, else the system's: without its schemas the gtk backend ends at once.
function dataDirs() {
  const own = [gcroot("xdg-desktop-portal-gtk/share"), gcroot("xdg-desktop-portal/share")].filter((d) => existsSync(d));
  return own.length > 0 ? own.join(":") : "/usr/local/share:/usr/share";
}

/** The arguments for a WirePlumber that links and grants access but opens no device of the machine. */
function policyOnly(env) {
  if (/--profile\b/.test(spawnSync("wireplumber", ["--help"], { env, encoding: "utf8" }).stdout)) return ["--profile=policy"];
  // 0.4 (Ubuntu 24.04) has no profiles: its configuration is Lua, in which each device monitor has a switch
  for (const [part, monitors] of [["main", ["alsa", "v4l2", "libcamera"]], ["bluetooth", ["bluez", "bluez_midi"]]]) {
    const dir = join(env.XDG_CONFIG_HOME, `wireplumber/${part}.lua.d`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "60-no-devices.lua"), monitors.map((m) => `${m}_monitor.enabled = false\n`).join(""));
  }
  return [];
}

async function until(what, ok, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`session: ${what} did not come up`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Starts the session. Returns { dir, env, address, opened(), waitOpened(n), busctl(...args), stop() }: `env` is
 * process.env plus the session's DBUS_SESSION_BUS_ADDRESS / DISPLAY / XDG_*; `opened()` the argument lines the
 * registered URL / mailto handler was launched with (`waitOpened(n)` waits for n of them); `busctl` runs the system's
 * busctl against the session bus (ground truth).
 */
export async function startSession(services = ["notifications", "portal"], screen = "1024x768x24") {
  const t = tools();
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "lith-session-"));
  const run = join(dir, "run");
  for (const d of [run, join(dir, "cfg/xdg-desktop-portal"), join(dir, "data/applications"), join(dir, "state"), join(dir, "home")]) mkdirSync(d, { recursive: true });
  chmodSync(run, 0o700);
  const log = join(dir, "opened.log");
  const handler = join(dir, "handler.sh");
  writeFileSync(handler, `#!/bin/sh\necho "$@" >> "$HOME/../opened.log"\n`, { mode: 0o755 });
  writeFileSync(join(dir, "data/applications/lith-test-handler.desktop"),
    `[Desktop Entry]\nType=Application\nName=Lith test handler\nExec=${handler} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/mailto;\n`);
  writeFileSync(join(dir, "cfg/mimeapps.list"),
    "[Default Applications]\n" + ["http", "https", "mailto"].map((s) => `x-scheme-handler/${s}=lith-test-handler.desktop\n`).join(""));
  writeFileSync(join(dir, "cfg/xdg-desktop-portal/portals.conf"), "[preferred]\ndefault=gtk\n");

  const address = `unix:path=${dir}/bus`;
  const env = isolatedEnv({
    DBUS_SESSION_BUS_ADDRESS: address, XDG_RUNTIME_DIR: run, HOME: join(dir, "home"),
    XDG_CONFIG_HOME: join(dir, "cfg"), XDG_DATA_HOME: join(dir, "data"), XDG_STATE_HOME: join(dir, "state"),
    XDG_DATA_DIRS: dataDirs(), XDG_CURRENT_DESKTOP: "gnome",
  });
  const children = [];
  const start = (cmd, args, stdio = ["ignore", "ignore", "ignore"]) => {
    const c = spawnOwned(cmd, args, { env, stdio });
    c.on("error", () => {});
    children.push(c);
    return c;
  };
  const stop = async () => {
    for (const c of [...children].reverse()) {
      for (const s of c.stdio ?? []) s?.destroy();
      if (c.exitCode === null && c.signalCode === null) {
        try { c.kill("SIGTERM"); } catch {}
      }
    }
    const pending = children.filter((c) => c.exitCode === null && c.signalCode === null);
    if (pending.length > 0) {
      let timer;
      await Promise.race([
        Promise.all(pending.map((c) => new Promise((r) => c.once("exit", r)))),
        new Promise((r) => {
          timer = setTimeout(() => {
            for (const c of pending) {
              if (c.exitCode === null && c.signalCode === null) {
                try { c.kill("SIGKILL"); } catch {}
              }
            }
            r();
          }, 3000);
          timer.unref();
        }),
      ]);
      clearTimeout(timer);
    }
    rmSync(dir, { recursive: true, force: true });
  };
  const busctl = (...args) => spawnSync("busctl", ["--user", "--no-pager", ...args], { env, encoding: "utf8" });
  const owned = (name) => busctl("status", name).status === 0;
  try {
    children.push((await startBus(t["dbus-daemon"], dir, { env })).child);
    const { child, display } = await startXvfb({ xvfb: t["Xvfb"], screen, env });
    children.push(child);
    env.DISPLAY = display;
    if (services.includes("notifications")) {
      const dunst = t["dunst (gcroot linux-desktop/gcroots/dunst)"];
      env.PATH = `${dirname(dunst)}${delimiter}${env.PATH ?? ""}`;
      start(dunst, []);
      await until("org.freedesktop.Notifications", () => owned("org.freedesktop.Notifications"));
    }
    if (services.includes("pipewire")) {
      const conf = join(env.XDG_CONFIG_HOME, "pipewire/pipewire.conf.d");
      mkdirSync(conf, { recursive: true });
      writeFileSync(join(conf, "camera.conf"), `context.spa-libs = { videotestsrc = videotestsrc/libspa-videotestsrc }
context.objects = [
  { factory = spa-node-factory args = { factory.name = videotestsrc node.name = lith-camera node.description = TestCamera media.class = Video/Source media.role = Camera } }
]
`);
      env.PIPEWIRE_RUNTIME_DIR = run;
      env.DBUS_SYSTEM_BUS_ADDRESS = address;
      start("pipewire", [], ["ignore", "ignore", "inherit"]);
      await until("private PipeWire", () => existsSync(join(run, "pipewire-0")));
    }
    if (services.includes("portal")) {
      start(t["xdg-desktop-portal-gtk"], []);
      start(t["xdg-permission-store"], []);
      await until("the gtk portal backend", () => owned("org.freedesktop.impl.portal.desktop.gtk"));
      if (services.includes("pipewire")) {
        start("wireplumber", policyOnly(env), ["ignore", "ignore", "inherit"]);
        await until("private PipeWire policy", () => spawnSync("pw-dump", [], { env, encoding: "utf8" }).stdout.includes("WirePlumber"));
      }
      start(t["xdg-desktop-portal"], ["-r"]);
      await until("org.freedesktop.portal.Desktop", () => owned("org.freedesktop.portal.Desktop"));
    }
  } catch (e) {
    await stop();
    throw e;
  }
  const opened = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  // the handler is launched by the portal after it has answered: wait for `count` lines
  const waitOpened = async (count, ms = 10000) => {
    const end = Date.now() + ms;
    while (opened().length < count && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return opened();
  };
  return { dir, env, address, busctl, opened, waitOpened, stop };
}

/**
 * The environment of a test program that must not reach the user's own desktop session: process.env with the session bus
 * pointed at a socket that does not exist (a program that wanted the session bus then fails instead of touching it). Tests
 * that need a session bus start one with startSession() and use its `env`.
 */
export function isolatedEnv(extra = {}) {
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/lith-no-user-session", ...extra };
  delete env.AT_SPI_BUS_ADDRESS;
  return env;
}

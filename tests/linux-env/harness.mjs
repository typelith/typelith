// Test harness (Linux): private session bus + the real desktop services of a capability package on it, and
// `lith build` of a test program. Nothing here touches the user's own bus, keyring or XDG directories: every service runs
// with its own XDG_RUNTIME_DIR / XDG_DATA_HOME / XDG_CONFIG_HOME / HOME under a short /tmp directory (the keyring's control
// socket lives under XDG_RUNTIME_DIR, so the path is short). A missing tool is reported by `missing()`: the tests skip with
// "NOT RUN: ..." and the exact command, never pass.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

import { startSway } from "./sway.mjs";
import { isolatedEnv } from "../../tools/platform-env/linux-session.mjs";
import { startBus } from "../../tools/platform-env/bus.mjs";
import { spawnOwned } from "../../tools/platform-env/owned.mjs";
import { startXvfb } from "../../tools/platform-env/xvfb.mjs";
// @requires-archives
import { runLith } from "../../packages/compiler/test/support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../..");

/** The path of the tool `name` on PATH; undefined when absent. */
export function find(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir !== "" && existsSync(p)) return p;
  }
  return undefined;
}

/** `name` when the loader of this machine can load the shared library, else undefined: programs open libwayland-client at run time. */
export function library(name) {
  if (process.platform !== "linux") return undefined;
  const r = spawnSync(process.execPath, ["--version"], { env: { ...process.env, LD_PRELOAD: name }, encoding: "utf8" });
  return r.status === 0 && !r.stderr.includes("cannot be preloaded") ? name : undefined;
}

/** `NOT RUN: ...` for the first missing requirement of `needs` ([label, path|undefined, hint]), else false (the `skip` of node:test). */
export function missing(needs) {
  if (process.platform !== "linux") return "Linux only";
  for (const [label, path, hint] of needs) if (path === undefined) return `NOT RUN: no ${label} (${hint})`;
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `ok()` until it returns something truthy and returns that; after `ms` throws with `what` (a text, or a function that writes one). */
export async function until(what, ok, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await ok();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
    await sleep(25);
  }
}

/** `busctl monitor` on the session bus of `env`. It resolves once the monitor really listens: it has printed a call made for that purpose. */
export async function busMonitor(env, ...args) {
  const child = spawn("busctl", ["--user", "monitor", "--no-pager", ...args], { env, stdio: ["ignore", "pipe", "ignore"] });
  const monitor = { text: "", stop() { child.stdout.destroy(); child.kill("SIGTERM"); } };
  child.stdout.setEncoding("utf8").on("data", (d) => { monitor.text += d; });
  try {
    await until("the bus monitor", () => {
      spawnSync("busctl", ["--user", "call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetId"], { env });
      return monitor.text !== "";
    });
  } catch (e) { monitor.stop(); throw e; }
  return monitor;
}

/** A private session bus plus the services started on it; `stop()` ends every child and removes the directory. */
export class Session {
  constructor() {
    this.work = mkdtempSync("/tmp/lith-capl2-");
    this.children = [];
    for (const d of ["run", "data", "home", "config", "cache"]) mkdirSync(join(this.work, d));
    this.env = isolatedEnv({
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${this.work}/bus`,
      XDG_RUNTIME_DIR: join(this.work, "run"), XDG_DATA_HOME: join(this.work, "data"), HOME: join(this.work, "home"),
      XDG_CONFIG_HOME: join(this.work, "config"), XDG_CACHE_HOME: join(this.work, "cache"), XDG_CURRENT_DESKTOP: "lith-test",
    });
    delete this.env.WAYLAND_DISPLAY; delete this.env.DISPLAY; delete this.env.SWAYSOCK;
  }

  /** Starts the bus daemon (`dbus-daemon` path) on this directory. */
  async startBus(daemon) {
    this.bus = (await startBus(daemon, this.work, { env: this.env, detached: process.platform !== "win32" })).child;
    this.children.push(this.bus);
    return this;
  }

  /** Ends the bus daemon: every connection to it breaks and its socket goes away. `startBus` starts another at the same address. */
  async stopBus() {
    const ended = once(this.bus, "exit");
    this.bus.kill();
    await ended;
    rmSync(join(this.work, "bus"), { force: true });
  }

  /** Starts a service process with the session environment (plus `extra`); returns the child. */
  start(cmd, args = [], extra = {}) {
    const child = spawnOwned(cmd, args, { env: { ...this.env, ...extra }, stdio: ["ignore", "ignore", "inherit"], detached: process.platform !== "win32" });
    this.children.push(child);
    return child;
  }

  /** Runs a tool to completion with the session environment. */
  run(cmd, args = [], input, extra = {}) {
    return spawnSync(cmd, args, { env: { ...this.env, ...extra }, encoding: "utf8", input, timeout: 60000 });
  }

  /** busctl on the private bus. */
  busctl(...args) {
    return this.run("busctl", ["--user", ...args]);
  }

  /** Waits until `name` has an owner on the private bus. */
  async waitName(name, ms = 20000) {
    const deadline = Date.now() + ms;
    while (this.busctl("status", name).status !== 0) {
      if (Date.now() > deadline) throw new Error(`${name} never appeared on the private bus`);
      await sleep(100);
    }
  }

  /** Starts a private Xvfb (`xvfb` path) and sets DISPLAY in the session environment. */
  async startXvfb(xvfb, screen) {
    const { child, display } = await startXvfb({ xvfb, screen, env: this.env, detached: true });
    this.children.push(child);
    this.env.DISPLAY = display;
    return display;
  }

  /** Starts a private headless sway (sway.mjs) and sets WAYLAND_DISPLAY and SWAYSOCK in the session environment. */
  async startSway(sway, config) {
    const { child, env } = await startSway(sway, this.env, config);
    this.children.push(child);
    Object.assign(this.env, env);
  }

  stop() {
    const kids = this.children.splice(0).reverse();
    const signalChild = (c, sig) => {
      if (process.platform !== "win32" && c.pid) {
        try { process.kill(-c.pid, sig); } catch {}
      }
      try { c.kill(sig); } catch {}
    };
    for (const c of kids) {
      for (const s of c.stdio ?? []) s?.destroy();
      signalChild(c, "SIGTERM");
    }
    const alive = kids.filter((c) => c.exitCode === null && c.signalCode === null);
    if (alive.length === 0) {
      rmSync(this.work, { recursive: true, force: true });
      return Promise.resolve();
    }
    for (const c of alive) c.unref();
    return new Promise((resolve) => {
      let remaining = alive.length;
      let timer;
      const finish = () => {
        clearTimeout(timer);
        try { rmSync(this.work, { recursive: true, force: true }); } catch {}
        resolve();
      };
      const onExit = () => { if (--remaining === 0) finish(); };
      for (const c of alive) {
        if (c.exitCode !== null || c.signalCode !== null) { onExit(); continue; }
        c.once("exit", onExit);
      }
      if (remaining === 0) return;
      timer = setTimeout(() => {
        for (const c of alive) {
          if (c.exitCode === null && c.signalCode === null) signalChild(c, "SIGKILL");
        }
        finish();
      }, 2000);
      timer.unref();
    });
  }
}

/** `lith build` with the project's own compile cache: it is content-addressed, so the second program does not compile std again. */
async function lithBuild(project, mode, exe) {
  const { code, output } = await runLith(["build", "--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);
  return { status: code, messages: [output] };
}

// Scratch projects live under <pkg>/test/.e2e-*, so the compiler treats <pkg> as the project's own package (not an external
// dependency whose `"lith": { "ffi": true }` suffices); external consumers without `lith.ffi` are checked by native.test.mjs.
const LIB = ["esnext", "lith.web", "lith", "lith.ffi"];

/** `lith build` of `root/main.ts` (dev or release, platform condition lith-linux): the executable path; throws with the compiler output on failure. */
export async function build(root, lith, mode, exeName = "program", options = {}) {
  const project = join(root, "tsconfig.json");
  // `options.extends`: a tsconfig of the repo to build on (a Lapis program: tests/lapis-probe/tsconfig.trace.json, which maps @lapisui/core/*); `options.main`: the entry
  writeFileSync(project, JSON.stringify({
    extends: options.extends ?? join(lith, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: LIB }, files: [options.main ?? "main.ts"], ...(options.extends === undefined ? {} : { include: [] }),
  }));
  const exe = join(root, exeName);
  const { status, messages } = await lithBuild(project, mode, exe);
  if (status !== 0) throw new Error(`lith build failed (${status}):\n${messages.join("")}`);
  return exe;
}

/**
 * Copies `main` (relative to the package directory `pkg`) into a scratch directory under <pkg>/test/, so that the package resolves
 * itself by name, and builds it. `cleanup()` removes the directory.
 */
export async function buildLinuxProgram({ pkg, main, mode, name = "program" }) {
  const dir = mkdtempSync(join(pkg, "test", ".e2e-"));
  copyFileSync(resolve(pkg, main), join(dir, "main.ts"));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: LIB }, files: ["main.ts"],
  }));
  const exe = join(dir, name);
  return { exe, dir, ...await lithBuild(project, mode, exe), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

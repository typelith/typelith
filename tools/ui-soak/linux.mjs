// Linux: a private Xvfb or headless sway and session bus, input by xdotool / swaymsg + wtype, the tree over AT-SPI,
// crash and hang stacks by gdb, the UI thread's waits from /proc. It never sees the user's display or bus.
// Tools on PATH: those of a Linux desktop (tools/platform-env/linux-desktop.sh installs them); Wayland also sway and wtype; gdb for stacks.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import { X11 } from "../../tests/lapis-probe/linux-window/x11.mjs";
import { startSway } from "../../tests/linux-env/sway.mjs";
import { startBus } from "../platform-env/bus.mjs";
import { spawnOwned } from "../platform-env/owned.mjs";
import { startXvfb } from "../platform-env/xvfb.mjs";
import { connect, targets as tree } from "./atspi.mjs";
import { frameOf } from "./metrics.mjs";

const run = promisify(execFile);
const find = name => (process.env.PATH ?? "").split(delimiter).map(d => join(d, name)).find(p => existsSync(p));
const need = name => {
  const path = find(name);
  if (!path) throw new Error(`NOT RUN: no ${name} on PATH`);
  return path;
};
const read = path => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

async function until(what, ok, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await ok();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out: " + what);
    await sleep(50);
  }
}

/** The threads whose continuous work makes a window stop answering. */
const WATCHED = /^(lith-compositor|lith-x11|lith-wayland)$/;

export async function open(o) {
  const x11 = o.platform === "linux-x11";
  if (!x11 && o.platform !== "linux-wayland") throw new Error("platform: linux-x11 or linux-wayland");
  const work = mkdtempSync("/tmp/ui-soak-"), children = [];
  const dir = name => { const d = join(work, name); mkdirSync(d, { mode: 0o700 }); return d; };
  // Only what a program needs to start; nothing of the user's session.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/^(DISPLAY|WAYLAND_|XAUTHORITY|SWAYSOCK|DBUS_|AT_SPI_BUS_ADDRESS|XMODIFIERS|GTK_IM|SESSION_MANAGER|IBUS_(?!COMPONENT_PATH)|SSH_AUTH_SOCK|GNOME_)/.test(k)));
  Object.assign(env, {
    XDG_RUNTIME_DIR: dir("run"), HOME: dir("home"), XDG_DATA_HOME: dir("data"), XDG_CONFIG_HOME: dir("config"), XDG_CACHE_HOME: dir("cache"),
    XDG_STATE_HOME: dir("state"), XDG_CURRENT_DESKTOP: "lith-test", LANG: "zh_CN.UTF-8",
  });
  const data = dir("app-data");
  if (o.dataFrom) cpSync(o.dataFrom, data, { recursive: true });
  for (const name of o.dataEnv) env[name] = data;
  const start = (cmd, args, stdio = "ignore") => {
    const child = spawnOwned(cmd, args, { env, stdio });
    child.on("error", () => {});
    children.push(child);
    return child;
  };

  const daemon = need("dbus-daemon");
  let bus = await startBus(daemon, env.XDG_RUNTIME_DIR, { env });
  children.push(bus.child);
  env.DBUS_SESSION_BUS_ADDRESS = bus.address;

  let screen;
  if (x11) {
    const server = await startXvfb({ xvfb: need("Xvfb"), screen: "1600x1000x24", env });
    children.push(server.child);
    env.DISPLAY = server.display;
    screen = await X11.open(server.display);
  } else {
    const sway = await startSway(need("sway"), env, "output HEADLESS-1 resolution 1600x1000\ndefault_border none\ndefault_floating_border none\nfor_window [pid=.*] floating enable, move position 0 0\n");
    children.push(sway.child);
    Object.assign(env, sway.env);
  }

  let atspi;
  async function startTree() {
    const launcher = find("at-spi-bus-launcher"), registry = find("at-spi2-registryd");
    if (!o.tree || !launcher) return;
    start(launcher, ["--launch-immediately"]);
    const session = await connect(env.DBUS_SESSION_BUS_ADDRESS);
    const address = await until("the accessibility bus", () =>
      session.call("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress").then(r => r[0], () => null));
    await session.call("org.a11y.Bus", "/org/a11y/bus", "org.freedesktop.DBus.Properties", "Set", "ssv", ["org.a11y.Status", "IsEnabled", ["b", true]]);
    session.close();
    atspi = await connect(address);
    if (registry) start(registry, []);
    await until("the accessibility registry", () => atspi.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", "s", ["org.a11y.atspi.Registry"]).then(r => r[0]));
  }
  await startTree();

  if (!x11) start(need("wtype"), ["-s", "100000000"]); // a keyboard that stays on the seat

  if (o.ibus) {
    for (const d of [join(env.HOME, ".config/ibus/rime"), join(env.XDG_CONFIG_HOME, "ibus/rime")]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "default.custom.yaml"), "patch:\n  schema_list:\n    - schema: luna_pinyin_simp\n");
    }
    env.XMODIFIERS = "@im=ibus";
    start(join(o.ibus, "ibus-daemon"), ["--xim", "--panel", "disable", "--config", "disable", "--cache", "refresh"]);
    await until("rime", async () => {
      await run(join(o.ibus, "ibus"), ["engine", "rime"], { env }).catch(() => {});
      return run(join(o.ibus, "ibus"), ["engine"], { env }).then(r => r.stdout.trim() === "rime", () => false);
    }, 90000);
    // On Wayland the input method reaches the compositor through this, not through XIM.
    if (!x11) start(join(o.ibus, "../libexec/ibus-wayland"), []);
    await sleep(15000); // the first start builds the dictionary
  }

  for (const assignment of o.env) {
    const at = assignment.indexOf("=");
    env[assignment.slice(0, at)] = assignment.slice(at + 1);
  }
  // The CPU renderer unless the run asks for the GPU one with --env LITH_UI_GPU=1 (an Xvfb without DRI3 has no surface to present to).
  if (!o.env.some(a => a.startsWith("LITH_UI_GPU="))) env.LITH_UI_GPU = "0";
  Object.assign(env, { LITH_UI_DEBUG: "perf", LITH_UI_WINDOW: "1", LITH_LINUX_DISPLAY: x11 ? "x11" : "wayland" });

  // ---- the app, under gdb when there is one: a crash leaves its stacks, and SIGQUIT asks for them
  const gdb = o.gdb ? find("gdb") : undefined;
  // With --disk the data directory is its own small file system, in a mount namespace only the app sees.
  const command = o.disk
    ? ["unshare", "--user", "--map-current-user", "--mount", "--keep-caps", "sh", "-c",
      'cp -a "$0" /tmp/ui-soak-seed.$$ && mount -t tmpfs -o size=' + o.disk + 'm tmpfs "$0" && cp -a /tmp/ui-soak-seed.$$/. "$0" && rm -rf /tmp/ui-soak-seed.$$ && exec "$@"',
      data, o.program, ...o.args]
    : [o.program, ...o.args];
  let exited = null, gdbText = "", pid, child;
  const log = join(o.out, "app.log");
  writeFileSync(log, "");
  let framed = 0;
  const lines = stream => createInterface({ input: stream }).on("line", text => {
    if (!text.startsWith("perf ")) writeFileSync(log, text + "\n", { flag: "a" });
    gdbText = (gdbText + text + "\n").slice(-200_000);
    if (frameOf(text)) framed = performance.now();
    o.line(text);
  });
  if (gdb) {
    const script = join(work, "gdb.cmd");
    const quiet = ["SIGUSR1", "SIGUSR2", "SIGPIPE", "SIGPWR", "SIGXCPU", "SIGTERM", "SIGCHLD", "SIG34", "SIG35"];
    writeFileSync(script, ["set pagination off", "set confirm off", "set print thread-events off", "set print inferior-events on",
      ...quiet.map(s => `handle ${s} nostop noprint pass`), "handle SIGQUIT stop print nopass", "run",
      "set $i = 0", "while $i < 500", "echo @@STOP\\n", "thread apply all bt 40", "echo @@END\\n", "continue", "set $i = $i + 1", "end", ""].join("\n"));
    child = start(gdb, ["-nx", "-q", "-batch", "-x", script, "--args", ...command], ["ignore", "pipe", "pipe"]);
  } else {
    child = start(command[0], command.slice(1), ["ignore", "pipe", "pipe"]);
  }
  lines(child.stdout);
  lines(child.stderr);
  const gone = once(child, "close").then(([code, signal]) => {
    const inferior = /\[Inferior 1 \(process \d+\) exited (normally|with code (\d+))\]/.exec(gdbText);
    const killed = /Program terminated with signal (\w+)/.exec(gdbText);
    const stops = gdbText.split("@@STOP\n").slice(1).map(s => s.split("@@END")[0]);
    const before = gdbText.split("@@STOP")[0].split("\n").slice(-12).join("\n");
    exited = {
      code: inferior ? parseInt(inferior[2] ?? "0", 8) : gdb ? null : code,
      signal: killed?.[1] ?? (gdb ? null : signal),
      stack: stops.length ? before + "\n" + stops.at(-1) : gdbText.slice(-4000),
    };
  });

  pid = await until("the app's process", () => {
    if (!gdb) return child.pid;
    if (exited) throw new Error("the app did not start:\n" + exited.stack);
    for (const id of read(`/proc/${child.pid}/task/${child.pid}/children`).trim().split(" ").filter(Boolean)) {
      // Before exec the child is still gdb or the shell that starts the program.
      if (read(`/proc/${id}/cmdline`).split("\0")[0] === o.program) return Number(id);
    }
  });

  // ---- the UI thread (the process's first) and the compositor: how long they go without coming back to wait
  const idleWaits = new Map(), busy = [], hangs = [];
  let learning = false, longest = 0, stuck = false;
  const threads = new Map();
  const stateOf = tid => {
    const stat = read(`/proc/${pid}/task/${tid}/stat`);
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
  };
  const watch = setInterval(() => {
    if (!threads.size) threads.set(pid, { name: "main" });
    const now = performance.now();
    for (const [tid, t] of threads) {
      const state = stateOf(tid), call = read(`/proc/${pid}/task/${tid}/syscall`).split(" ");
      const gap = now - (t.seen ?? now);
      t.seen = now;
      // Stopped by gdb to print the stacks: that time is not the app's.
      if (state === "t") { if (t.since !== undefined) t.since += gap; continue; }
      if (!state || state === "T" || state === "Z") { t.since = t.hang = undefined; continue; }
      const wait = call[0] + " " + call[1];
      if (learning && state === "S" && call[0] !== "running") idleWaits.set(tid + " " + wait, true);
      const waiting = state === "S" && idleWaits.has(tid + " " + wait);
      if (waiting) {
        if (t.since !== undefined) {
          const ms = now - t.since;
          if (t.name === "main") busy.push(ms);
          longest = Math.max(longest, ms);
          if (t.hang) t.hang.ms = Math.round(ms);
        }
        t.since = t.hang = undefined;
        continue;
      }
      // A compositor that keeps handing out frames is busy, not stuck: slow frames back to back are not a hang.
      t.since = Math.max(t.since ?? now, t.name === "lith-compositor" ? framed : 0);
      const ms = now - t.since;
      if (ms > o.hangMs && !t.hang) {
        const hang = t.hang = { thread: t.name, ms: Math.round(ms), step: driver.step ?? 0, wait, state, stack: "" };
        hangs.push(hang);
        hang.stack = read(`/proc/${pid}/task/${tid}/wchan`);
        if (gdb) {
          const mark = gdbText.split("@@END").length;
          process.kill(pid, "SIGQUIT");
          void until("stacks", () => gdbText.split("@@END").length > mark, 10000).then(() => {
            hang.stack = gdbText.split("@@STOP\n").at(-1).split("@@END")[0];
          }, () => {});
        }
      }
      if (t.hang) t.hang.ms = Math.round(ms);
      if (ms > 30000) stuck = true;
    }
  }, 20);
  const findThreads = () => {
    let list;
    try { list = readdirSync(`/proc/${pid}/task`); } catch { return; }
    for (const tid of list.map(Number)) {
      const name = read(`/proc/${pid}/task/${tid}/comm`).trim();
      if (!threads.has(tid) && WATCHED.test(name)) threads.set(tid, { name });
    }
  };

  // ---- the window
  let window, size = { width: 1280, height: 820 };
  const swaymsg = x11 ? undefined : join(find("sway"), "../swaymsg");
  const msg = (...a) => run(swaymsg, a[0] === "-t" ? a : ["--", ...a], { env, maxBuffer: 1 << 24 }).then(r => r.stdout);
  const xdotool = x11 ? need("xdotool") : undefined;
  const wtype = x11 ? undefined : need("wtype");
  const x = (...a) => run(xdotool, a.map(String), { env, timeout: 15000 });

  async function findWindow() {
    if (x11) {
      for (const id of await screen.children(screen.root)) {
        if (!(await screen.mapped(id))) continue;
        const g = await screen.geometry(id);
        if (g.width < 300) continue;
        size = { width: g.width, height: g.height };
        return String(id);
      }
      return null;
    }
    const stack = [JSON.parse(await msg("-t", "get_tree"))];
    while (stack.length) {
      const node = stack.pop();
      if (node.pid === pid) {
        size = { width: node.rect.width, height: node.rect.height };
        return `[pid=${pid}]`;
      }
      stack.push(...node.nodes ?? [], ...node.floating_nodes ?? []);
    }
    return null;
  }

  const KEY = { Return: "Return", Menu: "Menu" };
  async function key(chord) {
    if (x11) return x("key", "--clearmodifiers", chord);
    const parts = chord.split("+"), name = parts.pop(), held = parts.map(m => ({ ctrl: "Control_L", shift: "Shift_L", alt: "Alt_L" })[m]);
    await run(wtype, [...held.flatMap(m => ["-P", m]), "-k", KEY[name] ?? name, ...held.flatMap(m => ["-p", m])], { env, timeout: 15000 });
  }
  const move = (px, py) => x11 ? x("mousemove", Math.round(px), Math.round(py)) : msg(`seat - cursor set ${Math.round(px)} ${Math.round(py)}`);
  const button = (b, down) => x11 ? x(down ? "mousedown" : "mouseup", b) : msg(`seat - cursor ${down ? "press" : "release"} button${b}`);
  async function click(b = 1) {
    if (x11) return x("click", b);
    await button(b, true);
    await button(b, false);
  }
  const type = text => x11 ? x("type", "--delay", "8", "--", text) : run(wtype, ["-d", "8", "--", text], { env, timeout: 15000 });

  async function resize(width, height) {
    if (x11) await x("windowsize", window, width, height);
    else await msg(`${window} resize set width ${width} px height ${height} px, move position 0 0`);
    await sleep(100);
    await findWindow();
  }

  const clipboardOwner = () => x11
    ? start(need("xclip"), ["-quiet", "-selection", "clipboard", "-i"], ["pipe", "ignore", "ignore"])
    : start(need("wl-copy"), ["--foreground"], ["pipe", "ignore", "ignore"]);

  /** What the desktop around the app does to it. */
  async function disturb(op) {
    if (op.kind === "slow-clipboard") {
      // Another program holds the clipboard and does not answer for a while.
      const owner = clipboardOwner();
      owner.stdin.end("slow ".repeat(2000));
      await sleep(300);
      owner.kill("SIGSTOP");
      try {
        await key("ctrl+v");
        for (let i = 0; i < 8; i++) {
          await move(100 + i * 40, 100 + i * 30);
          await sleep(op.ms / 8);
        }
      } finally {
        owner.kill("SIGCONT");
      }
    } else if (op.kind === "bus-restart") {
      const ended = once(bus.child, "exit");
      bus.child.kill("SIGKILL");
      await ended;
      rmSync(join(env.XDG_RUNTIME_DIR, "bus"), { force: true });
      await sleep(op.ms);
      atspi?.close();
      atspi = undefined;
      bus = await startBus(daemon, env.XDG_RUNTIME_DIR, { env });
      children.push(bus.child);
      await startTree().catch(() => {});
    } else if (op.kind === "db-locked") {
      // Someone else is writing the databases: what the app writes meanwhile fails, or waits.
      const root = o.disk ? `/proc/${pid}/root${data}` : data;
      const held = [];
      for (const name of readdirSync(root, { recursive: true })) {
        if (!/\.(sqlite3?|db)$/.test(name)) continue;
        const db = new DatabaseSync(join(root, name));
        try {
          db.exec("BEGIN EXCLUSIVE");
          held.push(db);
        } catch {
          db.close(); // the app is in the middle of writing it
        }
      }
      try {
        for (let i = 0; i < 5; i++) {
          await type("locked ");
          await sleep(op.ms / 5);
        }
      } finally {
        for (const db of held) db.close();
      }
    } else if (op.kind === "disk-full") {
      const filler = `/proc/${pid}/root${data}/.ui-soak-fill`;
      try {
        const block = Buffer.alloc(1 << 20);
        for (;;) writeFileSync(filler, block, { flag: "a" });
      } catch (e) {
        if (e.code !== "ENOSPC") throw e;
      }
      // Typing meanwhile is what makes an app save.
      for (let i = 0; i < 5; i++) {
        await type("disk full ");
        await sleep(op.ms / 5);
      }
      rmSync(filler, { force: true });
    }
  }

  let failing = 0;
  const driver = {
    env,
    can: { cover: true },
    treeSeen: { reads: 0, most: 0, failures: 0 },
    get exited() { return exited; },
    get stuck() { return stuck; },
    size: () => size,
    async ready() {
      window = await until("the window", () => {
        if (exited) throw new Error("the app ended before it had a window:\n" + exited.stack);
        return findWindow();
      }, 90000);
      if (x11) await x("windowfocus", "--sync", window);
      else await msg(`${window} focus`);
      learning = true;
      findThreads();
    },
    /** The app is at rest: what its threads wait in now is their idle wait. */
    settled() {
      learning = false;
      busy.length = 0;
      longest = 0;
      hangs.length = 0;
    },
    async targets() {
      if (!atspi) return [];
      driver.treeSeen.reads++;
      try {
        const found = (await tree(atspi)).filter(t => t.x + t.w > 0 && t.y + t.h > 0 && t.x < size.width && t.y < size.height);
        driver.treeSeen.most = Math.max(driver.treeSeen.most, found.length);
        return found;
      } catch {
        driver.treeSeen.failures++;
        return [];
      }
    },
    async perform(op) {
      driver.step = (driver.step ?? 0) + 1;
      try {
        switch (op.kind) {
          case "slow-clipboard": case "bus-restart": case "disk-full": case "db-locked": await disturb(op); break;
          case "click": await move(op.x, op.y); await click(); break;
          case "burst": await move(op.x, op.y); for (let i = 0; i < op.count; i++) await click(); break;
          case "context": await move(op.x, op.y); await click(3); break;
          case "scroll":
            await move(op.x, op.y);
            if (x11) await x("click", "--repeat", Math.abs(op.dy), "--delay", "4", op.dy > 0 ? 5 : 4);
            else for (let i = 0; i < Math.abs(op.dy); i++) await click(op.dy > 0 ? 5 : 4);
            break;
          case "drag":
            await move(op.x, op.y);
            await button(1, true);
            for (let i = 1; i <= 6; i++) await move(op.x + (op.x2 - op.x) * i / 6, op.y + (op.y2 - op.y) * i / 6);
            await button(1, false);
            break;
          case "key": for (let i = 0; i < op.count; i++) await key(op.key); break;
          case "type": await type(op.text); break;
          case "compose": await type(op.text); await sleep(150); await key(op.finish); break;
          case "resize": await resize(op.width, op.height); break;
          case "cover":
            // Unmapped (X11) or in the scratchpad (sway), then seen again.
            if (x11) { await x("windowunmap", "--sync", window); await sleep(op.ms); await x("windowmap", "--sync", window); await x("windowfocus", "--sync", window); }
            else { await msg(`${window} move scratchpad`); await sleep(op.ms); await msg(`${window} scratchpad show, move position 0 0, focus`); }
            break;
        }
        failing = 0;
      } catch (e) {
        // A tool that fails because the app has just gone is the app's end, not the run's. One that fails now and then (sway
        // refuses to resize a window it is still moving) costs that step only.
        await sleep(500);
        if (exited) return;
        driver.treeSeen.toolFailures = (driver.treeSeen.toolFailures ?? 0) + 1;
        if (++failing > 5) throw e;
      }
    },
    /** Puts the pointer where nothing hovers and closes what is open. */
    async rest() {
      await key("Escape");
      await key("Escape");
      await move(1590, 990);
    },
    sample() {
      if (!pid || exited) return null;
      const status = read(`/proc/${pid}/status`), stat = read(`/proc/${pid}/stat`);
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const rss = /VmRSS:\s+(\d+)/.exec(status);
      findThreads();
      return rss ? { rssKB: Number(rss[1]), cpuMs: (Number(fields[11]) + Number(fields[12])) * 10 } : null;
    },
    stalls: () => ({ busy, longestMs: Math.max(longest, ...hangs.map(h => h.ms), 0), hangs }),
    async stop() {
      clearInterval(watch);
      atspi?.close();
      if (!exited) {
        try { process.kill(pid, "SIGTERM"); } catch {}
        await Promise.race([gone, sleep(3000)]);
        if (!exited) try { process.kill(pid, "SIGKILL"); } catch {}
        await Promise.race([gone, sleep(3000)]);
      }
      for (const c of [...children].reverse()) if (c.exitCode === null && c.signalCode === null) c.kill("SIGTERM");
      await sleep(500);
      for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
      rmSync(work, { recursive: true, force: true });
    },
  };
  return driver;
}

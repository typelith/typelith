// macOS: the release program itself with macos-drive.m loaded into it, in the person's session and out of their way: a window behind theirs,
// no focus, no Dock icon, a clipboard and an input method of its own, no network, and of the home folder only --out's parent.
// What it leaves out: the system's own menus, the real input methods, and waking the machine.
import { execFileSync, execFile, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

export async function open(o) {
  const own = realpathSync(dirname(o.out)), work = mkdtempSync(join(own, "ui-soak-")), dir = name => { const d = join(work, name); mkdirSync(d); return d; };
  const library = join(work, "drive.dylib"), program = join(work, basename(o.program));
  execFileSync("/usr/bin/clang", ["-dynamiclib", "-fobjc-arc", "-O1", "-Wno-deprecated-declarations", "-framework", "AppKit",
    join(import.meta.dirname, "macos-drive.m"), "-o", library], { stdio: "inherit" });
  cpSync(o.program, program); // out of its bundle: it is not a second instance of the person's app
  const data = dir("app-data"), home = dir("home");
  if (o.dataFrom) cpSync(o.dataFrom, data, { recursive: true });
  const env = { PATH: "/usr/bin:/bin", LANG: "zh_CN.UTF-8", HOME: home, CFFIXED_USER_HOME: home, TMPDIR: dir("tmp"), SOAK_HOME: realpathSync(homedir().startsWith("/Users/") ? execFileSync("/usr/bin/id", ["-P"], { encoding: "utf8" }).trim().split(":").at(-2) : homedir()),
    SOAK_OWN: own, SOAK_HANG_MS: String(o.hangMs), DYLD_INSERT_LIBRARIES: library, LITH_UI_DEBUG: "perf", LITH_UI_WINDOW: "background" };
  for (const [name, value] of [["SOAK_STACKS", o.stacks && "1"], ["SOAK_QUIET", o.quiet && "1"], ["SOAK_ALLOCS", o.allocs], ["SOAK_PROFILE", o.sandboxProfile]]) if (value) env[name] = value;
  for (const name of o.dataEnv) env[name] = data;
  for (const assignment of o.env) { const i = assignment.indexOf("="); env[assignment.slice(0, i)] = assignment.slice(i + 1); }

  const log = join(o.out, "app.log");
  writeFileSync(log, "");
  let exited = null, tail = [], step = 0, size = { width: 1280, height: 800 }, latest = null, stuck = false, activeSeen = 0, id = 0, frameAt = 0;
  const child = spawn(program, o.args, { env, cwd: work, stdio: ["ignore", "pipe", "pipe", "pipe"] }), waiting = new Map();
  for (const s of [child.stdout, child.stderr]) createInterface({ input: s }).on("line", text => {
    if (text.startsWith("ui-soak: busy ")) text = "step " + step + " " + text;
    if (text.startsWith("perf frame ")) frameAt = performance.now();
    if (!text.startsWith("perf ")) { writeFileSync(log, text + "\n", { flag: "a" }); tail = [...tail.slice(-120), text]; }
    o.line(text);
  });
  const gone = new Promise(done => child.on("close", (code, signal) => {
    exited = { code, signal, stack: tail.join("\n") };
    for (const w of waiting.values()) w(null);
    done();
  }));
  const hangs = [], busy = []; let longest = 0;
  const stacks = async thread => {
    const h = { thread, step, ms: 0, stack: "", from: performance.now() - o.hangMs };
    hangs.push(h);
    const file = join(o.out, `hang-${hangs.length}.txt`);
    await new Promise(done => execFile("/usr/bin/sample", [String(child.pid), "1", "-file", file], () => done()));
    h.stack = "see " + file;
  };
  child.stdio[3].on("error", () => {});
  createInterface({ input: child.stdio[3] }).on("line", text => {
    const m = JSON.parse(text);
    if (m.sample) { latest = m.sample; if (m.sample.active) activeSeen++; }
    else if (m.hang) void stacks(m.hang);
    else { waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
  const ask = (op, args = {}, limit = 30000) => new Promise(done => {
    if (exited) return done(null);
    const n = ++id, timer = setTimeout(() => { waiting.delete(n); stuck = true; done(null); }, limit);
    waiting.set(n, m => { clearTimeout(timer); if (m?.width) size = { width: Math.round(m.width), height: Math.round(m.height) }; done(m); });
    child.stdio[3].write(JSON.stringify({ id: n, op, ...args }) + "\n");
  });
  const stats = async () => {
    const s = await ask("stats");
    if (!s) return;
    for (const ms of s.busy) busy.push(ms);
    longest = Math.max(longest, s.longest);
  };
  /** The window has its new size: the UI thread has to answer with a frame. */
  async function resize(width, height) {
    const before = { ...size }, from = performance.now();
    await ask("resize", { width, height });
    if (size.width === before.width && size.height === before.height) return;
    while (frameAt < from && !exited) {
      const ms = performance.now() - from;
      if (ms > o.hangMs && !hangs.at(-1)?.open) { void stacks("lith-ui: no frame after a resize"); hangs.at(-1).open = true; }
      if (ms > 30000) { stuck = true; break; }
      await sleep(5);
    }
    if (hangs.at(-1)?.open) { hangs.at(-1).open = false; hangs.at(-1).ms = Math.round(performance.now() - from); }
    longest = Math.max(longest, frameAt - from);
  }

  const driver = {
    can: { cover: true },
    treeSeen: { reads: 0, most: 0, failures: 0 },
    get exited() { return exited; },
    get stuck() { return stuck; },
    size: () => size,
    async ready() {
      for (const end = Date.now() + 90000; ;) {
        if ((await ask("size"))?.window) break;
        if (exited) throw new Error("the app ended before it had a window:\n" + exited.stack);
        if (Date.now() > end) throw new Error("timed out: the window");
        await sleep(100);
      }
    },
    settled() { void stats().then(() => { busy.length = 0; longest = 0; hangs.length = 0; }); },
    async targets() {
      if (!o.tree) return [];
      driver.treeSeen.reads++;
      const found = (await ask("tree"))?.targets;
      if (!found) { driver.treeSeen.failures++; return []; }
      const seen = found.filter(t => t.x + t.w > 0 && t.y + t.h > 0 && t.x < size.width && t.y < size.height);
      driver.treeSeen.most = Math.max(driver.treeSeen.most, seen.length);
      return seen;
    },
    typed: () => ask("typed"),
    screen: () => ask("screen"),
    async words() { return (await ask("words"))?.words ?? []; },
    async perform(op) {
      step++;
      switch (op.kind) {
        case "click": case "burst": await ask("click", op); break;
        case "context": await ask("context", op); break;
        case "scroll": for (let i = 0; i < Math.abs(op.dy); i++) { await ask("wheel", { x: op.x, y: op.y, dy: op.dy > 0 ? -1 : 1 }); await sleep(4); } break;
        case "drag":
          await ask("down", op);
          for (let i = 1; i <= 6; i++) await ask("drag", { x: op.x + (op.x2 - op.x) * i / 6, y: op.y + (op.y2 - op.y) * i / 6 });
          await ask("up", { x: op.x2, y: op.y2 });
          break;
        case "key": for (let i = 0; i < op.count; i++) await ask("key", op); break;
        case "type": case "compose": await ask(op.kind, op); break;
        case "resize": await resize(op.width, op.height); break;
        case "disk-full": await ask("full", { on: true }); await ask("type", { text: "disk full " }); await sleep(op.ms); await ask("full", { on: false }); break;
        case "full": await ask("full", { on: op.on }); break;
        case "focus": await ask("focus", { on: op.on }); break;
        case "cover": await ask("cover", { on: true }); await sleep(op.ms); await ask("cover", { on: false }); break;
      }
      if (step % 50 === 0) await stats();
    },
    async rest() { await ask("key", { key: "Escape" }); await ask("key", { key: "Escape" }); await ask("move", { x: -1, y: -1 }); await stats(); },
    sample: () => exited ? null : latest,
    stalls: () => ({ busy, longestMs: Math.max(longest, ...hangs.map(h => h.ms)), hangs, active: activeSeen }),
    async stop() {
      writeFileSync(log, `ui-soak: the app had the focus in ${activeSeen} samples\n`, { flag: "a" });
      if (!exited) child.kill("SIGKILL"); // one that ends by itself is what the run looks for
      await Promise.race([gone, sleep(3000)]);
      rmSync(work, { recursive: true, force: true });
    },
  };
  return driver;
}

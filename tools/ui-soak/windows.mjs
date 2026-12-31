// Windows: the app on the logged-on user's desktop, with its own profile folders. A PowerShell helper does what Node cannot:
// SendInput, the UI Automation tree, the threads' waits, minidumps and stacks. Run it in an interactive session
// (tools/platform-env/winvm-interactive.ps1 from SSH).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const HELPER = join(dirname(fileURLToPath(import.meta.url)), "windows-helper.ps1");

export async function open(o) {
  const work = mkdtempSync(join(tmpdir(), "ui-soak-"));
  const dir = name => { const d = join(work, name); mkdirSync(d, { recursive: true }); return d; };
  const env = { ...process.env, USERPROFILE: dir("home"), APPDATA: dir("home\\AppData\\Roaming"), LOCALAPPDATA: dir("home\\AppData\\Local"), HOME: dir("home") };
  const data = dir("app-data");
  if (o.dataFrom) cpSync(o.dataFrom, data, { recursive: true });
  for (const name of o.dataEnv) env[name] = data;
  for (const assignment of o.env) {
    const at = assignment.indexOf("=");
    env[assignment.slice(0, at)] = assignment.slice(at + 1);
  }
  if (!o.env.some(a => a.startsWith("LITH_UI_GPU="))) env.LITH_UI_GPU = "0";
  Object.assign(env, { LITH_UI_DEBUG: "perf", LITH_UI_WINDOW: "1" });

  const log = join(o.out, "app.log");
  writeFileSync(log, "");
  let exited = null, stderrTail = "";
  const app = spawn(o.program, o.args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let drawn = 0;
  const lines = stream => createInterface({ input: stream }).on("line", text => {
    if (text.startsWith("perf frame ")) drawn++;
    if (!text.startsWith("perf ")) { writeFileSync(log, text + "\n", { flag: "a" }); stderrTail = (stderrTail + text + "\n").slice(-4000); }
    o.line(text);
  });
  lines(app.stdout);
  lines(app.stderr);

  const helper = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HELPER, "-App", String(app.pid), "-Out", o.out, "-HangMs", String(o.hangMs)],
    { stdio: ["pipe", "pipe", "pipe"] });
  const state = { sample: null, busy: [], longestMs: 0, hangs: [], size: { width: 1280, height: 800 }, stuck: false };
  const waiting = [];
  let helperError = "", helperGone = false;
  helper.stderr.on("data", d => { helperError = (helperError + d).slice(-4000); });
  createInterface({ input: helper.stdout }).on("line", text => {
    if (!text.startsWith("{")) return void (helperError = (helperError + text + "\n").slice(-4000));
    const m = JSON.parse(text);
    if (m.ev === "sample") {
      state.sample = { rssKB: m.rssKB, cpuMs: m.cpuMs };
      state.longestMs = m.longestMs;
      state.busy.push(...m.busy ?? []);
      if (m.handles !== undefined) writeFileSync(join(o.out, "handles.jsonl"), text + "\n", { flag: "a" });
    } else if (m.ev === "hang") {
      state.hangs.push({ thread: m.thread, ms: m.ms, step: driver.step ?? 0, stack: m.stack });
      if (m.ms > 30000) state.stuck = true;
    } else if (m.ev === "crash") state.crash = m;
    else waiting.shift()?.(m);
  });
  helper.on("close", () => { helperGone = true; for (const w of waiting.splice(0)) w({ error: "the helper ended: " + helperError }); });
  async function ask(command) {
    if (helperGone) throw new Error("the helper ended: " + helperError);
    const reply = new Promise(resolve => waiting.push(resolve));
    helper.stdin.write(JSON.stringify(command) + "\n");
    const m = await reply;
    if (m.error) throw new Error(m.error);
    if (m.width) state.size = { width: m.width, height: m.height };
    return m;
  }

  const gone = once(app, "close").then(async ([code, signal]) => {
    await sleep(500);
    exited = { code, signal, stack: (state.crash ? `exception ${state.crash.code} dump ${state.crash.dump}\n${state.crash.stack}\n` : "") + stderrTail };
  });

  const driver = {
    can: {},
    treeSeen: { reads: 0, most: 0, failures: 0 },
    get exited() { return exited; },
    get stuck() { return state.stuck; },
    size: () => state.size,
    async ready() {
      await ask({ cmd: "window" });
      if (exited) throw new Error("the app ended before it had a window:\n" + exited.stack);
    },
    settled() {
      state.busy.length = 0;
      state.hangs.length = 0;
      state.longestMs = 0;
      void ask({ cmd: "settled" }).catch(() => {});
    },
    async targets() {
      driver.treeSeen.reads++;
      try {
        const { targets } = await ask({ cmd: "targets" });
        driver.treeSeen.most = Math.max(driver.treeSeen.most, targets.length);
        return targets;
      } catch {
        driver.treeSeen.failures++;
        return [];
      }
    },
    async perform(op) {
      driver.step = (driver.step ?? 0) + 1;
      try {
        await ask({ cmd: "op", step: driver.step, ...op });
      } catch (e) {
        await sleep(1000);
        if (!exited) throw e;
      }
    },
    async rest() {
      await ask({ cmd: "rest" });
      // A thread that is blocked for good waits like an idle one: a window that still draws after a resize is alive.
      const before = drawn;
      for (const [width, height] of [[900, 650], [1100, 760]]) await ask({ cmd: "op", kind: "resize", width, height });
      await sleep(3000);
      if (drawn === before && !exited) state.hangs.push({ thread: "window", ms: 3000, step: driver.step ?? 0, stack: "no frame after two resizes at the end of the run" });
    },
    sample: () => exited ? null : state.sample,
    stalls: () => ({ busy: state.busy, longestMs: Math.max(state.longestMs, ...state.hangs.map(h => h.ms), 0), hangs: state.hangs }),
    async stop() {
      if (!exited) {
        await ask({ cmd: "close" }).catch(() => {});
        await Promise.race([gone, sleep(10000)]);
        if (!exited) {
          writeFileSync(log, "ui-soak: the window was told to close and the app was still running 10 s later\n", { flag: "a" });
          app.kill();
          await Promise.race([gone, sleep(3000)]);
        } else writeFileSync(log, `ui-soak: close exit code ${exited.code}\n`, { flag: "a" });
      }
      helper.stdin.end();
      await Promise.race([once(helper, "close"), sleep(5000)]);
      if (!helperGone) helper.kill();
      if (helperError) writeFileSync(join(o.out, "helper.log"), helperError);
      try { rmSync(work, { recursive: true, force: true }); } catch {}
    },
  };
  return driver;
}

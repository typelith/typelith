import { prepareStyles } from "../lapis/app-project.mjs";
import { exec } from "../lib/exec.mjs";
import { prepareQuickjs } from "../build/quickjs.mjs";
import { toolchain } from "../lib/toolchain.mjs";
// Frame pacing and hot reload latency of real windows. Run from the repository root in a logged-in macOS session, on a
// physical main display of 120 Hz or more: `node tools/darwin/frame-pacing.mjs --out <dir>`. Each scene needs full
// coverage, at least 120 Hz on average and no missed frame at a 120 Hz period. Each of 20 hot updates must be presented
// within 120 ms, without a restart. Only --interactive takes the focus: keep the middle of the display free. --offscreen-reload measures the hot update loop without a window (Apple Silicon or
// Linux arm64); it cannot sign off a window.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const { triple, prefix } = toolchain(null);
const native = join(prefix, "bin/lith");
const read = path => readFileSync(path, "utf8");
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function stats(values) {
  const s = values.toSorted((a, b) => a - b);
  return { n: s.length, p50: s[Math.ceil(s.length * .5) - 1], p95: s[Math.ceil(s.length * .95) - 1], max: s.at(-1) };
}

export function pacing(times) {
  const intervals = times.slice(1).map((t, i) => 1000 * (t - times[i]));
  if (!intervals.length || intervals.some(ms => !Number.isFinite(ms) || ms <= 0)) throw Error("invalid presentation sequence");
  const histogram = Object.fromEntries(Object.entries(Object.groupBy(intervals, Math.floor)).map(([k, v]) => [k, v.length]));
  const missed = intervals.reduce((sum, ms) => sum + Math.max(0, Math.round(ms * .12) - 1), 0);
  return { ...stats(intervals), hz: intervals.length / (times.at(-1) - times[0]), histogram, missed, intervals };
}

// One color per edit. Unrelated presents, queued frames and the compiler's
// hot acknowledgment are all insufficient to end the measurement.
export function firstPresentation(frames, red) {
  return frames.find(f => f.red === red && f.t > 0)?.epoch;
}

export function buildEnvironment(parent, target) {
  const env = { ...parent, CARGO_TARGET_DIR: resolve(target), TZ: "UTC" };
  for (const option of ["LITH_LIBLITH_A", "LITH_HOME", "LITH_UI_GPU", "LITH_UI_MAX_FPS", "LITH_UI_SCALE", "LITH_UI_TEST_INPUT", "LITH_UI_TEST_WHEEL"]) delete env[option];
  return env;
}

async function build(env) {
  const run = (bin, ...args) => execFileSync(bin, args, { cwd: root, env, stdio: "inherit" });
  run(process.execPath, "tools/gen.mjs", "--only", "rt");
  prepareQuickjs(root);
  run("cargo", "build", "--locked", "-p", "lith-prebuild", "--profile", "lith", "--target", triple,
    "--config", "crates/lith-prebuild/liblith.toml");
  run(process.execPath, "tools/lith-native.mjs", "lapis-archive", "--test-probes");
  run(process.execPath, "tools/lith-native.mjs", "build", "--release");
  await prepareStyles();
}

function project(name, work) {
  // Preserve the trace scene through run(), replace its deterministic step/assertion driver.
  const src = read(join(root, "tests/lapis/traces/core", name + ".tsx"));
  const parts = src.split("checksum: true });");
  if (parts.length !== 2) throw Error("trace mount changed: " + name);
  const file = join(work, name + ".tsx");
  writeFileSync(file, parts[0] + 'mode: "vsync" });\nasync function pump(): Promise<void> { for (;;) await app.frameAsync(); }\npump();\n');
  return traceProject(join(work, name + ".json"), file);
}

// Use the same source mappings for the hot probe and the trace scenes.
function traceProject(config, file) {
  json(config, { extends: join(root, "tests/lapis-probe/tsconfig.trace.json"), files: [file], include: [] });
  return config;
}

function report(out, result) {
  json(join(out, "frame-pacing.json"), result);
  const lines = ["# Frame pacing · Metal", "", result.date, "", result.error ?? "Build · " + result.build, "",
    "|Case|Status|n|Hz|Missed @120|p50 ms|p95 ms|max ms|Evidence|",
    "|---|---|---:|---:|---:|---:|---:|---:|---|"];
  for (const r of result.rows) {
    const cells = [r.name, r.status, r.n, r.hz, r.missed, r.p50, r.p95, r.max, r.error ?? r.note];
    lines.push("|" + cells.map(x => typeof x === "number" ? +x.toFixed(3) : x).join("|") + "|");
  }
  const d = result.rows.at(-1)?.offscreenFrameMs;
  if (d) lines.push("", `Offscreen frame notification only (ms) · n=${d.n} · p50 ${d.p50.toFixed(2)} · p95 ${d.p95.toFixed(2)} · max ${d.max.toFixed(2)}`);
  lines.push("", "Frame intervals in [k, k+1) ms · k → count", "");
  for (const r of result.rows) if (r.histogram) lines.push("- " + r.name + " " + JSON.stringify(r.histogram));
  writeFileSync(join(out, "frame-pacing.md"), lines.join("\n") + "\n");
}

async function measure(row, bin, args, cwd, env, out, src, interactive, diagnostic) {
  const log = join(out, row.name + ".log");
  writeFileSync(log, [bin, ...args].join(" ") + "\n");
  const child = spawn(bin, args, { cwd: src ? cwd : root, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, LITH_UI_RENDERER: "platform", ...(!(diagnostic && process.platform === "linux") && { LITH_UI_GPU: "1" }), LITH_UI_WINDOW: diagnostic ? "0" : interactive ? "1" : "background",
      LITH_UI_DEBUG: src ? "present=pixel" : "present",
      ...(!src && !interactive && { LITH_UI_TEST_INPUT: "0,0,100,80", LITH_UI_TEST_WHEEL: "only", LITH_UI_TEST_WHEEL_MS: "8" }) } });
  let editStart, failure, offscreen = diagnostic ? "offscreen diagnostic" : undefined, ready = false, wheel = 0;
  const frames = [], applied = new Map();
  const closed = once(child, "close").then(([code, sig]) => { failure ??= "early exit " + (sig ?? code); },
    error => { failure = error.message; });
  for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", line => {
    if (editStart && line.startsWith("hot watch: ")) {
      appendFileSync(log, "elapsed watch: " + (+line.split(" ")[2] - performance.timeOrigin - editStart) + "\n");
    }
    appendFileSync(log, line + "\n");
    if (line.includes("rendering offscreen")) offscreen = line;
    if (line.includes("[hot-restart]") || (ready && line.includes("[hot-ready]"))) failure = line;
    if (line.includes("[hot-ready]")) ready = true;
    const [event, a, b, c] = line.split(" ");
    if (event === "LAPIS_COMMIT") applied.set(+a, performance.now());
    if (event === "LAPIS_WHEEL") wheel = +a;
    if (event === "LAPIS_PRESENT" && +a > 0) frames.push({ t: +a, epoch: +b, red: +c });
  });
  async function wait(test, timeout, what) {
    const limit = performance.now() + timeout;
    while (!test()) {
      if (failure || (!src && offscreen)) throw Error(failure ?? offscreen);
      if (performance.now() > limit) throw Error("timeout waiting for " + what);
      await sleep(5);
    }
    if (failure) throw Error(failure);
  }
  const stop = (signal = "SIGTERM") => {
    if (child.pid) try { process.kill(-child.pid, signal); } catch (e) { if (e.code !== "ESRCH") throw e; }
  };
  const interrupt = () => { failure = "interrupted"; stop(); };
  process.once("SIGINT", interrupt);
  try {
    if (src) {
      const original = read(src);
      const seen = red => offscreen ? applied.has(red) : firstPresentation(frames, red) !== undefined;
      await wait(() => ready && seen(32), 180000, "hot-ready + initial color");
      const samples = [];
      for (let i = 1; i <= 20; i++) {
        const red = 32 + i * 10;
        const text = original.replace("return 32;", "return " + red + ";");
        const start = performance.now();
        editStart = start;
        writeFileSync(src, text);
        await wait(() => seen(red), 10000, "revision " + red);
        const end = offscreen ? applied.get(red) : firstPresentation(frames, red) - performance.timeOrigin;
        if (!(end > start) || end > performance.now() + 1) throw Error("invalid clock correlation");
        samples.push(end - start);
        if (interactive) await sleep(700);
      }
      if (offscreen) {
        row.offscreenFrameMs = { ...stats(samples), samples };
        if (diagnostic) {
          row.status = row.offscreenFrameMs.p95 <= 120 ? "OFFSCREEN" : "FAIL";
          return;
        }
        throw Error(offscreen + " (offscreen diagnostic only)");
      }
      Object.assign(row, stats(samples), { samples });
      row.status = row.max <= 120 ? "PASS" : "FAIL";
    } else {
      await wait(() => frames.length && (interactive || wheel), 15000, "Metal + input");
      if (interactive) {
        console.log("Inspect", row.name, "— press Return to continue");
        const abort = new AbortController();
        try {
          await Promise.race([closed, once(process.stdin, "data", { signal: abort.signal })]);
        } finally { abort.abort(); }
        process.stdin.pause();
        if (failure) throw Error(failure);
        row.status = "MANUAL";
        return;
      }
      await sleep(1000);
      const from = frames.length, before = wheel;
      await sleep(5000);
      if (failure || wheel <= before) throw Error(failure ?? "wheel stopped");
      const times = frames.slice(from).map(f => f.t).sort((a, b) => a - b);
      Object.assign(row, pacing(times), { note: "wheel events ≥ " + wheel });
      row.status = times.at(-1) - times[0] >= 4.9 && row.hz >= 119.5 && row.missed === 0 ? "PASS" : "FAIL";
    }
  } finally {
    process.off("SIGINT", interrupt);
    stop();
    using force = setTimeout(() => stop("SIGKILL"), 2000);
    await closed;
  }
}

async function runFramePacing(values) {
  const diagnostic = values["offscreen-reload"];
  const out = resolve(values.out ?? join(root, "out/frame-pacing"));
  mkdirSync(out, { recursive: true });
  const result = { date: new Date().toISOString(), rows: [] };
  using workspace = mkdtempDisposableSync(join(root, ".frame-pacing-"));
  const work = workspace.path;
  const base = resolve(tmpdir());
  try {
    if ((process.platform !== "darwin" && !(diagnostic && process.platform === "linux")) || process.arch !== "arm64") throw Error("requires Apple Silicon macOS");
    if (!diagnostic) mkdirSync(base, { recursive: true });
    using temp = diagnostic ? null : mkdtempDisposableSync(join(base, "frame-pacing-cargo-"));
    const target = temp?.path ?? base;
    const env = buildEnvironment(process.env, target);
    if (!diagnostic) await build(env);
    result.build = diagnostic ? "offscreen reload only, prebuilt " + triple : "checkout";
    env.LITH_HOME = prefix;
    json(join(work, "package.json"), { name: "frame-pacing", type: "module",
      dependencies: { "@lapisui/core": "file:../packages/lapis" }, lith: { macros: { "@lapisui/compiler": {} } } });
    using binaries = mkdtempDisposableSync(join(tmpdir(), "frame-pacing-"));
    const probe = join(work, "probe/window");
    mkdirSync(probe, { recursive: true });
    const src = join(probe, "reload.ts");
    json(join(probe, "package.json"), { name: "reload", type: "module" });
    writeFileSync(src, read(join(root, "tests/lapis-probe/window/reload.ts")));
    const reload = traceProject(join(probe, "tsconfig.json"), src);
    result.rows = (diagnostic ? ["reload"] : ["anims", "scroll", "reload"]).map(name => ({ name, status: "NOT RUN" }));
    for (const phase of ["build", "launch"]) {
      // Compile before opening any windows. A failed case never hides the others.
      for (const row of result.rows) {
        const hot = row.name === "reload", exe = join(binaries.path, row.name);
        if (row.error || row.build === "FAIL" || (hot && phase === "build")) continue;
        console.log(phase, row.name);
        try {
          if (phase === "build") {
            const config = project(row.name, work);
            const built = await exec(native, ["build", "--release", "--project", config, "-o", exe, "--jobs", "4"],
              { cwd: dirname(config), env, timeoutMs: 600000 });
            if (built.status !== 0 || built.timedOut) throw Error(built.stderr || built.stdout || "build failed");
            row.build = "PASS";
          } else if (hot) {
            // The automatic loop leaves the last color in this copy. Each
            // launch must start from the checked-in initial pixel.
            writeFileSync(src, read(join(root, "tests/lapis-probe/window/reload.ts")));
            if (values.interactive) console.log("reload — drag the window and watch color changes, white flashes, restarts and focus");
            await measure(row, native, ["watch", "--run", "--project", reload, "--jobs", "4"],
              probe, { ...env, LITH_TIMING: "1" }, out, src, values.interactive, diagnostic);
          } else await measure(row, exe, ["--window"], binaries.path, env, out, null, values.interactive, false);
        } catch (e) {
          row[phase === "build" ? "build" : "status"] = "FAIL";
          row.error = e.message.split("\n")[0];
          console.error(row.error);
          if (row.error === "interrupted") throw e;
        }
        report(out, result);
      }
    }
  } catch (e) { result.error = e.message; console.error(e); }
  finally { report(out, result); }
  if (result.error || result.rows.some(r => r.status !== "PASS" && r.status !== "MANUAL" && !(diagnostic && r.status === "OFFSCREEN"))) process.exitCode = 1;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "offscreen-reload": { type: "boolean" }, out: { type: "string" }, interactive: { type: "boolean" } } });
  await runFramePacing(values);
}

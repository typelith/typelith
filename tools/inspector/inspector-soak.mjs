// Linux, one persistent driver. Compare equivalent paused states after warmup.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { connect, until } from "./inspector-client.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

function sample(pid) {
  const base = "/proc/" + pid;
  const status = readFileSync(base + "/status", "utf8");
  return { pid, fd: readdirSync(base + "/fd").length, threads: +status.match(/Threads:\s+(\d+)/)[1],
    rssKiB: +status.match(/VmRSS:\s+(\d+)/)[1] };
}

function target(pid) {
  const base = "/proc/" + pid + "/task/";
  for (const tid of readdirSync(base)) {
    try {
      for (const child of readFileSync(base + tid + "/children", "utf8").trim().split(/\s+/)) {
        if (child && /\/prog-\d+$/.test(readlinkSync("/proc/" + child + "/exe"))) return Number(child);
      }
    } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  throw new Error("no running dev target");
}

// Removing a live class forces physical replacement, even on rollback to A.
const source = n => `class Live${n % 2} { field = ${n}; }
const live = new Live${n % 2}();
function tick() {
  const value = live.field;
  if (value < 0) console.log(value);
}
setInterval(tick, 50);
`;
// node tools/inspector/inspector-soak.mjs [cycles]
const cycles = Number(process.argv[2] ?? 100);
assert.ok(Number.isSafeInteger(cycles) && cycles >= 10);
test("attach, break, detach and physically restart", { timeout: (cycles + 1) * 90000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "cdp-soak-"));
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source(0));
  const proc = spawn(nativeLith(), ["dev", "--inspect=0", entry, "--jobs", "2"]);
  const exit = once(proc, "exit");
  let log = "";
  proc.stderr.on("data", data => { log += data; });
  proc.stdout.resume();
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) {
      try { process.kill(target(proc.pid)); }
      catch { proc.kill(); } // driver still compiling or already exited
    }
    await exit;
    rmSync(dir, { recursive: true, force: true });
  });
  const rows = [];
  for (let n = 0; n <= cycles; n++) {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(90000)]);
    const offset = log.length;
    if (n) writeFileSync(entry, source(n));
    const url = await until(signal, () => {
      assert.equal(proc.exitCode, null, log);
      assert.doesNotMatch(log, /hot-error|hot-rollback/);
      if (log.split("[hot-ready]").length !== n + 2) return;
      return log.match(/Debugger listening on (ws:\/\/127.0.0.1:\d+\/node)/)?.[1];
    });
    if (n) assert.match(log.slice(offset), /\[hot-restart\]/);
    const c = await connect(url, signal);
    try {
      await c.call("Runtime.enable");
      await c.call("Debugger.enable");
      const bp = await c.call("Debugger.setBreakpointByUrl", { url: pathToFileURL(entry).href, lineNumber: 4 });
      const pause = await c.event("Debugger.paused");
      assert.deepEqual(pause.hitBreakpoints, [bp.breakpointId]);
      const frame = pause.callFrames[0];
      assert.equal(frame.location.lineNumber, 4);
      const result = await c.call("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId, expression: "value", throwOnSideEffect: true,
      });
      assert.equal(result.result.value, n);
      const row = { driver: sample(proc.pid), child: sample(target(proc.pid)) };
      console.log(n, JSON.stringify(row));
      if (n) assert.notEqual(row.child.pid, rows.at(-1).child.pid);
      rows.push(row);
      await c.call("Debugger.removeBreakpoint", { breakpointId: bp.breakpointId });
      await c.call("Debugger.resume");
    } finally { await c.close(); }
  }
  const width = Math.floor(cycles / 5);
  for (const name of ["driver", "child"]) {
    for (const key of ["fd", "threads", "rssKiB"]) {
      const median = batch => batch.map(r => r[name][key]).sort((a, b) => a - b)[Math.floor(width / 2)];
      const start = median(rows.slice(width, width * 2));
      const end = median(rows.slice(-width));
      console.log(name, key, start, end);
      // Allow allocator high-water variation, but no persistent fd/thread growth.
      const allowance = key === "rssKiB" ? Math.max(2048, start * 0.1) : 0;
      assert.ok(end <= start + allowance, name + " " + key + " grew from " + start + " to " + end);
    }
  }
});

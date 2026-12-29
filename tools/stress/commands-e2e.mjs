// Run with an assembled inspect prefix. The dev sessions are the native compiler's; what asks them, and the suite commands whose
// links are counted, run the driver from source in this process.
import "../../packages/host-node/src/ts-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempDisposableSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createNodeCliHost } from "../../packages/host-node/src/cli-host.mjs";
import { inspectCommand } from "../../packages/host-node/src/commands/control.mjs";
import { suite } from "../../packages/host-node/src/commands/suite.mjs";
import { runCli } from "../../packages/compiler/src/driver/cli.ts";
import { nativeLith } from "../lib/native-lith.mjs";

function project(t) {
  const work = mkdtempDisposableSync(join(tmpdir(), "commands-"));
  t.after(() => work.remove());
  const root = work.path;
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "package.json"), '{"name":"commands","type":"module"}');
  return root;
}

test("two real dev gateways keep control state local", { timeout: 180000 }, async t => {
  const { watchSupport } = createNodeCliHost();
  async function start() {
    const dir = project(t);
    const entry = join(dir, "app.ts");
    writeFileSync(entry, 'console.log("ready");\nsetInterval(() => console.log("tick"), 1000);\n');
    const child = spawn(nativeLith(), ["dev", "--inspect-brk=0", entry, "--jobs", "2"],
      { stdio: ["ignore", "ignore", "inherit"] });
    const exit = once(child, "exit");
    t.after(async () => { if (child.exitCode === null && !child.signalCode) child.kill(); await exit; });
    const send = (...argv) => inspectCommand(join(dir, "src"), watchSupport, argv);
    while (!existsSync(join(dir, ".lith/dev.json"))) {
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
      await delay(50, undefined, { signal: t.signal });
    }
    assert.equal((await send("status")).revision, 0);
    while (!(await send("isolates")).isolates.length) await delay(50, undefined, { signal: t.signal });
    assert.equal((await send("isolate", "0")).activeIsolate, 0);
    assert.equal((await send("invoke", "-i", "0", "Browser.getVersion")).product, "Lith/1.0");
    return send;
  }
  const first = await start(), second = await start();
  const point = await first("break", "../app.ts:1");
  assert.equal(point.locations[0].lineNumber, 0);
  await first("invoke", "Runtime.runIfWaitingForDebugger");
  assert.equal((await first("wait", "--paused")).target.thread, 0);
  await first("break", "rm", point.breakpointId);
  await first("resume");
  assert.equal((await first("isolates")).isolates[0].state, "running");
  assert.equal((await second("isolates")).isolates[0].state, "waiting");
});

test("two modules use one real link, with failures propagated", { timeout: 180000 }, async t => {
  const cwd = project(t);
  const host = createNodeCliHost();
  const run = async () => {
    let builds = 0;
    const result = await suite({ ...host, cwd: () => cwd }, "test", ["--jobs", "2"], args => {
      builds++;
      return runCli(host, args);
    });
    assert.equal(builds, 1);
    return result;
  };
  const file = join(cwd, "src/b.test.ts");
  writeFileSync(join(cwd, "a.test.ts"), 'import { test } from "lith:test"; test("alpha", () => {});');
  writeFileSync(file, 'import { test } from "lith:test"; test("beta", () => {});');
  const result = await run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ok a\.test\.ts: alpha$/m);
  assert.match(result.stdout, /^ok src\/b\.test\.ts: beta$/m);
  writeFileSync(file, 'import { test, assert } from "lith:test"; test("beta", () => assert(false, "red case"));');
  const red = await run();
  assert.notEqual(red.status, 0);
  assert.match(red.stderr, /^not ok src\/b\.test\.ts: beta\nError: red case$/m);
});

test("release bench filters files before the single link", { timeout: 180000 }, async t => {
  const cwd = project(t);
  const host = createNodeCliHost();
  writeFileSync(join(cwd, "ignore.bench.ts"), "not a program");
  writeFileSync(join(cwd, "main.bench.ts"), 'import { bench } from "lith:test"; bench("noop", () => {}); let hold: number[] = []; bench("array", () => { hold = [hold.length]; });');
  let builds = 0;
  const result = await suite({ ...host, cwd: () => cwd }, "bench", ["-f", "main", "--jobs", "2"], args => {
    builds++;
    assert.ok(args.includes("--release"));
    return runCli(host, args);
  });
  assert.equal(builds, 1);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.benchmarks[0].name, "noop");
  assert.equal(result.benchmarks[0].samples, 100);
  assert.ok(result.benchmarks[1].allocatedBytesPerOp > 0);
});

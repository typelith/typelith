// The runner and reporters every Node test step of tools/gates.mjs goes through (gates/node-files.mjs, test-results.mjs,
// test-process.mjs, test-skips.mjs), driven over fixture files: what they print and when they fail.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { longestFirst, runNodeFiles } from "../gates/node-files.mjs";
import { cargoOutcome } from "../gates/test-files.mjs";
import { onlyEnding, ownedGroups } from "../gates/test-process.mjs";
import { skipKind } from "../gates/test-skips.mjs";

const lith = join(import.meta.dirname, "../..");
const T = 'import test from "node:test";\n';

// runNodeFiles inherits our stdout: call it in a child, from a directory that looks like lith/.
function runFiles(files, { planned = Object.keys(files), workers = 1, times, committed, limitMs, testEnv = {}, pattern } = {}) {
  using dir = mkdtempDisposableSync(join(realpathSync(tmpdir()), "gate-results-"));
  for (const name of ["packages", ...committed ? [] : ["tools"]]) symlinkSync(join(lith, name), join(dir.path, name));
  if (committed) { // a checkout with times of its own for the shards
    mkdirSync(join(dir.path, "tools/gates"), { recursive: true });
    symlinkSync(join(lith, "tools/gates/test-process.mjs"), join(dir.path, "tools/gates/test-process.mjs"));
    writeFileSync(join(dir.path, "tools/gates/test-times.json"), JSON.stringify(committed));
  }
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir.path, name), body);
  const out = join(dir.path, "result.json");
  const program = `
    import { mkdirSync, writeFileSync } from "node:fs";
    import { runNodeFiles } from ${JSON.stringify(new URL("../gates/node-files.mjs", import.meta.url).href)};
    mkdirSync("out");
    ${times ? `writeFileSync("out/gate-times.json", ${JSON.stringify(JSON.stringify(times))});` : ""}
    writeFileSync(${JSON.stringify(out)}, JSON.stringify(runNodeFiles(process.cwd(), ${JSON.stringify(planned)}, { workers: ${workers}, limitMs: ${limitMs}, env: ${JSON.stringify(testEnv)}, pattern: ${JSON.stringify(pattern)} })));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // or the nested runner would report to ours
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", program], { cwd: dir.path, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const rows = tag => r.stdout.split("\n").filter(l => l.startsWith(tag + " ")).map(l => l.slice(tag.length + 1));
  return { ...JSON.parse(readFileSync(out, "utf8")), log: r.stdout + r.stderr, results: rows("RESULT").map(l => JSON.parse(l)),
    slowest: rows("SLOWEST"), files: rows("FILES").map(l => JSON.parse(l))[0], skipped: rows("NOT-RUN"), problems: rows("PROBLEM"),
    times: JSON.parse(readFileSync(join(dir.path, "out/gate-times.json"), "utf8")) };
}

test("each file reports its wall time", async t => {
  // CPU time, not wall time: on a busy machine a second of the one is less of the other
  const burn = "for (let used = 0; used < 7e5;) { const { user, system } = process.cpuUsage(); used = user + system; }";
  const r = runFiles({
    "child.test.mjs": T + `import { execFileSync } from "node:child_process";\ntest("t", () => { execFileSync(process.execPath, ["-e", ${JSON.stringify(burn)}]); });`,
    "quick.test.mjs": T + 'test("t", () => {});',
    "sleep.test.mjs": T + 'test("t", () => new Promise(r => setTimeout(r, 1500)));',
  }, { workers: 3 });
  assert.equal(r.status, 0, r.log);
  assert.ok(r.times["sleep.test.mjs"] >= 1500);
  assert.ok(r.times["child.test.mjs"] >= 700);
  assert.ok(r.times["quick.test.mjs"] < r.times["sleep.test.mjs"]);
  assert.deepEqual(r.results.map(x => x.ms).sort(), Object.values(r.times).sort());
  assert.equal(r.slowest.length, 3);
  assert.equal(r.files.files, 3);
  await t.test("the slowest list includes child CPU", { skip: process.platform !== "linux" && "Linux only (/proc)" }, () => {
    const cpu = Object.fromEntries(r.slowest.map(l => /cpu (\S+) s {2}(\S+)$/.exec(l)).map(([, s, f]) => [f, Number(s)]));
    assert.ok(cpu["child.test.mjs"] >= 0.6, "the burning child is not counted: " + r.slowest);
    assert.ok(cpu["sleep.test.mjs"] < 1, "sleeping counted as CPU: " + r.slowest);
  });
});

test("the slowest files of the last run start first, after files without a record", () => {
  const files = Object.fromEntries(["a", "b", "c", "d"].map(n => [n + ".test.mjs", T + 'test("t", () => {});']));
  const times = { "a.test.mjs": 10, "b.test.mjs": 9000, "c.test.mjs": 500, "gone.test.mjs": 7 };
  const order = ["d.test.mjs", "b.test.mjs", "c.test.mjs", "a.test.mjs"];
  assert.deepEqual(longestFirst(Object.keys(files), times), order);
  const r = runFiles(files, { times });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.results.map(x => x.file), order);
  assert.equal(r.times["gone.test.mjs"], 7, "a partial run keeps the other records");
  assert.ok(r.times["b.test.mjs"] < 9000);
});

test("a checkout without its own record starts by the committed times, and its own record wins", () => {
  const files = Object.fromEntries(["a", "b", "c", "d"].map(n => [n + ".test.mjs", T + 'test("t", () => {});']));
  const committed = { "a.test.mjs": 1, "b.test.mjs": 90, "c.test.mjs": 5 };
  const fresh = runFiles(files, { committed });
  assert.equal(fresh.status, 0, fresh.log);
  assert.deepEqual(fresh.results.map(x => x.file), ["d.test.mjs", "b.test.mjs", "c.test.mjs", "a.test.mjs"]);
  assert.deepEqual(Object.keys(fresh.times).sort(), Object.keys(files), "the committed times are not copied into the record");
  const again = runFiles(files, { committed, times: { "a.test.mjs": 100_000 } });
  assert.deepEqual(again.results.map(x => x.file), ["d.test.mjs", "a.test.mjs", "b.test.mjs", "c.test.mjs"]);
});

test("a failing test, a file that crashes and a file that never reports fail the step", () => {
  const good = { "good.test.mjs": T + 'test("t", () => {});' };
  assert.equal(runFiles(good).status, 0);
  const crash = runFiles({ ...good, "crash.test.mjs": T + 'test("t", () => {}); process.kill(process.pid, "SIGKILL");' });
  assert.equal(crash.status, 1);
  assert.deepEqual(crash.reds, { crash: 1 }, crash.log);
  assert.equal(runFiles({ ...good, "early.test.mjs": T + 'process.exit(0); test("t", () => {});' }).status, 1);
  // No process for the file (EAGAIN, ENOENT): a red result, never a missing one.
  const gone = runFiles(good, { planned: ["good.test.mjs", "gone.test.mjs"] });
  assert.equal(gone.status, 1);
  assert.deepEqual(gone.problems, ["gone.test.mjs: no test ran in it"]);
});

test("a red says whether a limit ran out or the result was wrong, and how busy the machine was", () => {
  const body = `import assert from "node:assert/strict"; import { spawnSync } from "node:child_process";
    test("wrong", () => assert.fail("timeout waiting for /x/"));
    test("threw", () => { throw Error("no"); });
    test("late", () => { throw Error("timeout waiting for /x/; output was:"); });
    test("own limit", { timeout: 50 }, () => new Promise(() => { setTimeout(() => {}, 300); }));
    test("child", () => { throw spawnSync(process.execPath, ["-e", "for (;;);"], { timeout: 100 }).error; });
    test("build", () => { throw Error("last words\\nthe build (not the program) ran past its limit of 720 s; running: lld"); });
    test("program", () => { throw Error("the program (not its build) ran past its limit of 60 s: app"); });
    test("stays", async () => { await using w = { async [Symbol.asyncDispose]() { throw Error("process group 7 never closed 15000 ms after SIGTERM:"); } };
      throw Error("timeout waiting for /y/"); });
    test("outer", async t => { await t.test("inner", () => assert.equal(1, 2)); });`;
  const r = runFiles({ "kinds.test.mjs": T + body });
  assert.equal(r.status, 1);
  const kinds = Object.fromEntries(r.log.split("\n").map(l => /^RED (\S+) kinds\.test\.mjs "([^"]+)" \d+\.\d s \[(.*?)\]: ./.exec(l)).filter(Boolean).map(([, kind, name, machine]) => {
    assert.match(machine, process.platform === "linux" ? /^load \d+-\d+(, io \d+-\d+ %)?$/ : /^load/);
    return [name, kind];
  }));
  assert.deepEqual(kinds, { wrong: "assertion", threw: "error", late: "wait", "own limit": "wait", child: "process", build: "build", program: "program", stays: "wait+not-ended", inner: "assertion" }, r.log);
  assert.deepEqual(r.reds, { assertion: 2, error: 1, wait: 2, process: 1, build: 1, program: 1, "wait+not-ended": 1 });
});

const WINDOWS = "NOT-RUN: Windows only";
const EMULATOR = "NOT RUN: ANDROID_SERIAL is not set (source x)";
const skipping = reason => T + `test("t", { skip: ${JSON.stringify(reason)} }, () => {});`;

test("skips this host accounts for are reported as not run, with their kind", { skip: process.platform === "win32" && "requires Linux" }, () => {
  const r = runFiles({
    "win.test.mjs": skipping(WINDOWS),
    "half.test.mjs": skipping(EMULATOR) + 'test("runs", () => {});',
    // written in a helper, as the drift checks of the Android packages are
    "shared.mjs": T + `export default () => test("t", { skip: ${JSON.stringify(EMULATOR)} }, () => {});`,
    "helped.test.mjs": 'import define from "./shared.mjs"; define();',
    "suite.test.mjs": `import { describe, it } from "node:test"; describe("s", { skip: ${JSON.stringify(WINDOWS)} }, () => { it("t", () => {}); });`,
  }, { planned: ["win", "half", "helped", "suite"].map(n => n + ".test.mjs") });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.notRun, { files: 3, platform: 2, environment: 2, browser: 0, benchmark: 0 });
  assert.deepEqual(r.skipped.sort(), [`environment 1/2 half.test.mjs: ${EMULATOR}`, `environment all/1 helped.test.mjs: ${EMULATOR}`, `platform all/0 suite.test.mjs: ${WINDOWS}`, `platform all/1 win.test.mjs: ${WINDOWS}`]);
});

test("a missing browser counts separately and only the test that ran passes", () => {
  const reason = "NOT RUN: $CHROME names no browser";
  const r = runFiles({ "player.test.mjs": skipping(reason) + 'test("runs", () => {});' }, { testEnv: { CHROME: "" } });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.notRun, { files: 0, platform: 0, environment: 0, browser: 1, benchmark: 0 });
  assert.deepEqual(r.skipped, ["browser 1/2 player.test.mjs: " + reason]);
  assert.equal(r.results[0].passed, 1);
});

test("empty plans and unmatched test names fail", () => {
  assert.equal(runNodeFiles(lith, [], { workers: 1 }).status, 1);
  const files = { "filter.test.mjs": T + 'test("selected", () => {}); test("other", () => { throw Error(); });' };
  assert.equal(runFiles(files, { pattern: "selected" }).status, 0);
  assert.equal(runFiles(files, { pattern: "absent" }).status, 1);
});

test("a skip nobody accounts for and a file without a test fail the step", () => {
  for (const [name, body, what] of [
    ["compiler", skipping("NOT RUN: no native lith"), /should have run here: NOT RUN: no native lith/],
    ["bare", T + 'test("t", { skip: true }, () => {});', /should have run here: true/],
    ["inner", T + 'test("t", async t => { await t.test("i", { skip: "later" }, () => {}); });', /"i" was skipped/],
    ["runtime", T + 'test("t", t => t.skip("no libLLVM"));', /no libLLVM/],
    ["todo", T + 'test.todo("later", () => {});', /TODO/],
    ["empty", "export {};", /no test ran in it/],
    ["guarded", T + 'if (process.env.NEVER_SET) test("t", () => {});', /no test ran in it/],
  ]) {
    const r = runFiles({ [name + ".test.mjs"]: body });
    assert.equal(r.status, 1, name + ": " + r.log);
    assert.equal(r.problems.length, 1, name + ": " + r.log);
    assert.match(r.problems[0], what);
  }
});

test("a platform reason only excuses the other platforms", () => {
  assert.equal(skipKind(WINDOWS, "linux"), "platform");
  assert.equal(skipKind(WINDOWS, "win32"), undefined);
  assert.equal(skipKind("requires macOS, Metal", "linux"), "platform");
  assert.equal(skipKind("requires macOS, Metal", "darwin"), undefined);
  assert.equal(skipKind("Linux only", "darwin"), "platform");
  assert.equal(skipKind("Linux only", "linux"), undefined);
  assert.equal(skipKind("only 24 of 72 CPUs allowed", "linux"), undefined);
});

test("a reason that claims something missing which this host has is not an excuse", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gate-skips-"));
  writeFileSync(join(dir.path, "Xvfb"), "");
  const kind = (reason, env) => skipKind(reason, "linux", env);
  assert.equal(kind(EMULATOR, {}), "environment");
  assert.equal(kind(EMULATOR, { ANDROID_SERIAL: "emulator-5554" }), undefined);
  const browser = "NOT RUN: $CHROME names no browser";
  assert.equal(kind(browser, {}), "browser");
  assert.equal(kind(browser, { CHROME: "/x/chrome" }), undefined);
  const session = "NOT RUN: no Xvfb, dunst (gcroot linux-desktop/gcroots/dunst), xdg-desktop-portal (source x)";
  assert.equal(kind(session, { PATH: "/nowhere" }), "environment");
  assert.equal(kind(session, { PATH: "/nowhere:" + dir.path }), undefined);
  writeFileSync(join(dir.path, "gnome-keyring-daemon"), "");
  assert.equal(kind("NOT RUN: no gnome-keyring-daemon (put it on PATH)", { PATH: dir.path }), undefined);
  writeFileSync(join(dir.path, "upower"), ""); // a distribution copy, not the pinned one the test needs
  assert.equal(kind("NOT RUN: no umockdev-run (gcroot a/umockdev-bin), upower (gcroot a/upower) (nix build x)", { PATH: dir.path }), "environment");
  assert.equal(kind("NOT RUN: no such reason in the table", {}), undefined);
});

test("cargo: a test that returned for want of its environment is not a passed one, and an ignored one needs a reason", () => {
  const vulkan = "NOT RUN: no Vulkan device (libvulkan: libvulkan.so.1: cannot open shared object file: No such file or directory)";
  const out = ["test a ... ok", "test b ... ok", "test c ... ignored, NOT RUN: no libxkbcommon.so.0 on the gate hosts",
    "test d ... ignored, benchmark: run by hand", "test result: ok. 2 passed; 0 failed; 2 ignored; 0 measured; 0 filtered out; finished in 0.01s",
    "test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s", ""].join("\n");
  const r = cargoOutcome(out, "     Running tests/gpu.rs\nNOT-RUN environment m::b: " + vulkan + "\n");
  assert.deepEqual({ passed: r.passed, notRun: r.notRun, problems: r.problems },
    { passed: 6, notRun: { files: 0, platform: 0, environment: 2, browser: 0, benchmark: 1 }, problems: [] });
  assert.equal(r.lines[0], "NOT-RUN environment m::b: " + vulkan);
  const fonts = "NOT-RUN environment text: NOT RUN: no pinned system fonts";
  assert.deepEqual(cargoOutcome("test result: ok. 1 passed; 0 failed", fonts).lines, [fonts]);
  assert.deepEqual(cargoOutcome("test x ... ignored\ntest y ... ignored, flaky\n", "NOT-RUN environment z: NOT RUN: no patience\n").problems.map(p => p.split(":")[0]),
    ["PROBLEM z", "PROBLEM x", "PROBLEM y"]);
});

test("a reused leader and its children are not owned after exit", () => {
  const leader = process.pid + 1;
  const rows = [
    { pid: leader, parent: process.pid, group: leader },
    { pid: leader + 1, parent: leader, group: leader + 1 },
    { pid: leader + 2, parent: 1, group: leader + 2, marked: true },
  ];
  assert.deepEqual(ownedGroups(rows, leader, false), new Set([leader, leader + 1, leader + 2]));
  assert.deepEqual(ownedGroups(rows, leader, true), new Set([leader + 2]));
  rows[2].marked = false;
  assert.deepEqual(ownedGroups(rows, leader, true), new Set());
  assert.deepEqual(ownedGroups(rows, leader, true, true), new Set());
});

test("a group is waited for only while each of its processes is in exit", () => {
  const rows = [{ pid: 2, group: 2, ending: true }, { pid: 3, group: 2, ending: true }, { pid: 4, group: 4, ending: false }];
  assert.equal(onlyEnding(rows, new Set([2])), true);
  assert.equal(onlyEnding(rows, new Set([2, 4])), false);
  assert.equal(onlyEnding(rows, new Set([5])), false);
});

test("an orphan is reaped while its test runs and the file keeps its result", { skip: process.platform !== "linux" && "Linux only" }, () => {
  const helper = `
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 200)"], { detached: true, stdio: "ignore" });
    console.log(child.pid);
    child.unref();`;
  const file = after => T + `
    import assert from "node:assert/strict";
    import { execFileSync } from "node:child_process";
    import { setTimeout as sleep } from "node:timers/promises";
    test("orphan", async () => {
      const pid = Number(execFileSync(process.execPath, ["-e", ${JSON.stringify(helper)}], { encoding: "utf8" }));
      assert.ok(pid > 1);
      const deadline = Date.now() + 10_000;
      for (;;) {
        try { process.kill(pid, 0); }
        catch (e) { if (e.code === "ESRCH") break; throw e; }
        if (Date.now() >= deadline) assert.fail("orphan still present: " + pid);
        await sleep(20);
      }
      ${after}
    });`;
  const r = runFiles({
    "pass.test.mjs": file(""),
    "fail.test.mjs": file('assert.fail("after the orphan ended");'),
  }, { limitMs: 20_000 });
  assert.equal(r.status, 1, r.log);
  assert.deepEqual(r.results.map(x => [x.file, x.success]), [["pass.test.mjs", true], ["fail.test.mjs", false]], r.log);
  assert.deepEqual(r.problems, [], r.log);
  assert.deepEqual(r.reds, { assertion: 1 }, r.log);
  assert.match(r.log, /RED assertion fail\.test\.mjs "orphan" .*: after the orphan ended/);
});

test("a missing ps cannot strand the file that timed out", { skip: process.platform !== "linux" && "Linux only" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gate-no-ps-"));
  const pid = join(dir.path, "pid");
  const r = runFiles({
    "hang.test.mjs": T + `import { writeFileSync } from "node:fs";
      test("hang", () => {
        writeFileSync(${JSON.stringify(pid)}, String(process.pid));
        const end = Date.now() + 60000;
        while (Date.now() < end) {}
      });`,
  }, { limitMs: 3000, testEnv: { PATH: dir.path } });
  assert.equal(r.status, 1, r.log);
  assert.ok(r.problems.some(p => p.includes("ended after")), r.log);
  assert.ok(r.problems.some(p => p.includes("cleanup:") && p.includes("ps")), r.log);
  assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0), { code: "ESRCH" });
});

test("a file past its time limit fails with what it was doing, its processes end, and the other files run", { skip: process.platform === "win32" && "requires POSIX process groups" }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gate-limit-"));
  const pids = join(dir.path, "pids");
  const sleeper = "setTimeout(() => {}, 60000)";
  // One child in the group of the test, one in a group of its own that ignores SIGTERM: only Linux can find that one when its parent has ended
  const start = `import { spawn } from "node:child_process"; import { appendFileSync } from "node:fs";
    const add = (code, detached) => appendFileSync(${JSON.stringify(pids)}, spawn(process.execPath, ["-e", code], { stdio: "inherit", detached: detached && process.platform === "linux" }).pid + "\\n");
    add(${JSON.stringify(sleeper)}, false); add('process.on("SIGTERM", () => {}); ${sleeper}', true);`;
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const files = {
    "waits.test.mjs": T + start + 'test("done", () => {}); test("outer", async t => { await t.test("inner", async () => { console.log("at step 7"); await new Promise(() => {}); }); });',
    "blocks.test.mjs": T + 'test("t", () => { for (;;); });',
    "leaks.test.mjs": T + start + 'test("t", () => {}); test("end", () => { setTimeout(() => process.exit(0), 100); });',
    "zlast.test.mjs": T + 'test("t", () => {});',
  };
  const detached = process.platform === "linux";
  if (detached) for (const name of ["independent", "sanitized"]) files[name + ".test.mjs"] = T + `
    import { spawn } from "node:child_process";
    import { appendFileSync } from "node:fs";
    test("passes", () => {
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(sleeper)}], { detached: true, stdio: "ignore", env: ${name === "sanitized" ? "{}" : "process.env"} });
      appendFileSync(${JSON.stringify(pids)}, child.pid + "\\n");
      child.unref();
    });`;
  const limitMs = 3000;
  const r = runFiles(files, { limitMs, workers: 2 });
  assert.equal(r.status, 1, r.log);
  assert.ok(r.results.some(x => x.file === "zlast.test.mjs" && x.success), r.log);
  const of = file => r.problems.filter(p => p.startsWith(file + ": ")).join();
  for (const file of ["waits.test.mjs", "blocks.test.mjs", "leaks.test.mjs"]) {
    const elapsed = /ended after (\d+\.\d+) s \(limit 3 s\)/.exec(of(file));
    assert.ok(elapsed && Number(elapsed[1]) * 1000 >= limitMs, r.log);
  }
  assert.match(of("waits.test.mjs"), /running: outer > inner; last output:$/, r.log);
  assert.match(r.log, /last output:\nat step 7\n/);
  if (detached) for (const name of ["independent", "sanitized"]) assert.match(of(name + ".test.mjs"), /surviving test process groups: \d+/, r.log);
  assert.equal(r.problems.length, detached ? 5 : 3, r.log);
  assert.deepEqual(r.reds, { "not-ended": detached ? 5 : 3 }, r.log);
  const started = readFileSync(pids, "utf8").trim().split("\n").map(Number);
  assert.equal(started.length, detached ? 6 : 4);
  // SIGKILL can have been sent before the last orphan has been reaped.
  const deadline = Date.now() + 5000;
  while (started.some(alive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(started.filter(alive), []);
});

// A process whose first thread has exited looks ended to `ps` (state Z), and nothing can reap it while another thread runs.
// A process that ends passes through this state.
test("the watcher waits for a child that is ending, not for one that stays", { skip: process.platform !== "linux" && "Linux only" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gate-ending-"));
  const source = join(dir.path, "ending.c"), program = join(dir.path, "ending");
  writeFileSync(source, `#include <pthread.h>
    #include <stdlib.h>
    #include <unistd.h>
    static void *stay(void *ms) { usleep(atoi(ms) * 1000); exit(0); }
    int main(int argc, char **argv) { pthread_t t; pthread_create(&t, NULL, stay, argv[1]); pthread_exit(NULL); }`);
  const built = spawnSync(process.env.CC ?? "cc", ["-pthread", "-o", program, source], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const leaves = ms => T + `import { spawn } from "node:child_process";
    test("leaves a child", async () => {
      spawn(${JSON.stringify(program)}, ["${ms}"], { stdio: "ignore" }).unref();
      await new Promise(done => setTimeout(done, 200));
    });`;
  const r = runFiles({ "ends.test.mjs": leaves(1500), "stays.test.mjs": leaves(9000) }, { limitMs: 30_000 });
  assert.equal(r.status, 1, r.log);
  assert.equal(r.problems.length, 1, r.log);
  assert.match(r.problems[0], /^stays\.test\.mjs: cleanup: cannot identify surviving test descendants: \d+ ending Z$/);
});

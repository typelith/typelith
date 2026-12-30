// lith:test in a program that runs out of work before its tests finish (Node's runner fails such a test too): it must exit
// non-zero, name the test and never print `ok` for it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";
import { writeDemoUiApp } from "../../compiler/test/support/macro-fixture.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const never = "() => new Promise<void>(() => {})";
const program = (names, body) => `import { ${names} } from "lith:test";\nexport function run() {\n${body}\n}\n`;

const sources = {
  "body": program("test, assert", `test("done", () => {}); test("wait", ${never}); test("sentinel", () => assert(false, "must fail"));`),
  "before": program("before, describe, test", `describe("group", () => { before(${never}); test("inside", () => {}); });`),
  "before-each": program("beforeEach, test", `beforeEach(${never}); test("guarded", () => {});`),
  "after-each": program("afterEach, test", `afterEach(${never}); test("cleaned", () => {});`),
  "after-each-throws": program("afterEach, assert, test", `afterEach(() => assert(false, "cleanup failed")); test("cleaned", () => {});`),
  "after": program("after, test", `after(${never}); test("last", () => {});`),
  "nested-cleanup": program("describe, test, assert, afterEach", `
    let dirty = false;
    afterEach(() => { dirty = false; });
    describe("inner", () => {
      afterEach(async () => { throw new Error("first cleanup"); });
      afterEach(() => { throw new Error("second cleanup"); });
      test("dirty", () => { dirty = true; throw new Error("body failed"); });
    });
    test("clean", () => assert(!dirty));`),
  "suite-cleanup": program("test, after", `
    test("fine", () => {});
    after(() => { throw new Error("first teardown"); });
    after(async () => { throw new Error("second teardown"); });
    after(() => console.log("finished"));`),
  "timers": program("afterEach, test", `
    afterEach(() => new Promise<void>(resolve => setTimeout(resolve, 5)));
    test("first", () => new Promise<void>(resolve => setTimeout(resolve, 20)));
    test("second", async () => { await Promise.resolve(); });`),
  "rejects": program("test", `test("bad", () => new Promise<void>((_, reject) => setTimeout(() => reject(new Error("rejected later")), 5)));`),
  "multiple": program("test, afterEach", `
    let n = 0;
    afterEach(() => { if (++n === 1) throw new Error("cleanup"); });
    test("both", () => { throw new TypeError("body"); });
    test("primitive", () => { throw undefined; });
    test("continued", () => {});`),
  "late": program("test", `test("early", () => {}); setTimeout(() => test("late", () => {}), 5);`),
  "handled-later": program("test", `
    test("late", async () => { await new Promise<void>(resolve => setTimeout(resolve, 5)); });
    setTimeout(() => console.log("program goes on"), 40);`),
};

for (const mode of ["dev", "release"]) describe(mode, () => {
  const cases = caseBinary(sources, { args: mode === "release" ? ["--release"] : [] });
  it("runs outer cleanup after inner failures and counts the test once", () => {
    const r = cases.spawn("nested-cleanup");
    assert.deepEqual([r.status, r.stdout], [1, "ok clean\n"]);
    assert.match(r.stderr, /not ok dirty.*body failed.*first cleanup.*second cleanup.*1 passed, 1 failed\n$/s);
  });
  it("reports every after failure even when all tests pass", () => {
    const r = cases.spawn("suite-cleanup");
    assert.deepEqual([r.status, r.stdout], [1, "ok fine\nfinished\n"]);
    assert.match(r.stderr, /first teardown.*second teardown/s);
  });
  it("counts a body and cleanup failure once and continues after a non-Error throw", () => {
    const r = cases.spawn("multiple");
    assert.deepEqual([r.status, r.signal, r.stdout], [1, null, "ok continued\n"]);
    assert.match(r.stderr, /^not ok both\nTypeError: body\n[\s\S]*Error: cleanup\n[\s\S]*not ok primitive\nundefined\n1 passed, 2 failed\n$/);
  });
  for (const [name, stdout, stderr] of [
    ["body", "ok done\n", /test "wait" did not finish/],
    ["before", "", /before hook of "group" did not finish/],
    ["before-each", "", /beforeEach hook of "guarded" did not finish/],
    ["after-each", "", /afterEach hook of "cleaned" did not finish/],
    ["after-each-throws", "", /cleanup failed/],
    ["after", "ok last\n", /after hook of the file did not finish/],
    ["late", "ok early\n", /"late" is registered after the tests around it finished/],
    ["rejects", "", /rejected later/],
  ]) it(`${name}: fails`, () => {
    const r = cases.spawn(name);
    assert.equal(r.stdout, stdout);
    assert.match(r.stderr, stderr);
    assert.deepEqual([r.status, r.signal], [1, null]);
  });
  for (const [name, stdout] of [["timers", "ok first\nok second\n"], ["handled-later", "ok late\nprogram goes on\n"]]) it(`${name}: passes`, () => {
    const r = cases.spawn(name);
    assert.deepEqual([r.stdout, r.stderr, r.status, r.signal], [stdout, "", 0, null]);
  });
});

describe("lith test", () => {
  function project(t, files, demo = false) {
    const dir = mkdtempSync(join(tmpdir(), "unfinished-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "package.json"), '{"name":"unfinished","type":"module"}');
    if (demo) writeDemoUiApp(dir, fileURLToPath(new URL("../../tsconfig/tsconfig.json", import.meta.url)));
    for (const [name, text] of Object.entries(files)) {
      if (text === null) mkdirSync(join(dir, name));
      else writeFileSync(join(dir, name), text);
    }
    return dir;
  }
  function suite(t, files, args = Object.keys(files), demo = false) {
    return spawnSync(nativeLith(), ["test", ...args], { cwd: project(t, files, demo), encoding: "utf8", timeout: 240000 });
  }
  const wait = `import { test } from "lith:test"; test("wait", ${never});`;
  const fine = 'import { test } from "lith:test"; test("fine", () => {});';
  const films = readFileSync(new URL("./fixtures/failing/films.test.ts", import.meta.url), "utf8");
  const screen = readFileSync(new URL("./fixtures/failing/screen.test.tsx", import.meta.url), "utf8");
  it("runs both extensions in a folder with the project's JSX settings and macros", t => {
    const r = suite(t, { "app/fine.test.ts": fine, "app/screen.test.tsx": screen }, ["app", "--jobs", "1"], true);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, "ok app/fine.test.ts: fine\n");
    assert.match(r.stderr, /^not ok app\/screen\.test\.tsx: screen\nError: screen: red/m);
    assert.ok(r.stderr.endsWith("Files 2 ran, 1 passed, 1 failed, 0 skipped | Tests 2 ran, 1 passed, 1 failed, 0 skipped\n"), r.stderr);
  });
  it("runs an explicit TSX once even when the folder also selects it", t => {
    const path = "app/screen.test.tsx";
    const r = suite(t, { [path]: screen.replace('label="red"', 'label="green"'), "app/other.test.ts": films }, [path, "app", "-f", "app/screen"], true);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "ok screen\n");
    assert.ok(r.stderr.endsWith("Files 1 ran, 1 passed, 0 failed, 1 skipped | Tests 1 ran, 1 passed, 0 failed, 0 skipped\n"), r.stderr);
  });
  it("names an empty folder", t => {
    const r = suite(t, { screens: null }, ["screens"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No matching test files in screens\nFiles 0 ran/);
  });
  it("rejects a filtered-out argument alongside a match", t => {
    const r = suite(t, { "fine.test.ts": fine, "other.test.tsx": fine }, ["fine.test.ts", "other.test.tsx", "-f", "fine"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /No matching test files in other\.test\.tsx/);
  });
  it("requires registration even when no file imports lith:test", t => {
    const r = suite(t, { "empty.test.tsx": "export const value = 42;" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /No tests registered in .*empty\.test\.tsx/);
    assert.ok(r.stderr.endsWith("Files 1 ran, 0 passed, 1 failed, 0 skipped | Tests 0 ran, 0 passed, 0 failed, 0 skipped\n"), r.stderr);
  });
  it("an empty describe fails its file even when a sibling passes", t => {
    const r = suite(t, { "empty.test.ts": 'import { describe } from "lith:test"; describe("empty", () => {});', "fine.test.ts": fine });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /No tests registered in .*empty\.test\.ts/);
    assert.equal(r.stdout, "ok fine.test.ts: fine\n");
  });
  for (const multi of [false, true]) it("folder continues after an async failure" + (multi ? " across worker batches" : ""), t => {
    const files = { "films.test.ts": films };
    if (multi) files["next.test.ts"] = fine;
    const r = suite(t, files, [".", "--jobs", "1"]);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, multi
      ? "start\nend\nok films.test.ts: first\nstart\nend\nstart\nend\nok films.test.ts: last\nfinish\nok next.test.ts: fine\n"
      : "start\nend\nok first\nstart\nend\nstart\nend\nok last\nfinish\n");
    assert.match(r.stderr, multi ? /^not ok films\.test\.ts: duplicate film\nConflict: conflict(?: \{)?$/m : /^not ok duplicate film\nConflict: conflict(?: \{)?$/m);
    assert.match(r.stderr, /code: 'E_CONFLICT'/);
    assert.match(r.stderr, /\[cause\]: 'duplicate title'/);
    if (process.platform === "linux" || process.platform === "darwin") {
      // As in Node the frames stand between the message and the fields, and only there.
      assert.match(r.stderr, /^Conflict: conflict\n    at \S+ \(films\.test\.ts:15:[1-9]\d*\)\n(?:    at .*\n)*    at .* \{\n  code:/m);
      assert.equal(r.stderr.split("films.test.ts:15:").length, 2, r.stderr);
    } else if (process.platform === "win32") {
      assert.match(r.stderr, /    in .*films\.test\.ts/);
    }
    assert.doesNotMatch(r.stderr, /Uncaught|Failed .*films\.test\.ts/);
    assert.ok(r.stderr.endsWith(multi
      ? "Files 2 ran, 1 passed, 1 failed, 0 skipped | Tests 4 ran, 3 passed, 1 failed, 0 skipped\n"
      : "Files 1 ran, 0 passed, 1 failed, 0 skipped | Tests 3 ran, 2 passed, 1 failed, 0 skipped\n"), r.stderr);
  });
  it("prints a finished test while the next one still runs", async t => {
    // The second test ends only when the first one's line has been seen here.
    const dir = project(t, { "live.test.ts": `import { existsSync } from "lith:fs"; import { test } from "lith:test"; test("first", () => {});
      test("second", async () => { while (!existsSync("seen")) await new Promise<void>(r => { setTimeout(r, 20); }); });` });
    const child = spawn(nativeLith(), ["test"], { cwd: dir, timeout: 240000 });
    let out = "", err = "";
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    child.stdout.setEncoding("utf8").on("data", text => { out += text; if (out.includes("ok first\n")) writeFileSync(join(dir, "seen"), ""); });
    const [status] = await once(child, "close");
    assert.deepEqual([status, out], [0, "ok first\nok second\n"], err);
  });
  const posixSignals = { skip: process.platform === "win32" && "Node terminates a Windows child without delivering a catchable signal" };
  it("reports a blocked Worker and forwards SIGTERM sent only to the CLI", posixSignals, async t => {
    const cwd = project(t, {
      "fast.test.ts": fine,
      "stuck.test.ts": `import { existsSync } from "lith:fs";
        import { sleepSync } from "lith:process";
        import { test } from "lith:test";
        test("blocked", () => {
          const until = performance.now() + 15000;
          while (!existsSync("go") && performance.now() < until) sleepSync(5);
        });`,
    });
    const child = spawn(nativeLith(), ["test", "--jobs", "2"], {
      cwd, timeout: 240000, env: { ...process.env, LITH_TEST_SLOW_MS: "200" },
    });
    const slow = "still running after 0.2 s: stuck.test.ts: blocked\n";
    let out = "", err = "", sent = false;
    function stop() {
      if (!sent && err.includes(slow) && out.includes("ok fast.test.ts: fine\n")) sent = child.kill("SIGTERM");
    }
    child.stdout.setEncoding("utf8").on("data", text => { out += text; stop(); });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; stop(); });
    // Release a Worker left behind by a CLI that failed to forward the signal.
    child.once("exit", () => writeFileSync(join(cwd, "go"), ""));
    const [status] = await once(child, "close");
    assert.equal(sent, true, err);
    assert.equal(status, 143, err);
    assert.equal(out, "ok fast.test.ts: fine\n");
    assert.deepEqual(err.match(/^still running .*\n/gm), [slow]);
    assert.match(err, /^stopped by SIGTERM while running: stuck\.test\.ts: blocked \(\d+ s\)$/m);
    assert.doesNotMatch(err, /while running: fast|^Files /m);
  });
  it("captures slow and interrupted hook output in --json", posixSignals, async t => {
    const cwd = project(t, { "hook.test.ts": `import { afterEach, test } from "lith:test";
      import { writeFileSync } from "lith:fs";
      import { sleepSync } from "lith:process";
      afterEach(() => { sleepSync(800); writeFileSync("ready", ""); sleepSync(5000); });
      test("cleanup", () => {});` });
    const child = spawn(nativeLith(), ["test", "--json"], {
      cwd, timeout: 240000, env: { ...process.env, LITH_TEST_SLOW_MS: "200" },
    });
    // The slow line is inside the packet, so the hook tells us when to interrupt.
    const watcher = watch(cwd, (_, name) => { if (name === "ready" && !child.killed) child.kill("SIGINT"); });
    t.after(() => watcher.close());
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", text => { out += text; });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    const [status] = await once(child, "close");
    assert.equal(status, 130, err);
    const packet = JSON.parse(out);
    assert.equal(packet.result.status, 130);
    assert.equal(packet.result.stdout, "");
    assert.match(packet.result.stderr, /^still running after 0\.2 s: hook\.test\.ts: cleanup\nstopped by SIGINT while running: hook\.test\.ts: cleanup \(\d+ s\)\n$/);
    assert.doesNotMatch(err, /still running|stopped by/);
  });
  it("says in --json what had passed before a signal, however much it is", posixSignals, async t => {
    const cwd = project(t, { "fast.test.ts": `import { test } from "lith:test";
      test("loud", () => { for (let i = 0; i < 4000; i++) console.log("line " + i + " " + "x".repeat(90)); });`,
    "stuck.test.ts": `import { test } from "lith:test";
      import { writeFileSync } from "lith:fs";
      test("blocked", async () => {
        await new Promise<void>(resolve => setTimeout(resolve, 1000));
        writeFileSync("ready", "");
        await new Promise<void>(resolve => setTimeout(resolve, 60000));
      });` });
    const child = spawn(nativeLith(), ["test", "--json"], { cwd, timeout: 240000 });
    const watcher = watch(cwd, (_, name) => { if (name === "ready" && !child.killed) child.kill("SIGTERM"); });
    t.after(() => watcher.close());
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", text => { out += text; });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    const [status] = await once(child, "close");
    assert.equal(status, 143, err);
    const { result } = JSON.parse(out);
    assert.equal(result.stdout.match(/^line /gm).length, 4000);
    assert.match(result.stdout, /^ok fast\.test\.ts: loud$/m);
    assert.match(result.stderr, /^stopped by SIGTERM while running: stuck\.test\.ts: blocked/m);
  });
  it("ends an interrupted benchmark with lith", posixSignals, async t => {
    const cwd = project(t, { "slow.bench.ts": `import { bench } from "lith:test";
      import { renameSync, writeFileSync } from "lith:fs";
      import { pid, sleepSync } from "lith:process";
      writeFileSync("pid.new", String(pid)); renameSync("pid.new", "pid");
      sleepSync(60000);
      bench("one", () => {});` });
    const child = spawn(nativeLith(), ["bench"], { cwd, timeout: 240000 });
    const watcher = watch(cwd, (_, name) => { if (name === "pid" && !child.killed) child.kill("SIGTERM"); });
    t.after(() => watcher.close());
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", text => { out += text; });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    const [status] = await once(child, "close");
    assert.deepEqual([status, out], [143, ""], err);
    assert.throws(() => process.kill(Number(readFileSync(join(cwd, "pid"), "utf8")), 0), { code: "ESRCH" });
  });
  /** Runs lith and sends it a SIGTERM once the program has written the file `ready`. */
  async function interrupted(t, cwd, args) {
    const child = spawn(nativeLith(), args, { cwd, timeout: 240000 });
    const watcher = watch(cwd, (_, name) => { if (name === "ready" && !child.killed) child.kill("SIGTERM"); });
    t.after(() => watcher.close());
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", text => { out += text; });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    const [status] = await once(child, "close");
    return { status, out, err };
  }
  // The second program takes the signal for its end, and lith is about to start the next sample
  for (const [what, end] of [["a benchmark", ""], ["a benchmark whose program ends well", 'onSignal("SIGTERM", () => exit(0));']]) it("says in --json that " + what + " was interrupted", posixSignals, async t => {
    const cwd = project(t, { "slow.bench.ts": `import { bench } from "lith:test";
      import { writeFileSync } from "lith:fs";
      import { exit, onSignal } from "lith:process";
      ${end}
      bench("one", () => {});
      setTimeout(() => writeFileSync("ready", ""), 0);
      setTimeout(() => {}, 60000);` });
    const { status, out, err } = await interrupted(t, cwd, ["bench", "--json"]);
    assert.equal(status, 143, err);
    const packet = JSON.parse(out);
    assert.deepEqual([packet.command, packet.status, packet.result.status, packet.result.benchmarks], ["bench", 143, 143, undefined]);
  });
  it("says in --json what an interrupted program had written", posixSignals, async t => {
    const cwd = project(t, { "main.ts": `import { writeFileSync } from "lith:fs";
      console.log("begun");
      writeFileSync("ready", "");
      setInterval(() => {}, 1000);` });
    const { status, out, err } = await interrupted(t, cwd, ["run", "main.ts", "--json"]);
    assert.equal(status, 143, err);
    const packet = JSON.parse(out);
    assert.deepEqual([packet.command, packet.status, packet.result.stdout], ["run", 143, "begun\n"]);
  });
  it("does not wait for the slow timer after a short test", async t => {
    const cwd = project(t, { "fast.test.ts": fine });
    const child = spawn(nativeLith(), ["test"], { cwd, timeout: 240000 });
    let out = "", err = "", finished;
    child.stdout.setEncoding("utf8").on("data", text => {
      out += text;
      if (out.includes("ok fine\n")) finished ??= performance.now();
    });
    child.stderr.setEncoding("utf8").on("data", text => { err += text; });
    const [status] = await once(child, "close");
    assert.deepEqual([status, out], [0, "ok fine\n"], err);
    assert.doesNotMatch(err, /still running/);
    assert.ok(performance.now() - finished < 15000, "the timer kept the suite alive");
  });
  it("keeps each parallel failure and its multiline diagnostic together", t => {
    const failing = name => `import { test } from "lith:test";
      test("fails", () => { throw new Error("${name}\\n".repeat(20000) + "end ${name}"); });`;
    const r = suite(t, { "left.test.ts": failing("left"), "right.test.ts": failing("right") }, ["--jobs", "2"]);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, "");
    for (const name of ["left", "right"]) {
      const block = "not ok " + name + ".test.ts: fails\nError: " + (name + "\n").repeat(20000) + "end " + name + "\n";
      assert.ok(r.stderr.includes(block), "missing or interleaved diagnostic for " + name);
    }
    assert.ok(r.stderr.endsWith("Files 2 ran, 0 passed, 2 failed, 0 skipped | Tests 2 ran, 0 passed, 2 failed, 0 skipped\n"));
  });
  it("one file", t => {
    const r = suite(t, { "wait.test.ts": wait + ' test("later", () => {});' });
    assert.match(r.stderr, /test "wait" did not finish/);
    assert.ok(r.stderr.endsWith("Tests 1 ran, 0 passed, 1 failed, 1 skipped\n"), r.stderr);
    assert.equal(r.status, 1);
  });
  it("does not count a failed after hook as a test", t => {
    const r = suite(t, { "wait.test.ts": `import { after, describe, test } from "lith:test";
      describe("group", () => { after(() => { throw new Error("teardown"); }); test("fine", () => {}); });
      test("wait", ${never}); test("later", () => {});` });
    assert.match(r.stderr, /teardown/);
    assert.ok(r.stderr.endsWith("Tests 3 ran, 1 passed, 2 failed, 1 skipped\n"), r.stderr);
    assert.equal(r.status, 1);
  });
  it("several files", t => {
    const r = suite(t, { "fine.test.ts": fine, "wait.test.ts": wait });
    assert.equal(r.stdout, "ok fine.test.ts: fine\n");
    assert.match(r.stderr, /test "wait" did not finish/);
    assert.match(r.stderr, /Failed .*wait\.test\.ts/);
    assert.equal(r.status, 1);
  });
});

// The limits of support/build-program.mjs, with a compiler of our own in place of `lith`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BUILD_LIMIT_MS, BuildTimeout, buildProgram, buildProgramAsync, runProgram } from "./support/build-program.mjs";

const support = join(import.meta.dirname, "support/build-program.mjs");
/** Starts a tool that hangs, as a linker would, and writes its pid. */
const hanging = `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
  console.error("frontend phase check: 5ms");
  const tool = spawn("sleep", ["600"], { stdio: "inherit" }); writeFileSync(process.argv.at(-1), String(tool.pid)); setInterval(() => {}, 1000);`;

function withFiles(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "lith-build-program-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return name => join(dir, name);
}

test("a build that hangs is ended with the tools it started, and the error says that it was the build", { skip: process.platform === "win32" }, t => {
  const path = withFiles(t, { "lith.mjs": hanging });
  assert.throws(() => buildProgram([path("pid")], { cli: [process.execPath, path("lith.mjs")], limitMs: 2000 }), error => {
    assert.ok(error instanceof BuildTimeout);
    assert.match(error.message, /the build \(not the program\) ran past its limit of 2 s; running: lith \(CPU [\d:.]+\), sleep \(CPU [\d:.]+\); last line: frontend phase check: 5ms; load \d+ on \d+ CPUs/);
    return true;
  });
  const tool = readFileSync(path("pid"), "utf8");
  assert.doesNotMatch(spawnSync("ps", ["-o", "stat=", "-p", tool], { encoding: "utf8" }).stdout, /^[^Z\s]/, "the tool is gone");
});

test("a slow build says so once, on the test's own stderr, and goes on", { skip: process.platform === "win32" }, t => {
  const path = withFiles(t, { "lith.mjs": `console.error("frontend phase check: 5ms"); setTimeout(() => console.log("built"), 3000);`,
    "caller.mjs": `import { buildProgram } from ${JSON.stringify(support)};
      process.stdout.write(buildProgram(["main.ts"], { cli: [process.execPath, process.argv[2]], limitMs: 60000, slowMs: 500 }));` });
  const { status, stdout, stderr } = spawnSync(process.execPath, [path("caller.mjs"), path("lith.mjs")], { encoding: "utf8" });
  assert.deepEqual([status, stdout], [0, "built\n"]);
  assert.equal(stderr.match(/slow build/g)?.length, 1, stderr);
  assert.match(stderr, /slow build: \d+ s so far, ended at 60 s; running: lith \(CPU [^)]+\); last line: frontend phase check: 5ms; load \d+ on \d+ CPUs(, [\d.]+ % of the time all waited for the disk)?; .*lith\.mjs build main\.ts/);
});

test("a build that fails is no timeout, and brings its status and its output", t => {
  const path = withFiles(t, { "lith.mjs": `console.log("out"); console.error("LITH-1: no"); process.exit(2);` });
  assert.throws(() => buildProgram([], { cli: [process.execPath, path("lith.mjs")] }), error => {
    assert.ok(!(error instanceof BuildTimeout));
    assert.deepEqual([error.status, error.stdout, error.stderr], [2, "out\n", "LITH-1: no\n"]);
    return true;
  });
});

test("a program that never ends is held to its own limit, not to the build's", t => {
  const path = withFiles(t, { "loop.mjs": "for (;;);" });
  const start = performance.now();
  assert.throws(() => runProgram(process.execPath, [path("loop.mjs")], { timeout: 1000, stdio: "pipe" }),
    { code: "ETIMEDOUT", message: /^the program \(not its build\) ran past its limit of 1 s/ });
  assert.ok(performance.now() - start < BUILD_LIMIT_MS / 10);
});

test("builds side by side do not wait for each other, and each brings its own result", async t => {
  const path = withFiles(t, { "lith.mjs": `import { existsSync, writeFileSync } from "node:fs"; const [, , , own, other, code] = process.argv;
    writeFileSync(own, ""); setInterval(() => { if (existsSync(other)) { console.log(own); process.exit(Number(code)); } }, 10);` });
  const build = (own, other, code) => buildProgramAsync([path(own), path(other), code], { cli: [process.execPath, path("lith.mjs")], limitMs: 60000 });
  const [good, bad] = await Promise.allSettled([build("a", "b", "0"), build("b", "a", "3")]);
  assert.equal(good.value, path("a") + "\n");
  assert.deepEqual([bad.reason.status, bad.reason.stdout], [3, path("b") + "\n"]);
});

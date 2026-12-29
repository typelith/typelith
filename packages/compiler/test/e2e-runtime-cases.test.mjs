// Programs that need something around them (files, an environment, a live pipe). One dev and one release binary; every run
// is a process of its own (support/case-binary.mjs).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bodyAsCase, caseBinary, mainAsCase } from "./support/case-binary.mjs";

const root = resolve(import.meta.dirname, "../../..");
const webBlob = readFileSync(join(import.meta.dirname, "fixtures/web-blob.ts"), "utf8");
const isoDates = join(root, "tests/intl/iso-date-style-combined.ts");
const stdoutWrite = readFileSync(join(import.meta.dirname, "fixtures/stdout-write.ts"), "utf8");

const systemRecords = `
import * as fs from "lith:fs";
import * as proc from "lith:process";

export async function run(): Promise<void> {
  fs.mkdirSync("dir");
  const watcher = fs.watch("dir");
  const pending = watcher.next();
  fs.writeFileSync("dir/雪", "ok");
  const event = await pending;
  watcher.close();
  if (event.done) throw new Error("missing change");
  console.log(event.value.filename, (await watcher.next()).done);
  const s = await fs.stat("dir/雪");
  console.log(s instanceof fs.Stats, s.isFile(), s.size, fs.statSync("dir").isDirectory());
  console.log((await fs.readdir("dir", { withFileTypes: true }))[0]!.name);
  console.log(await fs.stat("dir/雪/no", { throwIfNoEntry: false }) === undefined);
  try { await fs.stat("dir/missing"); } catch (e) { console.log((e as { code: string }).code); }
  const child = await proc.spawnAsync("sh", ["-c", "printf out; printf err >&2; exit 7"]);
  console.log(child.status, child.signal, child.stdout.join(","), child.stderr.join(","));
  const signal = proc.spawnSync("sh", ["-c", "kill -TERM $$"]);
  console.log(signal.status, signal.signal);
}
`;

const pipeTo = `
async function outcome(p: Promise<void>): Promise<string> {
  try { await p; return "fulfilled"; }
  catch (e) { return String(e); }
}

export async function run(): Promise<void> {
  const src = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  const dst = new WritableStream<number>({
    write() { return new Promise<void>((_, reject) => setTimeout(() => reject("last"), 0)); },
  });
  console.log("write", await outcome(src.pipeTo(dst, { preventClose: true })), src.locked, dst.locked);

  const ac = new AbortController();
  ac.signal.onabort = () => { throw "outer listener"; };
  const input = new ReadableStream<number>({ cancel(r) { console.log("cancel", r); } });
  const output = new WritableStream<number>({
    start(c) { c.signal.onabort = () => { throw "sink listener"; }; },
    abort(r) { console.log("abort", r); },
  });
  const result = outcome(input.pipeTo(output, { signal: ac.signal }));
  try { ac.abort("stop"); } catch (e) { console.log("escaped", e); }
  console.log("pipe", await result, input.locked, output.locked);
}
`;

const programs = {
  webBlob: mainAsCase(webBlob),
  isoDates: bodyAsCase(readFileSync(isoDates, "utf8")),
  systemRecords,
  pipeTo,
  consolePipe: bodyAsCase(readFileSync(join(import.meta.dirname, "fixtures/console-pipe.ts"), "utf8")),
  floodStdout: bodyAsCase('console.log("x".repeat(1 << 20));\nconsole.log("end");'),
  stdoutOrder: { "main.ts": 'export { stdoutOrder as run } from "./write.js";\n', "write.ts": stdoutWrite },
};
// The date formats need the languages the repository programs are built with, not the defaults.
const { lith } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packageJson = { lith: { locales: lith.locales } };
const binaries = {
  dev: caseBinary(programs, { packageJson, args: ["--dev", "--jobs", "4"] }),
  release: caseBinary(programs, { packageJson, args: ["--release", "--jobs", "4"] }),
};
const modes = Object.keys(binaries);

function workDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The same Web API calls on Node and Lith. File construction is Lith-specific, so its lazy contract is exercised
// separately with absent and sparse files.
test("Web Blob/File/FormData match Node and sliced disk responses read only their requested interval", (t) => {
  const cwd = workDir(t, "lith-web-blob-");
  const oracle = join(cwd, "oracle.ts");
  writeFileSync(oracle, webBlob.slice(webBlob.indexOf("async function web"), webBlob.indexOf("async function disk")) + "\nweb();\n");
  const web = execFileSync(process.execPath, [oracle], { cwd, encoding: "utf8" });
  assert.match(web, /^5 text\/plain AB中 中\n/);
  assert.match(web, /true true true true\n$/);
  const fd = openSync(join(cwd, "sparse.bin"), "w");
  try {
    assert.equal(writeSync(fd, "XtailY", 4294967302), 6);
  } finally {
    closeSync(fd);
  }
  for (const mode of modes) {
    rmSync(join(cwd, "late.txt"), { force: true });
    assert.equal(binaries[mode].run("webBlob", { cwd }),
      web + "late.txt true true 78\n4 tail\ntrue\nJS stream\n10 0123456789\n4 tail\n0123456789\n", mode);
  }
});

for (const mode of modes) {
  test(`ISO date styles and localized time match Node including parts and spacing (${mode})`, () => {
    assert.equal(binaries[mode].run("isoDates"), execFileSync(process.execPath, [isoDates], { encoding: "utf8" }));
  });
}

test("system records retain prototypes, owned windows and optional fields across collection", (t) => {
  for (const mode of modes) {
    const actual = binaries[mode].run("systemRecords", { cwd: workDir(t, "system-records-"), timeout: 30000,
      env: { ...process.env, LITH_GC_STRESS: "1", LITH_GC_VERIFY: "1" } });
    assert.equal(actual, "雪 true\ntrue true 2 true\n雪\ntrue\nENOENT\n7 null 111,117,116 101,114,114\nnull SIGTERM\n", mode);
  }
});

for (const mode of modes) {
  test(`pipeTo observes the final write and isolates abort listener exceptions (--${mode})`, () => {
    const run = binaries[mode].spawn("pipeTo", { timeout: 10000 });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split("\n").sort(), [
      "abort stop", "cancel stop", "pipe stop false false", "write last false false",
    ]);
    assert.match(run.stderr, /outer listener/);
    assert.match(run.stderr, /sink listener/);
  });
}

for (const mode of modes) {
  test(`piped output arrives while the producer is alive, a partial line of the byte writer too (${mode})`, async (t) => {
    const cwd = workDir(t, "lith-pipe-");
    const child = spawn(binaries[mode].exe("consolePipe"), ["consolePipe"], { cwd });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const closed = once(child, "close");
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    async function waitFor(predicate) {
      for (let i = 0; !predicate() && child.exitCode === null && i < 1000; i++) await delay(10);
      assert.ok(predicate(), JSON.stringify({ stdout, stderr }));
      assert.equal(child.exitCode, null);
    }
    await waitFor(() => stderr.includes("waiting\n"));
    // The write was over before the stderr marker: what it wrote is there, though its line has no end yet.
    await waitFor(() => stdout === "partial");
    writeFileSync(join(cwd, "continue"), "");
    await waitFor(() => stdout === "partial line\n");
    writeFileSync(join(cwd, "received"), "");
    assert.deepEqual(await closed, [0, null]);
    assert.equal(stdout, "partial line\ndone\n");
  });
}

for (const mode of modes) {
  test(`the byte writer and console.log keep the order of the calls (${mode})`, (t) => {
    const run = binaries[mode].spawn("stdoutOrder", { cwd: workDir(t, "lith-order-"), timeout: 30000, maxBuffer: 1 << 22 });
    assert.equal(run.status, 0, run.stderr);
    let expected = "start\n";
    for (let i = 0; i < 200; i++) expected += `w${i};l${i}\nx${i}\n`;
    assert.ok(run.stdout === expected + "y".repeat(300000) + "|last\n", `${run.stdout.length} bytes: ${run.stdout.slice(0, 200)}`);
  });
}

// A Node parent's own piped stdout is non-blocking, and a descriptor handed down past 0-2 stays that way.
for (const mode of modes) {
  test(`a non-blocking stdout with a slow reader loses nothing (${mode})`, { skip: process.platform === "win32" }, async (t) => {
    const script = `process.stdout; require("node:child_process").spawn("sh", ["-c", 'exec "$0" floodStdout >&3', process.argv[1]],
      { stdio: ["ignore", "ignore", "inherit", 1] }).on("exit", code => { process.exitCode = code; });`;
    const child = spawn(process.execPath, ["-e", script, binaries[mode].exe("floodStdout")], { cwd: workDir(t, "lith-flood-"), stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const closed = once(child, "close");
    await delay(500);
    let length = 0, tail = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { length += chunk.length; tail = (tail + chunk).slice(-5); });
    assert.deepEqual([(await closed)[0], length, tail], [0, (1 << 20) + 5, "\nend\n"]);
  });
}

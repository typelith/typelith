// A tuple that has grown, passed to a function (deviation #71). A program of the corpus has one expected output for both modes, and here
// they differ: a release build that inlines the call checks the argument against the whole tuple type, a real call does not.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildProgramAsync } from "./support/build-program.mjs";

const dir = mkdtempSync(join(tmpdir(), "lith-tuple-argument-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, "main.ts");
writeFileSync(file, `type Pair = [number, number];
const grown: Pair = [1, 2];
grown.push(3);
function read(): number { return grown.length; }
function pass(p: Pair): number { return p.length; }
function tried(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : "other"); }
}
tried("read", () => read());
tried("argument", () => pass(grown));
`);
async function run(mode) {
  const exe = join(dir, `app${mode}`);
  await buildProgramAsync([file, "-o", exe, mode], { cwd: dir });
  return execFileSync(exe, { encoding: "utf8", timeout: 60000 });
}

const inNode = "read 3\nargument 3\n";
test("Node passes the tuple on", () => {
  assert.equal(execFileSync(process.execPath, ["--no-warnings", file], { encoding: "utf8" }), inNode);
});
test("a development build gives what Node gives", async () => {
  assert.equal(await run("--dev"), inNode);
});
test("a release build throws a TypeError that can be caught where it inlines the call", async () => {
  assert.equal(await run("--release"), "read 3\nargument TypeError\n");
});

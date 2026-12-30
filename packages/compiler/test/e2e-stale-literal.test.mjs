// A literal type that a call made out of date and that leaves through an inferred result or type argument (deviation #67). A program of the
// corpus has one expected output for both modes, and here they differ: development checks for the literal, release has no check left.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildProgramAsync } from "./support/build-program.mjs";

const dir = mkdtempSync(join(tmpdir(), "lith-stale-literal-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, "main.ts");
writeFileSync(file, `type S = "idle" | "busy";
class C {
  s: S = "idle";
  go(): void { this.s = "busy"; }
  result() { this.s = "idle"; this.go(); return this.s; }
  argument(): string { this.s = "idle"; this.go(); return id(this.s); }
  annotated(): S { this.s = "idle"; this.go(); return this.s; }
}
function id<T>(x: T): T { return x; }
function tried(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : "other"); }
}
tried("result", () => new C().result());
tried("argument", () => new C().argument());
tried("annotated", () => new C().annotated());
`);
async function run(mode) {
  const exe = join(dir, `app${mode}`);
  await buildProgramAsync([file, "-o", exe, mode], { cwd: dir });
  return execFileSync(exe, { encoding: "utf8", timeout: 60000 });
}

const inNode = "result busy\nargument busy\nannotated busy\n";
test("Node gives the value of the declared type", () => {
  assert.equal(execFileSync(process.execPath, ["--no-warnings", file], { encoding: "utf8" }), inNode);
});
test("a development build throws a TypeError that can be caught, and an annotation avoids it", async () => {
  assert.equal(await run("--dev"), "result TypeError\nargument TypeError\nannotated busy\n");
});
test("a release build gives what Node gives", async () => {
  assert.equal(await run("--release"), inNode);
});

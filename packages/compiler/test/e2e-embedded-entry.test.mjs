// The executable and library share a cache. A library invocation must return
// through the caller even when the program exits inside a JS exception region.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildProgram } from "./support/build-program.mjs";

const cwd = resolve(import.meta.dirname, "../../..");

// Calls the program entry of a shared library, which exports nothing else.
function buildCaller(dir) {
  const harness = join(dir, "caller.c"), caller = join(dir, "caller");
  writeFileSync(harness, `#include <stdio.h>
#include <dlfcn.h>
int main(int argc, char **argv) {
  void *lib = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
  if (!lib) { fprintf(stderr, "%s", dlerror()); return 1; }
  int (*entry)(int, char **) = dlsym(lib, "lith_ts_main");
  if (!entry || dlsym(lib, "main") || dlsym(lib, "lithrt_main") || dlsym(lib, "lith_host_main")) return 2;
  printf("returned %d\\n", entry(argc, argv));
  return 0;
}`);
  execFileSync("cc", [harness, "-o", caller, "-ldl"]);
  return caller;
}

const build = (source, out, mode, form) =>
  buildProgram([mode, "--entry", form, source, "-o", out], { cwd });

test("embedded exit bypasses JS handlers and leaves the host alive", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-entry-"));
  const dir = tmp.path;
  const source = join(dir, "app.ts");
  writeFileSync(source, `import { exit } from "lith:process";
function stop() { exit(37); }
try { stop(); } catch { console.log("caught"); } finally { console.log("finally"); }
console.log("after");
`);
  const caller = buildCaller(dir);
  for (const mode of ["--dev", "--release"]) {
    for (const form of ["binary", "library"]) {
      const out = join(dir, form);
      build(source, out, mode, form);
      const binary = form === "binary";
      const run = spawnSync(binary ? out : caller, binary ? [] : [out], { encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, binary ? 37 : 0, `${mode} ${form}: ${run.error ?? run.stderr}`);
      assert.equal(run.stdout, binary ? "" : "returned 37\n");
      assert.equal(run.stderr, "");
    }
  }
});

test("the errors of a library in a foreign host have their frames", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-frames-"));
  const dir = tmp.path, source = join(dir, "app.ts"), out = join(dir, "library");
  writeFileSync(source, `function inner(): Error { return new Error("sync"); }
async function later(): Promise<Error> {
  await 1;
  return new Error("async");
}
async function outer(): Promise<Error> {
  const made = await later();
  return made;
}
console.log(inner().stack);
console.log((await outer()).stack);
`);
  const caller = buildCaller(dir);
  for (const mode of ["--dev", "--release"]) {
    build(source, out, mode, "library");
    const text = execFileSync(caller, [out], { encoding: "utf8", timeout: 30000 });
    assert.match(text, /^Error: sync\n    at inner \(.*app\.ts:1:\d+\)\n(?:    at .*app\.ts:10:\d+\)\n)/, mode);
    assert.match(text, /\nError: async\n    at later \(.*app\.ts:4:\d+\)\n    at async outer \(.*app\.ts:7:\d+\)\n/, mode);
    assert.doesNotMatch(text, /caller/, mode);
  }
});

test("a library links whatever its fields and methods are named", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-names-"));
  const dir = tmp.path;
  const source = join(dir, "app.ts"), out = join(dir, "library");
  // In a shared library lld takes what follows `@` in a symbol for its version.
  writeFileSync(source, `class Base { readonly [Symbol.toStringTag]: string = "Tag"; "a@b" = 1; "c@@d" = "two"; static "s@t" = 5; "m@n"(): number { return this["a@b"]; } }
class Child extends Base { "é \\"q\\"" = 3; get "g@h"(): number { return this["m@n"]() + 1; } }
function show(c: Child): void {
  c["a@b"] += 6;
  const m = c["m@n"];
  console.log(String(c), c["a@b"], c["c@@d"], c["é \\"q\\""], c["g@h"], Base["s@t"], m.call(c));
}
show(new Child());
`);
  const caller = buildCaller(dir);
  const node = execFileSync(process.execPath, ["--no-warnings", source], { encoding: "utf8" });
  for (const mode of ["--dev", "--release"]) {
    build(source, out, mode, "library");
    assert.equal(execFileSync(caller, [out], { encoding: "utf8", timeout: 30000 }), node + "returned 0\n", mode);
  }
});

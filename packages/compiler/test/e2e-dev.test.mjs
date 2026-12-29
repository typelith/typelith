import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// End-to-end test of the minimal dev chain: real checker → TIR → HIR → MIR₁ → MIRᵢ → .ll → libLLVM (ffi) → .o → lld + liblith.a → executable;
// its stdout is byte-identical to Node running the same source (type stripping), or to <name>.dev.expected where a sample has one.
// Needs: the native lith, libLLVM 23 (LITH_LIBLLVM / LITH_LLVM), clang + lld
// (the bin directory of LITH_LLVM or LITH_HOME/bin), liblith.a (LITH_LIBLITH_A, the LITH_HOME prefix, or target/<triple>/lith/liblith_prebuild.a).
// If any is missing the whole suite is skipped with "NOT RUN" naming it: no silent pass.
// std object files are reused within this file: the samples share a temporary tier0 L6 (key is .ll content + target + pipeline, a hit is byte-identical to recomputing,
// checked by the last test), so LLVM runs once per std unit. The frontend still compiles every sample from scratch (no shared frontend cache). LITH_CACHE_VERIFY=1 also recompares hits.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { nativeReachability } from "../src/driver/pipeline.ts";
import { buildDev } from "./support/build-dev.mjs";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const FIXTURES = join(HERE, "fixtures", "checker");
// the 7 samples of the first milestone, the frontend samples the dev backend covers, and all of test/fixtures/dev (one per new construct)
const SAMPLES = [
  ...["hello", "arith", "control", "letconst", "class", "template", "forof"],
  ...["nested-funcs", "tuple", "nullish", "param-defaults", "generic-class", "optchain", "super-prop", "tdz"],
].map((name) => join(FIXTURES, `${name}.ts`));
const DEV_DIR = join(HERE, "fixtures", "dev");
for (const f of readdirSync(DEV_DIR).filter((x) => x.endsWith(".ts")).sort()) SAMPLES.push(join(DEV_DIR, f));
// coroutine (m1-corosplit) and std samples (console formatting, error objects, timers)
// lith/: samples using `lith:*` platform modules (tsconfig lib includes "lith"); Node cannot run them, the expected output is always <name>.dev.expected
for (const dir of ["coro", "std", "lith"].map((d) => join(HERE, "fixtures", d))) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts")).sort()) SAMPLES.push(join(dir, f));
}

const tools = locateTools(LITH);

describe("dev chain: real checker → … → lld + liblith.a → run, output equals Node's", () => {
  if (tools.missing.length > 0) {
    it("NOT RUN: missing tools", (t) => {
      const msg = `NOT RUN: ${tools.missing.join("; ")}`;
      console.log(msg);
      t.skip(msg);
    });
    return;
  }

  let work;
  let llvm;
  let manifest;
  let allocator;
  let objCache;
  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-e2e-build-"));
    // L6 private to this file: deleted with work; the version entry only needs to be stable within this process (same libLLVM)
    objCache = openObjCache(createNodeDriverHost(), join(work, "tier0"), createHash("sha256").update(`e2e-dev L6 ${tools.libllvm}`).digest("hex"));
    ({ llvm, manifest, allocator } = openNativeTools(LITH, tools, work));
  });
  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  for (const file of SAMPLES) {
    const name = `${basename(dirname(file))}/${basename(file, ".ts")}`;
    it(`${name}.ts compiles, links and runs with the same output as Node`, async () => {
      // <name>.dev.expected wins when present (a type lie throws TypeError at the first mismatch while Node keeps going with JS semantics),
      // otherwise compare with Node's output
      const devExpected = file.replace(/\.ts$/, ".dev.expected");
      const expected = existsSync(devExpected)
        ? { status: 0, stdout: readFileSync(devExpected, "utf8"), stderr: "" }
        : spawnSync(process.execPath, ["--no-warnings", file], { encoding: "utf8" });
      assert.equal(expected.status, 0, `Node failed running ${name}.ts: ${expected.stderr}`);
      // the dev chain always compiles with std (stdClosure): console, exceptions and coroutine language items belong to std
      const platform = basename(dirname(file)) === "lith";
      if (platform) assert.ok(existsSync(devExpected), `${name}.ts  uses lith:* platform modules that Node cannot run: it needs ${basename(devExpected)}`);
      const out = await compileSource(readFileSync(file, "utf8"), { stdClosure: true, nativeReachability: nativeReachability(manifest.nativeFns) }, {}, undefined, platform ? ["esnext", "lith.web", "lith"] : undefined);
      const host = createNodeDriverHost();
      const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });
      const exe = join(work, name.replace("/", "-"));
      const result = await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, `${name.replace("/", "-")}.units`), output: exe, objCache });
      assert.ok(result.units.length >= 3);
      const run = spawnSync(exe, [], { encoding: "utf8" });
      assert.equal(run.status, 0, `exit code ${run.status}\nstderr: ${run.stderr}`);
      assert.equal(run.stdout, expected.stdout);
    });
  }

  it("hits in the shared L6 are byte-identical to a build without cache (checker/hello, all std units hit)", async () => {
    const file = join(FIXTURES, "hello.ts");
    const out = await compileSource(readFileSync(file, "utf8"), { stdClosure: true, nativeReachability: nativeReachability(manifest.nativeFns) });
    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });
    const fresh = await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, "hello-fresh.units"), output: join(work, "hello-fresh") });
    const hits0 = objCache.store.stats.obj.hits;
    const cached = await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, "hello-cached.units"), output: join(work, "hello-cached"), objCache });
    // every unit (std, this module, the program root) should hit: earlier samples compiled the same units of hello
    assert.equal(objCache.store.stats.obj.hits - hits0, cached.units.length);
    assert.equal(cached.objects.length, fresh.objects.length);
    for (let i = 0; i < fresh.objects.length; i++) assert.ok(readFileSync(cached.objects[i]).equals(readFileSync(fresh.objects[i])), `.o number ${i} differs`);
  });
});

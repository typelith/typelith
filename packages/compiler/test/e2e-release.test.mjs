import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// End-to-end regression of the release pipeline (mir/pipeline/release-pipeline.ts): each program in test/fixtures/release/ is built with both the dev and
// the release pipeline and run; both outputs must equal Node running the same source (or <name>.dev.expected when present).
// The fixtures cover three kinds of miscompile: a checked unbox hoisted out of a guarded or zero-iteration loop, a new preheader losing the try's handler block, and devirtualization bypassing parameter checks /
// taking a method as value swallowing the receiver check. release is compiled once more with the unified task pool (MIR on the main thread, LLVM in the pool) and every unit's .ll / .o must be byte-identical to serial.
// Needs the same tools as test/e2e-dev.test.mjs; if any is missing the suite is skipped with "NOT RUN".
// The dev build and the serial release build share a tier0 L6 private to this file (the key includes .ll content and pipeline; a hit is byte-identical), so LLVM runs once per std unit per pipeline;
// the pooled release build uses no cache: its byte comparison with serial is always two real compiles.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compileDevObjects } from "../src/driver/pipeline.ts";
import { buildDev } from "./support/build-dev.mjs";
import { TaskPool } from "../src/driver/workers/scheduler.ts";
import { createNodeWorkerHost } from "../../host-node/src/driver-pool.mjs";
import { link } from "../src/driver/toolchain/link.ts";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const DIR = join(HERE, "fixtures", "release");
const SAMPLES = readdirSync(DIR).filter((f) => f.endsWith(".ts")).sort().map((f) => join(DIR, f));

const tools = locateTools(LITH);

describe("release pipeline end to end: dev and release outputs equal Node's", () => {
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
  let pool;
  let objCache;
  before(() => {
    pool = TaskPool.open(createNodeWorkerHost(), { libllvm: tools.libllvm }, 2);
    work = mkdtempSync(join(tmpdir(), "lith-e2e-release-"));
    objCache = openObjCache(createNodeDriverHost(), join(work, "tier0"), createHash("sha256").update(`e2e-release L6 ${tools.libllvm}`).digest("hex"));
    ({ llvm, manifest, allocator } = openNativeTools(LITH, tools, work));
  });
  after(async () => {
    await pool?.close();
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** As buildDev, but the MIR stage goes through the release pipeline (the lowerMir seam of compileDevObjects). */
  async function buildRelease(frontend, host, toolchain, workDir, output, withPool) {
    const built = await compileDevObjects({ frontend, host, llvm, toolchain, manifest, workDir, llvmLevel: 2, lowerMir: releaseLowering(), pool: withPool ? pool : undefined, objCache: withPool ? undefined : objCache });
    await link(host, toolchain, built.objects, output, manifest.links);
    return built;
  }

  for (const file of SAMPLES) {
    const name = basename(file, ".ts");
    it(`release/${name}.ts: dev and release outputs equal Node's`, async () => {
      const devExpected = file.replace(/\.ts$/, ".dev.expected");
      const expected = existsSync(devExpected)
        ? { status: 0, stdout: readFileSync(devExpected, "utf8"), stderr: "" }
        : spawnSync(process.execPath, ["--no-warnings", file], { encoding: "utf8" });
      assert.equal(expected.status, 0, `Node failed running ${name}.ts: ${expected.stderr}`);
      const out = await compileSource(readFileSync(file, "utf8"), ({ stdClosure: true }));
      const host = createNodeDriverHost();
      const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });
      const devExe = join(work, `${name}-dev`);
      await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, `${name}.dev.units`), output: devExe, objCache });
      const relExe = join(work, `${name}-release`);
      const serial = await buildRelease(out, host, toolchain, join(work, `${name}.release.units`), relExe, false);
      // unified task pool: release MIR is serial on the main thread, the pool only runs LLVM; every unit's .ll and .o is byte-identical to serial. Compare unit by unit and report only the unit name:
      // never deepEqual the whole set of .o Buffers: on a difference assert computes a Myers diff of megabytes of bytes and memory grows to tens of GB
      const pooled = await buildRelease(out, host, toolchain, join(work, `${name}.release-pooled.units`), join(work, `${name}-release-pooled`), true);
      assert.deepEqual(pooled.units.map((u) => u.name), serial.units.map((u) => u.name));
      for (let i = 0; i < serial.units.length; i++) {
        const unit = serial.units[i].name;
        assert.ok(pooled.units[i].llText === serial.units[i].llText, `${unit}.ll: pooled differs from serial`);
        assert.ok(readFileSync(pooled.objects[i]).equals(readFileSync(serial.objects[i])), `${unit}.o: pooled differs from serial`);
      }
      for (const [mode, exe] of [["dev", devExe], ["release", relExe]]) {
        const run = spawnSync(exe, [], { encoding: "utf8" });
        assert.equal(run.status, 0, `${mode}: exit code ${run.status}\nstderr: ${run.stderr}`);
        assert.equal(run.stdout, expected.stdout, mode);
      }
    });
  }
});

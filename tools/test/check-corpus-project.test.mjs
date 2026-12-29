// Regression tests for the shared corpus suite-tsconfig / tier0-project resolver
// used by both check-corpus (tools/corpus/fe-worker.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { cacheVersions } from "../../packages/compiler/src/driver/cache/keys.ts";
import { sessionOptionsFingerprint } from "../../packages/compiler/src/driver/cache/frontend-store.ts";
import { ENTRY_PROJECT_DESCRIBE } from "../../packages/compiler/src/driver/project/entry-project.ts";
import { nodeCacheInputs } from "../../packages/host-node/src/cache-inputs.mjs";
import { discoverCases } from "../corpus/cases.mjs";
import { resolveCaseFrontendProject, resolveCaseTsconfig } from "../corpus/frontend.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TRACE = join(LITH, "tests", "trace");
const STD_ROOT = join(LITH, "packages", "std");
const DEFAULT_FFI_CASES = ["own/lith-ffi-addon", "own/lith-ffi-libc", "own/lith-ffi-spoof"];

test("check-corpus passes the FFI suite opt-in through discovery and worker IPC", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lith-check-corpus-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Run default and opted-in cases in the same worker with an initially empty tier0.
  const run = spawnSync(process.execPath, [
    "tools/corpus/check-corpus.mjs", "--filter", "lith-ffi", "--jobs", "1",
    "--cache-dir", join(dir, "cache"), "--out", dir,
  ], { cwd: LITH, encoding: "utf8" });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stdout + run.stderr);

  const reports = readdirSync(dir).filter((name) => name.endsWith(".json"));
  assert.equal(reports.length, 1);
  const results = JSON.parse(readFileSync(join(dir, reports[0]), "utf8"));
  assert.ok(results.every(r => r.outcome !== "crash"), run.stdout + run.stderr);
  const byName = new Map(results.map((r) => [r.name, r]));
  assert.equal(byName.get("own/lith-ffi-struct-abi/roundtrip")?.outcome, "ok");
  for (const name of DEFAULT_FFI_CASES) {
    assert.ok(byName.get(name)?.diags?.some((d) => d.code === "TSS0005"), name);
  }
});

test("resolveCaseTsconfig honours ffiLibrary suite tsconfig and keeps default-suite cases on @typelith/tsconfig", () => {
  const cases = discoverCases(TRACE);
  const byName = new Map(cases.map((c) => [c.name, c]));

  const roundtrip = byName.get("own/lith-ffi-struct-abi/roundtrip");
  assert.ok(roundtrip, "own/lith-ffi-struct-abi/roundtrip must be discovered");
  const cfgPath = resolveCaseTsconfig(roundtrip);
  assert.equal(cfgPath, join(TRACE, "own/lith-ffi-struct-abi/tsconfig.json"));
  assert.ok(existsSync(cfgPath), "suite tsconfig must exist");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  assert.ok(Array.isArray(cfg.compilerOptions?.lib) && cfg.compilerOptions.lib.includes("lith.ffi"));

  // Default-suite FFI reject fixtures must NOT inherit any custom tsconfig (nor tests/trace/tsconfig.json).
  for (const name of DEFAULT_FFI_CASES) {
    const c = byName.get(name);
    assert.ok(c, `${name} must be discovered`);
    assert.equal(resolveCaseTsconfig(c), undefined, `${name} must use default @typelith/tsconfig`);
  }

  // Synthetic jobs without ffiLibrary (e.g. ext-select probes) stay on default @typelith/tsconfig.
  assert.equal(resolveCaseTsconfig({ name: "synthetic", file: "/tmp/synthetic.ts" }), undefined);
  assert.equal(resolveCaseTsconfig(undefined), undefined);
});

test("resolveCaseFrontendProject isolates tier0 HIR cache versions per custom suite tsconfig", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lith-corpus-proj-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fakeChecker = join(dir, "lith");
  writeFileSync(fakeChecker, "fake-checker-binary");
  const suiteTsconfig = join(dir, "tsconfig.json");
  const suiteFfi = join(dir, "abi.c");
  writeFileSync(suiteFfi, "int f(void) { return 0; }\n");
  writeFileSync(suiteTsconfig, JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] },
  }));

  const options = { stdClosure: true };
  const defaultVersions = cacheVersions(nodeCacheInputs({
    checker: fakeChecker,
    libllvm: undefined,
    stdRoot: STD_ROOT,
    options: sessionOptionsFingerprint(options, ENTRY_PROJECT_DESCRIBE),
  }));

  // Without tier0: returns baseTsconfig and passes through defaultVersions untouched.
  const noCache = resolveCaseFrontendProject({
    caseInfo: { ffiLibrary: suiteFfi },
    tier0: undefined,
    defaultVersions,
    checker: fakeChecker,
    libllvm: undefined,
    stdRoot: STD_ROOT,
    options,
  });
  assert.equal(noCache.baseTsconfig, suiteTsconfig);
  assert.equal(noCache.versions, defaultVersions);

  // With tier0 on default case: reuses defaultVersions directly.
  const defaultCase = resolveCaseFrontendProject({
    caseInfo: { ffiLibrary: undefined },
    tier0: {},
    defaultVersions,
    checker: fakeChecker,
    libllvm: undefined,
    stdRoot: STD_ROOT,
    options,
  });
  assert.equal(defaultCase.baseTsconfig, undefined);
  assert.equal(defaultCase.versions, defaultVersions);

  // With tier0 on custom suite tsconfig: produces a distinct HIR version key.
  const customCase = resolveCaseFrontendProject({
    caseInfo: { ffiLibrary: suiteFfi },
    tier0: {},
    defaultVersions,
    checker: fakeChecker,
    libllvm: undefined,
    stdRoot: STD_ROOT,
    options,
  });
  assert.equal(customCase.baseTsconfig, suiteTsconfig);
  assert.notEqual(customCase.versions.hir, defaultVersions.hir);

  // Updating the suite tsconfig changes the HIR cache key.
  writeFileSync(suiteTsconfig, JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], strict: true },
  }));
  const updatedCase = resolveCaseFrontendProject({
    caseInfo: { ffiLibrary: suiteFfi },
    tier0: {},
    defaultVersions,
    checker: fakeChecker,
    libllvm: undefined,
    stdRoot: STD_ROOT,
    options,
  });
  assert.notEqual(updatedCase.versions.hir, customCase.versions.hir);
});

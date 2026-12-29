import { test } from "node:test";
import assert from "node:assert/strict";
import { exec } from "../lib/exec.mjs";
import { options } from "../lib/cli.mjs";

test("finite children drain pipes, expose spawn failures and enforce deadlines", async () => {
  const result = await exec(process.execPath, ["-e", "console.log('输出'); console.error(42); process.exitCode = 3"]);
  assert.equal(result.status, 3);
  assert.equal(result.stdout.trim(), "输出");
  assert.equal(result.stderr.trim(), "42");
  const missing = await exec(process.execPath + "-absent", []);
  assert.equal(missing.error.code, "ENOENT");
  assert.equal(missing.status, null);
  const timeout = await exec(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 50 });
  assert.equal(timeout.timedOut, true);
  assert.notEqual(timeout.status, 0);
});

test("strict options reject typos and missing values", () => {
  assert.equal(options(["--jobs=4"], ["jobs"]).jobs, "4");
  assert.equal(options(["--jobs", "-1"], ["jobs"]).jobs, "-1");
  assert.throws(() => options(["--jobs"], ["jobs"]));
  assert.throws(() => options(["--job"], ["jobs"]));
});

test("generator check compares bytes without writing stale or missing files", async () => {
  const { existsSync, mkdtempDisposableSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { emit } = await import("../lib/generated.mjs");
  using root = mkdtempDisposableSync(join(tmpdir(), "gen-check-"));
  const path = join(root.path, "nested", "output");
  assert.throws(() => emit(path, "abc", true), /stale/);
  assert.equal(existsSync(join(root.path, "nested")), false);
  assert.equal(emit(path, "abc", false), true);
  assert.equal(emit(path, Buffer.from("abc"), true), false);
  assert.throws(() => emit(path, "def", true), /stale/);
  assert.equal(readFileSync(path, "utf8"), "abc");
});

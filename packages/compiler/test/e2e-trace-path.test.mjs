import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { locateTools } from "./support/native-tools.mjs";

test("throw trace can use explicit archive and libLLVM with clang on PATH", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const tools = locateTools(root);
  assert.deepEqual(tools.missing, []);
  const env = {
    ...process.env, LITH_LIBLITH_A: tools.liblith, LITH_LIBLLVM: tools.libllvm,
    PATH: dirname(tools.clang) + delimiter + process.env.PATH,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.LITH_HOME;
  delete env.LITH_LLVM;
  const run = spawnSync(process.execPath, [
    "--import", "./packages/host-node/src/ts-loader.mjs", "--test", "--test-reporter=tap", "--test-name-pattern=without line tables",
    join(import.meta.dirname, "e2e-throw-trace.test.mjs"),
  ], { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^# pass 1\r?$/m, run.stdout);
});

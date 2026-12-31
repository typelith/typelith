import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { locateTools } from "./support/native-tools.mjs";

test("throw trace can use an explicit archive and an LLVM without its clang, with clang on PATH", t => {
  const root = resolve(import.meta.dirname, "../../..");
  const tools = locateTools(root);
  assert.deepEqual(tools.missing, []);
  const llvm = mkdtempSync(join(tmpdir(), "lith-llvm-"));
  t.after(() => rmSync(llvm, { recursive: true, force: true }));
  symlinkSync(dirname(realpathSync(tools.libllvm)), join(llvm, "lib"));
  const env = {
    ...process.env, LITH_LIBLITH_A: tools.liblith, LITH_LLVM: join(llvm, "bin"),
    PATH: dirname(tools.clang) + delimiter + process.env.PATH,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.LITH_HOME;
  const run = spawnSync(process.execPath, [
    "--import", "./packages/host-node/src/ts-loader.mjs", "--test", "--test-reporter=tap", "--test-name-pattern=without line tables",
    join(import.meta.dirname, "e2e-throw-trace.test.mjs"),
  ], { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^# pass 1\r?$/m, run.stdout);
});

// The SQLite open options reach the engine (e2e-open/main.ts), in dev and release, against the default archive.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const lith = resolve(import.meta.dirname, "../../..");
const EXPECTED = `missing SqlError connection
default delete 0
writer wal 250
during 0
second writer busy waited true
after 1
readonly other 8
TypeError @typelith/db/sqlite: a readonly connection cannot switch the file to WAL; set \`wal\` where the file is written
TypeError @typelith/db/sqlite: a readonly connection cannot migrate; open it for writing first
RangeError @typelith/db/sqlite: busyTimeoutMs must be an integer from 0 to 2147483647, not -1
RangeError @typelith/db/sqlite: busyTimeoutMs must be an integer from 0 to 2147483647, not 1.5
`;

for (const mode of ["dev", "release"]) {
  test(`WAL, the busy timeout and readonly reach SQLite (${mode})`, () => {
    const prefix = execFileSync(process.execPath, [join(lith, "tools/lith-native.mjs"), "prefix"], { cwd: lith, encoding: "utf8" }).trim();
    const dir = mkdtempSync(join(tmpdir(), "lith-db-open-"));
    try {
      cpSync(join(import.meta.dirname, "e2e-open"), dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "db-open", private: true, type: "module", dependencies: { "@typelith/db": `file:${join(lith, "packages/db")}` } }));
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(lith, "examples/tsconfig.base.json"), compilerOptions: { paths: {
        "@typelith/db": [join(lith, "packages/db/src/index.ts")],
        "@typelith/db/driver": [join(lith, "packages/db/src/drivers/driver-api.ts")],
        "@typelith/db/sqlite": [join(lith, "packages/db/src/sqlite/native.ts")],
      } }, files: ["main.ts"] }));
      const exe = join(dir, "app");
      buildProgram([`--${mode}`, "--project", join(dir, "tsconfig.json"), "-o", exe], { cwd: dir, env: { ...process.env, LITH_HOME: prefix } });
      const run = spawnSync(exe, [], { cwd: dir, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, EXPECTED);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

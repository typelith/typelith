// openPty of lith:process against a real shell (process/pty.ts, a native program).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const skip = process.platform === "win32" ? "bash and stty" : false;

test("a shell on a pseudo terminal: size, wide characters, jobs, closing", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "std-pty-"));
  try {
    const program = join(dir, "pty");
    copyFileSync(new URL("process/pty.ts", import.meta.url), join(dir, "main.ts")); // under packages/std it would be a std module
    copyFileSync(new URL("process/password-worker.ts", import.meta.url), join(dir, "password-worker.ts"));
    buildProgram([join(dir, "main.ts"), "-o", program]);
    const r = spawnSync(program, [], { encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH } });
    assert.deepEqual([r.status, r.signal], [0, null], r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(r.stdout, `password
terminal
resized
wide true
RangeError pty: columns must be an integer from 1 to 32767, not 0
Error spawn /no/such/program ENOENT
job true shell true
closed null SIGKILL job gone true
ended
bye 3
"\\u001b[31mx\\u001b[39m"
"x"
"x"
"x"
`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

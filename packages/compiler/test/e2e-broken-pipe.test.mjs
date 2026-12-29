// LX-01: the generated `main` skips Rust std's startup, which is what ignores SIGPIPE. Without that a write to a child or
// a pasting program that closed its pipe killed the whole program instead of failing with EPIPE.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildProgram } from "./support/build-program.mjs";

const root = resolve(import.meta.dirname, "../../..");
for (const mode of ["dev", "release"]) {
  test(`a closed pipe is an error, a closed console ends the program (${mode})`, { skip: process.platform === "win32" }, t => {
    const cwd = mkdtempSync(join(tmpdir(), "lith-epipe-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const exe = join(cwd, "program");
    buildProgram(["--" + mode, "packages/compiler/test/fixtures/broken-pipe.ts", "-o", exe], { cwd: root });

    const child = spawnSync(exe, ["child"], { encoding: "utf8", timeout: 30000 });
    assert.deepEqual([child.status, child.signal, child.stderr], [0, null, ""]);
    assert.equal(child.stdout, 'write failed: EPIPE\n["y\\n",""]\n');

    // `prog | head -n 1`: the program's own status (128 + SIGPIPE, as for any filter) on fd 3, its stderr on fd 2.
    for (const [kind, redirect] of [["log", ""], ["stream", ""], ["error", "2>&1 >/dev/null"]]) {
      const r = spawnSync("sh", ["-c", `{ "$0" ${kind} ${redirect}; echo $? >&3; } | head -n 1`, exe],
        { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe", "pipe"] });
      assert.equal(r.error, undefined, `${kind} does not end with its reader`);
      assert.deepEqual([r.stdout, r.stderr, r.output[3]], ["line\n", "", "141\n"], kind);
    }
  });
}

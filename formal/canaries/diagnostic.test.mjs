import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

for (const prefix of ["error: A.lean:1:2:", "A.lean:1:2: error:"]) {
  test("reject binds a reason to " + prefix, () => {
    const run = text => spawnSync("bash", ["-c", `
      tmp=$(mktemp -d)
      trap 'rm -rf "$tmp"' EXIT
      source canaries/lean.sh
      diagnostic() { printf '%s\\n' "$1"; return 1; }
      reject example "$1" '^wanted$' diagnostic "$2"
    `, "check", prefix, text], { cwd: new URL("../", import.meta.url), encoding: "utf8" });
    const control = run(prefix + " wrong\nwanted");
    assert.equal(control.status, 0, control.stdout);
    for (const next of ["error: B.lean:3:4:", "B.lean:3:4: warning:"]) {
      const split = run(prefix + " wrong\n" + next + "\nwanted");
      assert.equal(split.status, 1);
      assert.match(split.stdout, /FAIL: canary example expected rejection/);
    }
  });
}

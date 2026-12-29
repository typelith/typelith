// lith:process ends whole process trees and recognises what an earlier run left behind (process/tree.ts, a real program).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { groupEmptyWithin } from "../../compiler/test/support/process-group.mjs";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { setTimeout as delay } from "node:timers/promises";

const skip = process.platform === "win32" ? "bash and sleep" : false;
const dir = mkdtempSync(join(tmpdir(), "std-process-"));
const program = join(dir, process.platform === "win32" ? "tree.exe" : "tree");
before(() => {
  copyFileSync(new URL("process/tree.ts", import.meta.url), join(dir, "main.ts")); // under packages/std it would be a std module
  buildProgram([join(dir, "main.ts"), "-o", program]);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function run(...args) {
  return spawnSync(program, args, { encoding: "utf8", timeout: 60_000 });
}

/** Its stdout, once it has ended by itself and well. */
function output(...args) {
  const r = run(...args);
  assert.deepEqual([r.status, r.signal, r.stderr], [0, null, ""]);
  return r.stdout;
}

test("kill with tree ends grandchildren, also after the child itself ended", { skip }, () => {
  assert.equal(output("tree"), `child SIGKILL, grandchild alive true
grandchild gone true
TypeError kill: only a child spawned with { group: true } can be killed with its tree
TypeError spawn: \`group\` and \`detached\` exclude each other: a group may end with this program, a detached child outlives it
TypeError spawn: \`killOnParentExit\` requires \`group: true\`
identity true
reused false alive true
same true SIGTERM again false
none null null null
disposed true
`);
});

test("a later run ends the tree a crashed one left behind, and nothing else", { skip }, () => {
  const crashed = run("crash");
  assert.equal(crashed.signal, "SIGKILL");
  const left = crashed.stdout.trim();
  // the same pids with another start time: other processes
  const other = JSON.parse(left);
  for (const id of [other.child, other.grandchild]) id.started += "0";
  assert.equal(output(JSON.stringify(other)), "left false\nended false false\nagain false\n");
  assert.equal(output(left), "left true\nended true true\nagain false\n");
});

test("readPassword consumes just one line and never prompts on a pipe", () => {
  const r = spawnSync(program, ["password"], { input: " 密码😀 \r\nnext\n", encoding: "utf8", timeout: 10000 });
  assert.deepEqual([r.status, r.stderr, r.stdout.trim()], [0, "", '[" 密码😀 ","next"]']);
});

for (const mode of ["guarded", "orphan", "normal"]) {
  test(`killOnParentExit ends the group (${mode})`, async () => {
    const r = run(mode);
    const [leader, grandchild, running] = JSON.parse(r.stdout);
    assert.ok(leader > 1 && grandchild > 1);
    const windows = process.platform === "win32";
    const targets = windows ? [grandchild, leader] : [-leader];
    try {
      assert.equal(running, true);
      if (mode === "normal") assert.equal(r.status, 0);
      else if (windows) assert.notEqual(r.status, 0);
      else assert.equal(r.signal, "SIGKILL");
      if (windows) {
        const alive = pid => {
          try { process.kill(pid, 0); return true; } catch (e) { if (e.code !== "ESRCH") throw e; return false; }
        };
        for (let i = 0; i < 100 && targets.some(alive); ++i) await delay(50);
        assert.deepEqual(targets.filter(alive), []);
      } else {
        assert.deepEqual(await groupEmptyWithin(leader, 5000), []);
      }
    } catch (e) {
      for (const pid of targets) try { process.kill(pid, "SIGKILL"); } catch {}
      throw e;
    }
  });
}

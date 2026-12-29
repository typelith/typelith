// A build that fails is never a pass of corpus-run. A shell script stands in for `lith` and ends as the command line does for each way a
// build can fail (driver/cli.ts, driver/toolchain/link.ts).
import assert from "node:assert/strict";
import { chmodSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runJob } from "../corpus/program.mjs";

const skip = process.platform === "win32" && "Linux only (a shell script stands in for lith)";

/** What corpus-run records for one program, and for a shard that holds it, when `lith build` is `script`. */
async function outcomes(dir, script) {
  const bin = join(dir, "lith");
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  const file = join(dir, "main.ts"), expectedFile = join(dir, "main.expected");
  writeFileSync(file, "");
  writeFileSync(expectedFile, "");
  const c = { name: "fake/main", file, expectedFile, outcome: "ok", io: false, directives: { tz: null, maxVmMb: null }, timeoutMs: 10000 };
  const cfg = { lith: { bin, home: dir }, env: {}, tmpRoot: dir, repoRoot: dir };
  return {
    program: await runJob(cfg, c),
    shard: await runJob(cfg, { shard: true, name: "shard", file, marker: "#", cases: [c], timeoutMs: 10000 }),
  };
}

const fails = (line, status = 1) => `cat >&2 <<'END'\n${line}\nEND\nexit ${status}`;

describe("a failed build is not a pass", { skip }, () => {
  for (const [name, script, category] of [
    ["ICE", fails("lith: internal compiler error (ICE): a value has no register"), "ice"],
    ["LLVM", fails("lith: LLVM failed: invalid instruction"), "llvm"],
    ["link", fails("lith: link failed (ld.lld, exit code 1):\nld.lld: error: undefined symbol: lithrt_gone"), "link"],
    ["an unknown message", fails("lith: something new"), "fe-crash"],
    ["no message", "exit 1", "fe-crash"],
    ["a signal", "kill -SEGV $$", "backend-crash"],
    // No executable is left, so there is nothing to run.
    ["success without an executable", "exit 0", "wrong-exit"],
  ]) {
    it(name, async () => {
      using tmp = mkdtempDisposableSync(join(tmpdir(), "corpus-failure-"));
      const got = await outcomes(tmp.path, script);
      assert.equal(got.program.category, category, JSON.stringify(got.program));
      assert.equal(got.shard.shardFailed, true, JSON.stringify(got.shard));
      assert.equal(got.shard.items, undefined);
    });
  }
});

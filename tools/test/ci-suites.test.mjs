// What a job of the plan runs (tools/ci/suites.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { commands, run } from "../ci/suites.mjs";

test("each entry of a job is one run of the gate, in the order of the plan", () => {
  const job = { runs: [{ id: "a/x", shard: "" }, { id: "b/y", shard: "2/3" }] };
  assert.deepEqual(commands(job, "daily").map(({ args }) => args.join(" ")),
    ["tools/gates.mjs --tier daily --step a/x", "tools/gates.mjs --tier daily --step b/y --shard 2/3"]);
  assert.deepEqual(commands(job, "mr", "abc")[0].args, ["tools/gates.mjs", "--tier", "mr", "--changed", "abc", "--step", "a/x"]);
});

test("a run that ends without its SUITE line is red", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "ci-suites-"));
  const results = join(dir.path, "results");
  assert.equal(await run(["-e", "console.log('SUITE {}')"], results), undefined);
  assert.equal(await run(["-e", "console.log('PASS')"], results), "it ended without its SUITE line");
  assert.equal(await run(["-e", "console.log('SUITE {}'); process.exitCode = 1"], results), "exit code 1");
});

test("what a process printed before its end arrives, however slowly it is read", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "ci-end-"));
  const file = join(dir.path, "a.mjs");
  writeFileSync(file, `import { end } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../lib/end.mjs")).href)};
    process.stdout.write("x".repeat(1 << 20)); console.log("\\nSUITE {}"); await end(3);`);
  const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "inherit"] }), code = new Promise(done => child.on("close", done));
  let text = "";
  await delay(500);
  for await (const chunk of child.stdout) { text += chunk; await delay(5); }
  assert.deepEqual([await code, text.length, text.endsWith("\nSUITE {}\n")], [3, (1 << 20) + "\nSUITE {}\n".length, true]);
});

// What a job of the plan runs (tools/ci/suites.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { commands, run, summaryOf } from "../ci/suites.mjs";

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

test("the summary names the red tests with their error, or else the first error", () => {
  const red = n => `RED assertion a/b${n}.test.mjs "does it" 0.3 s [load 1-2, io 0-1 %]: not \`equal\``;
  assert.equal(summaryOf("a/b", "exit code 1", ["ok", red(1), "FAIL  a/b  3.0 s (exit code 1)"]), "**a/b is red**: 1 failure\n\n- `a/b1.test.mjs \"does it\": not 'equal'`\n");
  const many = summaryOf("a/b", "exit code 1", Array.from({ length: 12 }, (_, i) => red(i)));
  assert.equal(many.split("\n").filter(line => line.startsWith("- `")).length, 10);
  assert.match(many, /^\*\*a\/b is red\*\*: 12 failures\n[^]*- and 2 more/);
  assert.match(summaryOf("rust/x", "exit code 1", ["test one::two ... FAILED", "test three ... ok"]), /1 failure\n\n- `one::two`/);
  assert.match(summaryOf("c/d", "exit code 1", ["FAIL  own/x: stdout differs", "FAIL  c/d  3.0 s (CPU 1.0 s) (exit code 1)"]), /1 failure\n\n- `own\/x: stdout differs`/);
  assert.equal(summaryOf("e/f", "exit code 1", ["Compiling", "\u001b[31merror: package ID\u001b[0m", "error: other"]), "**e/f is red**: `error: package ID`\n\n");
  assert.equal(summaryOf("e/f", "exit code 1", ["nothing"]), "**e/f is red**: exit code 1\n\n");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createLane } from "../corpus/pool.mjs";
import { generate } from "./gen.mjs";

function worker(t) {
  const lane = createLane({
    worker: new URL("./oracle.mjs", import.meta.url), init: {}, execArgv: ["--no-warnings"],
    timeoutMs: 20000, onExit: () => "exit", onTimeout: () => "timeout",
  });
  t.after(() => lane.close());
  return (source, timeout) => lane.run({ source, file: "oracle.ts" }, timeout);
}

test("oracle drains promises and resets globals and prototypes, including after timeout", async t => {
  const run = worker(t);
  const a = await run('Object.prototype.x = 7; globalThis.y = 8; Promise.resolve().then(() => console.log("a", -0));');
  assert.equal(a.stdout, "a -0\n");
  assert.equal((await run("console.log(({}).x, globalThis.y)")).stdout, "undefined undefined\n");
  assert.equal(await run("for (;;) {}", 100), "timeout");
  assert.equal((await run('console.log("alive")')).stdout, "alive\n");
});

test("ordinary generated seeds match standalone Node byte for byte", async t => {
  const run = worker(t);
  for (const seed of [1, 2, 3, 5, 6, 7, 8, 213]) {
    const source = generate(seed).split("\n").map(l => l.split(" //@node: ").at(-1)).join("\n");
    assert.ok(!source.includes('"./w.ts"'));
    const node = spawnSync(process.execPath, ["--input-type=module-typescript"], { input: source });
    assert.equal(node.status, 0, node.stderr.toString());
    const result = await run(source);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, node.stdout.toString(), "decoded stdout for seed " + seed);
    assert.deepEqual(Buffer.from(result.stdout), node.stdout, "seed " + seed);
  }
});

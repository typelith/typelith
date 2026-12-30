// What a job of the plan runs (tools/ci/suites.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "../ci/suites.mjs";

test("each entry of a job is one run of the gate, in the order of the plan", () => {
  const job = { runs: [{ id: "a/x", shard: "" }, { id: "b/y", shard: "2/3" }] };
  assert.deepEqual(commands(job, "daily").map(({ args }) => args.join(" ")),
    ["tools/gates.mjs --tier daily --step a/x", "tools/gates.mjs --tier daily --step b/y --shard 2/3"]);
  assert.deepEqual(commands(job, "mr", "abc")[0].args, ["tools/gates.mjs", "--tier", "mr", "--changed", "abc", "--step", "a/x"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nodePlan } from "../gates/test-files.mjs";
import { parseShard, shardOf, timeWeights } from "../gates/shard.mjs";

test("the shards hold every item once, and the long ones are spread", () => {
  const times = { a: 900, b: 800, c: 100, d: 90, e: 80 };
  const items = ["e", "d", "c", "b", "a", "new"];
  const shards = [1, 2, 3].map(index => shardOf(items, timeWeights(times), { index, count: 3 }));
  assert.deepEqual(shards.flat().toSorted(), items.toSorted());
  assert.deepEqual(shards.map(s => s.filter(f => f === "a" || f === "b").length), [1, 1, 0]);
  // the split does not depend on the order the items are found in
  assert.deepEqual(shardOf(items.toReversed(), timeWeights(times), { index: 3, count: 3 }).toSorted(), shards[2].toSorted());
});

test("a shard outside 1..n is refused", () => {
  assert.deepEqual(parseShard("2/4"), { index: 2, count: 4 });
  for (const text of ["0/4", "5/4", "1", "1/0", "a/b", undefined]) assert.equal(parseShard(text), undefined, String(text));
});

test("the recorded times name most of the test files, so that the shards are even", () => {
  const root = resolve(import.meta.dirname, "../.."), times = JSON.parse(readFileSync(join(root, "tools/gates/test-times.json"), "utf8"));
  const plan = nodePlan(root), files = [...plan["node-tests"], ...plan["node-watch"], ...plan["node-serial"]];
  assert.ok(files.filter(file => file in times).length > files.length * 0.8);
});

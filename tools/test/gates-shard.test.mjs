import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nodePlan } from "../gates/test-files.mjs";
import { SUITES } from "../gates/catalogue.mjs";
import { parseShard, shardGroups, shardOf, timeWeights } from "../gates/shard.mjs";

test("the shards hold every item once, and the long ones are spread", () => {
  const times = { a: 900, b: 800, c: 100, d: 90, e: 80 };
  const items = ["e", "d", "c", "b", "a", "new"];
  const shards = [1, 2, 3].map(index => shardOf(items, timeWeights(times), { index, count: 3 }));
  assert.deepEqual(shards.flat().toSorted(), items.toSorted());
  assert.deepEqual(shards.map(s => s.filter(f => f === "a" || f === "b").length), [1, 1, 0]);
  // the split does not depend on the order the items are found in
  assert.deepEqual(shardOf(items.toReversed(), timeWeights(times), { index: 3, count: 3 }).toSorted(), shards[2].toSorted());
});

test("every shard of the node tests computes the same split, with no file twice or left out", () => {
  const names = Array.from({ length: 30 }, (_, i) => "f" + i);
  const weight = name => (Number(name.slice(1)) * 37) % 101 + 1;
  const groups = order => [{ files: order(names.slice(0, 20)) }, { files: order(names.slice(20, 27)) }, { files: order(names.slice(27)), alone: true }];
  const split = order => [1, 2, 3, 4].map(index => shardGroups(groups(order), weight, { index, count: 4 }).toSorted());
  const shards = split(files => files);
  assert.deepEqual(shards.flat().toSorted(), names.toSorted());
  assert.deepEqual(split(files => files.toReversed()), shards);
});

test("a shard is judged by how long it runs, not by the sum of its files", () => {
  // the sums alone would put b and the watch file c on one machine, which then runs them one after the other
  const times = { a: 100, b: 95, c: 90 };
  const shard = index => shardGroups([{ files: ["a", "b"] }, { files: ["c"] }], timeWeights(times), { index, count: 2 }).toSorted();
  assert.deepEqual([shard(1), shard(2)].toSorted(), [["a", "b"], ["c"]]);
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

test("the gates take a shard of every suite that the catalogue splits", () => {
  const split = SUITES.filter(suite => suite.shards > 1);
  for (const { id, shards } of [...split, { id: "compiler/bootstrap", shards: 2 }]) {
    const run = spawnSync(process.execPath, ["--no-warnings", "tools/gates.mjs", "--tier", "daily", "--step", id, "--shard", `2/${shards}`, "--explain"], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8" });
    assert.equal(run.status === 0, split.some(suite => suite.id === id), `${id}: ${run.stdout}${run.stderr}`);
  }
});

// Run manually. No builds, no seed loop, no queue or gate registration.
import test from "node:test";
import assert from "node:assert/strict";
import { minimize, options } from "./launch.mjs";

test("count and inclusive range refer to the same zero-based seeds", () => {
  const parse = (...args) => options({}, args);
  assert.deepEqual(parse("--seeds", "3"), parse("--seeds", "0..2"));
  assert.equal(parse("--seeds", "0..0").last, 0);
  assert.equal(parse("--duration", "1").last, 0xffffffff);
  for (const invalid of ["0", "2..1", "-1", "1e3", "4294967297", "1..", "1.1"])
    assert.throws(() => parse("--seeds", invalid));
  for (const key of ["--duration", "--jobs"]) {
    for (const invalid of ["0", "-1", "NaN", "Infinity"]) assert.throws(() => parse(key, invalid));
    assert.throws(() => parse(key));
  }
});

test("reduction retains interacting lines, even if neither fails alone", async () => {
  const items = ["a", "b", "c", "d", "e", "f", "g"];
  assert.deepEqual(await minimize(items, async rest => rest.includes("a") && rest.includes("g")), ["a", "g"]);
  assert.deepEqual(await minimize(items, async () => false), items);
  assert.deepEqual(await minimize(items, async () => true), []);
});

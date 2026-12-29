import assert from "node:assert/strict";
import test from "node:test";

import {
  WATCH_FUNCTION_COUNT,
  summarizeStats,
  watchFixtureSource,
} from "../bench.mjs";

test("watchFixtureSource generates 200-function workload matching e2e-watch-bench", () => {
  const src = watchFixtureSource(42);
  const fnMatches = src.match(/^function \w+\(/gm) ?? [];
  assert.equal(fnMatches.length, WATCH_FUNCTION_COUNT);
  assert.equal(WATCH_FUNCTION_COUNT, 200);
  assert.match(src, /class Counter \{ x = 0; \}/);
  assert.match(src, /function value\(\) \{ return 42; \}/);
  assert.match(src, /setInterval\(\(\) => \{/);
  assert.match(src, /console\.error\("observed=" \+ n\)/);
});

test("summarizeStats computes p50, p95, min, max, mean", () => {
  const samples = Array.from({ length: 20 }, (_, i) => (i + 1) * 10); // 10..200
  const s = summarizeStats(samples);
  assert.equal(s.count, 20);
  assert.equal(s.p50, 105);
  assert.equal(s.p95, 190);
  assert.equal(s.min, 10);
  assert.equal(s.max, 200);
  assert.equal(s.mean, 105);
  assert.equal(summarizeStats([]), undefined);
});

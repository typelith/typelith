import assert from "node:assert/strict";
import test from "node:test";
import { buildParallelism } from "../build/build-parallelism.mjs";

test("release requests pooled builds within the budget, including filtered and serial runs", () => {
  for (const budget of [1, 2, 3, 4, 5, 8, 16, 64, 72]) {
    for (const count of [1, 2, 24, 68]) {
      const { workers, threads } = buildParallelism(count, budget, { release: true });
      assert.ok(workers >= 1 && workers <= Math.min(count, 8));
      assert.ok(threads >= Math.min(2, budget));
      assert.ok(workers * threads <= budget);
    }
  }
  assert.deepEqual(buildParallelism(24, 8, { release: true }), { workers: 4, threads: 2 });
  assert.deepEqual(buildParallelism(1, 4, { release: true }), { workers: 1, threads: 4 });
});

test("dev fanout and explicit suite and compiler counts", () => {
  assert.deepEqual(buildParallelism(68, 4, { jobs: 8, buildJobs: 8 }), { workers: 4, threads: 1 });
  assert.deepEqual(buildParallelism(68, 4, { release: false }), { workers: 4, threads: 1 });
  assert.deepEqual(buildParallelism(68, 4, { release: true, jobs: 4 }), { workers: 4, threads: 1 });
  assert.deepEqual(buildParallelism(68, 8, { buildJobs: 4 }), { workers: 2, threads: 4 });
  assert.deepEqual(buildParallelism(68, 8, { jobs: 2, buildJobs: 1 }), { workers: 2, threads: 1 });
});

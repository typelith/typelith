import assert from "node:assert/strict";
import { test } from "node:test";

import { frameOf, resources, spread } from "./metrics.mjs";
import { random, step } from "./ops.mjs";

const view = { width: 800, height: 600, targets: [
  { x: 10, y: 10, w: 40, h: 20, role: "push button", name: "退出" },
  { x: 100, y: 10, w: 40, h: 20, role: "push button", name: "新建" },
] };
const run = (seed, can) => {
  const rng = random(seed);
  return Array.from({ length: 3000 }, () => step(rng, view, { can }));
};

test("a seed gives its sequence again, and nothing clicks what would end the app", () => {
  assert.deepEqual(run(7), run(7));
  assert.notDeepEqual(run(7), run(8));
  for (const op of run(7)) {
    if (["click", "burst", "context", "drag"].includes(op.kind)) assert.ok(!(op.x >= 10 && op.x < 50 && op.y >= 10 && op.y < 30), JSON.stringify(op));
  }
  assert.ok(run(7).some(op => op.kind === "cover"));
  assert.ok(!run(7, { cover: false }).some(op => op.kind === "cover"));
});

test("frames, stalls and memory are summed up", () => {
  assert.deepEqual(frameOf("perf frame 4 comp 95152us total 95157us gap 16841us wait 0us"), { frame: 4, ms: 95.157, gapMs: 16.841 });
  assert.deepEqual(spread([1, 2, 3, 200]), { count: 4, median: 3, p99: 200, max: 200, over100ms: 1 });
  const series = Array.from({ length: 121 }, (_, t) => ({ t, rssKB: 102400 + t * 1024, cpuMs: t * 100 }));
  const summary = resources(series);
  assert.equal(summary.rssLateSlopeMBPerMin, 60);
  assert.equal(summary.cpuPercent, 10);
});

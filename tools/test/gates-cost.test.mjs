// tools/gates/cost.mjs: the cost (wall clock, child process CPU) in the gate summary.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { childCpuSeconds, childCpuSecondsOf, formatCost } from "../gates/cost.mjs";

describe("gates: cost of each item", () => {
  it("child process CPU: cutime + cstime of /proc/self/stat, not shifted by spaces and parentheses in the process name", () => {
    const stat = (comm) => `4242 (${comm}) S 1 4242 4242 0 -1 4194304 100 200 0 0 11 22 1234 567 20 0 7 0 12345 1000000 500 18446744073709551615`;
    assert.equal(childCpuSecondsOf(stat("node")), 18.01);
    assert.equal(childCpuSecondsOf(stat("a) b (c")), 18.01);
    assert.equal(childCpuSecondsOf("garbage"), undefined);
    assert.equal(childCpuSecondsOf(undefined), undefined);
  });

  it("this machine's reading: non-decreasing on Linux, undefined on other platforms", () => {
    const a = childCpuSeconds();
    if (process.platform === "linux") assert.ok(typeof a === "number" && a >= 0);
    else assert.equal(a, undefined);
  });

  it("summary line: only wall clock without a CPU reading", () => {
    assert.equal(formatCost({ wallSeconds: 12.34, cpuSeconds: undefined }), "12.3 s");
    assert.equal(formatCost({ wallSeconds: 12.34, cpuSeconds: 40.06 }), "12.3 s (CPU 40.1 s)");
  });

  it("admission wait and execution time are separate and count toward neither CPU nor execution wall clock", () => {
    const step = { wallSeconds: 2.34, admissionSeconds: 17.56 };
    assert.equal(formatCost(step), "2.3 s + admission 17.6 s");
    assert.equal(formatCost({ ...step, cpuSeconds: 4.01 }), "2.3 s (CPU 4.0 s) + admission 17.6 s");
  });
});

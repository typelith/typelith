import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { stepAdmission } from "../gates/admission.mjs";
import { atWidth, needsLith } from "../gates/node-prepare.mjs";

test("what is built before the first test file has the whole width of the step, and the files keep one job each", () => {
  const { workers } = stepAdmission("node-tests", { budget: 12 });
  const jobs = () => spawnSync(process.execPath, ["-p", "[process.env.CARGO_BUILD_JOBS, process.env.LITH_MAX_JOBS].join()"], { encoding: "utf8" }).stdout.trim();
  const before = [process.env.CARGO_BUILD_JOBS, process.env.LITH_MAX_JOBS];
  Object.assign(process.env, { CARGO_BUILD_JOBS: "1", LITH_MAX_JOBS: "1" }); // as the lease of the step leaves them
  try {
    assert.equal(atWidth(workers, jobs), "12,12");
    assert.equal(jobs(), "1,1");
    assert.throws(() => atWidth(workers, () => { throw Error("red build"); }), /red build/);
    assert.equal(jobs(), "1,1");
  } finally {
    for (const [i, name] of ["CARGO_BUILD_JOBS", "LITH_MAX_JOBS"].entries()) {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    }
  }
});

test("lith is built for the files of a suite that needs it, and for no other", () => {
  assert.equal(needsLith(["packages/compiler/test/driver-shards.test.mjs"]), true);
  assert.equal(needsLith([]), false);
  assert.equal(needsLith(["formal/canaries/stamp.test.mjs"]), false);
});

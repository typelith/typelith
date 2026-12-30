import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { atWidth } from "../gates/suites/shared.mjs";

test("what is built before the first test file has the whole width of the suite, and the files keep one job each", () => {
  const jobs = () => spawnSync(process.execPath, ["-p", "[process.env.CARGO_BUILD_JOBS, process.env.LITH_MAX_JOBS].join()"], { encoding: "utf8" }).stdout.trim();
  const before = [process.env.CARGO_BUILD_JOBS, process.env.LITH_MAX_JOBS];
  Object.assign(process.env, { CARGO_BUILD_JOBS: "1", LITH_MAX_JOBS: "1" }); // as the lease of the suite leaves them
  try {
    assert.equal(atWidth(12, jobs), "12,12");
    assert.equal(jobs(), "1,1");
    assert.throws(() => atWidth(12, () => { throw Error("red build"); }), /red build/);
    assert.equal(jobs(), "1,1");
  } finally {
    for (const [i, name] of ["CARGO_BUILD_JOBS", "LITH_MAX_JOBS"].entries()) {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    }
  }
});

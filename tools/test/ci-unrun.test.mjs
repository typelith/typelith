import assert from "node:assert/strict";
import { test } from "node:test";

import { unrun } from "../ci/unrun.mjs";

test("a file is listed when no job of any platform ran a test of it, with every reason given", () => {
  const result = (file, tests, skipped) => "RESULT " + JSON.stringify({ file, success: true, ms: 1, tests, skipped });
  const linux = ["RESULT temporal/calendar release 0", result("a.test.mjs", 2, 2), "NOT-RUN environment all/2 a.test.mjs: NOT RUN: no sway", result("b.test.mjs", 1, 1), "NOT-RUN platform all/1 b.test.mjs: requires macOS"];
  const mac = [result("a.test.mjs", 2, 2), "NOT-RUN platform all/2 a.test.mjs: Linux only", result("b.test.mjs", 1, 0)];
  assert.deepEqual([...unrun(["a.test.mjs", "b.test.mjs", "c.test.mjs"], [linux.join("\n"), mac.join("\n")])],
    [["Linux only | NOT RUN: no sway", ["a.test.mjs"]], ["no job ran it", ["c.test.mjs"]]]);
});

test("the files of a suite that runs them in a script of its own count as run when the suite passed", () => {
  const suite = state => 'SUITE {"id":"lean/proofs","state":"' + state + '","seconds":1}';
  const left = state => [...unrun(["formal/a.test.mjs"], [suite(state)], { "lean/proofs": ["formal/a.test.mjs"] }).values()].flat();
  assert.deepEqual(left("PASS"), []);
  for (const state of ["FAIL", "NOT RUN"]) assert.deepEqual(left(state), ["formal/a.test.mjs"]);
});

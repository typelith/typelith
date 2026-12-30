import assert from "node:assert/strict";
import { test } from "node:test";

import { unrun } from "../ci/unrun.mjs";

test("a file is listed when no job of any platform ran a test of it, with every reason given", () => {
  const result = (file, tests, skipped) => "RESULT " + JSON.stringify({ file, success: true, ms: 1, tests, skipped });
  const linux = [result("a.test.mjs", 2, 2), "NOT-RUN environment all/2 a.test.mjs: NOT RUN: no sway", result("b.test.mjs", 1, 1), "NOT-RUN platform all/1 b.test.mjs: requires macOS"];
  const mac = [result("a.test.mjs", 2, 2), "NOT-RUN platform all/2 a.test.mjs: Linux only", result("b.test.mjs", 1, 0)];
  assert.deepEqual([...unrun(["a.test.mjs", "b.test.mjs", "c.test.mjs"], [linux.join("\n"), mac.join("\n")])],
    [["Linux only | NOT RUN: no sway", ["a.test.mjs"]], ["no job ran it", ["c.test.mjs"]]]);
});

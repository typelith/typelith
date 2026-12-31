// What is made of finished runs: the recorded times, and what pull requests left out of a suite that is red now.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { timesOf } from "../ci/times.mjs";
import { nodePlan } from "../gates/test-files.mjs";
import { leftOutBy, nameOf } from "../ci/unselected.mjs";

const suite = (id, seconds, state = "PASS") => `SUITE ${JSON.stringify({ id, state, seconds })}`;
const file = (name, ms, more = {}) => `RESULT ${JSON.stringify({ file: name, success: true, ms, tests: 2, skipped: 0, ...more })}`;

test("what did not run or was red keeps its old number", () => {
  const outputs = [[suite("a/a", 30.4), file("x.test.mjs", 1234)].join("\n"), suite("c/c", 7, "FAIL"), suite("d/d", 1, "NOT RUN"), suite("e/e", 9),
    file("y.test.mjs", 5, { skipped: 2 }), file("gone.test.mjs", 5)];
  const old = { "a/a": 1, "b/b": 50, "c/c": 70, "gone/gone": 3, "x.test.mjs": 9, "y.test.mjs": 8 };
  assert.deepEqual(timesOf(outputs, old, { ids: ["e/e", "a/a", "b/b", "c/c", "d/d"], files: ["y.test.mjs", "x.test.mjs", "new.test.mjs"] }),
    { "a/a": 30, "b/b": 50, "c/c": 70, "e/e": 9, "x.test.mjs": 1.2, "y.test.mjs": 8 });
});

test("the recorded times name most of the test files, so that the plan can tell a short job", () => {
  const root = resolve(import.meta.dirname, "../.."), times = JSON.parse(readFileSync(join(root, "tools/gates/test-times.json"), "utf8")), files = Object.values(nodePlan(root)).flat();
  assert.ok(files.filter(file => file in times).length > files.length * 0.8);
});

test("a pull request is named by the message of its merge", () => {
  assert.deepEqual(["Merge pull request #7 from o/topic\n\nText (#3)", "Text (#12)", "Text"].map(message => nameOf(message, "0123456789abcdef")), ["#7", "#12", "0123456789"]);
});

test("a suite that a pull request ran in full gives no line", () => {
  const step = (run, files) => [{ id: "a/a", run, files, ...(files && { all: ["x", "y"] }) }];
  assert.equal(leftOutBy("#7", "a/a", step(true), step(true)), undefined);
  assert.equal(leftOutBy("#7", "a/a", step(true, ["x", "y"]), step(true, ["x", "y"])), undefined);
  assert.equal(leftOutBy("#7", "a/a", step(false), step(false)), "a/a: not selected in #7");
  assert.equal(leftOutBy("#7", "a/a", step(true, ["x"]), step(true, ["x"])), "a/a: #7 ran 1 of 2 files");
  assert.match(leftOutBy("#7", "a/a", step(true), step(false)), /left it out if its build showed no difference/);
  assert.match(leftOutBy("#7", "a/a", [], []), /did not have this suite/);
});

test("the gates say of each suite how it ended and how long it took", () => {
  const root = resolve(import.meta.dirname, "../.."), out = execFileSync(process.execPath, ["--no-warnings", "tools/gates.mjs", "--tier", "mr", "--step", "check/file-size"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const { seconds, ...said } = JSON.parse(/^SUITE (.*)$/m.exec(out)[1]);
  assert.deepEqual(said, { id: "check/file-size", state: "PASS" });
  assert.ok(seconds > 0);
});

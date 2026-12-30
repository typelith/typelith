// When the daily run has something to do, and what it says of a red one (tools/ci/daily.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { moved, redSuites, reportOf } from "../ci/daily.mjs";

test("a run by the schedule does nothing when main has not moved, and a run by hand always does", () => {
  assert.equal(moved("schedule", "a", "a"), false);
  assert.equal(moved("schedule", "a", "b"), true);
  assert.equal(moved("schedule", "", "a"), true);
  assert.equal(moved("workflow_dispatch", "a", "a"), true);
});

test("a suite that is red on several jobs is named once", () => {
  assert.deepEqual(redSuites(["RESULT {}\nRED b/x\n", "RED a/y\nRED b/x\n", ""]), ["a/y", "b/x"]);
});

test("the report names the first line of each commit since the last green run", () => {
  assert.equal(reportOf("url", "c", "g", ["one (#1)\n\nwhy", "two"]), "url at c\n\nMerged since the last green run:\n- one (#1)\n- two");
  assert.equal(reportOf("url", "c", "g", undefined), "url at c\n\nMerged since the last green run:\n(not known)");
  assert.equal(reportOf("url", "c", "", undefined), "url at c");
});

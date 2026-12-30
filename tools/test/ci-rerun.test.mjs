// Which jobs of a run tools/ci/rerun.mjs runs again: only those that found no machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { choose, LOST } from "../ci/rerun.mjs";

/** The path that is posted to for the jobs `[conclusion, annotation]` of run 7, or undefined. With `copied`, they are what attempt 2
 *  lists for the jobs of attempt 1, which alone have the annotations. */
async function posted(jobs, { newest = 7, copied = false, conclusion = "failure" } = {}) {
  const listed = first => jobs.map(([result], at) => ({ id: first + at, name: "job " + at, started_at: "s" + at, conclusion: result }));
  const get = async path => {
    const note = /check-runs\/(\d+)\/annotations/.exec(path);
    if (note) return copied && note[1] >= 100 ? [] : [{ message: jobs[note[1] % 100][1] }];
    if (path.includes("/workflows/3/runs?branch=main")) return { workflow_runs: [{ id: newest }] };
    const all = path.includes("filter=all"), some = !copied ? listed(0) : all ? [...listed(0), ...listed(100)] : listed(100);
    return { total_count: some.length, jobs: some };
  };
  return (await choose({ id: 7, run_attempt: 1, conclusion, workflow_id: 3, head_branch: "main" }, get)).path;
}

const all = "actions/runs/7/rerun-failed-jobs";

test("a job that found no machine is run again, and a job that is red for another reason never", async () => {
  assert.equal(await posted([["success", ""], ["cancelled", LOST], ["failure", LOST], ["skipped", ""]]), all);
  // beside a real red only the job itself
  assert.equal(await posted([["failure", "Process completed with exit code 1."], ["cancelled", LOST], ["cancelled", LOST]]), "actions/jobs/1/rerun");
  assert.equal(await posted([["failure", "exit 1"], ["cancelled", LOST]], { copied: true }), "actions/jobs/101/rerun");
  assert.equal(await posted([["failure", "Process completed with exit code 1."]]), undefined);
  assert.equal(await posted([["cancelled", "The operation was canceled."]]), undefined);
  assert.equal(await posted([["success", ""]]), undefined);
  assert.equal(await posted([["cancelled", LOST]], { newest: 8 }), undefined);
});

// Both runs have a job that found no machine. Only the conclusion of the run says that a person stopped the second.
test("a run that a person cancelled is not started again, also when a job of it found no machine", async () => {
  const jobs = [["cancelled", LOST], ["cancelled", "The run was canceled by @someone."], ["success", ""]];
  assert.equal(await posted(jobs, { conclusion: "cancelled" }), undefined);
  assert.equal(await posted([["cancelled", LOST]], { conclusion: "cancelled" }), undefined);
  assert.equal(await posted([["cancelled", LOST], ["success", ""]]), all);
});

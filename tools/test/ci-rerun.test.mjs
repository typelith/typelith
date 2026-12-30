// The script of .github/workflows/rerun.yml against a stand-in for the API of GitHub: only a job that found no machine is run again.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";

const workflow = readFileSync(join(resolve(import.meta.dirname, "../.."), ".github/workflows/rerun.yml"), "utf8");
const script = /<<'EOF'\n([\s\S]*?)\n +EOF\n/.exec(workflow)[1].replace(/^ {10}/gm, "");
const LOST = "The job was not acquired by Runner of type hosted even after multiple attempts";

/** What the script posted, for the jobs `[conclusion, annotation]` of run 7, when the newest run is `newest`. With `copied`, they
 *  are what attempt 2 lists for the jobs of attempt 1, which alone have the annotations. `conclusion` is that of the run. */
async function posted(jobs, newest = 7, copied = false, conclusion = "failure") {
  const listed = first => jobs.map(([conclusion], at) => ({ id: first + at, name: "job " + at, started_at: "s" + at, conclusion }));
  const posts = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://api"), note = /check-runs\/(\d+)\/annotations/.exec(url.pathname);
    if (request.method === "POST") { posts.push(url.pathname); return response.writeHead(201).end(); }
    const all = url.searchParams.get("filter") === "all";
    const body = note ? (copied && note[1] >= 100 ? [] : [{ message: jobs[note[1] % 100][1] }])
      : url.pathname.endsWith("/jobs") ? { total_count: (all && copied ? 2 : 1) * jobs.length, jobs: !copied ? listed(0) : all ? [...listed(0), ...listed(100)] : listed(100) }
      : { workflow_runs: [{ id: newest }] };
    response.end(JSON.stringify(body));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const env = { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", RUN: "7", ATTEMPT: "1", CONCLUSION: conclusion, WORKFLOW: "3", BRANCH: "main", PAUSE_SECONDS: "0" };
  const child = spawn(process.execPath, ["--input-type=module"], { env, stdio: ["pipe", "ignore", "inherit"] });
  child.stdin.end(script);
  const code = await new Promise(done => child.on("close", done));
  server.close();
  assert.equal(code, 0);
  return posts;
}

test("a job that found no machine is run again, and a job that is red for another reason never", async () => {
  const again = ["/repos/o/r/actions/runs/7/rerun-failed-jobs"];
  assert.deepEqual(await posted([["success", ""], ["cancelled", LOST], ["failure", LOST], ["skipped", ""]]), again);
  // beside a real red only the job itself
  assert.deepEqual(await posted([["failure", "Process completed with exit code 1."], ["cancelled", LOST], ["cancelled", LOST]]), ["/repos/o/r/actions/jobs/1/rerun"]);
  assert.deepEqual(await posted([["failure", "exit 1"], ["cancelled", LOST]], 7, true), ["/repos/o/r/actions/jobs/101/rerun"]);
  assert.deepEqual(await posted([["failure", "Process completed with exit code 1."]]), []);
  assert.deepEqual(await posted([["cancelled", "The operation was canceled."]]), []);
  assert.deepEqual(await posted([["success", ""]]), []);
  assert.deepEqual(await posted([["cancelled", LOST]], 8), []);
});

// Both runs have a job that found no machine. Only the conclusion of the run says that a person stopped the second.
test("a run that a person cancelled is not started again, also when a job of it found no machine", async () => {
  const jobs = [["cancelled", LOST], ["cancelled", "The run was canceled by @someone."], ["success", ""]];
  assert.deepEqual(await posted(jobs, 7, false, "cancelled"), []);
  assert.deepEqual(await posted([["cancelled", LOST]], 7, false, "cancelled"), []);
  assert.deepEqual(await posted([["cancelled", LOST], ["success", ""]], 7, false, "failure"), ["/repos/o/r/actions/runs/7/rerun-failed-jobs"]);
});

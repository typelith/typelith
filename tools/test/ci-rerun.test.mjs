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

/** What the script posted, for the jobs `[conclusion, annotation]` of run 7, when the newest run is `newest`. */
async function posted(jobs, newest = 7) {
  const posts = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://api"), note = /check-runs\/(\d+)\/annotations/.exec(url.pathname);
    if (request.method === "POST") { posts.push(url.pathname); return response.writeHead(201).end(); }
    const body = note ? [{ message: jobs[note[1]][1] }]
      : url.pathname.endsWith("/jobs") ? { total_count: jobs.length, jobs: jobs.map(([conclusion], id) => ({ id, name: "job " + id, conclusion })) }
      : { workflow_runs: [{ id: newest }] };
    response.end(JSON.stringify(body));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const env = { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", RUN: "7", ATTEMPT: "1", WORKFLOW: "3", BRANCH: "main", PAUSE_SECONDS: "0" };
  const child = spawn(process.execPath, ["--input-type=module"], { env, stdio: ["pipe", "ignore", "inherit"] });
  child.stdin.end(script);
  const code = await new Promise(done => child.on("close", done));
  server.close();
  assert.equal(code, 0);
  return posts;
}

test("only a run whose red jobs all found no machine is run again", async () => {
  const again = ["/repos/o/r/actions/runs/7/rerun-failed-jobs"];
  assert.deepEqual(await posted([["success", ""], ["cancelled", LOST], ["failure", LOST], ["skipped", ""]]), again);
  assert.deepEqual(await posted([["cancelled", LOST], ["failure", "Process completed with exit code 1."]]), []);
  assert.deepEqual(await posted([["cancelled", "The operation was canceled."]]), []);
  assert.deepEqual(await posted([["success", ""]]), []);
  assert.deepEqual(await posted([["cancelled", LOST]], 8), []);
});

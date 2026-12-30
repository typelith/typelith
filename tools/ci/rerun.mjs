// Runs again the jobs of a run of main or daily that found no machine, with those that need them. A job that is red for any
// other reason is never repeated by this. A run that a person cancelled is not started again, also when some of its jobs found no
// machine: GitHub says "cancelled" of such a run, and "failure" of one that only lacked machines, although those jobs read
// "cancelled" too. GitHub starts one job alone in an attempt, so beside a real red the jobs without a machine come back one at a
// time. Such a job has waited for a quarter of an hour already, so the pause is short: the publish of main waits for it.
//
//   node tools/ci/rerun.mjs <event.json>   the event of a completed workflow run; needs GH_TOKEN
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

// what GitHub says of a job that no hosted machine took, and nothing else
export const LOST = "The job was not acquired by Runner of type hosted even after multiple attempts";

/** What to repeat of `run`, the workflow_run of the event: the path to post to and a line that says what it is, or why nothing is.
 *  `get` asks the interface of the repository. */
export async function choose(run, get) {
  if (run.conclusion === "cancelled") return { why: "the run was cancelled" };
  async function jobsOf(path) {
    const jobs = [];
    for (let page = 1; ; page++) {
      const { total_count, jobs: more } = await get(`actions/runs/${run.id}/${path}per_page=100&page=${page}`);
      jobs.push(...more);
      if (!more.length || jobs.length >= total_count) return jobs;
    }
  }
  const bad = (await jobsOf(`attempts/${run.run_attempt}/jobs?`)).filter(job => !["success", "skipped", "neutral"].includes(job.conclusion));
  // An attempt lists a job that it did not run again as a copy, with its times but maybe without its annotations
  const every = bad.length ? await jobsOf("jobs?filter=all&") : [];
  const lost = [];
  for (const job of bad) {
    for (const same of every.filter(other => other.name === job.name && other.started_at === job.started_at)) {
      const notes = await get(`check-runs/${same.id}/annotations?per_page=100`);
      if (notes.some(note => note.message.includes(LOST))) { lost.push(job); break; }
    }
  }
  if (!lost.length) return { why: "no job lacked a machine" };
  // a newer run of the branch says what this one would
  const newest = await get(`actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&per_page=1`);
  if (newest.workflow_runs[0].id !== run.id) return { why: "a newer run exists" };
  // all at once, unless that would repeat a real red
  const alone = lost.length < bad.length ? lost[0] : undefined;
  return { path: alone ? `actions/jobs/${alone.id}/rerun` : `actions/runs/${run.id}/rerun-failed-jobs`,
    what: `No machine for ${lost.map(job => job.name).join(", ")}. ${alone ? alone.name : "All"} run again` };
}

if (import.meta.main) {
  const { GH_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY } = process.env, [event] = process.argv.slice(2);
  if (!event) throw Error("usage: node tools/ci/rerun.mjs <event.json>");
  async function api(path, method = "GET") {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`,
      { method, headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github+json" } });
    if (!response.ok) throw Error(`${method} ${path}: ${response.status}`);
    return method === "GET" ? response.json() : undefined;
  }
  const { why, path, what } = await choose(JSON.parse(readFileSync(event, "utf8")).workflow_run, api);
  if (why) console.log(`Nothing is run again: ${why}.`);
  else {
    console.log(`${what} in 60 s.`);
    await pause(60_000);
    await api(path, "POST");
  }
}

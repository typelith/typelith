// Runs the suites of one job of the plan (plan.mjs), in its order, and goes on after a red one.
//
//   JOB='{"runs":[{"id":…,"shard":""}],…}' node tools/ci/suites.mjs <tier> <results file>
//
// With BASE a run leaves out what the change since that commit cannot affect. The results file gets what the gate printed about
// its suites and their files (tools/gates/test-results.mjs), and `RED <id>` for each suite whose run failed: the daily run reports
// from it.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

/** The arguments of tools/gates.mjs for each entry of `job`. */
export function commands(job, tier, base) {
  return job.runs.map(({ id, shard }) => ({ id,
    args: ["tools/gates.mjs", "--tier", tier, ...base ? ["--changed", base] : [], "--step", id, ...shard ? ["--shard", shard] : []] }));
}

/** The exit code of `node ...args`, whose output is passed on, the lines about files also to `results`. */
async function run(args, results) {
  const child = spawn(process.execPath, args, { stdio: ["inherit", "pipe", "inherit"] });
  const closed = new Promise(done => child.on("close", done));
  for await (const line of createInterface({ input: child.stdout })) {
    process.stdout.write(line + "\n");
    if (/^(RESULT|NOT-RUN|SUITE) /.test(line)) appendFileSync(results, line + "\n");
  }
  return closed;
}

if (import.meta.main) {
  const [tier, results] = process.argv.slice(2);
  if (!tier || !results || !process.env.JOB) throw Error("usage: JOB=<job of the plan> node tools/ci/suites.mjs <tier> <results file>");
  writeFileSync(results, "");
  for (const { id, args } of commands(JSON.parse(process.env.JOB), tier, process.env.BASE)) {
    if (await run(args, results) === 0) continue;
    appendFileSync(results, `RED ${id}\n`);
    process.exitCode = 1;
  }
}

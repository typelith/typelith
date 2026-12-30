// Runs the suites of one job of the plan (plan.mjs), in its order, and goes on after a red one.
//
//   JOB='{"runs":[{"id":…,"shard":""}],…}' node tools/ci/suites.mjs <tier> <results file>
//
// With BASE a run leaves out what the change since that commit cannot affect. The results file gets what the gate printed about
// its suites and their files (tools/gates/test-results.mjs), and `RED <id>` for each suite whose run failed: the daily run reports
// from it. The summary of the job says of each what was red.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";

/** The arguments of tools/gates.mjs for each entry of `job`. */
export function commands(job, tier, base) {
  return job.runs.map(({ id, shard }) => ({ id,
    args: ["tools/gates.mjs", "--tier", tier, ...base ? ["--changed", base] : [], "--step", id, ...shard ? ["--shard", shard] : []] }));
}

/** At most so many reds of a suite are in the summary. */
const NAMED = 10;
/** A line that names what is red: a test of Node (test-results.mjs), a test of cargo, a program of a corpus or a finding. */
const redIn = line => {
  const [, file, test, text] = /^RED \S+ (\S+) (".*") [\d.]+ s(?: \[[^\]]*\])?: (.*)$/.exec(line) ?? [];
  if (file) return `${file} ${test}: ${text}`;
  // not the line of the suite in the summary of the gate
  return /^(?:PROBLEM|FAIL(?! +\S+\/\S+ +[\d.]+ s[ (])) +(.*)$/.exec(line)?.[1] ?? /^test (.*) \.\.\. FAILED$/.exec(line)?.[1];
};
/** Text for the summary of a red suite. Without a test that is named, the first error that was printed says more than an exit code. */
export function summaryOf(id, why, lines) {
  const plain = lines.map(stripVTControlCharacters), reds = plain.map(redIn).filter(Boolean), error = plain.find(line => /^(?:error(?:\[\w+\])?: |(?:\w*Error|NOT RUN|FAIL)(?: \[\w+\])?: )/.test(line));
  const code = text => "`" + text.slice(0, 600).replaceAll("`", "'") + "`";
  return [`**${id} is red**${reds.length ? `: ${reds.length} ${reds.length === 1 ? "failure" : "failures"}` : `: ${error ? code(error) : why}`}`, "", ...reds.slice(0, NAMED).map(red => "- " + code(red)), ...reds.length > NAMED ? [`- and ${reds.length - NAMED} more, see the log`] : [], ""].join("\n");
}

/** Why `node ...args` failed, or undefined. Its output is passed on and added to `lines`, that about suites and files also to `results`. */
export async function run(args, results, lines = []) {
  const child = spawn(process.execPath, args, { stdio: ["inherit", "pipe", "pipe"] });
  const closed = new Promise(done => child.on("close", done));
  let said = false;
  const errors = (async () => { for await (const line of createInterface({ input: child.stderr })) { process.stderr.write(line + "\n"); lines.push(line); } })();
  for await (const line of createInterface({ input: child.stdout })) {
    process.stdout.write(line + "\n");
    lines.push(line);
    said ||= line.startsWith("SUITE ");
    if (/^(RESULT|NOT-RUN|SUITE) /.test(line)) appendFileSync(results, line + "\n");
  }
  await errors;
  const code = await closed;
  // without the line nobody can tell what the suite did, whatever the exit code says
  return code !== 0 ? `exit code ${code}` : said ? undefined : "it ended without its SUITE line";
}

if (import.meta.main) {
  const [tier, results] = process.argv.slice(2);
  if (!tier || !results || !process.env.JOB) throw Error("usage: JOB=<job of the plan> node tools/ci/suites.mjs <tier> <results file>");
  writeFileSync(results, "");
  for (const { id, args } of commands(JSON.parse(process.env.JOB), tier, process.env.BASE)) {
    const lines = [], why = await run(args, results, lines);
    if (!why) continue;
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryOf(id, why, lines) + "\n");
    console.log(`RED ${id}: ${why}`);
    appendFileSync(results, `RED ${id}\n`);
    process.exitCode = 1;
  }
}

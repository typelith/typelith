// Which Node test files of a run of daily.yml ran on no platform, and why, for the summary of the run. Each test job leaves
// what the gate printed about its files (tools/gates/test-results.mjs) as a file of one directory.
//
//   node tools/ci/unrun.mjs <directory>
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { nodePlan } from "../gates/test-files.mjs";

/** The `files` in which no test ran according to `outputs`, grouped by the reasons that were given for it. `whole` has, by the
 *  id of a suite, the files that it runs in a script of its own, which says nothing of them: they ran if the suite passed. */
export function unrun(files, outputs, whole = {}) {
  const ran = new Set(), reasons = new Map();
  // programs print lines of their own that begin with one of these words
  for (const line of outputs.flatMap(text => text.split("\n"))) {
    if (line.startsWith("SUITE {")) {
      const { id, state } = JSON.parse(line.slice("SUITE ".length));
      if (state === "PASS") for (const file of whole[id] ?? []) ran.add(file);
    }
    if (line.startsWith("RESULT {")) {
      const { file, tests, skipped } = JSON.parse(line.slice("RESULT ".length));
      if (tests > skipped) ran.add(file);
    }
    const [, file, reason] = /^NOT-RUN \S+ \S+ (.+?): (.*)$/.exec(line) ?? [];
    if (file) reasons.set(file, new Set([...reasons.get(file) ?? [], reason]));
  }
  const groups = new Map();
  for (const file of files.filter(file => !ran.has(file))) {
    const why = [...reasons.get(file) ?? ["no job ran it"]].sort().join(" | ");
    groups.set(why, [...groups.get(why) ?? [], file]);
  }
  return groups;
}

if (import.meta.main) {
  const [directory] = process.argv.slice(2);
  if (!directory) throw Error("usage: node tools/ci/unrun.mjs <directory>");
  const outputs = existsSync(directory) ? readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8")) : [];
  const plan = nodePlan(resolve(import.meta.dirname, "../..")), files = Object.values(plan).flat();
  // formal/check.sh runs the tests of the proofs itself
  const groups = unrun(files, outputs, { "lean/proofs": plan["lean/proofs"] }), count = [...groups.values()].reduce((sum, group) => sum + group.length, 0);
  const text = [`**Not run on any platform:** ${count} of ${files.length} Node test files.`, "",
    ...[...groups].sort(([, a], [, b]) => b.length - a.length).map(([why, group]) => `- ${why} (${group.length}): ${group.sort().join(", ")}`)].join("\n") + "\n";
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

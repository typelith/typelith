// The job `prepare` of pr.yml, before anything is installed: writes `tree`, that of the commit, and in the merge queue `tested`
// when a run of this repository has passed with the same tree. A pull request that was up to date is such a one.
//
//   node tools/ci/tested.mjs
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const { GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8" }).trim();

const tree = run("git", "rev-parse", "HEAD^{tree}");
appendFileSync(GITHUB_OUTPUT, `tree=${tree}\n`);
if (GITHUB_EVENT_NAME === "merge_group") {
  const { artifacts } = JSON.parse(run("gh", "api", `repos/${GITHUB_REPOSITORY}/actions/artifacts?name=tested-${tree}`));
  if (artifacts.some(({ expired, workflow_run: from }) => !expired && from.head_repository_id === from.repository_id)) {
    appendFileSync(GITHUB_OUTPUT, "tested=true\n");
    appendFileSync(GITHUB_STEP_SUMMARY, "A run with this tree has passed: nothing is run again.\n");
  }
}

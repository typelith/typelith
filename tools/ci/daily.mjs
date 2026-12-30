// What daily.yml asks and says about its runs.
//
//   node tools/ci/daily.mjs moved    writes `green`, the commit of the last green run on main, and `moved`: false when a run by
//                                    the schedule finds that commit again
//   node tools/ci/daily.mjs report <results directory>
//                                    opens the issue of a red run, or comments on the open one; GREEN is that `green`. The directory
//                                    holds what the test jobs left (suites.mjs), if there is any
//
// Both need GH_TOKEN and run with what the machine has, before or without the packages of the checkout. Only the lines about
// merges that left a red suite out need them (unselected.mjs).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TITLE = "The daily run is red";
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();

/** The ids of the suites that failed, by the `outputs` of the test jobs. */
export const redSuites = outputs => [...new Set(outputs.flatMap(text => text.split("\n")).filter(line => line.startsWith("RED ")).map(line => line.slice(4)))].sort();

/** What unselected.mjs says of the merges since `green` whose plan had left one of `ids` out; empty when it cannot tell. */
function unselected(green, commit, ids) {
  try {
    return execFileSync(process.execPath, [join(import.meta.dirname, "unselected.mjs"), green, commit, ...ids], { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
  } catch (error) {
    console.error(error.message);
    return "";
  }
}

export const moved = (event, last, commit) => event !== "schedule" || last !== commit;

/** The text of a red run. `commits` are the messages since the last green run, undefined when they are not known. A pull request
 *  may have left a test out (verdict.mjs), so any of them can be the cause. */
export function reportOf(run, commit, green, commits) {
  const since = green ? "\n\nMerged since the last green run:\n" + (commits?.map(message => "- " + message.split("\n")[0]).join("\n") ?? "(not known)") : "";
  return `${run} at ${commit}${since}`;
}

if (import.meta.main) {
  const [command, directory] = process.argv.slice(2), { GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_SHA, GREEN } = process.env;
  if (command === "moved") {
    const last = gh("api", `repos/${GITHUB_REPOSITORY}/actions/workflows/daily.yml/runs?status=success&branch=main&per_page=1`, "--jq", ".workflow_runs[0].head_sha // \"\"");
    appendFileSync(GITHUB_OUTPUT, `moved=${moved(GITHUB_EVENT_NAME, last, GITHUB_SHA)}\ngreen=${last}\n`);
  } else if (command === "report") {
    let commits;
    if (GREEN) try {
      commits = JSON.parse(gh("api", `repos/${GITHUB_REPOSITORY}/compare/${GREEN}...${GITHUB_SHA}`)).commits.map(({ commit }) => commit.message);
    } catch (error) {
      console.error(error.message);
    }
    const results = directory && existsSync(directory) ? readdirSync(resolve(directory), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8")) : [];
    const red = redSuites(results), left = GREEN && red.length ? unselected(GREEN, GITHUB_SHA, red) : "";
    const body = [reportOf(`${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`, GITHUB_SHA, GREEN, commits),
      ...red.length ? ["Red suites: " + red.join(", ")] : [], ...left ? [left] : []].join("\n\n");
    const open = JSON.parse(gh("issue", "list", "--repo", GITHUB_REPOSITORY, "--state", "open", "--search", `in:title "${TITLE}"`, "--json", "number,title"))
      .find(issue => issue.title === TITLE);
    console.log(open ? gh("issue", "comment", String(open.number), "--repo", GITHUB_REPOSITORY, "--body", body)
      : gh("issue", "create", "--repo", GITHUB_REPOSITORY, "--title", TITLE, "--body", body));
  } else throw Error("usage: node tools/ci/daily.mjs moved | report");
}

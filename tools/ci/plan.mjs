// What a pull request has to build and to run. Writes the outputs of the job `prepare` of .github/workflows/pr.yml:
//   previous  the published release that the build starts from: that of the nearest ancestor of the base, or the pinned one
//   runtime   true when the runtime of that release is not the one of this checkout, and so has to be built
//   lith      the same for the compiler
//   early     the jobs that need nothing of the job `build`, which start beside it
//   build     false when no other job is planned, so that nothing has to be built for one
//
//   node tools/ci/plan.mjs <base commit>
//   node tools/ci/plan.mjs --built <base commit> <verdict.json>
//   node tools/ci/plan.mjs --main <commit> <run number>
//   node tools/ci/plan.mjs --daily
//
// The second form writes, once the toolchain is built, `matrix`: the other jobs, without what the verdict on the build (verdict.mjs)
// leaves out, which the summary of the run names. The third writes the outputs for main.yml, which publishes a toolchain only when one
// of its components was made of other sources:
//   build     true when it has to
//   previous  the version of the newest published release before the commit, or the pinned one
//   version   the version of this run
//   fits      the release that this commit is served by: `version` when `build`, else `previous`
// The fourth writes `matrix` for daily.yml, the jobs of each platform.
//
// A job is { name, needs, runs, minutes }: what its machine needs, the suites it runs one after the other as { id, shard }, and how
// long they are expected to take, when all of them were recorded.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, DEFAULT_SOURCE } from "../../packages/compiler/src/host/commands/registry.ts";
import { componentInputs } from "../build/component-inputs.mjs";
import { verdictText } from "../gates/built.mjs";
import { canSplit, MACHINES, missingOn, suiteById, SUITES } from "../gates/catalogue.mjs";
import { pack, secondsOf } from "./pack.mjs";
import { mainVersion } from "./version.mjs";

const ROOT = resolve(import.meta.dirname, "../.."), PIN = "tools/build/bootstrap.json";
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).trim();
const registry = client();
const SOURCE = process.env.LITH_REGISTRY ?? DEFAULT_SOURCE.url;

/** The tag, or undefined when the registry does not have it. */
async function published(tag) {
  try {
    return await registry.download(`${SOURCE}/manifests/${tag}`);
  } catch (error) {
    if (error.status === 404) return undefined;
    throw error;
  }
}

async function tags() {
  const all = new Set();
  for (let last = ""; ;) {
    const page = JSON.parse(Buffer.from(await registry.download(`${SOURCE}/tags/list?n=100${last && "&last=" + encodeURIComponent(last)}`, "application/json")).toString("utf8")).tags ?? [];
    const before = all.size;
    for (const tag of page) all.add(tag);
    if (all.size === before) return all;
    last = page.at(-1);
  }
}

/** The release of the nearest first-parent ancestor of `base` that has one, itself included. Not every commit of main has: see --main. */
async function previous(base) {
  const all = await tags(), nearest = git("rev-list", "--first-parent", base).split("\n").map(commit => "main-" + commit).find(tag => all.has(tag));
  const tag = nearest ?? JSON.parse(readFileSync(join(ROOT, PIN), "utf8")).version, index = await published(tag);
  if (!index) throw Error(`neither an ancestor of ${base} nor ${tag} is published at ${SOURCE}`);
  // Under its version it can be installed; main-<commit> only finds it
  return releaseOf(index);
}

/**
 * Throws unless the release that bootstrap.json names is there and is the one it says. A pull request starts from a release of main and
 * would not notice: whoever builds without one of those would, and daily.
 */
export async function checkPin({ registry: source, version, digest }) {
  let index;
  try {
    index = await registry.download(`${source}/manifests/${version}`);
  } catch (error) {
    throw Error(`${PIN} names ${version}, which cannot be fetched from ${source}: ${error.message}`, { cause: error });
  }
  const has = "sha256:" + createHash("sha256").update(index).digest("hex");
  if (has !== digest) throw Error(`${PIN} names ${version} with the digest ${digest}, but ${source} has it with ${has}`);
  const release = await releaseOf(index, source);
  if (release.version !== version) throw Error(`${PIN} names ${version}, but what ${source} has under this name is ${release.version}`);
}

/** The version of a release, and what its release.json for this machine says its components were made of. */
async function releaseOf(index, source = SOURCE) {
  const json = bytes => JSON.parse(Buffer.from(bytes).toString("utf8"));
  const entry = json(index).manifests.find(m => m.platform.os === "linux" && m.platform.architecture === "amd64");
  if (!entry) throw Error("the release has nothing for linux/amd64");
  const manifest = json(await registry.download(`${source}/manifests/${entry.digest}`));
  const { version, inputs = {} } = json(await registry.download(`${source}/blobs/${manifest.config.digest}`));
  return { version, inputs };
}

/** Seconds up to which short jobs join. GitHub gives a job up that has had no machine for 15 minutes, and there are few Macs: their
 *  jobs are few and long, and run one at a time (daily.yml). Set both back when machines are plentiful. */
const FILL = { "linux-x64": 15 * 60, "linux-arm64": 15 * 60, "macos-arm64": 150 * 60 };
/** Longer jobs of the daily run are cut. Those of a pull request never are: their names are the same each time. */
const LIMIT = 2 * 60 * 60;
/** A job of a pull request with more minutes is named in the summary: somebody has to move a suite. */
const OUTGROWN = 20;

/** Whether a suite needs what the job `build` makes. */
export const needsBuild = suite => suite.needs.some(need => ["runtime", "lith"].includes(need));

/**
 * The jobs of `steps` (`gates.mjs --explain --json`) on `platform`, and the suites of them that it cannot run. The job `build` makes
 * the toolchain and check.yml runs what compiles nothing, for a pull request; `checks` says that these run here.
 */
export function jobsOf(steps, { platform = "linux-x64", limit, checks = false, times = recorded() } = {}) {
  const work = [], notRun = [];
  for (const { id, run, files, all } of steps) {
    const suite = suiteById(id), missing = missingOn(suite, platform);
    if (!run || id.startsWith("build/") || (suite.job === "checks" && !checks)) continue;
    if (missing.length) notRun.push(`${id}: no ${missing.join(", ")} on ${platform}`);
    else work.push({ id, job: suite.job, seconds: secondsOf({ id, files, all }, times), splits: canSplit(suite), needs: suite.needs });
  }
  // where jobs run one at a time, the longest wait is for the release corpus: the others tell more
  const last = ({ runs }) => platform === "macos-arm64" && runs.some(({ id }) => id === "compiler/corpus-release");
  return { jobs: pack(work, { fill: FILL[platform], limit }).sort((a, b) => last(a) - last(b)), notRun };
}

function recorded() { return JSON.parse(readFileSync(join(ROOT, "tools/gates/test-times.json"), "utf8")); }

function explain(args, verdict = "") {
  const explained = execFileSync(process.execPath, [join(ROOT, "tools/gates.mjs"), ...args, "--explain", "--json"], { cwd: ROOT, env: { ...process.env, LITH_BUILD_VERDICT: verdict }, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(explained.trimEnd().split("\n").at(-1));
}

function output(outputs, summary) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}\n`).join(""));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.flat().join("\n") + "\n");
}

/** What the steps `less` leave out of `steps`: whole suites, and of suites of Node tests the files. */
export function leftOut(steps, less) {
  const now = new Map(less.filter(({ run }) => run).map(step => [step.id, step.files?.length]));
  return steps.filter(({ run }) => run).flatMap(({ id, files }) => !now.has(id) ? [files ? `${id}: all ${files.length} files` : id] :
    files && now.get(id) < files.length ? [`${id}: ${files.length - now.get(id)} of ${files.length} files`] : []);
}

const list = (title, lines) => lines.length ? ["", `**${title}**`, "", ...lines.map(line => "- " + line)] : [];
const table = jobs => jobs.length ? ["", "| job | expected minutes | suites |", "|---|---|---|", ...jobs.map(({ name, minutes, runs }) => `| ${name} | ${minutes ?? "not known"} | ${runs.map(({ id, shard }) => id + (shard && " " + shard)).join(", ")} |`)] : [];
const outgrown = jobs => list(`Outgrown, over ${OUTGROWN} minutes: move a suite to another job (tools/gates/catalogue.mjs)`, jobs.filter(({ minutes }) => minutes > OUTGROWN).map(({ name, minutes }) => `${name}: ${minutes} minutes`));
/** The first line of a summary says why everything runs, when it does. */
const everything = all => all ? [`**Everything runs: ${all}.**`, ""] : [];

/** Why each suite that runs was chosen: the changed file that leads there. */
const reasons = steps => {
  const by = Map.groupBy(steps.filter(({ run, why, id }) => run && why && suiteById(id).when !== "check"), ({ why }) => why);
  return ["", "<details><summary>Why these suites</summary>", "", ...[...by].map(([why, chosen]) => `- ${why}: ${chosen.map(({ id }) => id).join(", ")}`), "", "</details>"];
};

async function forPullRequest(base) {
  if (git("diff", "--name-only", base, "HEAD", "--", PIN)) await checkPin(JSON.parse(readFileSync(join(ROOT, PIN), "utf8")));
  const release = await previous(base), had = release.inputs, here = componentInputs(ROOT);
  const { all, steps, later } = explain(["--tier", "mr", "--changed", base]), split = built => jobsOf(steps.filter(({ id }) => needsBuild(suiteById(id)) === built));
  const early = split(false), rest = split(true);
  const outputs = { previous: release.version, runtime: had.runtime !== here.runtime, lith: had.lith !== here.lith, early: { include: early.jobs }, early_tests: early.jobs.length > 0, build: rest.jobs.length > 0 };
  output(outputs, [everything(all), `Starts from ${release.version}; builds: ${["runtime", "lith"].filter(name => outputs.build && outputs[name]).join(", ") || "nothing"}.`,
    table([...early.jobs, ...rest.jobs]), outgrown([...early.jobs, ...rest.jobs]), reasons(steps), list("Not run", [...early.notRun, ...rest.notRun]),
    list("Read something that this changes and run only every day on main", later.map(({ id, why }) => `${id}: ${why}`))]);
}

function afterBuild(base, file) {
  const args = ["--tier", "mr", "--changed", base], built = steps => steps.filter(({ id }) => needsBuild(suiteById(id)) && !id.startsWith("build/"));
  const { all, steps } = explain(args, resolve(file)), { jobs } = jobsOf(built(steps)), out = leftOut(built(explain(args).steps), built(steps));
  output({ matrix: { include: jobs }, tests: jobs.length > 0 }, [everything(all), `The build says: ${verdictText(JSON.parse(readFileSync(file, "utf8")))}.`, table(jobs), list("Left out because of that, and run every day on main", out)]);
}

async function forMain(commit, run) {
  const release = await previous(commit), here = componentInputs(ROOT), version = mainVersion(ROOT, run, git("rev-parse", commit));
  // A run that is repeated finds its own release, whose inputs are the same
  const other = Object.keys(here).filter(name => release.inputs[name] !== here[name]);
  output({ build: other.length > 0, previous: release.version, version, fits: other.length ? version : release.version },
    [other.length ? `Publishes ${version}: other sources of ${other.join(", ")} than ${release.version}.` : `No toolchain is published: ${release.version} was made of the same sources.`]);
}

/** The checks read sources, which are the same everywhere: they run on one platform. */
const CHECKED_ON = "linux-x64";
function daily() {
  const { steps } = explain(["--tier", "daily"]), matrix = {}, tables = [], notRun = [];
  for (const platform of Object.keys(MACHINES)) {
    const plan = jobsOf(steps, { platform, limit: LIMIT, checks: platform === CHECKED_ON });
    matrix[platform] = { include: plan.jobs };
    tables.push("", `### ${platform}`, ...table(plan.jobs));
    notRun.push(...plan.notRun);
  }
  output({ matrix }, [`The checks that only read sources run on ${CHECKED_ON}.`, tables, list("Not run", notRun)]);
}

if (import.meta.main) {
  const [first, second, third] = process.argv.slice(2);
  if (first === "--daily") daily();
  else if (first === "--main" && third) await forMain(second, third);
  else if (first === "--built" && third) afterBuild(second, third);
  else if (first && !first.startsWith("--")) await forPullRequest(first);
  else throw Error("usage: node tools/ci/plan.mjs <commit> | --built <commit> <verdict.json> | --main <commit> <run number> | --daily");
}

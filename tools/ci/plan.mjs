// What a pull request has to build and to run. Writes the outputs of the job `prepare` of .github/workflows/pr.yml:
//   previous  the published release that the build starts from: that of the nearest ancestor of the base, or the pinned one
//   runtime   true when the runtime of that release is not the one of this checkout, and so has to be built
//   lith      the same for the compiler
//   matrix    the test jobs
//
//   node tools/ci/plan.mjs <base commit>
//   node tools/ci/plan.mjs --previous <commit>   only prints that release
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, DEFAULT_SOURCE } from "../../packages/compiler/src/host/commands/registry.ts";
import { componentInputs } from "../build/component-inputs.mjs";
import { suiteById } from "../gates/catalogue.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const [first, second] = process.argv.slice(2), only = first === "--previous", base = only ? second : first;
if (import.meta.main && !base) throw Error("usage: node tools/ci/plan.mjs [--previous] <commit>");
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

async function previous(base) {
  for (const commit of git("rev-list", "--first-parent", "--max-count=30", base).split("\n")) {
    const index = await published("main-" + commit);
    if (index) return { version: "main-" + commit, index };
  }
  const { version } = JSON.parse(readFileSync(join(ROOT, "tools/build/bootstrap.json"), "utf8"));
  const index = await published(version);
  if (!index) throw Error(`neither an ancestor of ${base} nor ${version} is published at ${SOURCE}`);
  return { version, index };
}

/** What release.json of the release for this machine says its components were made of. */
async function inputsOf(index) {
  const json = bytes => JSON.parse(Buffer.from(bytes).toString("utf8"));
  const entry = json(index).manifests.find(m => m.platform.os === "linux" && m.platform.architecture === "amd64");
  if (!entry) throw Error("the release has nothing for linux/amd64");
  const manifest = json(await registry.download(`${SOURCE}/manifests/${entry.digest}`));
  return json(await registry.download(`${SOURCE}/blobs/${manifest.config.digest}`)).inputs ?? {};
}

// Built by the job `build`, or run by check.yml
const elsewhere = id => id.startsWith("build/") || id.startsWith("check/");
// What a hosted runner does not have
const MISSING = ["emulator", "counters"];

/** The runner of each platform of the catalogue. */
export const RUNNERS = { "linux-x64": "ubuntu-24.04", "linux-arm64": "ubuntu-24.04-arm", "macos-arm64": "macos-15" };

/**
 * The test jobs of `steps` on `platform`: one for each suite and each of its shards. With `together`, for a pull request, the steps
 * of an area that are neither Node tests nor `alone` run one after the other in one job; a whole tier is too long for that.
 */
export function matrixOf(steps, { platform = "linux-x64", together = true } = {}) {
  const jobs = [], areas = new Map(), notRun = [];
  for (const [id, shards] of steps.filter(step => step.run).flatMap(step => step.ids.map(id => [id, step.shards?.[id] ?? suiteById(id).shards]))) {
    const suite = suiteById(id), missing = suite.needs.filter(need => MISSING.includes(need));
    // the light checks of a pull request are those of check.yml
    if (id.startsWith("build/") || (together && id.startsWith("check/"))) continue;
    if (!suite.platforms.includes(platform)) notRun.push(`${id}: not on ${platform}`);
    else if (suite.tier === "own") notRun.push(`${id}: on machines of ours only`);
    else if (missing.length) notRun.push(`${id}: no ${missing.join(", ")} here`);
    else if (shards > 1) for (let i = 1; i <= shards; i++) jobs.push({ name: `${id} ${i}/${shards}`, ids: id, shard: `${i}/${shards}` });
    else if (!id.startsWith("check/") && (!together || suite.alone || suite.step === "node-tests")) jobs.push({ name: id, ids: id, shard: "" });
    else {
      const area = id.split("/")[0];
      areas.set(area, [...areas.get(area) ?? [], suite]);
    }
  }
  for (const [area, suites] of areas) jobs.push({ name: area, ids: suites.map(s => s.id).join(" "), shard: "" });
  return { jobs: jobs.map(job => ({ ...job, lean: job.ids.split(" ").some(id => suiteById(id).needs.includes("lean")) })), notRun };
}

function explain(...args) {
  const explained = execFileSync(process.execPath, [join(ROOT, "tools/gates.mjs"), ...args, "--explain", "--json"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(explained.trimEnd().split("\n").at(-1)).steps;
}

function output(outputs, summary) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
}

const unrun = notRun => notRun.length ? ["", "**Not run:**", ...notRun.map(line => "- " + line)] : [];

/** The jobs of `--tier daily` on every platform. */
function daily() {
  const steps = explain("--tier", "daily"), include = [], notRun = [];
  for (const [platform, os] of Object.entries(RUNNERS)) {
    const matrix = matrixOf(steps, { platform, together: false });
    include.push(...matrix.jobs.map(job => ({ ...job, name: `${platform} ${job.name}`, platform, os })));
    notRun.push(...matrix.notRun.map(line => `${platform} ${line}`));
  }
  // a matrix of GitHub has at most 256 jobs
  if (include.length > 256) throw Error(`${include.length} jobs are more than one matrix holds`);
  output({ matrix: JSON.stringify({ include }) }, [`${include.length} test jobs.`, ...unrun(notRun)]);
}

if (import.meta.main && first === "--daily") daily();
else if (import.meta.main && only) console.log((await previous(base)).version);
else if (import.meta.main) {
  const release = await previous(base), had = await inputsOf(release.index), here = componentInputs(ROOT);
  const { jobs, notRun } = matrixOf(explain("--tier", "mr", "--changed", base));
  const outputs = { previous: release.version, runtime: had.runtime !== here.runtime, lith: had.lith !== here.lith, matrix: JSON.stringify({ include: jobs }), tests: jobs.length > 0 };
  output(outputs, [`Starts from ${release.version}; builds: ${[outputs.runtime && "runtime", outputs.lith && "lith"].filter(Boolean).join(", ") || "nothing"}.`,
    "", `${jobs.length} test jobs.`, ...unrun(notRun)]);
}

// What a pull request has to build and to run. Writes the outputs of the job `prepare` of .github/workflows/pr.yml:
//   previous  the published release that the build starts from: that of the nearest ancestor of the base, or the pinned one
//   runtime   true when the runtime of that release is not the one of this checkout, and so has to be built
//   lith      the same for the compiler
//   early     the test jobs that need nothing of the job `build`, which start beside it
//
//   node tools/ci/plan.mjs <base commit>
//   node tools/ci/plan.mjs --built <base commit> <verdict.json>
//   node tools/ci/plan.mjs --main <commit> <run number>
//
// The second form writes, once the toolchain is built, `matrix`: the other test jobs, without what the verdict on the build
// (verdict.mjs) leaves out, which the summary of the run names. The third writes the outputs for main.yml, which publishes a toolchain only when one of its components was made of other sources:
//   build     true when it has to
//   previous  the version of the newest published release before the commit, or the pinned one
//   version   the version of this run
//   fits      the release that this commit is served by: `version` when `build`, else `previous`
//   warm      the test jobs whose compile cache main keeps
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { client, DEFAULT_SOURCE } from "../../packages/compiler/src/host/commands/registry.ts";
import { componentInputs } from "../build/component-inputs.mjs";
import { verdictText } from "../gates/built.mjs";
import { suiteById } from "../gates/catalogue.mjs";
import { mainVersion } from "./version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const [first, second, third] = process.argv.slice(2), main = first === "--main", built = first === "--built", base = main || built ? second : first;
if (import.meta.main && (!base || ((main || built) && !third))) throw Error("usage: node tools/ci/plan.mjs <commit> | --built <commit> <verdict.json> | --main <commit> <run number>");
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
  const tag = nearest ?? JSON.parse(readFileSync(join(ROOT, "tools/build/bootstrap.json"), "utf8")).version, index = await published(tag);
  if (!index) throw Error(`neither an ancestor of ${base} nor ${tag} is published at ${SOURCE}`);
  // Under its version it can be installed; main-<commit> only finds it
  return releaseOf(index);
}

/** The version of a release, and what its release.json for this machine says its components were made of. */
async function releaseOf(index) {
  const json = bytes => JSON.parse(Buffer.from(bytes).toString("utf8"));
  const entry = json(index).manifests.find(m => m.platform.os === "linux" && m.platform.architecture === "amd64");
  if (!entry) throw Error("the release has nothing for linux/amd64");
  const manifest = json(await registry.download(`${SOURCE}/manifests/${entry.digest}`));
  const { version, inputs = {} } = json(await registry.download(`${SOURCE}/blobs/${manifest.config.digest}`));
  return { version, inputs };
}

// Built by the job `build`, or run by check.yml
const elsewhere = id => id.startsWith("build/") || id.startsWith("check/");
/** Whether a suite needs what the job `build` of pr.yml makes. LLVM and Lean every job installs for itself. */
const needsBuild = suite => suite.needs.some(need => ["runtime", "inspect-runtime", "lith"].includes(need));
// A shared job of a platform with few machines that is recorded to take longer is two jobs: it shall end within 90 minutes there
const SHARED_SECONDS = 2700;
// What a hosted runner does not have
const MISSING = ["counters"];

/** The platforms of the daily run; daily.yml says on which runners. */
const PLATFORMS = ["linux-x64", "linux-arm64", "macos-arm64"];

/**
 * The test jobs of `steps` on `platform`: one for each suite and each of its shards. With `together`, for a pull request, the steps
 * of an area that are neither Node tests nor `alone` run one after the other in one job; a whole tier is too long for that.
 * With `few`, for a platform with few machines, a suite has half its shards, and what is not split shares one job for its area;
 * areas of fewer than four suites share one, and a long one
 * is two, by `times`. `built` says that a job needs what the build of the toolchain makes. The longest jobs of `times` (seconds of a suite, or of the
 * shared job of an area) come first, so that the one that waits for a machine is short; one without a record goes before them.
 */
export function matrixOf(steps, { platform = "linux-x64", together = true, times = {}, few = false } = {}) {
  const jobs = [], areas = new Map(), notRun = [];
  const planned = steps.filter(step => step.run).flatMap(step => step.ids.map(id => [id, step.shards?.[id] ?? suiteById(id).shards]));
  const size = area => planned.filter(([id]) => id.startsWith(area + "/") && suiteById(id).platforms.includes(platform)).length;
  for (const [id, all] of planned) {
    const shards = few ? Math.ceil(all / 2) : all;
    const suite = suiteById(id), missing = suite.needs.filter(need => MISSING.includes(need));
    // the light checks of a pull request are those of check.yml
    if (id.startsWith("build/") || (together && id.startsWith("check/"))) continue;
    if (!suite.platforms.includes(platform)) notRun.push(`${id}: not on ${platform}`);
    else if (suite.tier === "own") notRun.push(`${id}: on machines of ours only`);
    else if (together && suite.hosted === "daily") notRun.push(`${id}: in the daily run only`);
    else if (missing.length) notRun.push(`${id}: no ${missing.join(", ")} here`);
    else if (shards > 1) for (let i = 1; i <= shards; i++) jobs.push({ name: `${id} ${i}/${shards}`, ids: id, shard: `${i}/${shards}` });
    else if (!few && !id.startsWith("check/") && (!together || suite.alone || suite.step === "node-tests")) jobs.push({ name: id, ids: id, shard: "" });
    else {
      const own = id.split("/")[0], area = few && size(own) < 4 ? "other" : own, key = area + (!few && needsBuild(suite) ? " built" : "");
      areas.set(key, { area, suites: [...areas.get(key)?.suites ?? [], suite] });
    }
  }
  // the two jobs of an area need different names
  for (const [key, { area, suites }] of areas) {
    const name = areas.has(area) ? key : area, parts = [{ suites, seconds: 0 }];
    if (few && suites.reduce((sum, s) => sum + (times[s.id] ?? 0), 0) > SHARED_SECONDS) {
      parts.push({ suites: [], seconds: 0 });
      parts[0].suites = [];
      // each to the shorter one, the longest first
      for (const s of suites.toSorted((a, b) => (times[b.id] ?? 0) - (times[a.id] ?? 0))) {
        const part = parts[0].seconds <= parts[1].seconds ? parts[0] : parts[1];
        part.suites.push(s);
        part.seconds += times[s.id] ?? 0;
      }
    }
    parts.forEach((part, i) => jobs.push({ name: parts.length > 1 ? `${name} ${i + 1}/${parts.length}` : name, ids: part.suites.map(s => s.id).join(" "), shard: "" }));
  }
  const seconds = job => job.ids.includes(" ") || !(job.ids in times) ? times[job.name] ?? Infinity : times[job.ids] / suiteById(job.ids).shards;
  const has = (job, test) => job.ids.split(" ").some(id => test(suiteById(id)));
  return { jobs: jobs.sort((a, b) => Math.sign(seconds(b) - seconds(a)) || 0).map(job => ({ ...job, needs: [...new Set(job.ids.split(" ").flatMap(id => suiteById(id).needs))].sort(), lean: has(job, s => s.needs.includes("lean")), built: has(job, needsBuild), warm: has(job, s => s.warm === true) })), notRun };
}

function explain(args, verdict = "") {
  const explained = execFileSync(process.execPath, [join(ROOT, "tools/gates.mjs"), ...args, "--explain", "--json"], { cwd: ROOT, env: { ...process.env, LITH_BUILD_VERDICT: verdict }, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(explained.trimEnd().split("\n").at(-1)).steps;
}

function output(outputs, summary) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(""));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
}

/** What the steps `less` leave out of `steps`: whole suites, and of suites of Node tests the files. */
export function leftOut(steps, less) {
  const idsOf = steps => new Map(steps.filter(step => step.run).flatMap(step => step.ids.map(id => [id, step.files?.[id]])));
  const now = idsOf(less);
  return [...idsOf(steps)].flatMap(([id, files]) => !now.has(id) ? [files ? `${id}: all ${files[0]} files` : id] :
    files && now.get(id)[0] < files[0] ? [`${id}: ${files[0] - now.get(id)[0]} of ${files[0]} files`] : []);
}

const unrun = notRun => notRun.length ? ["", "**Not run:**", ...notRun.map(line => "- " + line)] : [];

/** The jobs of `--tier daily` on every platform. */
function daily() {
  const times = JSON.parse(readFileSync(join(ROOT, "tools/gates/test-times.json"), "utf8"));
  const steps = explain(["--tier", "daily"]), matrices = {}, counts = [], notRun = [];
  for (const platform of PLATFORMS) {
    const matrix = matrixOf(steps, { platform, together: false, times, few: platform === "macos-arm64" });
    // a matrix of GitHub has at most 256 jobs
    if (matrix.jobs.length > 256) throw Error(`${matrix.jobs.length} jobs of ${platform} are more than one matrix holds`);
    matrices[platform] = { include: matrix.jobs };
    counts.push(`${platform} ${matrix.jobs.length}`);
    notRun.push(...matrix.notRun.map(line => `${platform} ${line}`));
  }
  output({ matrix: JSON.stringify(matrices) }, [`Test jobs: ${counts.join(", ")}.`, ...unrun(notRun)]);
}

if (import.meta.main && first === "--daily") daily();
else if (import.meta.main && main) {
  const release = await previous(base), here = componentInputs(ROOT), version = mainVersion(ROOT, third, git("rev-parse", base));
  // A run that is repeated finds its own release, whose inputs are the same
  const other = Object.keys(here).filter(name => release.inputs[name] !== here[name]);
  const warm = matrixOf(explain(["--tier", "mr"])).jobs.filter(job => job.warm);
  output({ build: other.length > 0, previous: release.version, version, fits: other.length ? version : release.version, warm: JSON.stringify({ include: warm }) },
    [other.length ? `Publishes ${version}: other sources of ${other.join(", ")} than ${release.version}.` : `No toolchain is published: ${release.version} was made of the same sources.`]);
}
else if (import.meta.main && built) {
  const args = ["--tier", "mr", "--changed", base], times = JSON.parse(readFileSync(join(ROOT, "tools/gates/test-times.json"), "utf8"));
  const all = explain(args), steps = explain(args, resolve(third)), matrix = matrixOf(steps, { times }).jobs.filter(job => job.built);
  // what no pull request runs is not left out by this one
  const here = new Set(matrixOf(all).jobs.flatMap(job => job.ids.split(" ")));
  const out = leftOut(all.map(step => ({ ...step, ids: step.ids.filter(id => here.has(id)) })), steps);
  output({ matrix: JSON.stringify({ include: matrix }), tests: matrix.length > 0 }, [`The build says: ${verdictText(JSON.parse(readFileSync(third, "utf8")))}.`,
    "", `${matrix.length} test jobs need it.`, ...out.length ? ["", "**Left out because of that**, and run every day on main:", ...out.map(line => "- " + line)] : []]);
}
else if (import.meta.main) {
  const release = await previous(base), had = release.inputs, here = componentInputs(ROOT);
  const times = JSON.parse(readFileSync(join(ROOT, "tools/gates/test-times.json"), "utf8"));
  const { jobs, notRun } = matrixOf(explain(["--tier", "mr", "--changed", base]), { times });
  const early = jobs.filter(job => !job.built);
  const outputs = { previous: release.version, runtime: had.runtime !== here.runtime, lith: had.lith !== here.lith,
    early: JSON.stringify({ include: early }), early_tests: early.length > 0 };
  output(outputs, [`Starts from ${release.version}; builds: ${[outputs.runtime && "runtime", outputs.lith && "lith"].filter(Boolean).join(", ") || "nothing"}.`,
    "", `${jobs.length} test jobs by the paths that changed.`, ...unrun(notRun)]);
}

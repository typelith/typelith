// Whether a pull request has to run every test of the runtime, told by its build and that of its base (tools/gates/built.mjs).
//
//   node tools/ci/verdict.mjs name                         for main: writes `name`, that of the list of this checkout, and `there`,
//                                                          whether a run of main has stored it, to GITHUB_OUTPUT
//   node tools/ci/verdict.mjs <base commit> <verdict.json> for a pull request that has built its runtime
//   node tools/ci/verdict.mjs again <list.json>            for the daily run: fails when the list, just made, is not the stored one
//
// A list is an artifact of a push run of main.yml on main, which no pull request can write. Its name says what the runtime was
// made of, so a merge that does not touch the runtime needs no new one. Whatever is missing or cannot be read is a verdict that
// narrows nothing: then the rules on paths alone decide.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { componentInputs } from "../build/component-inputs.mjs";
import { compareBuilds, listBuild, listName, verdictText } from "../gates/built.mjs";
import { mergeBase } from "../gates/change.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const REPOSITORY = process.env.GITHUB_REPOSITORY;
const run = (command, ...args) => execFileSync(command, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
const api = path => JSON.parse(run("gh", "api", `repos/${REPOSITORY}/${path}`));

/** The run of main that has stored `name`, or undefined. `get` asks the interface of GitHub. */
export function runWith(name, get = api) {
  for (const { expired, workflow_run: from } of get(`actions/artifacts?name=${name}&per_page=100`).artifacts) {
    // a branch of a fork may be called main too
    if (expired || from?.head_branch !== "main" || from.head_repository_id !== from.repository_id) continue;
    const { event, path, head_branch: branch } = get(`actions/runs/${from.id}`);
    if (event === "push" && branch === "main" && path === ".github/workflows/main.yml") return from.id;
  }
}

/** What the runtime of `commit` is made of. */
function runtimeOf(commit) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "base-"));
  const tree = join(temp.path, "tree");
  run("git", "worktree", "add", "--detach", tree, commit);
  try { return componentInputs(tree).runtime; } finally { run("git", "worktree", "remove", "--force", tree); }
}

/** The list that the run `id` of main has stored as `name`. */
function stored(name, id) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "list-"));
  run("gh", "run", "download", String(id), "--repo", REPOSITORY, "--name", name, "--dir", temp.path);
  return JSON.parse(readFileSync(join(temp.path, "list.json"), "utf8"));
}

/** The files and other parts in which two lists of the same runtime differ. */
export function differences(a, b) {
  const files = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter(name => a.files[name] !== b.files[name]);
  return [...files, ...["inputs", "licenses", "manifest", "abi"].filter(part => !isDeepStrictEqual(a[part], b[part]))];
}

function verdictOn(commit) {
  const was = runtimeOf(commit);
  if (was === componentInputs(ROOT).runtime) return { all: "the runtime is made of the same sources as that of the base" };
  const name = listName(was), id = runWith(name);
  if (!id) return { all: `no run of main has stored ${name}, the list of the base` };
  const base = stored(name, id);
  if (base.inputs !== was) return { all: `the list ${name} is of another runtime` };
  return compareBuilds(base, listBuild(), commit);
}

if (import.meta.main) {
  const [first, file] = process.argv.slice(2);
  if (first === "name") {
    const name = listName(componentInputs(ROOT).runtime);
    appendFileSync(process.env.GITHUB_OUTPUT, `name=${name}\nthere=${runWith(name) !== undefined}\n`);
  } else if (first === "again" && file) {
    const now = JSON.parse(readFileSync(file, "utf8")), name = listName(now.inputs), id = runWith(name);
    const differ = id ? differences(stored(name, id), now) : [];
    const said = !id ? `NOT RUN: main has not stored ${name} yet, so there is nothing to compare with.`
      : differ.length ? `The same sources gave another runtime than in run ${id} of main: ${differ.join(", ")}.` : `The same as in run ${id} of main.`;
    console.log(`${!id ? "::warning::" : differ.length ? "::error::" : ""}${said}`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, said + "\n");
    process.exitCode = differ.length ? 1 : 0;
  } else if (first && file) {
    let verdict;
    try { verdict = verdictOn(mergeBase(ROOT, first)); } catch (error) {
      verdict = { all: `the builds could not be compared: ${error.message.split("\n")[0]}` };
    }
    writeFileSync(file, JSON.stringify({ base: null, keys: [], ...verdict }));
    console.log(verdictText(verdict));
  } else throw Error("usage: node tools/ci/verdict.mjs name | again <list.json> | <base commit> <verdict.json>");
}

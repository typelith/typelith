// Pass list of the dev chain behavior gate (tests/pass-dev.txt): it only grows.
// Format: lines starting with # are comments; # lines after "# History:" are removal records (date, name, reason), kept as is; other non-empty lines are program names, stored sorted.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HEADER = [
  "# Programs of tests/trace whose dev executables must have the expected outcome and stdout.",
  "# Maintained by tools/corpus-run.mjs. Grows only: --update only adds;",
  "# removal needs --remove <name> --reason \"…\", recorded in the history below. Do not edit by hand.",
];
const HISTORY = "# History:";

export function readPassList(file) {
  if (!existsSync(file)) return { names: [], history: [] };
  const names = [];
  const history = [];
  let inHistory = false;
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.trimEnd();
    if (line === HISTORY) { inHistory = true; continue; }
    if (line.startsWith("#")) { if (inHistory) history.push(line); continue; }
    if (line.trim()) { inHistory = false; names.push(line.trim()); }
  }
  return { names: [...new Set(names)].sort(), history };
}

export function writePassList(file, { names, history }) {
  const sorted = [...new Set(names)].sort();
  const text = [...HEADER, HISTORY, ...history, "", ...sorted, ""].join("\n");
  writeFileSync(file, text);
}

/** Adds newly passing programs; returns the names actually added. Never removes. */
export function addPasses(file, passed) {
  const list = readPassList(file);
  const have = new Set(list.names);
  const added = passed.filter((n) => !have.has(n)).sort();
  if (added.length > 0 || !existsSync(file)) writePassList(file, { names: [...list.names, ...added], history: list.history });
  return added;
}

export function removePass(file, name, reason, date = new Date().toISOString().slice(0, 10)) {
  const list = readPassList(file);
  if (!list.names.includes(name)) throw new Error(`${name} is not in the pass list`);
  const oneLine = reason.replace(/\s+/g, " ").trim();
  writePassList(file, {
    names: list.names.filter((n) => n !== name),
    history: [...list.history, `#   ${date} removed ${name}: ${oneLine}`],
  });
}


/** Whether a record line names `name` itself: `own/a` is not named by a record of `own/a-2` or of `own/a/b`. */
export function recorded(records, name) {
  const at = new RegExp(`(?<![\\w./-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-]|\\.\\w)`);
  return records.some((r) => at.test(r));
}

/** T-9: names present in `baseText` (a pass / reject list at the merge base) and gone from `nowText` without a `#` record line naming them. */
export function undocumentedRemovals(baseText, nowText) {
  const names = (text) => new Set(text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/)[0]));
  const baseComments = new Set(baseText.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("#")));
  const records = nowText.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("#") && !baseComments.has(l));
  const now = names(nowText);
  return [...names(baseText)].filter((n) => !now.has(n) && !recorded(records, n)).sort();
}

/** Unrecorded removals from the gate's lists since `base`. On the trunk itself `base` is HEAD: its first parent, if it has one, is compared then. */
export function passListHistory(repoRoot, base) {
  const git = (...args) => spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  const head = git("rev-parse", "HEAD").stdout.trim();
  // The first commit of a repository has no parent: only the working tree can differ from it. The commit object is asked, because
  // a shallow clone hides a parent that exists; there the version cannot be read, which is a problem.
  const root = !/^parent /m.test(git("cat-file", "commit", "HEAD").stdout.split("\n\n")[0]);
  const since = base === head && !root ? `${head}^` : base;
  const problems = [];
  for (const list of ["tests/pass-dev.txt", "tests/expect-reject.txt", "tests/known-red.txt"]) {
    // only a list that did not exist yet has nothing to compare; any other failure of git is a problem
    const has = git("ls-tree", since, "--", list);
    if (has.status === 0 && has.stdout === "") continue;
    const old = has.status === 0 ? git("show", `${since}:${list}`) : has;
    if (old.status !== 0) { problems.push(`${list}: cannot read the version at ${since} (${old.stderr.trim()})`); continue; }
    for (const name of undocumentedRemovals(old.stdout, readFileSync(join(repoRoot, list), "utf8"))) {
      problems.push(`${list}: ${name} left the list without a # record stating why (use corpus-run --remove ${name} --reason "…")`);
    }
  }
  return { since, problems };
}

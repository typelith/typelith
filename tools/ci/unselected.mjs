// For the report of a red daily run: which pull requests, merged since the last green one, left a red suite out. Each of them is
// planned again by its own tools, in a checkout of its merge.
//
//   node tools/ci/unselected.mjs <last green commit> <commit> <suite>…
//
// One line for each suite and pull request, nothing when all of them ran it. It needs the history of git, and nothing of GitHub.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");

/** How a message of a merge names its pull request: "Merge pull request #7 from …", or "Title (#7)" of a squashed one. */
export const nameOf = (message, commit) => {
  const [, merged, squashed] = /^(?:Merge pull request #(\d+) |.*\(#(\d+)\)$)/.exec(message.split("\n")[0]) ?? [];
  return merged || squashed ? `#${merged ?? squashed}` : commit.slice(0, 10);
};

/** What `name` left out of the suite `id`: `plan` are its steps, `same` those with a build that shows no difference. */
export function leftOutBy(name, id, plan, same) {
  const now = plan.find(step => step.id === id), then = same.find(step => step.id === id), count = step => step?.run ? step.files?.length ?? 1 : 0;
  if (!now) return `${id}: ${name} did not have this suite`;
  if (!now.run) return `${id}: not selected in ${name}`;
  if (now.files && now.files.length < now.all.length) return `${id}: ${name} ran ${now.files.length} of ${now.all.length} files${count(then) < count(now) ? ", or fewer after the verdict on its build" : ""}`;
  if (count(then) < count(now)) return `${id}: ${name} left ${count(then) ? "some of it" : "it"} out if its build showed no difference (see the summary of its run)`;
}

if (import.meta.main) {
  const [green, commit, ...ids] = process.argv.slice(2);
  if (!green || !commit || !ids.length) throw Error("usage: node tools/ci/unselected.mjs <last green commit> <commit> <suite>…");
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(join(ROOT, "out"), { recursive: true });
  for (const merge of git("rev-list", "--first-parent", "--reverse", `${green}..${commit}`).split("\n").filter(Boolean)) {
    const name = nameOf(git("log", "-1", "--format=%B", merge), merge);
    // below out/, where the modules of this checkout are found
    using dir = mkdtempDisposableSync(join(ROOT, "out/unselected-"));
    const tree = join(dir.path, "tree"), verdict = join(dir.path, "verdict.json"), facts = join(ROOT, "out/gates-facts.json");
    try {
      git("worktree", "add", "--detach", tree, merge);
      if (existsSync(facts)) cpSync(facts, join(tree, "out/gates-facts.json"));
      const base = git("rev-parse", merge + "^1");
      const plan = env => JSON.parse(execFileSync(process.execPath, ["--no-warnings", "tools/gates.mjs", "--tier", "mr", "--changed", base, "--explain", "--json"], { cwd: tree, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }).trimEnd().split("\n").at(-1)).steps;
      writeFileSync(verdict, JSON.stringify({ base, all: null, keys: [], licenses: false }));
      const all = plan({ LITH_BUILD_VERDICT: "" }), same = plan({ LITH_BUILD_VERDICT: verdict });
      for (const id of ids) {
        const line = leftOutBy(name, id, all, same);
        if (line) console.log(line);
      }
    } catch {
      console.log(`${ids.join(", ")}: not known for ${name}, whose plan cannot be made again`);
    } finally {
      try { git("worktree", "remove", "--force", tree); } catch { /* it was not made */ }
    }
  }
}

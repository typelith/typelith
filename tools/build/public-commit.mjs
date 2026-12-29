// Commits by id: from a repository that this clone does not know. An id has 40 digits (SHA-1) or 64 (SHA-256), as its repository has them.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const isCommit = id => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id ?? "");

export const hasCommit = (dir, commit) => spawnSync("git", ["cat-file", "-e", commit + "^{commit}"], { cwd: dir, stdio: "ignore" }).status === 0;

/** A bare repository below `dir` that has `commit` of `repo`, or undefined when that cannot be fetched. It is one of its own, because a fetch
 * with a depth would make a clone a shallow one, and because a clone with the other kind of ids cannot hold the commit. */
export function fetchCommit(dir, repo, commit) {
  const format = commit.length === 64 ? "sha256" : "sha1", from = join(dir, "source-" + format + ".git");
  if (!existsSync(from)) execFileSync("git", ["init", "--quiet", "--bare", "--object-format=" + format, from]);
  if (hasCommit(from, commit)) return from;
  console.error(`fetching ${commit} of ${repo}`);
  return spawnSync("git", ["fetch", "--quiet", "--depth", "1", "--no-tags", repo, commit], { cwd: from, stdio: ["ignore", 2, 2] }).status === 0 ? from : undefined;
}

// The files that a checkout changes against a base commit.
import { execFileSync } from "node:child_process";

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
const TRUNK = ["refs/remotes/origin/main", "refs/heads/main"];

export function mergeBase(root, base) {
  if (base === undefined) {
    const refs = new Set(git(root, "for-each-ref", "--format=%(refname)", ...TRUNK).split("\n"));
    base = TRUNK.find(ref => refs.has(ref));
    if (!base) throw new Error(`no trunk ref found: ${TRUNK.join(", ")}`);
  }
  return git(root, "merge-base", base, "HEAD").trim();
}

export function changedFiles(root, base) {
  const sha = mergeBase(root, base);
  // -z: without it git quotes a name that is not ASCII, and no input has that name
  const lines = [git(root, "diff", "--name-only", "--no-renames", "-z", sha), git(root, "ls-files", "--others", "--exclude-standard", "-z")].flatMap(text => text.split("\0"));
  return { mergeBase: sha, files: [...new Set(lines.filter(Boolean))].sort() };
}

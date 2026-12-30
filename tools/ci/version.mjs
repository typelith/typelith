// The version of what main publishes: 0.1.0-main.<run number>.g<7 digits of the commit>, for the toolchain, npm and crates.io alike. The base is
// that of Cargo.toml and stands nowhere else. The run number makes later ones newer; the "g" keeps the digits from being read as a number,
// which must not begin with 0.
//
//   node tools/ci/version.mjs <run number> <commit>
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function mainVersion(root, run, commit) {
  if (!/^[1-9]\d*$/.test(run)) throw Error(`${run} is no run number`);
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw Error(`${commit} is no commit`);
  const base = /^\[workspace\.package\]\n(?:.*\n)*?version = "(\d+\.\d+\.\d+)"/m.exec(readFileSync(join(root, "Cargo.toml"), "utf8"))?.[1];
  if (!base) throw Error("Cargo.toml has no version of the workspace");
  return `${base}-main.${run}.g${commit.slice(0, 7)}`;
}

if (import.meta.main) {
  const [run, commit, ...more] = process.argv.slice(2);
  if (!commit || more.length) throw Error("usage: node tools/ci/version.mjs <run number> <commit>");
  console.log(mainVersion(resolve(import.meta.dirname, "../.."), run, commit));
}

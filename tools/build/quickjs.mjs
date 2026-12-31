// QuickJS for the runtime: the commit that crates/lith-quickjs/UPSTREAM names, in out/quickjs. The build script of that crate only
// reads it, so that Cargo never needs the network.
//
//   node tools/build/quickjs.mjs
//
// LITH_QUICKJS_REPO names another repository to fetch the commit from, for example a local clone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Makes out/quickjs, or does nothing when it is there. */
export function prepareQuickjs(root) {
  const upstream = readFileSync(join(root, "crates/lith-quickjs/UPSTREAM"), "utf8"), to = join(root, "out/quickjs"), commit = upstream.trim().split(" ")[1];
  const isThere = () => existsSync(join(to, "UPSTREAM")) && readFileSync(join(to, "UPSTREAM"), "utf8") === upstream;
  if (isThere()) return;
  mkdirSync(join(root, "out"), { recursive: true });
  const made = mkdtempSync(join(root, "out/quickjs.new-"));
  try {
    const git = (...args) => execFileSync("git", ["-C", made, ...args], { stdio: ["ignore", 2, 2] });
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    // The commit names its content: nothing else has to be verified
    git("fetch", "-q", "--depth", "1", process.env.LITH_QUICKJS_REPO || "https://github.com/quickjs-ng/quickjs", commit);
    git("checkout", "-q", "FETCH_HEAD");
    rmSync(join(made, ".git"), { recursive: true });
    writeFileSync(join(made, "UPSTREAM"), upstream);
    if (isThere()) return; // another process was faster
    rmSync(to, { recursive: true, force: true });
    renameSync(made, to);
  } finally { rmSync(made, { recursive: true, force: true }); }
}

if (import.meta.main) prepareQuickjs(resolve(import.meta.dirname, "../.."));

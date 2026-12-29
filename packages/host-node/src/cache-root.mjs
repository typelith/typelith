// Default cache root (Node host).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defaultCacheRoot } from "../../compiler/src/driver/project/host-support.ts";

const PACKAGES = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/**
 * Cache root: LITH_CACHE_DIR; in a checkout without it, lith-cache next to the main checkout (worktrees share one cache root).
 * Outside a git checkout without LITH_CACHE_DIR it throws; the cache is never turned off silently.
 */
export function defaultCacheDir(env = process.env) {
  return defaultCacheRoot(env, process.platform, resolve, join, checkoutCacheDir);
}

function checkoutCacheDir() {
  const repo = resolve(PACKAGES, "..");
  const dotGit = join(repo, ".git");
  if (!existsSync(dotGit)) throw new Error(`LITH_CACHE_DIR is not set and ${repo} is not a git checkout`);
  let main = repo;
  if (statSync(dotGit).isFile()) {
    // worktree: ".git" is "gitdir: <main checkout>/.git/worktrees/<name>"
    const m = /^gitdir: (.*)$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m) throw new Error(`${dotGit} is not a "gitdir: …" file`);
    main = dirname(dirname(dirname(resolve(repo, m[1].trim()))));
  }
  return join(dirname(main), "lith-cache");
}

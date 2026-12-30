// What is built before a suite that links programs: the runtime, unless the prefix has that of this checkout.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ensureArchives } from "../../build/archive-check.mjs";
import { archiveSources, shardsProblem } from "../../build/liblith-cas.mjs";
import { hostTriple, root, script } from "./shared.mjs";

let ready = false;
/** The shards of the runtime with those for inspected programs: built here, or taken from a release of the same sources. */
export function shards() {
  if (ready || !hostTriple) return;
  const dir = join(root, "out/toolchain", hostTriple, "lib/lith", hostTriple);
  ready = existsSync(join(dir, "abi-manifest.json")) && existsSync(join(dir, "manifest.json")) && !shardsProblem(dir, archiveSources(root));
  if (ready) return;
  const built = script("tools/lith-native.mjs", ["inspect-archive"]);
  ready = built.ok;
  return built.ok ? undefined : built;
}

/** What `suite` needs of the runtime, before its lease narrows to single jobs. Returns what failed. */
export function prepare(suite) {
  const failed = suite.needs.includes("runtime") ? shards() : undefined;
  if (!failed && suite.needs.includes("lith")) ensureArchives(root);
  return failed;
}

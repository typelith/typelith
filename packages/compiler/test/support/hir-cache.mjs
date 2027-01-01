// Which modules a build compiled again, by the entries that it left in the cache.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { decodeFrontendEntry } from "../../src/driver/cache/frontend-store.ts";
import { openTier0 } from "../../src/driver/cache/store.ts";
import { decodeTreeSeg } from "../../src/hir/wire/wire.ts";
import { createNodeCliHost } from "../../../host-node/src/cli-host.mjs";

/** Runs `build`, which uses the cache in `dir`, and gives the keys of the modules whose HIR it made, sorted. */
export function madeAnew(dir, build) {
  const entries = () => readdirSync(join(dir, "lith-tier0/v3/cur/hir"), { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => e.name);
  const before = new Set(entries());
  build();
  const store = openTier0(createNodeCliHost(), dir);
  return entries().filter(key => !before.has(key)).map(key => decodeTreeSeg(decodeFrontendEntry(store.get("hir", key)).seg).moduleKey).sort();
}

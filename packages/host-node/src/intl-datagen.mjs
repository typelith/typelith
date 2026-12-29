// The Node host's lookup of the Intl data generator crates/lith-intl-datagen (IntlDatagen of driver/project/intl-data.ts: executable + identity). For development in a checkout;
// with LITH_HOME set the driver looks in the prefix (prefix.ts). A host may refer to checkout paths, the driver may not.
//   1. LITH_INTL_DATAGEN=<executable>: the identity is the sha256 of the file content.
//   2. A build of the current source in the shared cache root: <cache root>/intl-datagen/<source hash>/lith-intl-datagen, identity = hash of the binary; the source key only locates the generator (all files of
//      crates/lith-intl-datagen + Cargo.lock). Checkouts on one machine share it (compiling ICU's baked data takes minutes and about 1 GB of target).
//   3. With build true, builds 2 now (cargo build --release --locked, target directory <cache root>/intl-datagen/target; cargo's own lock handles concurrency)
//      and copies it into place (atomic-file.mjs: temporary name + fsync + rename; a 0-byte leftover counts as not built).
// If none applies it returns { problem } and the caller decides how to report it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { publishFileSync, publishedFileExists, tempPathFor } from "./atomic-file.mjs";

function hashTree(h, root, dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) hashTree(h, root, p);
    else h.update(relative(root, p)).update("\0").update(readFileSync(p)).update("\0");
  }
}

/**
 * Dependency closure of the generator in Cargo.lock (`[[package]]` blocks, sorted by text). Keying on the whole Cargo.lock would let a dependency change of any unrelated crate in the workspace
 * (or cargo merely reordering blocks) invalidate the generator already built in the shared cache, and downstream would get an empty Intl data pack ("linked without Intl data").
 */
export function datagenLockClosure(lock, root = "lith-intl-datagen") {
  const blocks = lock.replaceAll("\r\n", "\n").split(/^\[\[package\]\]\n/m).slice(1).map((text) => {
    const name = /^name = "([^"]+)"/m.exec(text)?.[1];
    const version = /^version = "([^"]+)"/m.exec(text)?.[1];
    const deps = /^dependencies = \[\n([\s\S]*?)^\]/m.exec(text)?.[1].split("\n").map((l) => /^\s*"([^"]+)"/.exec(l)?.[1]).filter(Boolean) ?? [];
    return { text: text.trimEnd(), name, version, deps };
  });
  const picked = new Set();
  const visit = (name, version) => {
    for (const b of blocks) {
      if (b.name !== name || (version !== undefined && b.version !== version) || picked.has(b)) continue;
      picked.add(b);
      for (const d of b.deps) { const [n, v] = d.split(" "); visit(n, v); }
    }
  };
  visit(root);
  if (picked.size === 0) throw new Error(`no ${root} in Cargo.lock`);
  return [...picked].map((b) => b.text).sort();
}

/** Hash of the sources that build the generator (the crate directory and its dependency closure in Cargo.lock). */
export function intlDatagenSourceHash(lithRoot) {
  const h = createHash("sha256").update("lith-intl-datagen:v2\0");
  hashTree(h, lithRoot, join(lithRoot, "crates", "lith-intl-datagen"));
  for (const block of datagenLockClosure(readFileSync(join(lithRoot, "Cargo.lock"), "utf8"))) h.update(block).update("\0");
  return h.digest("hex");
}

/** IntlDatagen ({ exe, id }) or { problem }. With `build` true a missing one is built now (minutes). */
export function locateIntlDatagen({ lithRoot, cacheRoot, env = process.env, build = false }) {
  if (env.LITH_INTL_DATAGEN) {
    const exe = env.LITH_INTL_DATAGEN;
    if (!existsSync(exe)) return { problem: `LITH_INTL_DATAGEN=${exe} does not exist` };
    return { exe, id: createHash("sha256").update(readFileSync(exe)).digest("hex") };
  }
  if (cacheRoot === undefined) return { problem: "no cache root (LITH_CACHE_DIR) and LITH_INTL_DATAGEN is not set" };
  const id = intlDatagenSourceHash(lithRoot);
  const exeName = process.platform === "win32" ? "lith-intl-datagen.exe" : "lith-intl-datagen";
  const exe = join(cacheRoot, "intl-datagen", id.slice(0, 32), exeName);
  if (publishedFileExists(exe)) return { exe, id: createHash("sha256").update(readFileSync(exe)).digest("hex") };
  if (!build) return { problem: `${exe} is not built yet (set LITH_INTL_DATAGEN, or let corpus-run build it: LITH_INTL_DATAGEN_BUILD=1)` };
  const target = join(cacheRoot, "intl-datagen", "target");
  try {
    execFileSync("cargo", ["build", "--release", "--locked", "-q", "-p", "lith-intl-datagen", "--target-dir", target], { cwd: lithRoot, stdio: ["ignore", "inherit", "inherit"] });
  } catch (e) {
    return { problem: `cargo build -p lith-intl-datagen failed: ${e.message.split("\n")[0]}` };
  }
  mkdirSync(join(exe, ".."), { recursive: true });
  const tmp = tempPathFor(exe);
  copyFileSync(join(target, "release", exeName), tmp);
  publishFileSync(tmp, exe);
  return { exe, id: createHash("sha256").update(readFileSync(exe)).digest("hex") };
}

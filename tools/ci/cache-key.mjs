// What the caches of the workflows are keyed by: what the build itself says their content is made of. Writes to GITHUB_OUTPUT
//   cargo    the registry and target directory of Cargo: the versions of the crates and of Rust
//   checker  out/checker (build/checker-archive.mjs)
//   plain    the runtime in one file, liblith_prebuild.a
// Each is used with the system and the processor of the runner before it. What is restored says in a stamp what it was made of,
// and is built again when that is not this checkout: a key decides what is worth a download, not what is right.
//
//   node tools/ci/cache-key.mjs
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkerHash } from "../build/checker-archive.mjs";
import { archiveSources } from "../build/liblith-cas.mjs";
import { contentHash } from "../build/native-stamp.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

export function cacheKeys(root) {
  const plain = archiveSources(root);
  return { cargo: contentHash(root, ["Cargo.lock", "rust-toolchain.toml"]), checker: plain + "-" + checkerHash(root), plain };
}

if (import.meta.main) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(cacheKeys(ROOT)).map(([name, key]) => `${name}=${key}\n`).join(""));

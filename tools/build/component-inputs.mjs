// What the two components of a release that take long to build are made of. A release records these hashes (`inputs` in its
// release.json), and a build takes a component from a published release only when its own hash is the same: each is reused
// whole or built whole. They are hashes of the sources alone, the same on every platform and in every checkout.
//
//   runtime  the shards: the crates, how they are built and packed
//   lith     the compiler: its packages, its checker, and the scripts that build it. Not std, which lies beside it, and not the
//            runtime, which it does not contain: its previous generation links it with its own
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { archiveSources, CHECKER_CRATE } from "./liblith-cas.mjs";
import { contentHash, SOURCE_FILES, sourceHash } from "./native-stamp.mjs";

const LLVM_PIN = "tools/build/llvm.json";
const COMPILER_DIRS = [...["compiler", "host-native", "llvm", "tsconfig"].map(name => "packages/" + name), CHECKER_CRATE, "tsrs", ".cargo"];

export function componentInputs(root) {
  const pin = existsSync(join(root, LLVM_PIN)) ? contentHash(root, [LLVM_PIN]) : "";
  return {
    runtime: createHash("sha256").update(archiveSources(root)).update(pin).digest("hex"),
    lith: sourceHash(root, [...SOURCE_FILES, "rust-toolchain.toml", LLVM_PIN], COMPILER_DIRS),
  };
}

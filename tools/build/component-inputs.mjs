// What the components of a release are made of. A release records these hashes (`inputs` in its
// release.json), and a build takes a component from a published release only when its own hash is the same: each is reused
// whole or built whole. When all three are the same, main has nothing to publish. They are hashes of the sources alone, the same on every
// platform and in every checkout.
//
//   runtime  the shards: the crates, how they are built and packed
//   lith     the compiler: its packages, its checker, and the scripts that build it. Not std, which lies beside it, and not the
//            runtime, which it does not contain: its previous generation links it with its own
//   sdk      what is copied from the checkout, and the scripts that pack a release and choose what is in it
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { archiveFeatures, archiveSourceFiles, archiveSources, CHECKER_CRATE } from "./liblith-cas.mjs";
import { contentHash, GENERATED, SOURCE_FILES, sourceFiles } from "./native-stamp.mjs";

const LLVM_PIN = "tools/build/llvm.json";
const COMPILER_DIRS = [...["compiler", "host-native", "llvm", "tsconfig"].map(name => "packages/" + name), CHECKER_CRATE, "tsrs", ".cargo"];

const SDK_DIRS = ["packages/std", "packages/tsconfig", "packages/compiler/src", "packages/llvm", "crates/lapis-host/android", "LICENSES"];
/** What the toolchain has under the same path as the repository. */
export const SHARED = ["share/lith/lith_format.py"];
const SDK_FILES = ["packages/compiler/package.json", ...SHARED, "LICENSE",
  ...["release-toolchain", "shipped-cache", "npm-pack", "npm-set", "release-oci", "tar", "portable", "licenses", "linux-sysroot", "component-inputs"].map(name => `tools/build/${name}.mjs`),
  "packages/host-node/src/remote-shim.mjs", "tools/build/shipped-cache.json", LLVM_PIN];

const lithFiles = root => sourceFiles(root, [...SOURCE_FILES, "rust-toolchain.toml", LLVM_PIN], COMPILER_DIRS);

/** The files behind the hashes of the runtime and of lith. */
export const componentFiles = root => ({ runtime: [...archiveSourceFiles(root), LLVM_PIN], lith: lithFiles(root) });

export function componentInputs(root, { lapis = true } = {}) {
  const pin = existsSync(join(root, LLVM_PIN)) ? contentHash(root, [LLVM_PIN]) : "";
  return {
    runtime: createHash("sha256").update(archiveSources(root)).update(archiveFeatures({ lapis })).update(pin).digest("hex"),
    lith: contentHash(root, lithFiles(root)),
    sdk: contentHash(root, sourceFiles(root, [...SDK_FILES], SDK_DIRS, undefined, GENERATED)),
  };
}

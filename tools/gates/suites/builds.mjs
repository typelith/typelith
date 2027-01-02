// The suites that build the toolchain. Their order in catalogue.mjs is that in which each finds what it needs.
import { join } from "node:path";
import { declaringArchive } from "../../build/checker-archive.mjs";
import { prepareQuickjs } from "../../build/quickjs.mjs";
import { hostTriple, root, run, script } from "./shared.mjs";

/** `build`: the compiler, by the previous generation; `gate`: all three stages. */
function native(command) {
  const r = script("tools/lith-native.mjs", [command]);
  return r.notRun ? { ...r, why: "no previous generation (LITH_BOOTSTRAP) or missing tools, see the output above" } : r;
}

export const suites = {
  "build/runtime": () => {
    prepareQuickjs(root);
    return run("cargo", ["build", "--locked", "-p", "lith-prebuild", "--no-default-features", "--profile", "lith", "--target", hostTriple, "--config", "crates/lith-prebuild/liblith.toml"]);
  },
  "build/runtime-lapis": () => script("tools/lith-native.mjs", ["lapis-archive"]),
  "build/lith": () => native("build"),
  "compiler/bootstrap": () => native("gate"),
  // The declarations of lith:native:checker are read from a checker archive: that of stage 1, or else one built for this
  "compiler/checker-module": () => {
    const archive = declaringArchive(root) ? { ok: true } : run(process.execPath, [join(root, "tools/build/checker-archive.mjs")]);
    return archive.ok ? run(process.execPath, [join(root, "tools/gen.mjs"), "--only", "checker-module", "--check"]) : archive;
  },
};

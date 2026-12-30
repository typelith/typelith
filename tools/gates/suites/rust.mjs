// Clippy over the workspace, or over the crates that a change concerns, and over the checker, which is a workspace of its own and
// uses the crates of this one.
import { prepareChecker } from "../../build/checker-archive.mjs";
import { CHECKER_CRATE } from "../../build/liblith-cas.mjs";
import { root, run } from "./shared.mjs";

export const suites = {
  "rust/clippy": ({ crates }) => {
    prepareChecker(root);
    const which = crates ? [...crates].sort().flatMap(crate => ["-p", crate]) : ["--workspace"];
    const own = crates?.size === 0 ? { ok: true } : run("cargo", ["clippy", ...which, "--all-targets", "--locked"]);
    return own.ok ? run("cargo", ["clippy", "--manifest-path", CHECKER_CRATE + "/Cargo.toml", "--all-targets", "--locked"]) : own;
  },
};

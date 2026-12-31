// Clippy over the workspace, or over the crates that a change concerns, and over the checker, which is a workspace of its own and
// uses the crates of this one; and the tests of the checker, without the allocator that only a program has.
import { prepareChecker } from "../../build/checker-archive.mjs";
import { CHECKER_CRATE } from "../../build/liblith-cas.mjs";
import { prepareQuickjs } from "../../build/quickjs.mjs";
import { root, run } from "./shared.mjs";

export const suites = {
  "rust/clippy": ({ packages }) => {
    prepareChecker(root);
    prepareQuickjs(root);
    const own = packages?.length === 0 ? { ok: true } : run("cargo", ["clippy", ...packages?.flatMap(name => ["-p", name]) ?? ["--workspace"], "--all-targets", "--locked"]);
    return own.ok ? run("cargo", ["clippy", "--manifest-path", CHECKER_CRATE + "/Cargo.toml", "--all-targets", "--locked"]) : own;
  },
  "rust/checker": () => {
    prepareChecker(root);
    return run("cargo", ["test", "--manifest-path", CHECKER_CRATE + "/Cargo.toml", "--workspace", "--no-default-features", "--locked"]);
  },
};

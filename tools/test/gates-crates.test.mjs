// The graph of tools/gates/inputs.mjs reads the manifests of the crates by itself. Apart from gates-scope.test.mjs, which runs where no
// Rust is installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { it } from "node:test";
import { inputsOf, REPO_ROOT, select } from "../gates/scope.mjs";

it("knows the crates that Cargo knows", () => {
  const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1 << 26 }));
  const { crates, workspace } = inputsOf(), members = metadata.packages.map(({ name }) => name).sort();
  assert.deepEqual([...workspace].sort(), members);
  // Cargo is given no package that its workspace does not have
  assert.ok(["lith-checker", "napi2-addon"].every(name => crates.has(name) && !workspace.has(name)));
  for (const path of ["Cargo.toml", "Cargo.lock"]) assert.deepEqual(select([path]).packages, members, path);
  assert.deepEqual(select(["crates/lith-checker/src/lib.rs"]).packages, []);
});

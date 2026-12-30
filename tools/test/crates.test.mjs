// tools/build/crates.mjs: what goes into the crates for crates.io. A user's use of them is the suite product/crates (tools/ci/crates-try.mjs).
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { cfg, contents, CRATES, moduleFiles, pack, stage } from "../build/crates.mjs";
import { licenseOf } from "../lib/licensing.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

test("a condition that needs another feature or a test build is false, one on the target is not decided", () => {
  for (const [text, holds] of [['feature = "rt"', true], ['feature = "runtime"', false], ['not(feature = "runtime")', true], ["test", false], ["lith_loom", false],
    ['all(feature = "rt", unix)', true], ['all(feature = "ffi", any(unix, windows))', false], ['any(feature = "ffi", windows)', true], ['not(target_os = "linux")', true],
    ['all(feature = "tokio", not(test), any(feature = "io", feature = "rt"))', true]]) assert.equal(cfg(text), holds, text);
});

test("the crates have the ABI of this checkout and nothing of the runtime", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-stage-"));
  stage(dir.path, "1.2.3");
  const read = path => readFileSync(join(dir.path, path), "utf8");
  for (const name of ["types.rs", "abi.gen.rs", "entries.rs"]) assert.equal(read("typelith/src/lith_abi/" + name), readFileSync(join(ROOT, "crates/lith-abi/src", name), "utf8"), "the hash is of the bytes: " + name);
  // Both are made of the sources of these
  const [license, ...others] = ["lith", "lith-macros", "lith-core", "lith-abi"].map(name => licenseOf(ROOT, "crates/" + name));
  for (const other of others) assert.deepEqual(other, license);
  for (const crate of CRATES) {
    const manifest = read(crate + "/Cargo.toml");
    assert.doesNotMatch(manifest, /\[features\]|lith-(?:runtime|io|hot|core|abi)\b/, crate);
    assert.match(manifest, /^version = "1\.2\.3"$/m);
    assert.ok(manifest.split("\n").includes(`license = "${license.id}"`), crate);
    assert.equal(read(crate + "/LICENSE"), license.text.toString("utf8"), crate);
    assert.ok(read(crate + "/README.md").length > 0);
  }
  assert.match(read("typelith/Cargo.toml"), /^lith-macros = \{ package = "typelith-macros", version = "=1\.2\.3"/m);
  const sources = readdirSync(join(dir.path, "typelith/src"), { recursive: true });
  for (const file of ["kernel/ffi.rs", "kernel/ffi_exports.rs", "kernel/napi_bridge.rs", "sab/loom_tests.rs", "rt/fs.rs", "embed.rs"]) assert.ok(!sources.includes(file), file);
  const files = moduleFiles(join(ROOT, "crates/lith-core/src/kernel/mod.rs")).map(file => relative(join(ROOT, "crates/lith-core/src/kernel"), file));
  assert.ok(files.includes("codec.rs"), "a file that another one includes");
});

test("the same sources give the same crates", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-pack-"));
  const [first, again] = ["first", "again"].map(name => pack("0.0.1", join(dir.path, name), false).map(({ file }) => [file, contents(join(dir.path, name, file))]));
  assert.deepEqual(first.map(([file]) => file), CRATES.map(name => name + "-0.0.1.crate"));
  // Not the times and the place decide, but the content
  assert.deepEqual(first, again);
});

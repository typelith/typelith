// tools/build/crates.mjs: what goes into the crates for crates.io, and a user's use of them.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempDisposableSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { cfg, CRATES, differences, moduleFiles, pack, stage } from "../build/crates.mjs";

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
  for (const crate of CRATES) {
    const manifest = read(crate + "/Cargo.toml");
    assert.doesNotMatch(manifest, /\[features\]|lith-(?:runtime|io|hot|core|abi)\b/, crate);
    assert.match(manifest, /^version = "1\.2\.3"$/m);
    assert.match(manifest, /^license = "MPL-2\.0"$/m);
    assert.ok(read(crate + "/README.md").length > 0 && read(crate + "/LICENSE").includes("Mozilla Public License"));
  }
  assert.match(read("typelith/Cargo.toml"), /^lith-macros = \{ package = "typelith-macros", version = "=1\.2\.3"/m);
  const sources = readdirSync(join(dir.path, "typelith/src"), { recursive: true });
  for (const file of ["kernel/ffi.rs", "kernel/ffi_exports.rs", "kernel/napi_bridge.rs", "sab/loom_tests.rs", "rt/fs.rs", "embed.rs"]) assert.ok(!sources.includes(file), file);
  const files = moduleFiles(join(ROOT, "crates/lith-core/src/kernel/mod.rs")).map(file => relative(join(ROOT, "crates/lith-core/src/kernel"), file));
  assert.ok(files.includes("codec.rs"), "a file that another one includes");
});

test("a user writes two native modules with the packed crates and links them beside a database", { timeout: 900_000 }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-user-"));
  const first = join(dir.path, "first"), again = join(dir.path, "again");
  const packed = pack("0.0.1", first);
  assert.deepEqual(packed.map(file => relative(first, file)), CRATES.map(name => name + "-0.0.1.crate"));
  // Not the times and the place decide, but the content
  for (const [n, file] of pack("0.0.1", again, false).entries()) assert.deepEqual(differences(packed[n], file), []);
  const tree = join(dir.path, "tree");
  execFileSync("mkdir", [tree]);
  execFileSync("tar", ["-xzf", packed[1], "-C", tree]);
  appendFileSync(join(tree, "typelith-0.0.1/src/exec.rs"), "// changed\n");
  execFileSync("tar", ["-czf", join(dir.path, "changed.crate"), "-C", tree, "typelith-0.0.1"]);
  assert.deepEqual(differences(packed[1], join(dir.path, "changed.crate")), ["src/exec.rs"]);

  const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, "tools/ci/crates-try.mjs"), "--packed", first], { encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /^PASS  typelith 0\.0\.1 with Rust /m);
});

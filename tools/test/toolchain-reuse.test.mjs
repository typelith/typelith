// The two content stamps that let a gate run keep the toolchain it already built: the shard set (liblith-cas.mjs) and the
// native lith (native-stamp.mjs). Each input that can change the product must end the reuse.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { shardsCurrent, stampShards } from "../build/liblith-cas.mjs";
import { nativeBuildInputs, nativeIsCurrent, stampNativeBuild } from "../build/native-stamp.mjs";

function tree(files) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "toolchain-reuse-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir.path, name)), { recursive: true });
    writeFileSync(join(dir.path, name), body);
  }
  return dir;
}

test("shards are kept only for the same packer, the same sources or Cargo output, and untouched files", () => {
  const files = { "manifest.json": "{}", "shards/core.a": "core", "shards/core.symbols.bin": "symbols" };
  using dir = tree(files);
  const current = (tools = "packer", built = "output", sources = "others") => shardsCurrent(dir.path, tools, sources, () => built);
  assert.equal(current(), false, "no stamp");
  stampShards(dir.path, "packer", "output", Object.keys(files), "sources");
  assert.equal(current(), true);
  assert.equal(current("other packer"), false);
  assert.equal(current("packer", "other output"), false);
  const same = tools => shardsCurrent(dir.path, tools, "sources", () => assert.fail("Cargo was asked, which on a fresh machine compiles everything"));
  assert.equal(same("packer"), true);
  assert.equal(same("other packer"), false);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir.path, name), body + "!");
    assert.equal(current(), false, name + " edited");
    rmSync(join(dir.path, name));
    assert.equal(current(), false, name + " missing");
    writeFileSync(join(dir.path, name), body);
    assert.equal(current(), true);
  }
});

// Source edits change nativeBuildInputs: packages/compiler/test/native-lith-stamp.test.mjs.
test("the native lith is kept only for the same toolchain, profile and binary", () => {
  const root = join(import.meta.dirname, "../..");
  using dir = tree({ "bin/lith": "binary", "bin/clang": "clang", "lib/libLLVM.so": "llvm" });
  const at = name => join(dir.path, name);
  assert.equal(nativeIsCurrent(root, dir.path, false), false, "no stamp");
  for (const stage of [1, 2]) {
    stampNativeBuild(root, dir.path, nativeBuildInputs(root, dir.path, false), stage);
    assert.equal(nativeIsCurrent(root, dir.path, false), true, "stage " + stage);
  }
  assert.equal(nativeIsCurrent(root, dir.path, true), false, "a dev binary is not the release one");
  for (const name of ["bin/lith", "bin/clang", "lib/libLLVM.so"]) {
    const body = readFileSync(at(name));
    writeFileSync(at(name), "changed");
    assert.equal(nativeIsCurrent(root, dir.path, false), false, name);
    writeFileSync(at(name), body);
  }
  rmSync(at("bin/lith"));
  assert.equal(nativeIsCurrent(root, dir.path, false), false, "no binary");
});

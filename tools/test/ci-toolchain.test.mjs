// The archive in which a build job hands its toolchain to the test jobs (tools/ci/toolchain.mjs). It is made with the tar of the
// machine, and those of Linux and macOS do not read their arguments alike.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pack } from "../ci/toolchain.mjs";

test("the archive holds what was built, and of the packages only what git ignores", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "pack-"));
  const root = join(temp.path, "tree"), archive = join(temp.path, "toolchain.tar");
  const write = (path, text = path) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  write(".gitignore", "out/\ntarget/\nbuilt/\nnode_modules/\n");
  write("packages/a/src.ts");
  write("packages/a/built/with a space.js");
  write("packages/a/node_modules/dep/index.js");
  write("out/toolchain/bin/lith");
  write("out/package-outputs/a.json");
  write("out/checker/stage1/triple/stamp.json");
  write("out/checker/triple/other");
  write("out/other");
  write("target/triple/lith/liblith_prebuild.a");
  write("target/triple/lith/other");
  execFileSync("git", ["init", "-q"], { cwd: root });
  const held = () => {
    pack(archive, root);
    return execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).split("\n").filter(path => path && !path.endsWith("/")).sort();
  };
  const files = ["out/checker/stage1/triple/stamp.json", "out/package-outputs/a.json", "out/toolchain/bin/lith", "packages/a/built/with a space.js", "target/triple/lith/liblith_prebuild.a"];
  assert.deepEqual(held(), files);
  write("out/verdict.json");
  assert.deepEqual(held(), [...files, "out/verdict.json"].sort());
});

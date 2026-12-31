// The native lith's source stamp: a stale or missing stamp FAILS loudly, a fresh one passes.
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import test from "node:test";
import { checkerSourceFiles, nativeBuildInputs, nativeSourceFiles, nativeSourceFingerprint, nativeStampProblem, stampFile, stampNativeBuild } from "../../../tools/build/native-stamp.mjs";
import { hostTriple } from "../src/util/target.ts";
import { compilerSources } from "../../host-native/src/compiler-sources.ts";
import { SOURCE_GROUPS, compilerSourceHashes } from "../../host-node/src/cache-inputs.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const lith = resolve(import.meta.dirname, "../../..");

function fakePrefix(stamp) {
  const prefix = mkdtempSync(join(tmpdir(), "lith-stamp-"));
  mkdirSync(join(prefix, "bin"));
  writeFileSync(join(prefix, "bin", "lith"), "binary");
  if (stamp !== undefined) writeFileSync(stampFile(prefix), stamp + "\n");
  return prefix;
}

test("a bogus stamp fails with the stale message", () => {
  const prefix = fakePrefix("0".repeat(64));
  try { assert.match(nativeStampProblem(lith, prefix), /native lith is stale: run node tools\/lith-native\.mjs build/); }
  finally { rmSync(prefix, { recursive: true, force: true }); }
});

test("a missing stamp fails with the stale message", () => {
  const prefix = fakePrefix(undefined);
  try { assert.match(nativeStampProblem(lith, prefix), /native lith is stale.*missing/); }
  finally { rmSync(prefix, { recursive: true, force: true }); }
});

test("the current fingerprint is accepted and is deterministic", () => {
  const fp = nativeSourceFingerprint(lith);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(nativeSourceFingerprint(lith), fp);
  const prefix = fakePrefix();
  try {
    const inputs = nativeBuildInputs(lith, prefix, false);
    stampNativeBuild(lith, prefix, inputs, 1);
    const binary = join(prefix, "bin", "lith");
    assert.equal(nativeStampProblem(lith, prefix), null);
    const stamp = readFileSync(stampFile(prefix), "utf8");
    const self = createHash("sha256").update(readFileSync(binary)).digest("hex");
    assert.deepEqual(compilerSources(self, stamp), compilerSourceHashes());
    const other = "a".repeat(64);
    assert.deepEqual(compilerSources(other, stamp), { feSource: other, llvmSource: other });
    writeFileSync(binary, "swapped");
    assert.match(nativeStampProblem(lith, prefix), /stale/);
    writeFileSync(binary, "");
    assert.throws(() => stampNativeBuild(lith, prefix, inputs, 1), /empty/);
  } finally { rmSync(prefix, { recursive: true, force: true }); }
});

test("concurrent source, runtime, checker, LLVM or configuration edits prevent publication", t => {
  const prefix = fakePrefix();
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const file = name => join(prefix, name);
  for (const dir of ["packages/compiler/src/fe", "packages/compiler/src/hir", "packages/compiler/src/emit/ir", "packages/compiler/src/driver/codegen", "packages/compiler/src/driver/workers",
    "packages/compiler/src/driver/cache", "packages/compiler/src/util", "packages/llvm/src", "crates/rt/src", "tsrs", "lib"])
    mkdirSync(file(dir), { recursive: true });
  for (const name of [...SOURCE_GROUPS.fe.filter(p => p.endsWith(".ts")).map(p => `packages/${p}`), "packages/compiler/src/driver/codegen/llvm-task.ts"])
    writeFileSync(file(name), "");
  const tmp = file("bin/new");
  writeFileSync(tmp, "new");
  for (const name of ["packages/compiler/src/fe/a.ts", "crates/rt/src/lib.rs", "tsrs/a.patch", "Cargo.toml", "lib/libLLVM.so"]) {
    writeFileSync(file(name), "a");
    const before = nativeBuildInputs(prefix, prefix, true);
    writeFileSync(file(name), "b");
    assert.throws(() => stampNativeBuild(prefix, prefix, before, 1, tmp), /changed during build/, name);
    assert.equal(existsSync(stampFile(prefix)), false);
    assert.equal(readFileSync(file("bin/lith"), "utf8"), "binary");
  }
  const inputs = nativeBuildInputs(prefix, prefix, true);
  assert.notEqual(inputs.config, nativeBuildInputs(prefix, prefix, false).config);
  stampNativeBuild(prefix, prefix, inputs, 2, tmp);
  assert.equal(nativeStampProblem(prefix, prefix), null);
  assert.equal(readFileSync(file("bin/lith"), "utf8"), "new");
  assert.match(readFileSync(stampFile(prefix), "utf8"), /^stage 2$/m);
  writeFileSync(file("lib/libLLVM.so"), "c");
  assert.match(nativeStampProblem(prefix, prefix), /stale/);
});

test("native stamp hashes generated dirs, remoteShim, exports, symbols.bin and handles directory symlinks", t => {
  const prefix = fakePrefix();
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const file = name => join(prefix, name);
  const host = "lib/lith/" + hostTriple(process.platform, process.arch), other = "lib/lith/another-target";
  for (const dir of ["packages/compiler/src/fe", "packages/compiler/src/hir", "packages/compiler/src/emit/ir", "packages/compiler/src/driver/codegen", "packages/compiler/src/driver/workers",
    "packages/compiler/src/driver/cache", "packages/compiler/src/util", "packages/llvm/src",
    "packages/std/src/generated", "crates/rt/src", "tsrs", "lib",
    `${host}/exports`, `${host}/shards`, other, "linked-dir"])
    mkdirSync(file(dir), { recursive: true });
  for (const name of [...SOURCE_GROUPS.fe.filter(p => p.endsWith(".ts")).map(p => `packages/${p}`), "packages/compiler/src/driver/codegen/llvm-task.ts"])
    writeFileSync(file(name), "");
  writeFileSync(file("linked-dir/a.ts"), "export const x = 1;\n");
  symlinkSync(file("linked-dir"), file("packages/std/linked"));
  writeFileSync(file("packages/std/src/generated/view.ts"), "v1");
  writeFileSync(file("lib/liblith_orc_remote.so"), "shim1");
  writeFileSync(file(`${host}/exports/node.txt`), "exp1");
  writeFileSync(file(`${host}/shards/core.a`), "ar1");
  writeFileSync(file(`${host}/shards/core.symbols.bin`), "sym1");
  writeFileSync(file(`${host}/manifest.json`), JSON.stringify({
    shards: { core: { path: "shards/core.a", symbols: "shards/core.symbols.bin" } },
  }));

  const fp1 = nativeBuildInputs(prefix, prefix, false);
  writeFileSync(file("packages/std/src/generated/view.ts"), "v2");
  assert.notEqual(nativeBuildInputs(prefix, prefix, false).sources, fp1.sources, "generated/ changes must alter source fingerprint");

  const fp2 = nativeBuildInputs(prefix, prefix, false);
  for (const mutated of [
    "lib/liblith_orc_remote.so",
    `${host}/exports/node.txt`,
    `${host}/shards/core.symbols.bin`,
  ]) {
    const prev = nativeBuildInputs(prefix, prefix, false).config;
    writeFileSync(file(mutated), "changed-" + mutated);
    assert.notEqual(nativeBuildInputs(prefix, prefix, false).config, prev, mutated);
  }
  assert.ok(fp2.sources);
  const before = nativeBuildInputs(prefix, prefix, false).config;
  for (const name of ["manifest.json", "lithalloc.o"]) writeFileSync(file(other + "/" + name), '{"shards":{}}');
  assert.equal(nativeBuildInputs(prefix, prefix, false).config, before, "lith is linked with the runtime of its own target alone");
});

test("nothing that git ignores is a source: a step that writes it again would make the binary stale", () => {
  const ignored = new Set(execFileSync("git", ["ls-files", "-oi", "--exclude-standard", "--", "packages", "crates", "tsrs", "tools"],
    { cwd: lith, encoding: "utf8", maxBuffer: 1 << 28 }).split("\n"));
  assert.deepEqual(nativeSourceFiles(lith).filter(path => ignored.has(path)), []);
});

test("every module of the binary is a source, and an edit of a pass leaves its checker as it is", () => {
  const sources = new Set(nativeSourceFiles(lith)), found = new Set(), todo = ["packages/host-native/bin/lith.ts", "packages/host-native/src/driver-worker.ts"];
  for (const path of todo) {
    if (found.has(path)) continue;
    found.add(path);
    assert.ok(sources.has(path), path);
    for (const [, to] of readFileSync(join(lith, path), "utf8").matchAll(/^(?:import|export)\b[^"';]*?\bfrom\s+["'](\.{1,2}\/[^"']+)["']/gm)) todo.push(posix.join(posix.dirname(path), to));
  }
  assert.ok(found.size > 300, `${found.size} modules`);
  const checker = new Set(checkerSourceFiles(lith));
  for (const path of ["packages/compiler/src/fe/checker/tir/module.ts", "packages/compiler/src/fe/canonical-tir.ts", "packages/compiler/src/hir/wire/wire.ts", "crates/lith-checker/src/lib.rs", "tsrs/typelith.patch"]) assert.ok(checker.has(path), path);
  assert.deepEqual([...checker].filter(path => /\/(fe\/passes|mir|emit|driver)\//.test(path)), []);
});

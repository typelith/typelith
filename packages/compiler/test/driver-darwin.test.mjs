import assert from "node:assert/strict";
import { ar, enc, macho } from "./support/archive-builder.mjs";
import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { test } from "node:test";
import { join } from "node:path";
import { darwinObjectVersion, darwinTarget, mobileTarget } from "../src/driver/packaging/mobile.ts";
import { readLiblithManifest, resolveToolchain } from "../src/driver/project/prefix.ts";
import { linkArgs } from "../src/driver/toolchain/link.ts";
import { archiveManifest, verifyDarwinObject } from "../src/driver/toolchain/archive.ts";

const targets = [
  ["aarch64-apple-ios", "ios", "iphoneos", "arm64-apple-ios17.0", 2, 17],
  ["aarch64-apple-ios-sim", "ios-sim", "iphonesimulator", "arm64-apple-ios17.0-simulator", 7, 17],
  ["aarch64-apple-darwin", "macos", "macosx", "arm64-apple-macosx14.0", 1, 14],
];
/** A host whose prefix has `rust`'s catalog with the given always-linked shards, and the files of `present`. */
function installed(rust, shards, present = shards) {
  const dir = "/prefix/lib/lith/" + rust;
  const slot = key => ({ path: "shards/" + key + ".a", always: true, requires: [], provides: key === "core" ? ["lith:ffi"] : [] });
  const catalog = { schemaVersion: 1, target: rust, abiSummaryFile: "abi-manifest.json", shards: Object.fromEntries(shards.map(key => [key, slot(key)])) };
  const files = present.map(key => dir + "/shards/" + key + ".a");
  const allocator = dir + "/lithalloc.o";
  const exist = [...files, allocator, "/custom.a", dir + "/manifest.json", dir + "/shards/distribution.json"];
  return { dir, files, allocator, host: {
    platform: "darwin", arch: "arm64", join, env: () => "/prefix",
    exists: path => exist.includes(path),
    readFile: path => {
      assert.ok([dir + "/manifest.json", dir + "/abi-manifest.json"].includes(path), path);
      return enc(JSON.stringify(path.endsWith("abi-manifest.json") ? [{ shard: "core", k: "feature", name: "ffi" }] : catalog));
    },
    run: (_, args) => ({ status: 0, stdout: "/SDK/" + args[1] }),
  } };
}

test("Darwin shards and allocator follow the requested Rust target, including arm64 simulator", () => {
  for (const [rust, , sdk, triple] of targets) {
    const target = darwinTarget(rust);
    assert.equal(target.rustTriple, rust);
    assert.equal(target.sdkName, sdk);
    assert.equal(target.llvmTriple, triple);
    const { host, files, allocator } = installed(rust, ["core", "vendor"]);
    const over = { mobile: mobileTarget(rust) };
    const tc = resolveToolchain(host, "host", over);
    assert.equal(tc.triple, triple);
    assert.equal(tc.allocator, allocator);
    const argv = linkArgs(tc, ["app.o"], "binary", [], "darwin");
    assert.deepEqual(argv.slice(0, 4), ["--target=" + triple, "-isysroot", "/SDK/" + sdk, "-Wl,-dead_strip"]);
    assert.deepEqual(argv.filter(arg => arg.endsWith(".a")).sort(), files);
    const custom = resolveToolchain(host, "host", { ...over, liblith: "/custom.a" });
    assert.deepEqual(linkArgs(custom, [], "binary", [], "darwin").filter(arg => arg.endsWith(".a")), ["/custom.a"]);
    assert.throws(() => resolveToolchain(installed(rust, ["core", "vendor"], ["core"]).host, "host", over), /LITH-TC-002.*vendor/);
  }
});

test("a program built on a Mac for itself runs on the documented macOS, not only on that of the machine", () => {
  const { host } = installed("aarch64-apple-darwin", ["core"]);
  const over = { liblith: "/custom.a", linker: "/clang", prefix: "/prefix" };
  const exists = path => path === "/clang" || path === "/prefix/bin/clang" || host.exists(path);
  // What LLVM says there is the system of the machine, here macOS 26
  const tc = resolveToolchain({ ...host, exists }, "arm64-apple-darwin25.0.0", over);
  assert.deepEqual(linkArgs(tc, [], "binary", [], "darwin").slice(0, 2), ["-fuse-ld=lld", "-mmacosx-version-min=" + darwinTarget("aarch64-apple-darwin").deploymentTarget]);
});

test("a prefix without the shard catalog, such as one assembled with the older shards/manifest.json, says to assemble it again", () => {
  for (const [rust] of targets) {
    const { host, dir, files } = installed(rust, ["core", "vendor"]);
    const old = { ...host, exists: path => [...files, dir + "/shards/manifest.json"].includes(path) };
    assert.throws(() => resolveToolchain(old, "host", { mobile: mobileTarget(rust) }),
      e => e.message.startsWith("error[LITH-TC-002]") && e.message.includes(dir + "/manifest.json") && /assemble the toolchain again/.test(e.message));
  }
});

test("LC_BUILD_VERSION rejects swapped arm64 environments and higher deployment requirements", () => {
  for (const [rust, , , , platform, min] of targets) {
    const obj = new Uint8Array(new Uint32Array([0xfeedfacf, 0x100000c, 0, 1, 1, 24, 0, 0,
      0x32, 24, platform, min << 16, 0, 0]).buffer);
    for (const [other] of targets) {
      const verify = () => verifyDarwinObject(obj, "input.o", darwinTarget(other));
      if (rust === other) verify();
      else assert.throws(verify, /input.o.*platform/);
    }
    obj[46]++;
    assert.throws(() => verifyDarwinObject(obj, "input.o", darwinTarget(rust)), /deployment/);
    obj[32] = 0;
    assert.throws(() => verifyDarwinObject(obj, "input.o", darwinTarget(rust)), /LC_BUILD_VERSION/);
  }
});

test("SDK updates and entry policy invalidate Darwin objects even at a fixed deployment target", () => {
  const version = "f".repeat(64);
  const key = (rust, sdk, form) => darwinObjectVersion({
    run(cmd, args) {
      assert.equal(cmd, "/usr/bin/xcrun");
      assert.deepEqual(args, ["--sdk", darwinTarget(rust).sdkName, "--show-sdk-build-version"]);
      return { status: 0, stdout: sdk + "\n" };
    },
  }, darwinTarget(rust, form), version);
  const device = "aarch64-apple-ios";
  assert.notEqual(key(device, "23F73"), key(device, "23F74"));
  assert.notEqual(key(device, "23F73"), key(device + "-sim", "23F73"));
  assert.notEqual(key(device, "23F73"), key(device, "23F73", "library"));
  assert.throws(() => key(device, ""), /SDK/);
});

test("legacy arm64 iPhoneOS runtime archive members are unambiguously device-only", () => {
  const legacy = new Uint8Array(new Uint32Array([0xfeedfacf, 0x100000c, 0, 1, 1, 16, 0, 0,
    0x25, 16, 10 << 16, 0]).buffer);
  const archive = ar([{ name: "std.o", data: legacy }]);
  const device = darwinTarget("aarch64-apple-ios");
  assert.deepEqual(archiveManifest(archive, "core.a", [], device), []);
  assert.throws(() => archiveManifest(archive, "core.a", [], darwinTarget("aarch64-apple-ios-sim")), /platform/);
  assert.throws(() => verifyDarwinObject(legacy, "prog.o", device), /LC_BUILD_VERSION/);
  legacy[42] = 17;
  assert.throws(() => archiveManifest(ar([{ name: "bad.o", data: legacy }]), "bad.a", [], device), /legacy/);
});

test("iOS archives keep rustc's inline bitcode like macOS", () => {
  for (const [rust, , , , platform, min] of targets) {
    const target = darwinTarget(rust);
    const runtime = JSON.stringify({ k: "runtime", triple: rust,
      layout: { layoutHash: LAYOUT_HASH[64], layoutSymbol: "lith_layout_v" + LAYOUT_HASH[64] }, abi: checkoutAbi });
    const member = macho([
      { seg: "__LITH", sect: "__manifest", data: enc(runtime + '\n{"k":"inline","sym":"lithrt_probe"}\n') },
      { seg: "__LLVM", sect: "__bitcode", data: enc("BC\xc0\xde") },
    ], { platform, minos: min << 16 });
    const lib = readLiblithManifest(ar([{ name: "rt.o", data: member }]), "core.a", target);
    assert.deepEqual(lib.inlineMembers.map(m => [m.name, m.symbols]), [["rt.o", ["lithrt_probe"]]]);
  }
});

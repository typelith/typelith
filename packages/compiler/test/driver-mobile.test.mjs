import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runCli } from "../src/driver/cli.ts";
import { mobileTarget } from "../src/driver/packaging/mobile.ts";
import { resolveCodegen, resolveToolchain } from "../src/driver/project/prefix.ts";
import { linkArgs } from "../src/driver/toolchain/link.ts";

function host(env = {}) {
  return {
    platform: "darwin", arch: "arm64", join, env: name => env[name],
    // This fixture models a monolithic prefix: no shard catalog (shards/ or the
    // target-level manifest.json). The sharded and incomplete prefix cases use
    // real manifest rows in driver-darwin.test.mjs.
    exists: path => !/datagen(\.exe)?$/.test(path) && !path.endsWith("/manifest.json") && !path.split("/").includes("shards"),
    run: (cmd, args) => {
      assert.equal(cmd, "/usr/bin/xcrun");
      assert.deepEqual(args, ["--sdk", "iphonesimulator", "--show-sdk-path"]);
      return { status: 0, stdout: "/SDK path\n" };
    },
  };
}

test("Android on Darwin selects Bionic, target archive and allocator, without Darwin flags", () => {
  const over = { prefix: "/prefix", mobile: mobileTarget("aarch64-linux-android") };
  assert.equal(resolveCodegen(host(), "arm64-apple-darwin", over).triple, "aarch64-linux-android29");
  assert.throws(() => resolveToolchain(host(), "arm64-apple-darwin", over), /ANDROID_NDK_HOME/);
  const tc = resolveToolchain(host({ ANDROID_NDK_HOME: "/ndk" }), "arm64-apple-darwin", over);
  const dir = "/prefix/lib/lith/aarch64-linux-android";
  const ndk = "/ndk/toolchains/llvm/prebuilt/darwin-x86_64";
  assert.equal(tc.cpu, "generic");
  assert.equal(tc.dsymutil, undefined);
  assert.equal(tc.linker, ndk + "/bin/clang");
  const rows = ["android", "linux", "macos", "android"].map(os => ({ os, lib: "lib-" + os }));
  assert.deepEqual(linkArgs(tc, ["a.o"], "prog", rows, "darwin"), [
    "--target=aarch64-linux-android29", "--sysroot=" + ndk + "/sysroot", "-fuse-ld=lld",
    "-Wl,--dynamic-linker=/system/bin/linker64", "-Wl,-z,max-page-size=16384", "-Wl,--gc-sections", "a.o", dir + "/lithalloc.o", dir + "/liblith.a",
    "-o", "prog", "-llib-android",
  ]);
  const shared = linkArgs({ ...tc, liblith: "/a dir/x.a" }, [], "prog", [{ os: "android", shared: "libextra.so" }, { os: "ios", shared: "libother.so" }], "darwin");
  assert.deepEqual(shared.slice(-2), ["-Wl,--as-needed", "/a dir/libextra.so"], "beside the archive, and only if needed");
  assert.throws(() => linkArgs(tc, [], "prog", [{ os: "android", shared: "../libx.so" }], "darwin"), /shared library name/);
});

test("Android x86_64 (the emulator ABI) is a first-class target with an SSE4.2 baseline and its own archive", () => {
  const mobile = mobileTarget("x86_64-linux-android");
  assert.deepEqual({ ...mobile }, { rust: "x86_64-linux-android", triple: "x86_64-linux-android29", os: "android", arch: "x64" });
  const over = { prefix: "/prefix", mobile };
  const codegen = resolveCodegen(host(), "arm64-apple-darwin", over);
  assert.equal(codegen.triple, "x86_64-linux-android29");
  assert.equal(codegen.cpu, "x86-64-v2", "no AVX2 guarantee on Android x86_64: not the desktop v3 baseline");
  assert.equal(codegen.liblith, "/prefix/lib/lith/x86_64-linux-android/liblith.a");
  assert.equal(mobileTarget("aarch64-linux-android").arch, "arm64");
});

test("iOS simulator gets the simulator deployment triple, SDK and iOS frameworks", () => {
  const mobile = mobileTarget("aarch64-apple-ios-sim");
  const tc = resolveToolchain(host(), "arm64-apple-darwin", { prefix: "/p", mobile });
  const args = linkArgs(tc, [], "app", [{ os: "ios", framework: "Security" }], "darwin");
  assert.deepEqual(args.slice(0, 4), ["--target=arm64-apple-ios17.0-simulator", "-isysroot", "/SDK path", "-Wl,-dead_strip"]);
  assert.equal(tc.liblith, "/p/lib/lith/aarch64-apple-ios-sim/liblith.a");
  assert.deepEqual(tc.providerArchives, []);
  assert.deepEqual(args.slice(-2), ["-framework", "Security"]);
  assert.equal(mobileTarget("aarch64-apple-ios").sdk, "iphoneos");
});

test("the checker switches conditional imports across targets sharing one frontend cache", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-mobile-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const h = createNodeCliHost({ ...process.env, LITH_HOME: dir });
  const write = (name, text) => writeFileSync(join(dir, name), text);
  write("package.json", JSON.stringify({ name: "mobile", type: "module", imports: {
    "#platform": { "lith-ios": "./ios.ts", "lith-macos": "./macos.ts", "lith-android": "./android.ts", "lith-linux": "./linux.ts", "lith-windows": "./windows.ts", default: "./fallback.ts" },
  } }));
  write("main.ts", 'import { value } from "#platform"; console.log(value);');
  for (const name of ["ios", "macos", "android", "linux", "windows", "fallback"]) write(name + ".ts", 'export const value = "' + name + '";');
  const opts = ["--jobs", "1", "--cache-dir", join(dir, "cache")];
  const native = { darwin: "macos", linux: "linux", win32: "windows" }[h.platform] ?? "fallback";
  for (const [target, name] of [["aarch64-linux-android", "android"], ["aarch64-apple-ios-sim", "ios"], ["aarch64-apple-ios", "ios"], ["x86_64-unknown-linux-gnu", "linux"], ["x86_64-pc-windows-msvc", "windows"], ["aarch64-apple-darwin", "macos"], [undefined, native]]) {
    const out = join(dir, "hir-" + (target ?? "native"));
    const args = ["build", join(dir, "main.ts"), "--emit", "hir", "-o", out, ...opts];
    if (target) args.push("--target", target);
    assert.equal(await runCli(h, args), 0);
    const modules = readFileSync(join(out, "modules.txt"), "utf8");
    assert.match(modules, new RegExp(name + "\\.ts"));
  }
  let programs = 0;
  const { openChecker } = h;
  h.openChecker = (...how) => { programs++; return openChecker(...how); };
  assert.equal(await runCli(h, ["check", join(dir, "main.ts"), "--all-targets", ...opts]), 0);
  assert.equal(programs, 6);
  let err = "";
  h.stderr = text => { err += text; };
  const foreign = h.arch === "arm64" ? "x86_64-unknown-linux-gnu" : "aarch64-unknown-linux-gnu";
  for (const target of ["aarch64-linux-android", ...(h.platform === "linux" ? [foreign] : [])]) {
    err = "";
    assert.equal(await runCli(h, ["run", join(dir, "main.ts"), "--target", target]), 2);
    assert.match(err, /build \/ check/);
  }
  if (h.platform === "linux") {
    err = "";
    const offline = Object.create(h, { libllvm: { value: "/unused/libLLVM.so" } });
    assert.equal(await runCli(offline, ["build", join(dir, "main.ts"), "--target", foreign, "--jobs", "1"]), 1);
    assert.match(err, /linux-sysroot\.mjs|archive --target/);
  }
  assert.equal(await runCli(h, ["check", join(dir, "main.ts"), "--target", "bogus"]), 2);
  assert.match(err, /bogus/);
});

test("the NDK's own directory for the host is used, and on Linux arm64 our own clang with its libraries", () => {
  const over = { prefix: "/prefix", mobile: mobileTarget("aarch64-linux-android") };
  const ndk = "/ndk/toolchains/llvm/prebuilt/";
  for (const [platform, tag, exe] of [["linux", "linux-x86_64", ""], ["win32", "windows-x86_64", ".exe"]]) {
    const tc = resolveToolchain({ ...host({ ANDROID_NDK_HOME: "/ndk" }), platform, arch: "x64" }, "arm64-apple-darwin", over);
    assert.equal(tc.linker, ndk + tag + "/bin/clang" + exe);
  }
  // The NDK has no programs for this one
  const arm = resolveToolchain({ ...host({ ANDROID_NDK_HOME: "/ndk" }), platform: "linux", cacheFs: { list: path => (assert.equal(path, ndk + "linux-x86_64/lib/clang"), [{ name: "18" }]) } }, "arm64-apple-darwin", over);
  assert.equal(arm.linker, "/prefix/bin/clang-unwrapped");
  assert.ok(arm.linkerFlags.includes(`-resource-dir=${ndk}linux-x86_64/lib/clang/18`));
});

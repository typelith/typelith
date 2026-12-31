import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { resolveCrossTarget } from "../src/driver/commands/mobile.ts";
import { linkShards, linuxLinkInputs, resolveToolchain, rustTriple } from "../src/driver/project/prefix.ts";
import { linkArgs } from "../src/driver/toolchain/link.ts";
import { runLith } from "./support/lith.mjs";
import { archiveBuild } from "../../../tools/build/liblith-cas.mjs";
import { toolchain } from "../../../tools/lib/toolchain.mjs";

const targets = [
  ["x86_64", "x64", 62, "/lib64/ld-linux-x86-64.so.2"],
  ["aarch64", "arm64", 183, "/lib/ld-linux-aarch64.so.1"],
];
const resolve = (host, triple, command = "build") =>
  resolveCrossTarget(host, triple, command, command === "check", undefined, false, message => { throw Error(message); });

function fixture(triple, interpreter, arch, env = {}) {
  const dir = "/p/lib/lith/" + triple;
  const root = dir + "/sysroot";
  const slot = key => ({ path: "shards/" + key + ".a", always: true, requires: [], provides: key === "core" ? ["lith:ffi"] : [] });
  const manifest = { schemaVersion: 1, glibc: "2.31", target: triple, abiSummaryFile: "abi-manifest.json",
    shards: { vendor: slot("vendor"), core: slot("core") } };
  const files = new Map([
    [root + interpreter, ""],
    [dir + "/manifest.json", JSON.stringify(manifest)],
    [dir + "/abi-manifest.json", JSON.stringify([{ shard: "core", k: "feature", name: "ffi" }])],
    [dir + "/lithalloc.o", ""], [dir + "/shards/core.a", ""], [dir + "/shards/vendor.a", ""],
    [root + "/usr/include/features.h", "#define __GLIBC__ 2\n#define __GLIBC_MINOR__ 31\n"],
    ["/p/bin/clang", ""], ["/p/bin/clang-unwrapped", ""],
  ]);
  const links = new Map();
  const host = { arch, platform: "linux", join: posix.join, env: key => env[key], frontendFs: { realpath: file => links.get(file) ?? file },
    exists: file => files.has(file), readFile: file => Buffer.from(files.get(file)),
    readFileIfExists: file => files.has(file) ? Buffer.from(files.get(file)) : undefined };
  const build = (extra = {}) => resolveToolchain(host, rustTriple("linux", arch),
    { prefix: "/p", ...resolve(host, triple), ...extra });
  return { dir, root, host, files, links, manifest, build };
}

for (const [name, arch, , interpreter] of targets) {
  const triple = name + "-unknown-linux-gnu";
  const key = "LITH_LINUX_SYSROOT_" + name.toUpperCase();
  const other = arch === "x64" ? "arm64" : "x64";
  test(triple + " uses its own loader and runtime on either Linux host", () => {
    for (const hostArch of [arch, other]) {
      const env = {};
      const { build, files, root, dir } = fixture(triple, interpreter, hostArch, env);
      const tc = build();
      assert.equal(tc.triple, triple);
      assert.equal(tc.cpu, arch === "x64" ? "x86-64-v3" : "generic");
      assert.equal(tc.features, arch === "x64" ? "" : "+v8.2a,+fp-armv8,+neon,+outline-atomics");
      assert.equal(tc.linker, "/p/bin/clang-unwrapped");
      assert.deepEqual(linkArgs(tc, ["hello.o"], "hello", [], "linux"), [
        "--target=" + triple, "--sysroot=" + root, "-fuse-ld=lld", "-Wl,--dynamic-linker=" + interpreter,
        "-Wl,--gc-sections", "hello.o", dir + "/lithalloc.o", dir + "/shards/vendor.a", dir + "/shards/core.a",
        "-o", "hello", "-lpthread", "-ldl", "-lm",
      ]);
      env[key] = "/other root";
      const header = "/usr/include/features.h";
      files.set(env[key] + header, files.get(root + header));
      files.set(env[key] + interpreter, "");
      assert.ok(build().linkerFlags.includes("--sysroot=/other root"));
      files.delete("/p/bin/clang-unwrapped");
      assert.equal(build().linker, "/p/bin/clang");
    }
  });

  test(triple + " diagnoses each missing input and never falls back to the host", () => {
    const env = {};
    const { build, files, links, root, dir, manifest, host } = fixture(triple, interpreter, arch, env);
    const fix = "node tools/lith-native.mjs archive --target " + triple;
    const fails = (...parts) => assert.throws(build, error => {
      for (const part of parts) assert.ok(error.message.includes(part), error.message);
      return true;
    });
    env[key] = "/missing";
    fails(key, "/missing", "node tools/build/linux-sysroot.mjs " + name);
    delete env[key];
    files.delete(root + interpreter);
    fails(root + interpreter, "node tools/build/linux-sysroot.mjs " + name);
    files.set(root + interpreter, "");
    files.set(dir + "/liblith.a", "");
    for (const file of ["manifest.json", "abi-manifest.json", "lithalloc.o", "shards/core.a", "shards/vendor.a"]) {
      const path = dir + "/" + file, contents = files.get(path);
      files.delete(path);
      fails(path, fix);
      files.set(path, contents);
    }
    files.set("/custom.a", "");
    assert.throws(() => build({ liblith: "/custom.a" }), /custom\.a.*sysroot.*archive --target/);
    const stamp = glibc => files.set("/custom.a.stamp.json", JSON.stringify({ sources: "0".repeat(64), glibc }));
    stamp("2.44");
    assert.throws(() => build({ liblith: "/custom.a" }), /custom\.a.*glibc 2\.31.*2\.44/);
    stamp("2.31");
    const custom = build({ liblith: "/custom.a" });
    assert.deepEqual([custom.liblith, custom.providerArchives, custom.allocator], ["/custom.a", [], dir + "/lithalloc.o"]);
    assert.ok(custom.linkerFlags.includes("--sysroot=" + root));
    env.LITH_LLVM = "/llvm/bin";
    fails("/llvm/bin/clang", "LITH_LLVM", "node tools/lith-native.mjs prefix");
    files.set("/llvm/bin/clang", "");
    assert.equal(build().linker, "/llvm/bin/clang", "the LLVM that is named wins over that of the prefix");
    links.set("/p/bin/clang", "/llvm/bin/clang");
    assert.equal(build().linker, "/p/bin/clang-unwrapped", "the same clang, without the wrapper of its system");
    delete env.LITH_LLVM;
    const { index } = linuxLinkInputs(host, { prefix: "/p", ...resolve(host, triple) });
    const missing = () => linkShards(host, index, new Map(), { defined: [], undefined: [] });
    assert.throws(missing, e => e.message.includes(dir + "/manifest.json") && e.message.includes(fix));
    index.slots.get("vendor").symbols = "shards/vendor.symbols.bin";
    assert.throws(missing, e => e.message.includes(dir + "/shards/vendor.symbols.bin") && e.message.includes(fix));
    for (const glibc of [undefined, "2.44"]) {
      files.set(dir + "/manifest.json", JSON.stringify({ ...manifest, glibc }));
      fails(dir + "/manifest.json", "glibc 2.31", glibc ?? "not recorded", fix);
    }
    const header = root + "/usr/include/features.h";
    files.set(header, "#define __GLIBC__ 2\n#define __GLIBC_MINOR__ 44\n");
    fails(header, "2.44", "node tools/build/linux-sysroot.mjs " + name);
    files.delete(header);
    fails(key, root, "node tools/build/linux-sysroot.mjs " + name);
    const native = resolveToolchain(host, triple, { prefix: "/p" });
    assert.equal(native.linker, "/p/bin/clang");
    assert.equal(native.linkerFlags, undefined);
  });

  test(triple + " only cross-links on Linux and never runs a foreign image", () => {
    const host = { platform: "linux", arch: other };
    assert.equal(resolve(host, triple, "check").mobile.rust, triple);
    for (const command of ["run", "watch"]) {
      assert.throws(() => resolve(host, triple, command), /build \/ check/);
      assert.equal(resolve({ ...host, arch }, triple, command).mobile, undefined);
    }
    assert.equal(resolve(host, undefined).mobile, undefined);
    assert.equal(resolve(host, name + "-unknown-linux-musl", "check").mobile.rust, name + "-unknown-linux-musl");
    assert.throws(() => resolve(host, name + "-unknown-freebsd"), /unsupported --target/);
    assert.throws(() => resolve({ platform: "darwin", arch: "arm64" }, triple), /unsupported --target/);
  });

  test(triple + " scopes C flags to the archive target", () => {
    const flags = ["--target=" + triple, "--sysroot=/sysroot"];
    const linux = { clang: "/real/clang", glibc: "2.31", cflags: [...flags, "-resource-dir=/headers"], ldflags: [...flags, "-fuse-ld=lld"] };
    const { env, args } = archiveBuild(triple, linux);
    const suffix = triple.replaceAll("-", "_");
    for (const compiler of ["CC", "CXX"]) {
      assert.equal(env[compiler + "_" + suffix], linux.clang);
      assert.equal(env[compiler], process.env[compiler]);
    }
    assert.equal(env["AR_" + suffix], "llvm-ar");
    assert.equal(env["CARGO_TARGET_" + suffix.toUpperCase() + "_LINKER"], linux.clang);
    for (const key of ["CFLAGS", "CXXFLAGS"]) assert.equal(env[key + "_" + suffix], linux.cflags.join(" "));
    assert.equal(args[args.indexOf("--target") + 1], triple);
    assert.notEqual(env.CARGO_TARGET_DIR, archiveBuild(triple).env.CARGO_TARGET_DIR);
  });
}

test("release hello for both Linux architectures has a distribution ELF ABI", async t => {
  if (process.platform !== "linux") return t.skip("requires Linux to build on");
  const { prefix } = toolchain();
  const missing = [];
  for (const [name] of targets) {
    const dir = join(prefix, "lib/lith", name + "-unknown-linux-gnu");
    const root = process.env["LITH_LINUX_SYSROOT_" + name.toUpperCase()] || join(dir, "sysroot");
    for (const file of [join(root, "usr/include/features.h"), join(dir, "manifest.json"), join(dir, "lithalloc.o")])
      if (!existsSync(file)) missing.push(file);
  }
  if (missing.length) return t.skip(`NOT RUN: no system files of both architectures (${missing.join(", ")})`);
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cross-"));
  const main = join(tmp.path, "main.ts");
  writeFileSync(main, 'console.log("hello");\n');
  const env = { ...process.env, LITH_HOME: prefix };
  for (const [name, , machine, loader] of targets) {
    const triple = name + "-unknown-linux-gnu", exe = join(tmp.path, name);
    const { code, stderr } = await runLith(["build", main, "--release", "--target", triple, "-o", exe,
      "--jobs", "1", "--cache-dir", join(tmp.path, "cache")], { env });
    assert.equal(code, 0, stderr);
    const bytes = readFileSync(exe);
    assert.equal(bytes.toString("latin1", 0, 6), "\x7fELF\x02\x01");
    assert.equal(bytes.readUInt16LE(18), machine, triple);
    const elf = execFileSync("readelf", ["-W", "-l", "-d", "--dyn-syms", exe],
      { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    assert.equal(/Requesting program interpreter: ([^\]]+)\]/.exec(elf)?.[1], loader);
    assert.doesNotMatch(elf, /\((?:RPATH|RUNPATH)\)/);
    const symbols = [...elf.matchAll(/(\S+@+GLIBC_(\d+)\.(\d+)(?:\.(\d+))?)/g)];
    assert.ok(symbols.length, "expected versioned glibc imports");
    const newer = symbols.filter(([, , major, minor, patch]) =>
      +major > 2 || (+major === 2 && (+minor > 31 || (+minor === 31 && +patch > 0)))).map(m => m[1]);
    assert.deepEqual(newer, [], triple + " requires newer glibc symbols\n" + newer.join("\n"));
    assert.equal(bytes.includes("/nix/store"), false, triple);
  }
});

test("the default output is named for what the target runs, not for the host that builds it", async () => {
  const { defaultOutput } = await import("../src/driver/build.ts");
  const name = (platform, os) => defaultOutput({ platform, cwd: () => "/w", join: (...p) => p.join("/"), frontendFs: { readFileUtf8: () => undefined, exists: () => false, fileExists: () => false, realpath: p => p } }, "/w/app.ts", os);
  assert.deepEqual([name("win32", "android"), name("win32", undefined), name("linux", undefined), name("linux", "windows")],
    ["/w/dist/app", "/w/dist/app.exe", "/w/dist/app", "/w/dist/app.exe"]);
});

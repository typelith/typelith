import "../src/ts-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { runCli } from "../../compiler/src/driver/cli.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";
import { runCommand } from "../../compiler/src/driver/commands/run.ts";
import { digest } from "../src/commands/source.mjs";
import { benchStats } from "../src/commands/suite.mjs";
import { inspect } from "../../compiler/src/driver/commands/inspect.ts";
import { discover } from "../src/commands/control.mjs";

function context(t) {
  const dir = mkdtempSync(join(tmpdir(), "command-unit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, ".lith");
  const output = [];
  const host = createNodeCliHost({ ...process.env, LITH_DATA_DIR: home, LITH_CACHE_DIR: join(home, "cache"), LITH_HOME: undefined });
  host.platform = "linux";
  host.arch = "arm64";
  host.cwd = () => dir;
  host.stdout = s => output.push(s);
  const run = async (...argv) => {
    const status = await runCli(host, [...argv, "--json"]);
    const packet = JSON.parse(output.shift());
    assert.equal(packet.schemaVersion, 1);
    assert.equal(packet.command, argv[0]);
    assert.equal(packet.status, status);
    return packet;
  };
  return { home, dir, run, host };
}

test("offline explanations, unknown codes and reserved routes", async t => {
  const { run, host } = context(t);
  for (const code of ["TSS1064", "LITH-FFI-001", "LITH-TC-002"]) {
    const { result } = await run("explain", code);
    assert.equal(result.code, code);
    assert.ok(result.reason && result.rewrite);
  }
  assert.match((await run("explain", "unknown")).error.message, /Unknown/);
  for (const name of ["bindgen", "db", "run", "watch"]) assert.equal(await runCommand(host, name, [], true, {}), undefined);
});

test("scaffolds are independent and never overwrite existing source", async t => {
  const { run } = context(t);
  for (const kind of ["cli", "http", "lib", "lapis"]) {
    const { result } = await run("init", kind, "--template", kind);
    const pkg = JSON.parse(readFileSync(join(result.dir, "package.json")));
    assert.equal(pkg.name, kind);
    const path = join(result.dir, pkg.main);
    assert.ok(readFileSync(path).length);
    writeFileSync(path, "mine");
    assert.equal((await run("init", kind)).status, 1);
    assert.equal(readFileSync(path, "utf8"), "mine");
  }
  const named = await run("init", "项目", "--template", "cli");
  assert.equal(JSON.parse(readFileSync(join(named.result.dir, "package.json"))).name, "app");
});

test("cache drops old generation first and preserves referenced CAS entries", async t => {
  const { run, home } = context(t);
  const root = (await run("cache", "status")).result.root;
  for (const gen of ["cur", "old"]) {
    mkdirSync(join(root, gen, "obj"), { recursive: true });
    writeFileSync(join(root, gen, "obj/data"), "abcd");
  }
  const cas = join(home, "cas/sha256/aa");
  mkdirSync(cas, { recursive: true });
  const file = join(cas, "a".repeat(64));
  writeFileSync(file, "ok");
  linkSync(file, join(home, "link"));
  const orphan = file.slice(0, -1) + "b", installing = file.slice(0, -1) + "c";
  for (const path of [orphan, installing]) writeFileSync(path, "gone");
  utimesSync(orphan, 1000, 1000);
  assert.equal((await run("cache", "gc", "--max-size", "bad")).status, 1);
  const { result } = await run("cache", "gc", "--max-size", "4");
  assert.deepEqual(result.tiers.obj, { cur: 4, old: 0 });
  assert.equal(result.cas.reclaimed, 4);
  assert.equal((await run("cache", "clean")).result.bytes, 0);
  assert.ok(!existsSync(orphan));
  assert.ok(existsSync(installing), "an install links what it wrote a moment ago");
  assert.ok(existsSync(file));
});

test("cache status counts what evictions and other formats left; gc and clean remove it", async t => {
  const { run } = context(t);
  const root = (await run("cache", "status")).result.root;
  const plant = () => {
    for (const dir of [join(root, "cur/obj"), join(root, "old.tmp-1-2/obj"), join(root, "../v2/cur/tir"), join(root, "../aa")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "data"), "abcd");
    }
  };
  plant();
  const status = (await run("cache", "status")).result;
  assert.deepEqual([status.bytes, status.stale, status.tiers.obj], [16, 12, { cur: 4, old: 0 }]);
  const gc = (await run("cache", "gc")).result;
  assert.deepEqual([gc.bytes, gc.stale, gc.reclaimed], [4, 0, 12]);
  assert.deepEqual([readdirSync(join(root, "..")), readdirSync(root)], [["v3"], ["cur"]]);
  plant();
  const clean = (await run("cache", "clean")).result;
  assert.deepEqual([clean.bytes, clean.stale, clean.reclaimed], [0, 0, 16]);
  assert.deepEqual([readdirSync(join(root, "..")), readdirSync(root)], [["v3"], []]);
});

test("offline OCI bundle verifies content and links shards into a pinned prefix", async t => {
  const { dir, home, run } = context(t);
  const target = "aarch64-unknown-linux-gnu";
  const blobs = join(dir, "blobs/sha256");
  mkdirSync(blobs, { recursive: true });
  const blob = bytes => {
    const hash = digest(bytes);
    writeFileSync(join(blobs, hash), bytes);
    return { digest: "sha256:" + hash, size: bytes.length };
  };
  const tar = (...paths) => zstdCompressSync(execFileSync("tar", ["--format=ustar", "-cf", "-", ...paths], { cwd: dir }));
  const shards = {}, layers = [];
  // Every shard's symbol index ships with the metadata (target-manifest layer): the link closure resolves over all of them.
  const { encodeSymbolIndex } = await import("../../compiler/src/driver/toolchain/archive.ts");
  const symbols = encodeSymbolIndex([]);
  mkdirSync(join(dir, "shards"));
  // Like tools/build/liblith-cas.mjs produce: hot and inspect replace core with their own variant, inspect adds dev-inspect, and
  // the ABI summary's feature rows say what each physical shard can do (the import verifies all three flavors against the target).
  const features = { "core": ["ffi"], "core-hot": ["ffi", "hot"], "core-inspect": ["ffi", "hot", "inspect"], "dev-inspect": [], "vendor": [] };
  for (const key of ["vendor", "core", "core-hot", "core-inspect", "dev-inspect"]) {
    const data = Buffer.from(key);
    const table = "shards/" + key + ".symbols.bin";
    writeFileSync(join(dir, table), symbols);
    shards[key] = { symbols: table, symbolsSha256: digest(symbols), path: "shards/" + key + ".a", sha256: digest(data), size: data.length, requires: [],
      provides: key.startsWith("core") ? ["lith:ffi"] : [], always: true };
    layers.push({ ...blob(zstdCompressSync(data)), annotations: { "dev.lith.role": "target-shard", "dev.lith.target": target,
      "dev.lith.shard": key, "dev.lith.unpacked.sha256": digest(data), "dev.lith.unpacked.size": String(data.length) } });
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ schemaVersion: 1, lithVersion: "1.2.3", target,
    shards, abiSummaryFile: "abi-manifest.json", flavors: { hot: { add: [], replace: { core: "core-hot" } }, plain: { add: [], replace: {} },
      inspect: { add: ["dev-inspect"], replace: { core: "core-inspect" } } } }));
  writeFileSync(join(dir, "abi-manifest.json"), JSON.stringify(Object.entries(features)
    .flatMap(([shard, names]) => names.map(name => ({ k: "feature", name, shard })))));
  layers.push({ ...blob(tar("manifest.json", "abi-manifest.json", "shards")), annotations: { "dev.lith.role": "target-manifest", "dev.lith.target": target } });
  const allocator = Buffer.from("allocator");
  layers.push({ ...blob(zstdCompressSync(allocator)), annotations: { "dev.lith.role": "target-allocator", "dev.lith.target": target,
    "dev.lith.path": "lib/lith/" + target + "/lithalloc.o", "dev.lith.unpacked.sha256": digest(allocator), "dev.lith.unpacked.size": String(allocator.length) } });
  // The standard library that inspected programs are compiled with is a layer of its own
  const std = "lib/lith/" + target + "/inspect-std";
  mkdirSync(join(dir, std, "src/lith"), { recursive: true });
  writeFileSync(join(dir, std, "internal-system.d.ts"), "declarations");
  writeFileSync(join(dir, std, "src/lith/fs.ts"), "source");
  const stdTar = (...args) => execFileSync("tar", ["--format=ustar", "-cf", "-", "-C", join(dir, std), ...args]);
  const stdLayer = bytes => ({ ...blob(zstdCompressSync(bytes)), mediaType: "application/vnd.lith.file.v1+zstd", annotations: {
    "dev.lith.role": "target-inspect-std", "dev.lith.target": target, "dev.lith.path": std + ".tar",
    "dev.lith.unpacked.sha256": digest(bytes), "dev.lith.unpacked.size": String(bytes.length) } });
  layers.push(stdLayer(stdTar("internal-system.d.ts", "src")));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/lith"), "example host");
  chmodSync(join(dir, "bin/lith"), 0o755);
  const launcher = version => `#!/bin/sh\necho launcher ${version} "$@"\n`;
  writeFileSync(join(dir, "bin/lith-dispatch"), launcher("1.2.3"));
  chmodSync(join(dir, "bin/lith-dispatch"), 0o755);
  writeFileSync(join(dir, "bin/README"), "not a program");
  writeFileSync(join(dir, "bin/lith.txt"), "example host");
  layers.push({ ...blob(tar("bin")), annotations: { "dev.lith.role": "host-lith" } });
  const ref = blob(Buffer.from(JSON.stringify({ layers })));
  writeFileSync(join(dir, "index.json"), JSON.stringify({ manifests: [{ ...ref, platform: { os: process.platform, architecture: process.arch === "x64" ? "amd64" : process.arch }, annotations: { "dev.lith.target": target } }] }));
  writeFileSync(join(dir, "offline.tar.zst"), tar("index.json", "blobs"));
  const packet = await run("toolchain", "import", "offline.tar.zst");
  assert.equal(packet.status, 0, packet.error?.message);
  assert.equal(readFileSync(join(packet.result.prefix, std, "src/lith/fs.ts"), "utf8"), "source");
  // a host member's execute bit comes from its tar mode, not from living under bin/
  assert.notEqual(statSync(join(packet.result.prefix, "bin/lith")).mode & 0o111, 0);
  assert.equal(statSync(join(packet.result.prefix, "bin/README")).mode & 0o111, 0);
  // nor from another file with the same bytes
  assert.equal(statSync(join(packet.result.prefix, "bin/lith.txt")).mode & 0o111, 0);
  assert.deepEqual((await run("toolchain", "list")).result.versions, ["1.2.3"]);
  // a CAS entry that was left without its mode is repaired by the next install
  const hostHash = digest(Buffer.from("example host"));
  chmodSync(join(home, "cas/sha256", hostHash.slice(0, 2), hostHash + "x"), 0o644);
  assert.equal((await run("toolchain", "import", "offline.tar.zst")).status, 0);
  assert.notEqual(statSync(join(packet.result.prefix, "bin/lith")).mode & 0o111, 0);
  // What is installed on the PATH chooses the version; a toolchain without it is not made the default
  const entry = join(home, "bin/lith"), started = () => execFileSync(entry, ["a b"], { encoding: "utf8" });
  const launcherFile = join(packet.result.prefix, "bin/lith-dispatch"), launcherBytes = readFileSync(launcherFile);
  rmSync(launcherFile);
  const refused = await run("toolchain", "use", "1.2.3");
  assert.equal(refused.status, 1);
  assert.match(refused.error.message, /bin\/lith-dispatch/);
  assert.deepEqual([existsSync(entry), existsSync(join(home, "config.json"))], [false, false]);
  writeFileSync(launcherFile, launcherBytes, { mode: 0o755 });
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  assert.equal(started(), "launcher 1.2.3 a b\n");
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  assert.equal(started(), "launcher 1.2.3 a b\n");
  await run("init");
  assert.equal((await run("toolchain", "pin", "1.2.3")).status, 0);
  assert.equal((await run("toolchain", "verify")).status, 0);
  // the inspect flavor's variants (manifest flavors) stay optional even though their slots say always
  const state = (await run("doctor")).result.installation.targets[0].shards;
  assert.deepEqual(state.map(s => [s.slot, s.required]),
    [["vendor", true], ["core", true], ["core-hot", true], ["core-inspect", false], ["dev-inspect", false]]);
  // The files a link needs beside the shards
  for (const name of ["shards/vendor.symbols.bin", "lithalloc.o", "inspect-std/internal-system.d.ts"]) {
    const path = join(home, "toolchains/1.2.3/lib/lith", target, name), bytes = readFileSync(path);
    for (const damage of [() => rmSync(path), () => writeFileSync(path, "")]) {
      damage();
      assert.equal((await run("toolchain", "verify")).status, 1, name);
      assert.equal((await run("doctor")).result.installation.ok, false, name);
      writeFileSync(path, bytes);
    }
    assert.equal((await run("toolchain", "verify")).status, 0);
  }
  // A nested package without a pin has the pin above it, as for the launcher; `pin` writes to the nested one
  const { settings } = await import("../../compiler/src/host/commands/toolchain.ts");
  const { toolchainIO } = await import("../src/commands/toolchain.mjs");
  const nested = join(dir, "packages/nested");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "package.json"), "{}");
  const config = JSON.parse(readFileSync(join(home, "config.json")));
  writeFileSync(join(home, "config.json"), JSON.stringify({ ...config, defaultToolchain: "9.9.9" }));
  const at = settings(toolchainIO, home, nested);
  assert.deepEqual([at.version, at.pkg], ["1.2.3", join(nested, "package.json")]);
  writeFileSync(join(nested, "package.json"), '{"lith":{"toolchain":"4.5.6"}}');
  assert.equal(settings(toolchainIO, home, nested).version, "4.5.6");
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  // A prefix that LITH_HOME names is what was asked for, whatever the project pins; one the launcher chose must be the pin
  writeFileSync(join(nested, "main.ts"), "export {};\n");
  for (const [chosen, mismatch] of [[undefined, false], ["1.2.3", true]]) {
    let errors = "";
    const other = createNodeCliHost({ ...process.env, LITH_HOME: join(home, "toolchains/1.2.3"), LITH_TOOLCHAIN: chosen, LITH_CACHE_DIR: join(home, "cache") });
    Object.assign(other, { platform: "linux", arch: "arm64", stderr: s => { errors += s; } });
    await runCli(other, ["check", join(nested, "main.ts")]).catch(e => { errors += e.message; });
    assert.equal(/lith\.toolchain requires 4\.5\.6, installed 1\.2\.3/.test(errors), mismatch, errors);
  }
  {
    const explicit = createNodeCliHost({ ...process.env, LITH_DATA_DIR: home, LITH_HOME: join(home, "toolchains/1.2.3") });
    const output = [];
    Object.assign(explicit, { platform: "linux", arch: "arm64", cwd: () => nested, stdout: s => output.push(s) });
    await runCli(explicit, ["doctor", "--json"]);
    assert.equal(JSON.parse(output[0]).result?.installation.ok, true, output[0]);
  }
  const file = join(home, "toolchains/1.2.3/lib/lith", target, "shards/core.a");
  assert.equal(statSync(file).nlink, 2);
  rmSync(file);
  writeFileSync(file, "fake");
  assert.equal((await run("toolchain", "verify")).status, 1);
  assert.equal((await run("doctor")).result.installation.ok, false);
  assert.equal((await run("toolchain", "pin", "../escape")).status, 1);
  assert.equal(JSON.parse(readFileSync(join(home, "config.json"))).defaultToolchain, "1.2.3");

  // Exercise the single-file layers emitted by the release builder as well.
  const { release, targetFiles } = await import("../../../tools/build/release-oci.mjs");
  const lib = join(dir, "lib/lith", target);
  mkdirSync(join(lib, "shards"), { recursive: true });
  for (const name of ["manifest.json", "abi-manifest.json"]) writeFileSync(join(lib, name), readFileSync(join(dir, name)));
  for (const [key, d] of Object.entries(shards)) {
    writeFileSync(join(lib, d.path), key);
    writeFileSync(join(lib, d.symbols), symbols);
  }
  mkdirSync(join(lib, "exports"));
  const { NAPI_TABLES } = await import("../../compiler/src/driver/toolchain/cas/layers.ts");
  const tables = join(import.meta.dirname, "../../../crates/lith-core/src/napi/exports");
  for (const name of NAPI_TABLES) writeFileSync(join(lib, "exports", name), readFileSync(join(tables, name)));
  writeFileSync(join(lib, "lithalloc.o"), "allocator");
  const hostLith = { role: "host-lith", path: "bin/lith", executable: true };
  assert.throws(() => release(dir, "1.2.3", [{ prefix: dir, target, files: [hostLith] }]), /bin\/lith-dispatch/);
  release(dir, "1.2.3", [{ prefix: dir, target, files: [...targetFiles(dir, target), hostLith,
    { role: "host-lith", path: "bin/lith-dispatch", executable: true }] }]);
  writeFileSync(join(dir, "offline.tar.zst"), tar("index.json", "blobs"));
  rmSync(join(home, "toolchains"), { recursive: true });
  rmSync(join(home, "cas"), { recursive: true });
  const imported = await run("toolchain", "import", "offline.tar.zst");
  assert.equal(imported.status, 0, imported.error?.message);
  for (const name of NAPI_TABLES) assert.deepEqual(readFileSync(join(imported.result.prefix, "lib/lith", target, "exports", name)),
    readFileSync(join(tables, name)));
  assert.equal(readFileSync(join(imported.result.prefix, "lib/lith", target, "lithalloc.o"), "utf8"), "allocator");
  assert.equal(readFileSync(join(imported.result.prefix, "bin/lith"), "utf8"), "example host");
  assert.equal((await run("toolchain", "verify")).status, 0);
  assert.equal(readFileSync(join(imported.result.prefix, std, "src/lith/fs.ts"), "utf8"), "source");
  // The same release from a static mirror and from a registry: read-only files linked to one store
  let changed;
  t.mock.method(globalThis, "fetch", async url => {
    const leaf = url.split("/").pop();
    const bytes = readFileSync(join(dir, leaf === "1.2.3" || leaf === "index.json" ? "index.json" : "blobs/sha256/" + leaf.replace("sha256:", "")));
    fetched.push(leaf);
    return new Response(changed && fetched.length === changed ? Buffer.concat([bytes, Buffer.of(0)]) : bytes);
  });
  const fetched = [], settingsFile = join(home, "config.json");
  for (const source of [{ kind: "https", url: "https://example.invalid" }, { kind: "oci", url: "https://example.invalid/v2/lith" }]) {
    for (const old of ["toolchains", "cas"]) rmSync(join(home, old), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(readFileSync(settingsFile)), source }));
    const prepare = () => { fetched.length = 0; return run("toolchain", "prepare", "--all"); };
    const got = await prepare();
    assert.equal(got.status, 0, got.error?.message);
    const core = join(got.result.prefix, "lib/lith", target, "shards/core.a"), stat = statSync(core), first = fetched.length;
    assert.deepEqual([stat.mode & 0o777, stat.nlink, readFileSync(core, "utf8")], [0o444, 2, "core"]);
    // Shards that are there are not fetched again; one that was changed is
    assert.equal((await prepare()).status, 0);
    assert.equal(fetched.length, first - Object.keys(shards).length);
    chmodSync(core, 0o644);
    writeFileSync(core, "fake");
    assert.equal((await prepare()).status, 0);
    assert.deepEqual([fetched.length, readFileSync(core, "utf8")], [first - Object.keys(shards).length + 1, "core"]);
    // A download that is not what the index says
    changed = 2;
    assert.match((await prepare()).error.message, /digest or length mismatch/);
    changed = undefined;
  }
  // A bundle with the inspected shards and without that library is refused, on both sides
  rmSync(join(dir, std), { recursive: true });
  assert.throws(() => targetFiles(dir, target), /inspect-std/);
  mkdirSync(join(dir, std, "src/lith"), { recursive: true });
  writeFileSync(join(dir, std, "internal-system.d.ts"), "declarations");

  // A layer role outside the release vocabulary is refused, not installed by its prefix
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  const manifestBlob = join(blobs, index.manifests[0].digest.slice("sha256:".length));
  const manifest = JSON.parse(readFileSync(manifestBlob, "utf8"));
  const first = manifest.layers[0];
  const media = first.mediaType;
  const sha = first.annotations["dev.lith.unpacked.sha256"];
  for (const [type, checksum, diagnostic] of [
    ["application/other", sha, /Unsupported layer media type/],
    [media, "0".repeat(64), /digest or length mismatch/],
  ]) {
    first.mediaType = type;
    first.annotations["dev.lith.unpacked.sha256"] = checksum;
    Object.assign(index.manifests[0], blob(Buffer.from(JSON.stringify(manifest))));
    writeFileSync(join(dir, "index.json"), JSON.stringify(index));
    writeFileSync(join(dir, "offline.tar.zst"), tar("index.json", "blobs"));
    const invalid = await run("toolchain", "import", "offline.tar.zst");
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.error.message, diagnostic);
  }
  first.annotations["dev.lith.unpacked.sha256"] = sha;
  // Its members stay below their directory, whatever the archive says
  const stdAt = manifest.layers.findIndex(layer => layer.annotations["dev.lith.role"] === "target-inspect-std");
  symlinkSync("/etc", join(dir, std, "outside"));
  const named = name => stdTar("--transform", `s,^internal-system.d.ts$,${name},`, "-P", "internal-system.d.ts");
  for (const [bytes, diagnostic] of [
    [named("/absolute.ts"), /Invalid toolchain member/], [named("../above.ts"), /Invalid toolchain member/],
    [named("src/../../above.ts"), /Invalid toolchain member/], [stdTar("outside"), /Invalid toolchain member/],
    [undefined, /inspect-std/],
  ]) {
    const broken = { ...manifest, layers: bytes ? manifest.layers.with(stdAt, stdLayer(bytes)) : manifest.layers.toSpliced(stdAt, 1) };
    Object.assign(index.manifests[0], blob(Buffer.from(JSON.stringify(broken))));
    writeFileSync(join(dir, "index.json"), JSON.stringify(index));
    writeFileSync(join(dir, "offline.tar.zst"), tar("index.json", "blobs"));
    const invalid = await run("toolchain", "import", "offline.tar.zst");
    assert.equal(invalid.status, 1);
    assert.match(invalid.error.message, diagnostic);
  }
  manifest.layers.push({ ...blob(tar("bin")), annotations: { "dev.lith.role": "host-bogus", "dev.lith.target": target } });
  index.manifests[0] = { ...index.manifests[0], ...blob(Buffer.from(JSON.stringify(manifest))) };
  writeFileSync(join(dir, "index.json"), JSON.stringify(index));
  writeFileSync(join(dir, "offline.tar.zst"), tar("index.json", "blobs"));
  rmSync(join(home, "toolchains"), { recursive: true });
  const bogus = await run("toolchain", "import", "offline.tar.zst");
  assert.equal(bogus.status, 1);
  assert.match(bogus.error?.message ?? "", /Unknown layer role host-bogus/);
});

test("test --watch discovers a new TSX test in a previously empty subdirectory", async t => {
  const { host, dir } = context(t);
  const sub = join(dir, "screens"), added = join(sub, "view.test.tsx");
  mkdirSync(sub);
  writeFileSync(join(dir, "package.json"), '{"name":"watch","type":"module"}'); // the project is this folder, whatever lies above it
  writeFileSync(join(dir, "first.test.ts"), "");
  const entries = [], packets = [];
  host.stdout = text => packets.push(JSON.parse(text));
  host.watchSupport = {
    changes: dirs => ({
      async *[Symbol.asyncIterator]() {
        if (entries.length === 1) {
          const actual = host.frontendFs.realpath(sub).replaceAll("\\", "/");
          assert.ok(dirs.includes(actual));
          writeFileSync(added, "");
          yield { path: join(actual, "view.test.tsx"), kind: "update" };
        }
      },
      close() {},
    }),
  };
  const status = await runCommand(host, "test", ["--watch", "."], true, {
    async compile(args) {
      const config = args[args.indexOf("--project") + 1];
      const project = JSON.parse(readFileSync(config, "utf8"));
      entries.push(readFileSync(join(dirname(config), project.files[0]), "utf8"));
      return 1;
    },
  });
  assert.equal(status, 1);
  assert.deepEqual(packets.map(p => p.result.files.length), [1, 2]);
  assert.match(entries[1], /new URL\("\.\.\/screens\/view\.test\.tsx", import\.meta\.url\)/);
});

test("test --watch ends a run that is still going when a file changes, and shows no result for it", async t => {
  const { host, dir } = context(t);
  writeFileSync(join(dir, "package.json"), '{"name":"watch","type":"module"}');
  writeFileSync(join(dir, "first.test.ts"), "");
  const killed = [];
  let runs = 0;
  host.watchSupport = {
    changes: () => ({
      async *[Symbol.asyncIterator]() { if (runs === 1) yield { path: join(host.frontendFs.realpath(dir), "first.test.ts"), kind: "update" }; },
      close() {},
    }),
  };
  host.start = () => {
    if (++runs === 2) return { exited: Promise.resolve(3), kill() {} };
    const { promise, resolve } = Promise.withResolvers(); // a test that never ends
    return { exited: promise, kill(signal) { killed.push(signal); resolve(137); } };
  };
  const status = await runCommand(host, "test", ["--watch", "."], false, { compile: async () => 0 });
  assert.deepEqual([status, runs, killed], [3, 2, ["SIGKILL"]]);
});

test("bench percentiles and invalid samples", () => {
  const [row] = benchStats(["A B 30 ns/op 16 B/op", "A B 10 ns/op 0 B/op", "A B 20 ns/op 32 B/op"]);
  assert.equal(row.p50Ns, 20);
  assert.equal(row.allocatedBytesPerOp, 16);
  assert.equal(row.p99Ns, 30);
  assert.equal(row.opsPerSecond, 50000000);
  assert.throws(() => benchStats([""]), /Missing/);
});

test("discovery rejects an unlocked session or non-loopback endpoint", t => {
  const { dir, home } = context(t);
  mkdirSync(home);
  writeFileSync(join(home, "dev.lock"), "");
  for (const host of ["127.0.0.1", "example.org"]) {
    writeFileSync(join(home, "dev.json"), JSON.stringify({ pid: process.pid, port: 4321, host, controlToken: "0".repeat(64) }));
    let released = false;
    assert.throws(() => discover(dir, { library: () => "", acquireDevSession: () => () => { released = true; } }), { exitCode: 2 });
    assert.equal(released, host === "127.0.0.1");
  }
});

test("inspect surface validates arguments, isolates, coordinates and pause barriers", async () => {
  const calls = [];
  let paused = false;
  const invoke = (...args) => inspect({ waitPaused: async () => ({ state: "PAUSED" }), resolve: path => "/dir/" + path, async call(method, params, isolate) {
    calls.push({ method, params, isolate });
    if (method === "Lith.awaitRevision") return { state: paused ? "PAUSED" : "ready" };
    if (method === "Lith.getIsolates") return { isolates: [{ thread: 1, state: "paused" }, { thread: 2, state: "running" }] };
    return { revision: 4 };
  } }, args);
  for (const [args, method] of [
    ["status", "Lith.getStatus"], ["wait --rev 3", "Lith.awaitRevision"], ["logs --since-rev 5", "Lith.getLogs"],
    ["reload --hard", "Lith.reload"], ["isolates", "Lith.getIsolates"], ["isolate 3", "Lith.selectIsolate"],
    ["tree --box", "Lith.getTree"], ["lint", "Lith.lintLayout"], ["shot --node @e1", "Page.captureScreenshot"],
    ["stack", "Lith.getStack"], ["locals --depth 2", "Lith.getLocals"], ["mem @abc --len 8", "Lith.readMemory"],
    ["eval x", "Runtime.evaluate"], ["step into", "Debugger.stepInto"], ["pause", "Debugger.pause"],
    ["resume --all", "Debugger.resume"], ["invoke -i 2 Network.enable {}", "Network.enable"],
  ]) {
    await invoke(...args.split(" "));
    assert.equal(calls.at(-1).method, method);
  }
  assert.equal(calls.at(-1).isolate, 2);
  await invoke("break", "a.ts:8:3", "--cond", "x");
  assert.deepEqual(calls.at(-1).params, { url: "file:///dir/a.ts", lineNumber: 7, columnNumber: 2, condition: "x" });
  for (const action of ["click", "fill", "press", "scroll"]) {
    await invoke(action, "--role", "button", "--name", "Go", ...(action === "click" ? [] : ["x"]));
    assert.equal(calls.at(-2).params.action, action);
    assert.equal(calls.at(-1).params.revision, 4);
  }
  paused = true;
  assert.deepEqual(await invoke("click", "@e1"), { state: "PAUSED" });
  assert.equal((await invoke("wait", "--paused")).state, "PAUSED");
  await assert.rejects(invoke("wait", "--paused", "--rev", "4"));
  await assert.rejects(invoke("invoke", "Network.enable", "[]"));
  await assert.rejects(invoke("status", "-i", "-1"));
});

test("init in an existing package retains the editor-only workflow", async t => {
  const { dir, run } = context(t);
  writeFileSync(join(dir, "package.json"), "{}");
  assert.deepEqual((await run("init")).result.files, [".vscode/launch.json"]);
  assert.equal(readFileSync(join(dir, "package.json"), "utf8"), "{}");
  assert.equal(existsSync(join(dir, "src")), false);
  assert.equal((await run("init")).status, 1);
});

test("a toolchain download is ended by silence, not by how long it takes, and is then tried again", async t => {
  const { source } = await import("../../compiler/src/host/commands/source.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", ms => { const stop = new AbortController(); setTimeout(() => stop.abort(), ms); return stop.signal; });
  const text = Buffer.from('{"manifests":[]}');
  /** Each entry of `gaps` is one request: the milliseconds before each of its pieces (one past 60 s is a stall). */
  const serve = (gaps, status = 200) => {
    const asked = [];
    t.mock.method(globalThis, "fetch", async (url, { signal }) => {
      const waits = [...gaps[asked.push(url) - 1]];
      const size = Math.ceil(text.length / waits.length);
      let at = 0;
      return new Response(new ReadableStream({
        start: c => signal.addEventListener("abort", () => c.error(signal.reason)),
        pull(c) {
          t.mock.timers.tick(waits.shift());
          if (signal.aborted) return;
          c.enqueue(new Uint8Array(text.subarray(at, at += size)));
          if (at >= text.length) c.close();
        },
      }, { highWaterMark: 0 }), { status });
    });
    return asked;
  };
  const get = () => source({ platform: "linux", arch: "x64" }, { kind: "https", url: "https://toolchains.invalid/t" }, "1", "none");
  const slow = serve([[45_000, 45_000, 45_000]]);
  assert.deepEqual(await get(), []);
  assert.equal(slow.length, 1);
  const stalled = serve([[1, 61_000], [1, 1]]);
  assert.deepEqual(await get(), []);
  assert.equal(stalled.length, 2);
  const absent = serve([[1]], 404);
  await assert.rejects(get(), /HTTP 404/);
  assert.equal(absent.length, 1);
});

test("cache sizes skip a directory that goes away, and a project named in another script gets a name", async () => {
  const { directories } = await import("../../compiler/src/host/commands/cache.ts");
  const gone = () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); };
  assert.deepEqual(directories({ stat: () => ({ isDirectory: () => true }), entries: gone }, "/cache/old"), []);
});

test("a wrong command line exits 2 in text mode too", async t => {
  const { host } = context(t);
  let error = "";
  host.stderr = text => { error += text; };
  assert.equal(await runCommand(host, "doctor", ["--nope"], false, {}), 2);
  assert.match(error, /Unexpected option --nope/);
});

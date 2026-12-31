// lith toolchain, and a build that fetches what it needs: from a release in the form that is published.
import "../src/ts-loader.mjs";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../../compiler/src/driver/cli.ts";
import { ensureShards } from "../../compiler/src/driver/project/fetch-shards.ts";
import { installedIndex, selectShards } from "../../compiler/src/driver/project/prefix.ts";
import { settings } from "../../compiler/src/host/commands/installed.ts";
import { unpackMembers } from "../../compiler/src/host/commands/source.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";
import { toolchainIO } from "../src/commands/toolchain.mjs";
import { tar } from "../../../tools/build/tar.mjs";
import { joinReleases } from "../../../tools/build/release-oci.mjs";
import { bundleOf, smallLlvm, smallRelease } from "../../../tools/lib/small-release.mjs";

const target = "aarch64-unknown-linux-gnu", other = "x86_64-unknown-linux-gnu", base = "lib/lith/" + target + "/";
const windows = process.platform === "win32" && "links and modes are those of Unix";

/** A machine with nothing installed, a registry with version 1.2.3 for two targets, and a server with its LLVM. */
async function context(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "toolchain-install-"))), home = join(dir, ".lith"), work = join(dir, "work");
  mkdirSync(work);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const asked = [], state = { down: false };
  const server = createServer((request, response) => {
    const leaf = request.url.split("/").pop();
    const file = join(dir, leaf.endsWith(".conda") ? "packages/" + leaf : leaf === "1.2.3" ? "all/index.json" : "all/blobs/sha256/" + leaf.replace("sha256:", ""));
    asked.push(leaf);
    if (state.down || !existsSync(file)) return void response.writeHead(state.down ? 403 : 404).end();
    response.end(readFileSync(file));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + server.address().port;
  await smallRelease(dir, target, { llvm: smallLlvm(join(dir, "packages"), url, target) });
  await smallRelease(dir, other, { out: join(dir, "oci-other"), host: false });
  joinReleases([join(dir, "oci"), join(dir, "oci-other")], join(dir, "all"), "1.2.3");
  const make = env => {
    const output = [], errors = [];
    const host = createNodeCliHost({ ...process.env, LITH_DATA_DIR: home, LITH_CACHE_DIR: join(home, "cache"), LITH_HOME: undefined, LITH_TOOLCHAIN: undefined, LITH_LLVM: undefined,
      LITH_REGISTRY: url + "/v2/typelith/toolchain", ...env });
    Object.assign(host, { platform: "linux", arch: "arm64", cwd: () => work, stdout: s => output.push(s), stderr: s => errors.push(s) });
    return { host, errors, run: async (...argv) => {
      await runCli(host, [...argv, "--json"]);
      return JSON.parse(output.shift());
    } };
  };
  const prefix = join(home, "toolchains/1.2.3"), read = path => readFileSync(join(prefix, path), "utf8");
  return { dir, home, work, prefix, read, asked, state, make, ...make() };
}

test("use installs what every program needs, and a build fetches the other shards that it links", { skip: windows }, async t => {
  const { home, prefix, read, asked, state, make, run } = await context(t);
  const made = await run("toolchain", "use", "1.2.3");
  assert.equal(made.status, 0, made.error?.message);
  assert.deepEqual([made.result.version, made.result.prefix], ["1.2.3", prefix]);
  assert.equal(read("lib/lith/std/a.ts"), "old");
  // The execute bit comes from the archive, not from the place
  assert.deepEqual(["bin/lith", "bin/README"].map(path => statSync(join(prefix, path)).mode & 0o111), [0o111, 0]);
  assert.deepEqual([read("bin/clang"), existsSync(join(prefix, "bin/llvm-ar"))], ["llvm", false], "the tools are only for building lith");
  assert.equal(readlinkSync(join(home, "bin/lith")), "../toolchains/1.2.3/bin/lith");
  const verified = (await run("toolchain", "verify")).result;
  assert.deepEqual([verified.ok, verified.damaged, verified.absent, verified.targets], [true, [], [target + "/shards/runtime-lapis.a", target + "/shards/runtime-quickjs.a"], [target]]);

  const { host, errors } = make({ LITH_HOME: prefix }), index = installedIndex(host, {});
  // What every program links (including built-in SQLite) is there, and a build of one asks for nothing
  asked.length = 0;
  await ensureShards(host, index, selectShards(index, new Set(["lith:native:db_sqlite"])));
  assert.deepEqual([read(base + "shards/runtime.a"), asked], ["runtime", []]);
  assert.equal(existsSync(join(prefix, base, "shards/runtime-lapis.a")), false);
  // The first Lapis UI program fetches runtime-lapis
  const ui = selectShards(index, new Set(["lith:native:lapis"]));
  // Without a network the message has the command
  state.down = true;
  await assert.rejects(ensureShards(host, index, ui), /LITH-TC-002.*lacks runtime-lapis, and it cannot be fetched: .*403\n.*lith toolchain prepare --all`.*lith toolchain import/);
  state.down = false;
  await ensureShards(host, index, ui);
  assert.equal(read(base + "shards/runtime-lapis.a"), "runtime-lapis");
  assert.match(errors.join(""), /fetching the runtime shard runtime-lapis for aarch64-unknown-linux-gnu/);
  asked.length = 0;
  await ensureShards(host, index, ui);
  assert.deepEqual(asked, [], "once");
  assert.deepEqual((await run("toolchain", "verify")).result.absent, [target + "/shards/runtime-quickjs.a"]);
  // and the first with an engine for JavaScript its own
  await ensureShards(host, index, selectShards(index, new Set(["lith:native:quickjs"])));
  assert.equal(read(base + "shards/runtime-quickjs.a"), "runtime-quickjs");
  assert.deepEqual((await run("toolchain", "verify")).result.absent, []);
});

test("prepare gets everything and the runtime of another target when asked", { skip: windows }, async t => {
  const { home, prefix, read, asked, run } = await context(t);
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  assert.equal((await run("toolchain", "prepare", "--all")).status, 0);
  assert.deepEqual((await run("toolchain", "verify")).result.absent, []);
  asked.length = 0;
  assert.equal((await run("toolchain", "prepare", "--all")).status, 0);
  assert.deepEqual(asked, []);
  assert.equal((await run("toolchain", "prepare", "--target", other)).status, 0);
  const verified = (await run("toolchain", "verify")).result;
  assert.deepEqual(verified.targets.toSorted(), [target, other]);
  assert.deepEqual(verified.absent, [other + "/shards/runtime-lapis.a", other + "/shards/runtime-quickjs.a"]);
  assert.match((await run("toolchain", "prepare", "--target", "riscv64gc-unknown-linux-gnu")).error.message, /unsupported architecture/);
  assert.ok(!readFileSync(join(home, "config.json"), "utf8").includes("installing"));
});

test("a damaged file is named, and installing again repairs it", { skip: windows }, async t => {
  const { home, prefix, read, run, make } = await context(t);
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  for (const path of ["bin/lith", base + "lithalloc.o"]) {
    const bytes = readFileSync(join(prefix, path));
    for (const damage of [() => rmSync(join(prefix, path)), () => writeFileSync(join(prefix, path), "")]) {
      damage();
      assert.deepEqual((await run("toolchain", "verify")).result.damaged, [path]);
      assert.equal((await run("doctor")).result.installation.ok, false);
      writeFileSync(join(prefix, path), bytes);
    }
  }
  writeFileSync(join(prefix, base, "manifest.json"), "{}");
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  assert.equal((await run("toolchain", "verify")).result.ok, true);
  assert.equal(JSON.parse(read(base + "manifest.json")).target, target);
  assert.equal(lstatSync(join(home, "bin/lith")).isSymbolicLink(), true);
  // doctor of a toolchain that was only unpacked, with its own directory on PATH
  const own = make({ LITH_HOME: prefix, PATH: join(prefix, "bin") });
  const { result } = await own.run("doctor");
  assert.deepEqual([result.onPath, result.installation.ok], [true, true]);
});

test("a pin says which index the version names", { skip: windows }, async t => {
  const { dir, home, run } = await context(t);
  const digest = toolchainIO.digest(readFileSync(join(dir, "all/index.json")));
  assert.match((await run("toolchain", "use", "1.2.3@sha256:" + "0".repeat(64))).error.message, /is not sha256:0000/);
  assert.equal(existsSync(join(home, "toolchains")), false);
  assert.equal((await run("toolchain", "use", "1.2.3@sha256:" + digest)).status, 0);
  assert.match((await run("toolchain", "use", "1.2.3@latest")).error.message, /Invalid toolchain digest/);
  assert.equal((await run("toolchain", "pin", "../escape")).status, 1);
});

test("an offline bundle brings all shards", { skip: windows }, async t => {
  const { dir, work, prefix, state, asked, run } = await context(t);
  state.down = true;
  writeFileSync(join(work, "offline.tar"), bundleOf(join(dir, "all")));
  const made = await run("toolchain", "import", "offline.tar", "--llvm", "../packages");
  assert.equal(made.status, 0, made.error?.message);
  assert.deepEqual([(await run("toolchain", "list")).result.versions, asked], [["1.2.3"], []]);
  assert.equal(existsSync(join(prefix, base, "shards/runtime-lapis.a")), true);
  // Another blob under the same name
  const manifest = JSON.parse(readFileSync(join(dir, "all/index.json"))).manifests.find(m => m.platform.architecture === "arm64").digest.slice(7);
  const layer = JSON.parse(readFileSync(join(dir, "all/blobs/sha256", manifest))).layers[0].digest.slice(7);
  writeFileSync(join(dir, "all/blobs/sha256", layer), "other");
  writeFileSync(join(work, "offline.tar"), bundleOf(join(dir, "all")));
  rmSync(prefix, { recursive: true });
  assert.match((await run("toolchain", "import", "offline.tar", "--llvm", "../packages")).error.message, /digest or length mismatch/);
  assert.equal(existsSync(prefix), false, "a prefix is whole or not there");
});

test("the nearest pin chooses the version, and a prefix that LITH_HOME names is taken as it is", { skip: windows }, async t => {
  const { home, work, prefix, run, make } = await context(t);
  assert.equal((await run("toolchain", "use", "1.2.3")).status, 0);
  writeFileSync(join(work, "package.json"), "{}");
  assert.equal((await run("toolchain", "pin", "1.2.3")).status, 0);
  const nested = join(work, "packages/nested");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "package.json"), "{}");
  const config = JSON.parse(readFileSync(join(home, "config.json")));
  writeFileSync(join(home, "config.json"), JSON.stringify({ ...config, defaultToolchain: "9.9.9" }));
  const at = settings(toolchainIO, home, nested);
  assert.deepEqual([at.version, at.pkg], ["1.2.3", join(nested, "package.json")]);
  writeFileSync(join(nested, "package.json"), '{"lith":{"toolchain":"4.5.6"}}');
  assert.equal(settings(toolchainIO, home, nested).version, "4.5.6");
  writeFileSync(join(nested, "main.ts"), "export {};\n");
  for (const [chosen, mismatch] of [[undefined, false], ["1.2.3", true]]) {
    const { host, errors } = make({ LITH_HOME: prefix, LITH_TOOLCHAIN: chosen });
    await runCli(host, ["check", join(nested, "main.ts")]).catch(e => errors.push(e.message));
    assert.equal(/lith\.toolchain requires 4\.5\.6, installed 1\.2\.3/.test(errors.join("")), mismatch, errors.join(""));
  }
  const { host, run: inNested } = make({ LITH_HOME: prefix });
  host.cwd = () => nested;
  assert.equal((await inNested("doctor")).result.installation.ok, true);
});

test("a member of a layer stays below its directory, and is a file", () => {
  for (const name of ["/absolute.ts", "../above.ts", "lib/../../above.ts", "lib//x", "c:x"]) {
    assert.throws(() => unpackMembers(tar([{ name, data: Buffer.from("x") }])), /Invalid toolchain member/, name);
  }
  const link = tar([{ name: "lib/x", data: Buffer.alloc(0) }]);
  link[156] = 50; // a symbolic link
  link.write((parseInt(link.toString("ascii", 148, 154), 8) + 2).toString(8).padStart(6, "0"), 148, "ascii");
  assert.throws(() => unpackMembers(link), /Invalid toolchain member/);
  assert.throws(() => unpackMembers(tar([{ name: "lib/x", data: Buffer.from("x") }]).fill(1, 0, 10)), /Bad tar checksum/);
});

test("LLVM comes from its publisher, from a directory, or is the one that LITH_LLVM names", { skip: windows }, async t => {
  const { dir, home, work, prefix, read, state, asked, make, run } = await context(t);
  assert.equal((await make({ LITH_LLVM: "/usr/bin" }).run("toolchain", "use", "1.2.3")).status, 0);
  assert.deepEqual([existsSync(join(prefix, "bin/clang")), asked.includes("llvm.conda")], [false, false]);
  assert.equal((await run("toolchain", "prepare", "--llvm-dev")).status, 0);
  assert.deepEqual([read("bin/clang"), read("bin/llvm-ar"), read("include/llvm/ar.h")], ["llvm", "llvm-dev", "llvm-dev"]);
  // Without the packages an offline installation says which it needs
  rmSync(join(home, "toolchains"), { recursive: true });
  state.down = true;
  writeFileSync(join(work, "offline.tar"), bundleOf(join(dir, "all")));
  mkdirSync(join(work, "empty"));
  assert.match((await run("toolchain", "import", "offline.tar", "--llvm", "empty")).error.message, /lacks these packages of LLVM 1:\n.*\/llvm\.conda$/);
  assert.equal(existsSync(prefix), false);
  // A package that is another than release.json names
  writeFileSync(join(dir, "packages/llvm.conda"), "other");
  assert.match((await run("toolchain", "import", "offline.tar", "--llvm", "../packages")).error.message, /digest or length mismatch .*llvm\.conda/);
});

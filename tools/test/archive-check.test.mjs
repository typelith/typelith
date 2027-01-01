// tools/build/archive-check.mjs: archives another branch left in the worktree are found before anything is compiled.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { hostTriple, rustTriple } from "../../packages/compiler/src/util/target.ts";
import { packageObjects } from "../../packages/compiler/test/support/archive-builder.mjs";
import { ensureArchives, staleArchives } from "../build/archive-check.mjs";
import { seenCurrent, usesArchives } from "../build/archive-seen.mjs";
import { archiveLicenses, archiveSources, cleanStaleProduceDirs, fileHash, stampShards, withoutPackage } from "../build/liblith-cas.mjs";
import { outputsProblem, stampOutputs } from "../build/package-outputs.mjs";
import { nativeBuildInputs, stampNativeBuild } from "../build/native-stamp.mjs";

const LITH = resolve(import.meta.dirname, "../..");
const triple = hostTriple(process.platform, process.arch);
// A rebuild takes cores from the queue under HOME/work: the runs started here have their own, not the machine's, which may be full.
const apart = home => { const env = { ...process.env, HOME: home }; delete env.LITH_LEASE; return env; };

/** A checkout with runtime shards, stamped with its own sources. */
function checkout() {
  const dir = mkdtempDisposableSync(join(tmpdir(), "archive-check-"));
  const root = dir.path, shards = join(root, "out/toolchain", triple, "lib/lith", triple), core = join(shards, "shards/core.a");
  const put = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  put("Cargo.toml", "[workspace]");
  put("crates/lith-abi/src/types.rs", "struct Value(u64);");
  for (const [file, text] of [[join(shards, "manifest.json"), "{}"], [core, "core"]]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const stamp = () => stampShards(shards, "packer", { plain: "p" }, ["manifest.json", "shards/core.a"], archiveSources(root), { lapis: true });
  stamp();
  return { root, shards, core, put, stamp, [Symbol.dispose]: () => dir[Symbol.dispose]() };
}

/** Stands in for tools/lith-native.mjs of the checkout `c`: notes its process in `calls` and then does `body`, by default the build. */
function builder(c, body = "build();") {
  c.put("tools/lith-native.mjs", `
    import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
    import { archiveSources, stampShards } from ${JSON.stringify(new URL("../build/liblith-cas.mjs", import.meta.url).href)};
    appendFileSync("calls", process.pid + "\\n");
    const calls = readFileSync("calls", "utf8").trim().split("\\n");
    function build() {
      writeFileSync(${JSON.stringify(c.core)}, "new");
      stampShards(${JSON.stringify(c.shards)}, "packer", { plain: "p" }, ["manifest.json", "shards/core.a"], archiveSources(process.cwd()), { lapis: true });
    }
    ${body}
  `);
  return () => existsSync(join(c.root, "calls")) ? readFileSync(join(c.root, "calls"), "utf8").trim().split("\n") : [];
}

test("command line and Lapis runtimes cannot share a stamp or a release component", async () => {
  using c = checkout();
  const { componentInputs } = await import("../build/component-inputs.mjs");
  const cli = { lapis: false };
  assert.notEqual(componentInputs(c.root, cli).runtime, componentInputs(c.root, { lapis: true }).runtime);
  stampShards(c.shards, "packer", {}, ["manifest.json", "shards/core.a"], archiveSources(c.root), cli);
  assert.equal(staleArchives(c.root)[0].why, "built with other runtime features");
});

test("an object of no known package stops an archive, and so does a listed one that is gone", { skip: process.platform === "win32" && "ELF and Mach-O objects of clang" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "without-package-"));
  const [shim, other] = packageObjects(dir.path);
  assert.deepEqual([...withoutPackage([shim, other], m => m === other)], [shim]);
  assert.throws(() => withoutPackage([shim, other], () => false), /1 unclassified, of no known package: other\.o/);
  assert.throws(() => withoutPackage([shim, { ...shim, name: "second.o" }], () => false), /1 unclassified, of no known package: second\.o/);
  assert.throws(() => withoutPackage([other], () => true), /no longer in the archive.*allocator shim/);
});

test("archiveLicenses stamps the toolchain checkout even when Cargo runs in an application", { skip: process.platform === "win32" && "shell fixtures" }, () => {
  using c = checkout();
  const archive = join(c.root, "app.a");
  packageObjects(c.root);
  const archiveOf = (...names) => { rmSync(archive, { force: true }); execFileSync("llvm-ar", ["rcsD", archive, ...names.map(name => join(c.root, name))]); };
  archiveOf("shim.o");
  const metadata = { packages: [{ id: "app", name: "app", source: null, targets: [] }], resolve: { root: "app", nodes: [{ id: "app", deps: [] }] } };
  c.put("bin/cargo", `#!/bin/sh\nif [ "$1" = build ]; then echo '{}'; else echo '${JSON.stringify(metadata)}'; fi\n`);
  c.put("bin/rustc", '#!/bin/sh\nif [ "$1" = --version ]; then echo "rustc 1.0"; else pwd; fi\n');
  for (const tool of ["cargo", "rustc"]) chmodSync(join(c.root, "bin", tool), 0o755);
  const path = process.env.PATH;
  let stamped;
  try {
    process.env.PATH = join(c.root, "bin") + delimiter + path;
    archiveLicenses(triple, archive, [], { root: c.root });
    stamped = fileHash(archive);
    archiveOf("shim.o", "other.o");
    assert.throws(() => archiveLicenses(triple, archive, [], { root: c.root }), /no known package: other\.o/);
  } finally { process.env.PATH = path; }
  assert.deepEqual(JSON.parse(readFileSync(archive + ".stamp.json", "utf8")), { sources: archiveSources(LITH), sha256: stamped });
});

test("the declarations the package tests take are not read from a prefix of other sources", () => {
  using c = checkout();
  c.put("crates/lith-abi/src/types.rs", "struct Value(u32);");
  const env = { ...apart(c.root), LITH_STALE_ARCHIVES: "fail" };
  delete env.LITH_HOME;
  const modules = new URL("../../packages/lapis-capability-types/test/support/native-modules.mjs", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--no-warnings", "--import", join(LITH, "packages/host-node/src/ts-loader.mjs"), "--input-type=module", "-e",
    `const { nativeAppModules } = await import(${JSON.stringify(modules)}); nativeAppModules(${JSON.stringify(c.root)});`], { env, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /built from other sources/);
});

test("what another revision left in the dists of the packages is found", () => {
  using c = checkout();
  const stale = () => staleArchives(c.root).map(p => p.why);
  assert.deepEqual(stale(), [], "nothing built");
  c.put("packages/lapis/src/index.ts", "export const a = 1;");
  c.put("packages/lapis/dist/index.js", "export const a = 1;");
  assert.deepEqual(stale(), ["nothing says which sources packages/lapis was built from"]);
  stampOutputs(c.root, "lapis");
  assert.equal(outputsProblem(c.root), undefined);
  c.put("packages/lapis/dist/index.js", "export const b = 1;");
  assert.deepEqual(stale(), ["what packages/lapis built has changed since"]);
  stampOutputs(c.root, "lapis");
  c.put("packages/lapis/src/index.ts", "export const a = 2;");
  assert.deepEqual(stale(), ["packages/lapis was built from other sources"]);
});

test("an archive is as old as its sources say, not as its time says", () => {
  using c = checkout();
  const stale = () => staleArchives(c.root).map(p => p.why);
  utimesSync(c.core, 1, 1);
  utimesSync(join(c.root, "crates/lith-abi/src/types.rs"), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
  assert.deepEqual(stale(), [], "the same contents at other times");
  c.put("crates/lith-checker/src/lib.rs", "fn check() {}");
  assert.deepEqual(stale(), [], "the checker is in the native compiler only");

  c.put("crates/lith-abi/src/types.rs", "struct Value(u32);");
  assert.deepEqual(stale(), ["built from other sources"]);
  c.stamp();
  writeFileSync(c.core, "another branch");
  assert.deepEqual(stale(), ["shards/core.a is missing or was changed"]);
  c.stamp();
  rmSync(join(c.shards, "shards.stamp.json"));
  assert.deepEqual(stale(), ["nothing says which sources they were built from"]);
  rmSync(join(c.root, "out"), { recursive: true });
  assert.deepEqual(stale(), ["missing"]);
});

test("what is out of date is rebuilt once, or named with its command", () => {
  using c = checkout();
  const calls = builder(c);
  c.put("crates/lith-abi/src/types.rs", "struct Value(u32);");
  assert.throws(() => ensureArchives(c.root, { LITH_STALE_ARCHIVES: "fail" }), error => {
    assert.match(error.message, /shards: built from other sources\n {2}rebuild with: node \S*archive-check\.mjs --build$/);
    return true;
  });
  assert.deepEqual(calls(), []);
  const env = {};
  ensureArchives(c.root, env);
  assert.equal(env.LITH_ARCHIVES_CHECKED, c.root, "the processes of this run do not ask again");
  ensureArchives(c.root, {});
  assert.equal(calls().length, 1);
});

test("a recent source cannot certify an archive even after its timestamp ages", t => {
  using c = checkout();
  const file = join(c.root, "crates/lith-abi/src/types.rs");
  const now = Date.now() + 60_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  utimesSync(file, 1, (now - 1000) / 1000);
  ensureArchives(c.root, {});
  t.mock.timers.tick(3000);
  assert.equal(seenCurrent(c.root), false);
  c.put("crates/lith-abi/src/types.rs", "struct Value(u32);");
  assert.throws(() => ensureArchives(c.root, { LITH_STALE_ARCHIVES: "fail" }), /built from other sources: crates\/lith-abi\/src\/types\.rs/);
});

test("archives that were found right are not read again until a file changes, whatever its time says", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 }); // stable snapshots
  using c = checkout();
  ensureArchives(c.root, {});
  assert.equal(seenCurrent(c.root), true);
  using other = checkout();
  other.put("out/archives.seen.json", readFileSync(join(c.root, "out/archives.seen.json")));
  writeFileSync(other.core, "stale");
  assert.throws(() => ensureArchives(other.root, { LITH_STALE_ARCHIVES: "fail" }), /shards\/core\.a is missing or was changed/);
  const file = join(c.root, "crates/lith-abi/src/types.rs"), { atime, mtime } = statSync(file);
  writeFileSync(file, "struct Value(u32);");
  utimesSync(file, atime, mtime);
  assert.equal(seenCurrent(c.root), false);
  assert.throws(() => ensureArchives(c.root, { LITH_STALE_ARCHIVES: "fail" }), /built from other sources: crates\/lith-abi\/src\/types\.rs\n/);

  // A record that cannot be read, or of another branch, is as if nobody had checked
  c.stamp();
  const record = join(c.root, "out/archives.seen.json"), good = readFileSync(record, "utf8");
  for (const bad of ["", good.slice(0, -9), "null", "[1]", good.replaceAll("types.rs", "other.rs")]) {
    writeFileSync(record, bad);
    assert.equal(seenCurrent(c.root), false, bad.slice(0, 40));
    ensureArchives(c.root, {});
    assert.equal(seenCurrent(c.root), true);
  }
  writeFileSync(record, "{");
  c.put("crates/lith-abi/src/types.rs", "struct Value(u8);");
  assert.throws(() => ensureArchives(c.root, { LITH_STALE_ARCHIVES: "fail" }), /built from other sources\n/);
});

test("packing removes only abandoned work directories directly under the destination", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "archive-produce-"));
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(child.status, 0);
  const dead = `.produce-${child.pid}-`;
  const abandoned = join(dir.path, dead + "aBc123"), live = join(dir.path, `.produce-${process.pid}-aBc123`);
  const old = join(dir.path, ".produce-OLD123"), recent = join(dir.path, ".produce-NEW123");
  const file = join(dir.path, dead + "file01"), link = join(dir.path, dead + "link01");
  const other = join(dir.path, "other"), near = join(dir.path, dead + "aBc1234");
  const nested = join(other, dead + "nested");
  for (const path of [abandoned, live, old, recent, other, near, nested]) mkdirSync(path);
  writeFileSync(join(abandoned, "core.o"), "");
  writeFileSync(file, "keep");
  symlinkSync(other, link, process.platform === "win32" ? "junction" : "dir");
  for (const path of [old, live, near]) utimesSync(path, 1, 1);

  cleanStaleProduceDirs(dir.path);
  for (const path of [abandoned, old]) assert.equal(existsSync(path), false, path);
  for (const path of [live, recent, other, near, nested]) assert.ok(lstatSync(path).isDirectory(), path);
  assert.equal(readFileSync(file, "utf8"), "keep");
  assert.ok(lstatSync(link).isSymbolicLink());
});

test("a file that comes, goes or is renamed is a change, in every directory and among the archives", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 }); // stable snapshots
  using c = checkout();
  c.put("crates/lith-abi/test/a.rs", ""); // tests are no sources
  mkdirSync(join(c.shards, ".produce-killed"));
  ensureArchives(c.root, {});
  writeFileSync(join(c.shards, ".produce-killed/core.a"), "");
  assert.equal(seenCurrent(c.root), true, "what a killed packing left is no archive");
  const changes = {
    "a new source": () => c.put("crates/lith-abi/src/new.rs", ""),
    "a source gone": () => rmSync(join(c.root, "crates/lith-abi/src/new.rs")),
    "a source where only tests were": () => c.put("crates/lith-abi/build.rs", ""),
    "a new crate": () => c.put("crates/lith-new/src/lib.rs", ""),
    "a file that was not there": () => c.put("rust-toolchain.toml", ""),
    "a directory that was not there": () => c.put(".cargo/config.toml", ""),
    "a new shard": () => writeFileSync(join(c.shards, "shards/new.a"), ""),
    "no shards": () => rmSync(c.shards, { recursive: true }),
  };
  for (const [what, change] of Object.entries(changes)) {
    c.stamp();
    ensureArchives(c.root, {});
    assert.equal(seenCurrent(c.root), true, "before " + what);
    change();
    assert.equal(seenCurrent(c.root), false, what);
  }
  // Every test file loads this module
  const own = readFileSync(new URL("../build/archive-seen.mjs", import.meta.url), "utf8");
  assert.deepEqual([...own.matchAll(/^import .* from "(?!node:)([^"]+)"/gm)].map(m => m[1]), []);
});

// No time limit of its own: how long the processes take to start says nothing, and each way to go wrong ends in an event.
test("a rebuild waits for cores before taking the archive lock", { skip: process.platform !== "linux" && "Linux only: joblock" }, async t => {
  using c = checkout();
  const shard = join(c.shards, "shards/core.a");
  writeFileSync(shard, "stale");
  const env = { ...process.env, HOME: c.root };
  for (const key of Object.keys(env)) if (key.startsWith("LITH_") || key === "SLOT_CMD") delete env[key];
  const setup = `
    import { readFileSync, writeFileSync } from "node:fs";
    import assert from "node:assert/strict";
    const { admit, capacity } = await import("${new URL("../lib/joblock.mjs", import.meta.url).href}");
    const allowed = /^Cpus_allowed_list:\\s*(.+)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
    const threads = Math.min(capacity, allowed.split(",").reduce((n, range) => {
      const [lo, hi = lo] = range.split("-").map(Number);
      return n + hi - lo + 1;
    }, 0));
    process.env.LITH_MAX_JOBS = String(threads);
    const shard = ${JSON.stringify(shard)};
  `;
  c.put("tools/lith-native.mjs", setup + `
    const token = process.env.LITH_LEASE;
    admit({ threads });
    assert.equal(token, process.env.LITH_LEASE);
    assert.equal(process.env.LITH_LEASE_SIZE, String(threads));
    if (readFileSync(shard, "utf8") === "fail") process.exit(42);
    writeFileSync(shard, "core");
  `);
  const start = code => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", setup + `
      const { ensureArchives } = await import("${new URL("../build/archive-check.mjs", import.meta.url).href}");
      const ensure = () => ensureArchives(process.cwd(), {});
    ` + code], { cwd: c.root, env, detached: true });
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) process.kill(-child.pid, "SIGKILL");
    });
    const done = once(child, "close"), queued = Promise.withResolvers();
    let log = "";
    child.stderr.on("data", data => {
      log += data;
      if (/\[joblock\] queued .*request=\d+ /.test(log)) queued.resolve(log);
    });
    const exit = done.then(([status, signal]) => ({ status, signal, log }));
    return { child, exit,
      // Resolves when the process says that it waits for cores, and fails when it ends without having said so.
      queued: Promise.race([queued.promise, exit.then(end => assert.fail("ended without waiting for cores: " + JSON.stringify(end)))]),
      async check() { assert.deepEqual(await done, [0, null], log); } };
  };
  const holder = start(`
    const lease = admit({ threads }), token = process.env.LITH_LEASE;
    console.log(threads);
    process.stdin.once("data", () => {
      ensure();
      assert.equal(process.env.LITH_LEASE, token);
      lease.release();
    });
  `);
  const [width] = await Promise.race([once(holder.child.stdout, "data"), holder.exit.then(end => assert.fail(JSON.stringify(end)))]);
  // The holder has the cores: what it starts runs on its lease, and a wait of the holder's own would never end.
  const holderWaits = holder.queued.then(said => assert.fail("the holder of the cores waits for cores: " + said), () => {});
  const bare = start(`
    ensure();
    assert.equal(process.env.LITH_LEASE, undefined);
    writeFileSync(shard, "fail");
    assert.throws(ensure, /ended with 42/);
    assert.equal(process.env.LITH_LEASE, undefined);
    assert.deepEqual(JSON.parse(readFileSync(".cache/lith/joblock.json")), []);
  `);
  const log = await bare.queued;
  assert.equal(spawnSync("flock", ["-n", "out/archives.lock", "true"], { cwd: c.root }).status, 0, log);
  assert.ok(log.includes("request=" + width.toString().trim() + " "), log);
  holder.child.stdin.end("build");
  await Promise.race([Promise.all([holder.check(), bare.check()]), holderWaits.then(() => new Promise(() => {}))]);
});

test("one process rebuilds and the others say that they wait; when it is killed, one of them takes over", { skip: process.platform === "win32" && "no flock there" }, async t => {
  using c = checkout();
  c.put("crates/lith-abi/src/types.rs", "struct Value(u32);");
  // The first build never ends, the second builds
  const calls = builder(c, "if (calls.length === 1) setInterval(() => {}, 60_000); else setTimeout(build, 1000);");
  const start = () => {
    const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e",
      `import { ensureArchives } from ${JSON.stringify(new URL("../build/archive-check.mjs", import.meta.url).href)}; ensureArchives(${JSON.stringify(c.root)}, {});`],
      { env: apart(c.root), stdio: ["ignore", "ignore", "pipe"] });
    const p = { child, text: "", ended: new Promise(done => child.on("close", done)) };
    child.stderr.setEncoding("utf8").on("data", text => { p.text += text; });
    t.after(() => child.kill("SIGKILL"));
    return p;
  };
  const until = async (what, done) => {
    for (const end = Date.now() + 60_000; !done(); await sleep(20)) assert.ok(Date.now() < end, "timeout waiting for " + what);
  };
  const first = start();
  await until("the first build", () => calls().length === 1);
  const build = Number(calls()[0]); // read now: the directory is gone before the hooks run, and it holds the pipe of this process
  t.after(() => process.kill(build, "SIGKILL"));
  const others = [start(), start()];
  await until("the message of those that wait", () => others.every(p => /\[archives\] OUT OF DATE[^\n]*\n.*built from other sources/.test(p.text)));
  assert.equal(calls().length, 1);
  first.child.kill("SIGKILL");
  assert.deepEqual(await Promise.all(others.map(p => p.ended)), [0, 0], others.map(p => p.text).join("\n"));
  assert.equal(calls().length, 2);
});

/** A checkout whose native lith and runtime shards are stamped as built from it. The tools are copies, so they take it for theirs. */
function nativeCheckout() {
  const dir = mkdtempDisposableSync(join(tmpdir(), "native-old-"));
  const root = realpathSync(dir.path), prefix = join(root, "out/toolchain", hostTriple(process.platform, process.arch));
  cpSync(join(LITH, "tools"), join(root, "tools"), { recursive: true });
  for (const name of ["packages", "node_modules", "tests", "package.json"]) symlinkSync(join(LITH, name), join(root, name));
  const types = join(root, "crates/lith-abi/src/types.rs"), shards = join(prefix, "lib/lith", rustTriple(process.platform, process.arch));
  const binary = join(prefix, "bin/lith" + (process.platform === "win32" ? ".exe" : "")), core = join(shards, "shards/core.a");
  for (const [file, text] of [[types, "struct Value(u64);"], [binary, "binary"], [join(shards, "manifest.json"), '{"shards":{"core":{"path":"shards/core.a"}}}'], [core, "core"]]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  stampNativeBuild(root, prefix, nativeBuildInputs(root, prefix, false), 1);
  return { root, binary, core, types, [Symbol.dispose]: () => dir[Symbol.dispose]() };
}

// corpus-run builds with the native lith and the runtime shards of its prefix: both have to be those of the checkout.
test("a corpus run stops at a compiler or a runtime of other sources before it makes a cache or starts anything", () => {
  using c = nativeCheckout();
  const cache = join(c.root, "cache"), out = join(c.root, "report");
  const env = { ...apart(c.root), LITH_STALE_ARCHIVES: "fail" };
  for (const key of ["LITH_HOME", "LITH_LIBLITH_A"]) delete env[key];
  const node = (...args) => spawnSync(process.execPath, ["--no-warnings", ...args], { cwd: c.root, env, encoding: "utf8", timeout: 120_000 });
  const located = node(join(c.root, "tools/lib/native-lith.mjs"));
  assert.equal(located.stdout.trim(), c.binary, located.stdout + located.stderr);
  for (const [what, file] of [["the binary", c.binary], ["a shard of the runtime", c.core], ["a source of the runtime", c.types]]) {
    const was = readFileSync(file);
    writeFileSync(file, "of another branch");
    const r = node(join(c.root, "tools/corpus-run.mjs"), "--filter", "own/", "--jobs", "1", "--cache-dir", cache, "--out", out);
    assert.equal(r.status, 2, what + "\n" + r.stdout + r.stderr);
    assert.match(r.stdout, /^NOT RUN: corpus-run: native lith is stale/m, what);
    assert.doesNotMatch(r.stdout, /^rt /m, what);
    assert.deepEqual([existsSync(cache), existsSync(out)], [false, false], what);
    writeFileSync(file, was);
  }
});

test("node --test stops at an old archive before it compiles or starts anything", { skip: process.platform === "win32" && "links to the packages" }, () => {
  using c = nativeCheckout();
  // The loader checks the checkout that it lies in: it and its package are copies
  rmSync(join(c.root, "packages"));
  mkdirSync(join(c.root, "packages"));
  for (const name of readdirSync(join(LITH, "packages"))) {
    if (name === "host-node") cpSync(join(LITH, "packages", name), join(c.root, "packages", name), { recursive: true });
    else symlinkSync(join(LITH, "packages", name), join(c.root, "packages", name));
  }
  const shards = dirname(dirname(c.core));
  stampShards(shards, "packer", { plain: "p" }, ["manifest.json", "shards/core.a"], archiveSources(c.root), { lapis: true });
  writeFileSync(c.types, "the ABI of another branch");
  const env = { ...apart(c.root), LITH_STALE_ARCHIVES: "fail" };
  for (const key of ["LITH_ARCHIVES_CHECKED", "NODE_TEST_CONTEXT", "LITH_HOME", "LITH_LIBLITH_A"]) delete env[key];
  const mark = join(c.root, "started"), file = join(c.root, "old.test.mjs");
  writeFileSync(file, `// factory-archive\nimport { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(mark)}, "");`);
  const run = () => {
    const r = spawnSync(process.execPath, ["--no-warnings", "--import", "./packages/host-node/src/ts-loader.mjs", "--test", file], { cwd: c.root, env, encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(existsSync(mark), false);
    return r.stdout + r.stderr;
  };
  assert.match(run(), /The runtime archives are not those of this checkout\.\n.*shards: built from other sources/);
  delete env.LITH_STALE_ARCHIVES;
  writeFileSync(join(c.root, "tools/lith-native.mjs"), "console.error('error[E0425]: no such value'); process.exit(101);");
  assert.match(run(), /\[archives\] OUT OF DATE[^]*error\[E0425\]: no such value[^]*could not be rebuilt/);
});

test("only tests that build programs ask", () => {
  const asks = ["e2e-dev", "fe-spec", "driver-cache-records"].map(n => usesArchives(join(LITH, "packages/compiler/test", n + ".test.mjs")));
  assert.deepEqual(asks, [true, false, false]);
  assert.equal(usesArchives(join(LITH, "packages/compiler/test/driver-link-dsym.test.mjs")), false);
  assert.equal(usesArchives(join(LITH, "packages/compiler/test/e2e-index-nullish.test.mjs")), true);
  assert.equal(usesArchives(join(LITH, "packages/window/test/linux.test.mjs")), true);
});

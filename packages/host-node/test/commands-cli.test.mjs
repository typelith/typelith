import "../src/ts-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCli } from "../../compiler/src/driver/cli.ts";
import { createNodeCliHost } from "../src/cli-host.mjs";
import { runCommand } from "../../compiler/src/driver/commands/run.ts";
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
  const { dir, run, host } = context(t);
  for (const name of ["@lapisui/core", "@lapisui/kit", "@lapisui/compiler"]) {
    mkdirSync(join(dir, "node_modules", name), { recursive: true });
    writeFileSync(join(dir, "node_modules", name, "package.json"), "{}");
  }
  for (const kind of ["cli", "http", "lib", "lapis"]) {
    const { result } = await run("init", kind, "--template", kind);
    const pkg = JSON.parse(readFileSync(join(result.dir, "package.json")));
    // The file with a path of this machine is no part of what gets committed
    const own = path => readFileSync(join(result.dir, path), "utf8");
    assert.equal(own(".lith/types.d.ts"), `// Written by lith for the editor\n/// <reference path="${host.stdRoot.replaceAll("\\", "/")}/types.d.ts" />\n`);
    assert.equal(own(".lith/.gitignore"), "/types.d.ts\n");
    assert.ok(![...result.files, ".lith/.gitignore"].some(path => own(path).includes(host.stdRoot)));
    assert.equal(pkg.devDependencies, undefined);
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

test("the packages of a template are asked for in the newest version that this toolchain can compile", async t => {
  const { dir, run, host } = context(t), asked = [];
  let versions = { "0.0.0": {}, "0.1.0-main.9.gaaaaaaa": { engines: { lith: ">=0.1.0-main.8.g0000000" } }, "0.1.0-main.12.gbbbbbbb": { engines: { lith: ">=0.1.0-main.8.g0000000" } },
    "0.1.0-main.30.gccccccc": { engines: { lith: ">=0.1.0-main.21.gddddddd" } } };
  const server = createServer((request, response) => { asked.push(request.url); versions ? response.end(JSON.stringify({ versions: request.url.endsWith("compiler") ? { ...versions, "0.1.0-main.13.g1111111": versions["0.1.0-main.12.gbbbbbbb"] } : versions })) : response.writeHead(500).end(); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const prefix = join(dir, "prefix"), env = host.env;
  mkdirSync(join(prefix, "share/lith"), { recursive: true });
  host.commands.prefix = prefix;
  host.env = name => name === "NPM_CONFIG_REGISTRY" ? `http://127.0.0.1:${server.address().port}/` : env(name);
  const project = async (name, toolchain) => {
    writeFileSync(join(prefix, "share/lith/release.json"), JSON.stringify({ version: toolchain }));
    const { result, error } = await run("init", name, "--template", "lapis");
    return { result, error, dependencies: result?.dir && JSON.parse(readFileSync(join(result.dir, "package.json"))).dependencies };
  };
  const all = version => ({ "@lapisui/core": version, "@lapisui/kit": version, "@lapisui/compiler": version });
  const older = await project("older", "0.1.0-main.20.geeeeeee");
  assert.deepEqual(older.dependencies, all("0.1.0-main.12.gbbbbbbb"));
  assert.equal(older.result.next, "npm install");
  assert.deepEqual(asked.sort().reverse(), ["/@lapisui%2fkit", "/@lapisui%2fcore", "/@lapisui%2fcompiler"]);
  assert.deepEqual((await project("newer", "0.1.0-main.21.gddddddd")).dependencies, all("0.1.0-main.30.gccccccc"));
  assert.match((await project("oldest", "0.1.0-alpha.1")).error.message, /No version of @lapisui\/core and @lapisui\/kit and @lapisui\/compiler at npm fits lith 0\.1\.0-alpha\.1\. Update/);
  assert.equal(existsSync(join(dir, "oldest")), false);
  versions = undefined;
  const alone = await project("alone", "0.1.0-main.21.gddddddd");
  assert.deepEqual(alone.dependencies, all("latest"));
  assert.match(alone.result.note, /could not be asked .*HTTP 500/);
});

test("cache drops the old generation first", async t => {
  const { run } = context(t);
  const root = (await run("cache", "status")).result.root;
  for (const gen of ["cur", "old"]) {
    mkdirSync(join(root, gen, "obj"), { recursive: true });
    writeFileSync(join(root, gen, "obj/data"), "abcd");
  }
  assert.equal((await run("cache", "gc", "--max-size", "bad")).status, 1);
  const { result } = await run("cache", "gc", "--max-size", "4");
  assert.deepEqual(result.tiers.obj, { cur: 4, old: 0 });
  assert.equal((await run("cache", "clean")).result.bytes, 0);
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
  const { download } = await import("../../compiler/src/host/commands/registry.ts");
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
  const get = async () => Buffer.from(await download("https://toolchains.invalid/t/index.json")).toString();
  const slow = serve([[45_000, 45_000, 45_000]]);
  assert.equal(await get(), text.toString());
  assert.equal(slow.length, 1);
  const stalled = serve([[1, 61_000], [1, 1]]);
  assert.equal(await get(), text.toString());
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

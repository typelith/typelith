// Regression tests of the lith command line (src/driver/cli.ts + host-node/src/cli-host.mjs):
//   argument validation (--help after `--` belongs to the run program, --lto exact match, --emit / --from only for build, --project and entry are exclusive);
//   `lith check` does not load libLLVM (main thread or Workers); the --project cache fingerprint is independent of the project directory;
//   an LLVM failure without a cache root keeps the work directory (the repro command points at its .ll); the driver frontend pool reports an ICE for its own macro executor; no module-level let in driver/.
// The cases needing a real checker / liblith.a / clang are skipped with "NOT RUN" naming what is missing.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/driver/cli.ts";
import { DriverFrontendPool } from "../src/driver/workers/fe-pool.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { locateTools } from "../../../tools/corpus/toolchain.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const DRIVER = join(LITH, "packages/compiler/src/driver");

/** Node CliHost collecting stdout / stderr into strings. */
function captured(env = process.env) {
  const h = createNodeCliHost(env);
  const io = { out: "", err: "" };
  h.stdout = (t) => { io.out += t; };
  h.stderr = (t) => { io.err += t; };
  return { h, io };
}

describe("lith CLI: argument validation (no compilation)", () => {
  const cases = [
    { argv: ["run", "/nonexistent/app.ts", "--", "--help"], code: 2, err: /entry does not exist/, noUsage: true },
    { argv: ["build", "x.ts", "--ltofoo"], code: 2, err: /unknown option --ltofoo/ },
    { argv: ["build", "x.ts", "--lto=thin"], code: 2, err: /--lto is not available/ },
    { argv: ["build", "x.ts", "--release", "--lto"], code: 2, err: /--lto is not available/ },
    { argv: ["build", "x.ts", "--opt-bisect-limit", "3"], code: 2, err: /applies only to --release/ },
    { argv: ["build", "x.ts", "--disable-pass", "m3-gvn-fold"], code: 2, err: /applies only to --release/ },
    ...[["--cpu", "generic"], ["--features", ""], ["--llvm-pipeline", "default<O3>"], ["--codegen-level", "3"], ["--inline-bitcode", "d"]].flatMap(flag =>
      ["build", "run", "check"].map(command => ({ argv: [command, "x.ts", ...flag], code: 2, err: new RegExp(`${flag[0]} applies only to build --from ll`) }))),
    { argv: ["check", "x.ts", "--release"], code: 2, err: /--release does not apply to check/ },
    { argv: ["build", "x.ts", "--release", "--dev"], code: 2, err: /give only one of/ },
    { argv: ["check", "x.ts", "--emit", "ll"], code: 2, err: /--emit does not apply to check/ },
    { argv: ["run", "x.ts", "--from", "ll"], code: 2, err: /--from does not apply to run/ },
    { argv: ["run", "x.ts", "--emit", "hir"], code: 2, err: /--emit does not apply to run/ },
    { argv: ["build", "x.ts", "--emit", "mir1"], code: 2, err: /--emit mir1 is not available/ },
    { argv: ["check", "x.ts", "--project", "t.json"], code: 2, err: /give only one of/ },
  ];
  for (const c of cases) {
    it(`lith ${c.argv.join(" ")} → exit code ${c.code}`, async () => {
      const { h, io } = captured();
      assert.equal(await runCli(h, c.argv), c.code, io.err);
      assert.match(io.err, c.err);
      if (c.noUsage) assert.equal(io.out, "", "--help after -- does not belong to lith");
    });
  }

  it("a missing entry is a usage error before creating the output parent", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-"));
    const d = tmp.path;
    writeFileSync(join(d, "blocked"), "");
    for (const parent of ["blocked", "new"]) {
      const { h, io } = captured();
      assert.equal(await runCli(h, ["build", join(d, "absent.ts"), "-o", join(d, parent, "app")]), 2, io.err);
      assert.match(io.err, /entry does not exist.*absent\.ts/);
    }
    assert.equal(existsSync(join(d, "new")), false);
  });

  it("build --project without -o errors; --help before -- still prints usage", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-"));
    const d = tmp.path;
    writeFileSync(join(d, "tsconfig.json"), "{}");
    const a = captured();
    assert.equal(await runCli(a.h, ["build", "--project", join(d, "tsconfig.json")]), 2);
    assert.match(a.io.err, /build --project needs -o/);
    const b = captured();
    assert.equal(await runCli(b.h, ["run", "--help", "--", "x"]), 0);
    assert.match(b.io.out, /Usage/);
  });
});

describe("lith check --watch", () => {
  const { missing } = locateTools(LITH);
  const skip = missing.length ? `NOT RUN: missing ${missing.join(" / ")}` : false;
  /**
   * Runs `lith check --watch` in a fresh directory holding `files`. Each of `edits` (file, text or undefined to delete) is made when the driver
   * asks for the next change; like a real watcher it is reported only from a watched directory, and a silent edit ends the watch.
   */
  async function watchRounds(files, edits) {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-check-watch-"));
    const d = realpathSync(tmp.path);
    const write = (file, text) => { mkdirSync(dirname(join(d, file)), { recursive: true }); writeFileSync(join(d, file), text); };
    for (const [file, text] of Object.entries(files)) write(file, text);
    const { h, io } = captured({ ...process.env, LITH_CACHE_DIR: join(d, "cache") });
    const rounds = [];
    let dirs;
    const host = Object.create(h, { watchSupport: { value: { ...h.watchSupport, changes: (initial) => {
      dirs = initial;
      return {
        enqueue() {}, close() {}, drain: () => [],
        update: (next) => { dirs = next; rounds.push([...new Set(io.err.match(/\bTSS?\d+\b/g) ?? [])]); }, // once a round
        [Symbol.asyncIterator]: () => ({ next: async () => {
          for (;;) {
            const edit = edits.shift();
            if (edit === undefined) return { done: true, value: undefined };
            const [file, text] = edit;
            const created = existsSync(dirname(join(d, file))) ? file : dirname(file);
            if (text === undefined) rmSync(join(d, file));
            else write(file, text);
            if (!dirs.includes(dirname(join(d, created)))) continue;
            io.err = "";
            return { done: false, value: { path: join(d, created), kind: text === undefined ? "delete" : "update" } };
          }
        } }),
      };
    } } } });
    const status = await runCli(host, ["check", "--watch", "--jobs", "1", join(d, "main.ts")]);
    return { status, rounds, err: io.err };
  }
  const MAIN = 'import { value } from "./dep/value.js";\nconst n: number = value;\nconsole.log(n);\n';
  const GOOD = "export const value: number = 1;\n", BAD = 'export const value: number = "x";\n';

  it("a side-effect import needs JavaScript only while the sibling of its declaration exists", { skip }, async () => {
    const { status, rounds, err } = await watchRounds({
      "main.ts": 'import "./local.js";\nexport const b = 1;\n',
      "local.d.ts": "export declare const v: number;\n",
    }, [["unrelated.js", ""], ["local.js", "globalThis.console.log(1);\n"], ["local.js", undefined]]);
    assert.deepEqual(rounds, [[], ["TSS1089"], []], err);
    assert.equal(status, 0, err);
  });

  it("a directory at a missing package subpath does not trigger retries on each save", { skip }, async () => {
    const entry = 'import { value } from "p/sub"; console.log(value);\n';
    const { status, rounds, err } = await watchRounds({
      "main.ts": entry, "node_modules/p/package.json": '{"name":"p"}', "node_modules/p/sub/other.txt": "",
    }, [["main.ts", entry + "\n"], ["node_modules/p/sub/index.ts", GOOD]]);
    assert.deepEqual(rounds, [["TS2307"], ["TS2307"], []], err);
    assert.equal(status, 0, err);
  });

  it("after a file edit checks again, and watches the directories of imported files", { skip }, async () => {
    const { status, rounds, err } = await watchRounds({ "main.ts": MAIN, "dep/value.ts": GOOD }, [["dep/value.ts", BAD], ["dep/value.ts", GOOD]]);
    // Only the edited text has an error, and only that one: each round compiled the file as it then was.
    assert.deepEqual(rounds, [[], ["TS2322"], []], err);
    assert.equal(status, 0, err);
  });

  it("when the first round fails, also watches the directory of the failing file and reruns after the fix", { skip }, async () => {
    const { status, rounds, err } = await watchRounds({ "main.ts": MAIN, "dep/value.ts": BAD }, [["dep/value.ts", GOOD]]);
    assert.deepEqual(rounds, [["TS2322"], []], err);
    assert.equal(status, 0, err);
  });

  it("creating a missing import (directory present or not) reruns; unrelated files in the same directory do not", { skip }, async () => {
    for (const present of [{ "dep/other.txt": "" }, {}]) {
      const { status, rounds, err } = await watchRounds({ "main.ts": MAIN, ...present }, [["notes.txt", "x"], ["dep/value.ts", GOOD]]);
      assert.deepEqual(rounds, [["TS2307"], []], err);
      assert.equal(status, 0, err);
    }
  });
});

describe("driver frontend pool and code discipline", () => {
  it("DriverFrontendPool reports an ICE for the session's own macro executor instead of running it silently as Noop", async () => {
    const pool = new DriverFrontendPool({ run: () => { throw new Error("must not dispatch"); }, newBatchId: () => "b0" });
    const task = { moduleKey: "m", tirBacking: new SharedArrayBuffer(8), programBacking: new SharedArrayBuffer(8), moduleTirBackings: new Map(), verifyFull: false };
    await assert.rejects(pool.mapModules([task], { macroRunner: "host" }), /\[ICE\].*MacroRunner/);
  });

  it("src/driver has no top-level let", () => {
    const files = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith(".ts")) files.push(join(d, e.name));
      }
    };
    walk(DRIVER);
    const bad = files.filter((f) => /^(?:export\s+)?let\s/m.test(readFileSync(f, "utf8")));
    assert.deepEqual(bad, []);
  });
});

const tools = locateTools(LITH);

describe("lith CLI: real frontend / backend", () => {
  if (tools.missing.length > 0) {
    it("NOT RUN: missing tools", (t) => {
      const msg = `NOT RUN: ${tools.missing.join("; ")}`;
      console.log(msg);
      t.skip(msg);
    });
    return;
  }
  const PROGRAM = 'console.log("hi", [1, 2, 3].map((x) => x * 2).join(","));\n';

  it("build --emit hir runs only the frontend (libLLVM not loaded), one section per module, two runs byte-identical", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-hir-"));
    const root = tmp.path;
    writeFileSync(join(root, "main.ts"), PROGRAM);
    const dirs = [];
    for (const n of ["a", "b"]) {
      const d = join(root, n);
      const { h, io } = captured();
      Object.defineProperty(h, "libllvm", { get() { throw new Error("--emit hir must not ask for the libLLVM path"); } });
      h.openLlvm = () => { throw new Error("--emit hir must not load libLLVM"); };
      assert.equal(await runCli(h, ["build", join(root, "main.ts"), "--emit", "hir", "-o", d, "--no-cache", "--jobs", "1"]), 0, io.err);
      dirs.push(d);
    }
    const rows = readFileSync(join(dirs[0], "modules.txt"), "utf8").trim().split("\n");
    assert.ok(rows.length > 1, "user module plus std closure");
    assert.ok(rows.some((r) => r.endsWith("main.ts")), rows.join("\n"));
    rows.forEach((r, i) => assert.ok(r.startsWith(`${i} `)));
    const files = readdirSync(dirs[0]).sort();
    assert.equal(files.length, rows.length + 1);
    for (const f of files) {
      const a = readFileSync(join(dirs[0], f));
      assert.ok(a.equals(readFileSync(join(dirs[1], f))), f);
      if (f.endsWith(".hir")) assert.equal(a.subarray(0, 4).toString("latin1"), "LTRE");
    }
  });

  it("check (2 Workers) does not load libLLVM; the --project cache fingerprint is independent of the directory", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-check-"));
    const root = tmp.path;
    const env = { ...process.env, LITH_CACHE_DIR: join(root, "cache") };
    const fingerprints = [];
    for (const sub of ["a", "b/deeper"]) {
      const d = join(root, sub);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "main.ts"), PROGRAM);
      writeFileSync(join(d, "package.json"), '{"type":"module"}');
      writeFileSync(join(d, "tsconfig.json"), JSON.stringify({
        extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { moduleDetection: "force" }, files: ["main.ts"],
      }));
      const { h, io } = captured(env);
      Object.defineProperty(h, "libllvm", { get() { throw new Error("check must not ask for the libLLVM path"); } });
      h.openLlvm = () => { throw new Error("check must not load libLLVM"); };
      const inputs = h.cacheInputs.bind(h);
      h.cacheInputs = (options, withLlvm) => {
        assert.equal(withLlvm, false);
        fingerprints.push(options);
        return inputs(options, withLlvm);
      };
      assert.equal(await runCli(h, ["check", "--project", join(d, "tsconfig.json"), "--jobs", "2"]), 0, io.err);
    }
    assert.equal(fingerprints.length, 2);
    assert.equal(fingerprints[0], fingerprints[1], "the --project fingerprint must not include the project path");
  });

  it("LLVM failure without a cache root: the work directory is kept and holds the .ll the repro command points at", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-llvm-"));
    const root = tmp.path;
    writeFileSync(join(root, "main.ts"), PROGRAM);
    const env = { ...process.env, LITH_LIBLITH_A: tools.liblith, LITH_CACHE_DIR: join(root, "cache") };
    const { h, io } = captured(env);
    const open = h.openLlvm.bind(h);
    // real libLLVM, but parsing always fails (simulates LLVM rejecting a unit)
    h.openLlvm = () => {
      const llvm = open();
      return new Proxy(llvm, {
        get(t, k) {
          if (k === "parse") return () => { throw new Error("injected parse failure"); };
          const v = Reflect.get(t, k);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    };
    const code = await runCli(h, ["build", join(root, "main.ts"), "-o", join(root, "prog"), "--no-cache", "--jobs", "1"]);
    assert.equal(code, 1, io.err);
    const kept = /work directory kept at (\S+) \(/.exec(io.err)?.[1];
    assert.ok(kept !== undefined, io.err);
    const ll = /\.ll kept at: (\S+)/.exec(io.err)?.[1];
    assert.ok(ll !== undefined && ll.startsWith(kept), io.err);
    assert.ok(existsSync(ll), `${ll} was deleted`);
    assert.match(io.err, /reproduce: lith build --from ll /);
    rmSync(kept, { recursive: true, force: true });
  });

  it("build --release (unified task pool) and dev programs print the same output; --opt-bisect-limit prints BISECT lines, --disable-pass turns passes off; --emit ll goes through the release pipeline", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-cli-rel-"));
    const root = tmp.path;
    const src = join(HERE, "fixtures", "release", "devirt.ts");
    const env = { ...process.env, LITH_LIBLITH_A: tools.liblith };
    const build = async (out, ...extra) => {
      const { h, io } = captured(env);
      const code = await runCli(h, ["build", src, "-o", out, "--no-cache", ...extra]);
      assert.equal(code, 0, io.err);
      return io;
    };
    const dev = join(root, "out", "app");
    await build(dev, "--jobs", "2");
    assert.ok(existsSync(dev));
    await build(join(root, "rel"), "--release", "--jobs", "2");
    const devOut = execFileSync(dev, { encoding: "utf8" });
    assert.ok(devOut.length > 0);
    assert.equal(execFileSync(join(root, "rel"), { encoding: "utf8" }), devOut);

    const bis = await build(join(root, "bis"), "--release", "--opt-bisect-limit", "5", "--disable-pass", "m3-licm-bce", "--jobs", "1");
    const lines = bis.err.split("\n").filter((l) => l.startsWith("BISECT: "));
    assert.ok(lines.length > 5, bis.err.slice(0, 500));
    assert.match(lines[0], /^BISECT: running pass \(1\) m3-specialize-access on /);
    assert.ok(lines.slice(5).every((l) => l.startsWith("BISECT: NOT running")), "applications numbered > 5 do not run");
    assert.equal(execFileSync(join(root, "bis"), { encoding: "utf8" }), devOut);

    const dumps = {};
    for (const mode of ["dev", "rel"]) {
      const d = join(root, `ll-${mode}`);
      const { h, io } = captured(env);
      assert.equal(await runCli(h, ["build", src, "--emit", "ll", "-o", d, "--no-cache", ...(mode === "rel" ? ["--release"] : [])]), 0, io.err);
      dumps[mode] = readdirSync(d).filter((f) => f.endsWith(".ll")).sort().map((f) => readFileSync(join(d, f), "utf8")).join("\n");
    }
    assert.notEqual(dumps.rel, dumps.dev, "the --release .ll should differ from dev (devirtualization)");
  });
});

describe("writeEntryProject (REV4 C7)", () => {
  it("one project shape for the CLI and the corpus tools: same package name, same describe string", async () => {
    const { writeEntryProject, ENTRY_PROJECT_DESCRIBE, ENTRY_PROJECT_PACKAGE } = await import("../src/driver/project/entry-project.ts");
    const files = new Map();
    writeEntryProject({ writeFile: (p, d) => files.set(p, d), join: (...x) => x.join("/") }, "/d", "/base.json", "/e.ts");
    assert.equal(JSON.parse(files.get("/d/package.json")).name, ENTRY_PROJECT_PACKAGE);
    assert.deepEqual(JSON.parse(files.get("/d/tsconfig.json")), { extends: "/base.json", compilerOptions: { moduleDetection: "force" }, files: ["/e.ts"] });
    assert.match(ENTRY_PROJECT_DESCRIBE, /^entry-project:/);
  });
});

describe("std generated files missing", () => {
  it("without internal-runtime.d.ts, check reports one line with the command, sends nothing to the checker and does not generate it", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-nogen-"));
    const root = tmp.path;
    const std = join(root, "std");
    mkdirSync(std);
    const entry = join(root, "app.ts");
    writeFileSync(entry, "export const x: number = 1;\n");
    const { h, io } = captured();
    const host = Object.create(h, {
      stdRoot: { value: std },
      openChecker: { value: () => { throw new Error("must not check anything"); } },
    });
    assert.equal(await runCli(host, ["check", entry]), 1, io.err);
    assert.match(io.err, /node tools\/gen\.mjs --only rt,dts/);
    assert.match(io.err, /internal-runtime\.d\.ts/);
    assert.doesNotMatch(io.err, /TS2307|\[ICE\]/);
    assert.equal(existsSync(join(std, "internal-runtime.d.ts")), false, "no generation step runs automatically");
  });

  it("missingGeneratedStdFiles: empty when the file exists, else lists relative paths", async () => {
    const { missingGeneratedStdFiles, generatedStdHint } = await import("../src/driver/project/check-std-artifacts.ts");
    const present = new Set();
    const fs = { fileExists: (p) => present.has(p), readFileUtf8: () => undefined, readFileBytes: () => undefined, directoryExists: () => true, realpath: (p) => p };
    assert.deepEqual(missingGeneratedStdFiles(fs, "/std"), ["internal-runtime.d.ts"]);
    present.add("/std/internal-runtime.d.ts");
    assert.deepEqual(missingGeneratedStdFiles(fs, "/std"), []);
    assert.equal(generatedStdHint(fs, "/std"), undefined);
  });
});

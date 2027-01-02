// What `lith build` says about third-party code, with the prefix of this checkout.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCli } from "../src/driver/cli.ts";
import { rustTriple } from "../src/driver/project/prefix.ts";
import { parseLicenses } from "../src/util/licenses.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const prefix = join(LITH, "out/toolchain", rustTriple(process.platform, process.arch));

// One cache for the file, so that std is compiled once per profile. Each program has a directory and modules of its own.
const cacheDir = mkdtempSync(join(tmpdir(), "lith-driver-licenses-cache-"));
after(() => rmSync(cacheDir, { recursive: true, force: true }));

function program(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "lith-driver-licenses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  writeFileSync(join(dir, "package.json"), '{"name":"app","type":"module"}');
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "examples/tsconfig.base.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"] }));
  return dir;
}
async function build(dir, out, args = [], change = h => h, expected = 0) {
  const h = change(createNodeCliHost({ ...process.env, LITH_HOME: prefix, LITH_CACHE_DIR: cacheDir }));
  let said = "";
  h.stdout = h.stderr = s => { said += s; };
  assert.equal(await runCli(h, ["build", "--project", join(dir, "tsconfig.json"), "--entry", "main=" + join(dir, "main.ts"), "-o", join(dir, out), "--jobs", "2", ...args]), expected, said);
  const list = join(dir, out + ".licenses.txt");
  return { said, text: existsSync(list) ? readFileSync(list, "utf8") : undefined };
}
const names = text => parseLicenses(text).map(c => c.name);

test("a failed release link leaves the notices and a symlink target alone", async t => {
  const dir = program(t, { "main.ts": "console.log(1);\n", "app.licenses.txt": "old", "target": "untouched" });
  const file = join(dir, "app.licenses.txt"), target = join(dir, "target");
  const fail = async () => {
    const { said } = await build(dir, "app", ["--release"], h => ({
      ...h, runTool: async () => ({ status: 1, stdout: "", stderr: "injected link failure" }),
    }), 1);
    assert.match(said, /link failed.*\ninjected link failure/);
  };
  await fail();
  assert.equal(readFileSync(file, "utf8"), "old");
  rmSync(file);
  symlinkSync(target, file);
  await fail();
  assert.equal(readlinkSync(file), target);
  assert.equal(readFileSync(target, "utf8"), "untouched");
});

test("a release build lists what it links beside the program: npm packages in it, no crates of shards or members it leaves out", async t => {
  const pkg = (name, text) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0", type: "module", exports: "./index.ts" }),
    [`node_modules/${name}/index.ts`]: "export const value: number = 1;\n", ...(text ? { [`node_modules/${name}/LICENSE`]: text } : {}),
  });
  const dir = program(t, { "main.ts": 'import { value } from "used";\nimport { value as other } from "bare";\nconsole.log(value + other);\n', ...pkg("used", "Copyright used"), ...pkg("bare"), ...pkg("unused", "x") });
  const file = join(dir, "app.licenses.txt"), target = join(dir, "target");
  writeFileSync(target, "untouched");
  symlinkSync(target, file);
  const { said, text } = await build(dir, "app", ["--release"]);
  assert.ok(lstatSync(file).isFile());
  assert.equal(readFileSync(target, "utf8"), "untouched");
  assert.match(said, /warning: no license text for bare 1\.0\.0/);
  const list = names(text);
  for (const present of ["used", "Rust standard library", "Typelith"]) assert.ok(list.includes(present), list.join());
  for (const absent of ["unused", "bare", "taffy", "ash", "rxing", "syn", "cc", "lith-core"]) assert.ok(!list.includes(absent), absent);
  assert.deepEqual(parseLicenses(text).filter(c => c.texts.length === 0), []);
});

test("a build for oneself writes no list; the program is the same with and without the prefix's list", async t => {
  const dir = program(t, { "main.ts": "console.log(1);\n" });
  assert.equal((await build(dir, "dev")).text, undefined);
  // One file name in two directories: the signature of a Mach-O program holds the name of the file.
  mkdirSync(join(dir, "with"));
  mkdirSync(join(dir, "with-none"));
  await build(dir, "with/app", ["--release"]);
  const none = await build(dir, "with-none/app", ["--release"], h => ({ ...h, exists: f => !f.endsWith("/licenses.json") && h.exists(f) }));
  assert.match(none.said, /warning: the licences of the runtime are not known: .* has no licenses\.json/);
  assert.ok(readFileSync(join(dir, "with", "app")).equals(readFileSync(join(dir, "with-none", "app"))));
});

test("code ported into the standard library is listed with what uses it; a bundled font nobody declares is named", async t => {
  const dir = program(t, { "main.ts": "", "fonts/a.ttf": "a", "fonts/b.ttf": "b", "OFL.txt": "Copyright a" });
  writeFileSync(join(dir, "lith-licenses.json"), JSON.stringify([{ name: "Font A", version: "1", file: "OFL.txt", uses: ["fonts/a.ttf"] }]));
  const run = async (out, code) => {
    writeFileSync(join(dir, "main.ts"), 'import { execPath, exit } from "lith:process";\n' + code);
    const { said, text } = await build(dir, out, ["--release"]);
    return { said, list: names(text) };
  };
  const ported = list => ["Node.js util.inspect (ported code)", "V8 Math.hypot and Date (ported code)", "Unicode CLDR (names and sort order)"].map(n => list.includes(n));
  assert.deepEqual(ported((await run("plain", "exit(execPath.length === 0 ? 1 : 0);\n")).list), [false, false, false]);
  assert.deepEqual(ported((await run("hypot", "exit(Math.hypot(execPath.length, 4) === 5 ? 1 : 0);\n")).list), [false, true, false]);
  assert.deepEqual(ported((await run("log", "console.log([execPath]);\n")).list), [true, false, false]);
  assert.deepEqual(ported((await run("date", "exit(new Date(execPath).getTime() === 0 ? 1 : 0);\n")).list), [false, true, true]);
  const { said, list } = await run("typefaces", 'import a from "./fonts/a.ttf";\nimport b from "./fonts/b.ttf";\nconsole.log(a, b);\n');
  assert.ok(list.includes("Font A"), list.join());
  assert.match(said, /warning: no license is declared for the bundled file \S*fonts\/b\.ttf/);
  assert.doesNotMatch(said, /a\.ttf/);
});

test("thirdPartyNotices() gives a program its own list", async t => {
  const dir = program(t, { "main.ts": 'import { thirdPartyNotices } from "lith:process";\nconsole.log(await thirdPartyNotices());\n' });
  const { text } = await build(dir, "app");
  const run = spawnSync(join(dir, "app"), { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, text + "\n");
  assert.ok(names(text).includes("Rust standard library"));
});

test("a Linux Lapis app without media costs the same with AV in the catalog or absent", async t => {
  if (process.platform !== "linux") return t.skip("requires Linux: about that toolchain prefix");
  const dir = program(t, { "main.ts": 'import { View, Window } from "@lapisui/core";\nWindow.open(() => View({}), { width: 64, height: 64 }).close();\n' });
  const target = join(prefix, "lib/lith", rustTriple("linux", process.arch));
  const manifest = join(target, "manifest.json"), summary = join(target, "abi-manifest.json");
  const catalog = JSON.parse(readFileSync(manifest)), media = "lith:native:av", part = catalog.shards["runtime-lapis"];
  assert.ok(part.provides.includes(media));
  part.provides = part.provides.filter(module => module !== media);
  const rows = JSON.parse(readFileSync(summary)).filter(row => row.m !== media);
  const sizes = [];
  for (const out of ["full", "bare"]) {
    const linked = new Set();
    let replaced = false;
    const { text } = await build(dir, out, ["--release", "--no-cache"], h => {
      const read = h.readFile, run = h.runTool;
      if (out === "bare") h.readFile = path => {
        if (path === manifest) { replaced = true; return Buffer.from(JSON.stringify(catalog)); }
        return path === summary ? Buffer.from(JSON.stringify(rows)) : read(path);
      };
      h.runTool = (cmd, args) => {
        for (const arg of args) if (arg.endsWith(".a")) linked.add(arg.split("/").at(-1));
        return run(cmd, args);
      };
      return h;
    });
    assert.equal(replaced, out === "bare");
    assert.ok(linked.has("runtime-lapis.a"));
    assert.ok(!existsSync(join(dir, "liblapis_av.so")));
    assert.ok(names(text).includes("Rust standard library"));
    assert.doesNotMatch(text, /FFmpeg/i);
    const bytes = readFileSync(join(dir, out));
    for (const name of ["lapis_av", "lapis-av"]) assert.ok(!bytes.includes(name), name);
    sizes.push(bytes.length);
  }
  assert.equal(sizes[0], sizes[1]);
});

test("Linux shared rows of an imported module copy from the target prefix without linking and carry their notices", async t => {
  if (process.platform !== "linux") return t.skip("requires Linux: about that toolchain prefix");
  // Only the package that owns the native module may import it, so the program goes through it.
  const media = "lith:native:av", dir = program(t, { "main.ts": 'import { openAudioPlayer } from "@lapisui/audio";\nconsole.log(typeof openAudioPlayer);\n' });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", type: "module", dependencies: { "@lapisui/audio": "file:" + join(LITH, "packages/audio") } }));
  mkdirSync(join(dir, "node_modules/@lapisui"), { recursive: true });
  symlinkSync(join(LITH, "packages/audio"), join(dir, "node_modules/@lapisui/audio"), "dir");
  const triple = rustTriple("linux", process.arch), target = join(prefix, "lib/lith", triple);
  const lib = "liblapis_av.so", file = join(target, lib), notice = file + ".licenses.txt";
  const bytes = Buffer.from("deliberately not an ELF"), list = "==== FFmpeg 9.0.3\nLGPL test notice\n";
  const summary = join(target, "abi-manifest.json");
  const rows = JSON.parse(readFileSync(summary)).filter(row => row.k !== "link" || row.m !== media);
  const select = (h, m, missing) => {
    const row = { shard: "runtime-lapis", m, k: "link", os: "linux", shared: lib, build: "node crates/lapis-av/native/build.mjs" };
    const read = h.readFile, exists = h.exists, tool = h.runTool;
    h.exists = path => path === file || path === notice ? path !== missing : exists(path);
    h.readFile = path => path === file ? bytes : path === notice ? Buffer.from(list)
      : path === summary ? Buffer.from(JSON.stringify([...rows, row, row])) : read(path);
    h.runTool = (command, args) => {
      assert.ok(!args.some(arg => arg.includes(lib)));
      return tool(command, args);
    };
    return h;
  };
  const absent = await build(dir, "plain", ["--release"], h => select(h, "lith:native:camera"));
  assert.ok(!names(absent.text).includes("FFmpeg") && !existsSync(join(dir, lib)));
  const present = await build(dir, "media", ["--release"], h => select(h, media));
  assert.deepEqual(readFileSync(join(dir, lib)), bytes);
  assert.ok(present.text.includes(list));
  assert.deepEqual(readFileSync(join(dir, "media")), readFileSync(join(dir, "plain")));

  const args = [join(dir, "main.ts"), "--jobs", "1"];
  for (const missing of [file, notice]) {
    const h = select(createNodeCliHost({ ...process.env, LITH_HOME: prefix }), media, missing);
    let error = "";
    h.stderr = s => { error += s; };
    assert.equal(await runCli(h, ["build", ...args, "--release", "-o", join(dir, "missing")]), 1);
    assert.ok(error.includes(missing) && error.includes("node crates/lapis-av/native/build.mjs " + triple), error);
  }
  const h = select(createNodeCliHost({ ...process.env, LITH_HOME: prefix }), media);
  const start = h.start;
  let launched = false;
  h.start = (path, ...rest) => {
    assert.deepEqual(readFileSync(join(path, "..", lib)), bytes);
    launched = true;
    return start(path, ...rest);
  };
  assert.equal(await runCli(h, ["run", ...args]), 0);
  assert.ok(launched);
});

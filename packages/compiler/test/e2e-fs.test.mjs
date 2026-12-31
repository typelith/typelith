// Unified E2E suite for lith:fs (consolidating e2e-fs-wx + e2e-fs-glob + e2e-fs-handles):
// Builds ONE multi-subcommand binary in `--dev` and ONE in `--release` concurrently (2 builds instead of 6 cold CLI builds),
// while running each scenario in its own isolated temp directory against the live Node `node:fs` oracle.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { constants, mkdirSync, mkdtempDisposableSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildProgramAsync, runProgram } from "./support/build-program.mjs";

const wxBody = `
  const path = "out/tmp/lith-fs-wx/backup";
  fs.writeFileSync(path, "first ✓", { encoding: "utf8", flag: "wx" });
  try {
    fs.writeFileSync(path, new Uint8Array([65]), { flag: "wx" });
    console.log("overwrote backup");
  } catch (e) {
    console.log((e as Error).message);
  }
  console.log(fs.readFileSync(path, "utf8"));
  fs.writeFileSync(path, "!", { flag: "a" });
  console.log(fs.readFileSync(path, "utf8"));
  fs.appendFileSync(path, "reset", { flag: "w" });
  console.log(fs.readFileSync(path, "utf8"));
`;

const fullBody = `
  const show = (e: unknown): void => console.log((e as Error).message, (e as { path?: string }).path);
  try { fs.writeFileSync("/dev/full", "x"); } catch (e) { show(e); }
  await f.writeFile("/dev/full", "x").catch(show);
  await f.appendFile("/dev/full", "x").catch(show);
  try { fs.readFileSync("."); } catch (e) { show(e); }
  await f.readFile(".").catch(show);
`;

const globBody = `
  for (const pattern of ["**/*.ts", "src/**/a?.[tj]s", "**/*.{ts,js}", ".*", "missing/*.ts"]) {
    const matches = globSync(pattern, { cwd: "tree" });
    console.log(pattern, matches.sort().join(","));
    const asyncMatches: string[] = [];
    for await (const name of glob(pattern, { cwd: "tree" })) asyncMatches.push(name);
    console.log(pattern, asyncMatches.sort().join(","));
  }
  console.log(globSync(["**/*.ts", "src/a1.ts"], { cwd: "tree", exclude: ["src/skip/**"] }).sort().join(","));
  const kinds: string[] = [];
  for (const entry of globSync("*", { cwd: "tree", withFileTypes: true })) {
    kinds.push(entry.name + "=" + (entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "link" : "file"));
  }
  console.log(kinds.sort().join(","));
`;

const handlesSharedBody = `
  const path = pathToFileURL("sample");
  fs.writeFileSync(path, "hé");
  console.log(fs.readFileSync(path).join(","), await f.readFile(path, "utf8"));
  console.log(fs.statSync("missing", { throwIfNoEntry: false }) === undefined);
  try { fs.statSync("missing"); } catch (e) { console.log((e as { code: string }).code); }
  console.log(fs.readdirSync(".")[0], (await f.readdir(".", { withFileTypes: true }))[0]!.isFile());
  const file = await f.open(path, "r+");
  {
    await using held = file;
    const bytes = new Uint8Array([9, 88, 0, 8]);
    console.log((await held.write(bytes, 1, 1, 0)).bytesWritten);
    console.log((await held.read(bytes, 1, 2, 1)).bytesRead, bytes.join(","));
    console.log((await held.read(bytes, 1, 1, null)).bytesRead, bytes[1]);
    try { await held.read(bytes, 3, 2, 0); } catch (e) { console.log(e instanceof RangeError); }
  }
  if (file.fd !== -1) throw new Error("descriptor still visible after disposal");
  try { await file.read(new Uint8Array(1)); } catch (e) { console.log((e as { code: string }).code); }
  await f.symlink("sample", "alias");
  console.log(fs.readlinkSync("alias"), (await f.lstat("alias")).isSymbolicLink());
  await f.link("sample", "old");
  console.log(fs.statSync("sample").nlink, fs.readFileSync("old", { encoding: "utf8" }));
`;

const handlesAtomicTail = `
  await f.writeFile("sample", "new", { atomic: true });
  console.log(fs.readFileSync("old", "utf8"), fs.readFileSync("sample", "utf8"));
  try { await f.writeFile("sample", "bad", { flag: "wx" }); } catch (e) { console.log((e as { code: string }).code); }
  fs.writeFileSync("sample", "last", { atomic: true });
  console.log(fs.readdirSync(".").length, fs.readFileSync("alias", "utf8"));
`;

const fdBody = `
  fs.writeFileSync("sample", "abc");
  const file = await fs.open("sample", "r+");
  const fd = file.fd;
  if (platform === "linux") console.log(fs.readFileSync("/proc/self/fd/" + fd, "utf8"));
  const read = file.read(new Uint8Array(1), 0, 1, 0);
  const write = file.write(new Uint8Array([88]), 0, 1, 1);
  const closing = file.close();
  console.log(platform === "win32" ? fd === -1 : fd >= 0, file.fd === fd);
  try { await file.sync(); } catch (e) { console.log((e as { code: string }).code); }
  await closing;
  console.log(file.fd, (await read).buffer[0], (await write).bytesWritten);
  if (platform === "win32") {
    try { await fs.open("sample", 0); } catch (e) { console.log((e as { code: string }).code); }
    try { console.log(fs.constants.O_NOFOLLOW); } catch (e) { console.log((e as { code: string }).code); }
    return;
  }

  const c = fs.constants;
  console.log(c.O_RDONLY, c.O_NOFOLLOW, c.O_DIRECTORY);
  fs.mkdirSync("dir");
  fs.writeFileSync("dir/name", "first");
  const folder = await fs.open("dir", "r");
  const checked = await fs.open("dir", c.O_RDONLY | c.O_NOFOLLOW | c.O_DIRECTORY);
  fs.renameSync("dir", "moved");
  fs.mkdirSync("other");
  fs.writeFileSync("other/name", "second");
  fs.symlinkSync("other", "dir");
  console.log(fs.readFileSync("dir/name", "utf8"));
  if (platform === "linux") {
    console.log(fs.readFileSync("/proc/self/fd/" + folder.fd + "/name", "utf8"));
    console.log(fs.readFileSync("/proc/self/fd/" + checked.fd + "/name", "utf8"));
  }
  await folder.close();
  await checked[Symbol.asyncDispose]();
  console.log(folder.fd, checked.fd);
  try { await fs.open("dir", c.O_NOFOLLOW); } catch (e) { console.log((e as { code: string }).code); }
  try { await fs.open("sample", c.O_DIRECTORY); } catch (e) { console.log((e as { code: string }).code); }
  try { await fs.open("sample", 0x40000000); } catch (e) { console.log((e as { code: string }).code); }
`;

const lithCombinedSource = `
import * as fs from "lith:fs";
import * as f from "lith:fs";
import { glob, globSync } from "lith:fs";
import { pathToFileURL } from "lith:path";
import { argv, exit, platform, sleep } from "lith:process";

async function runWx(): Promise<void> {${wxBody}}
async function runFull(): Promise<void> {${fullBody}}
async function runGlob(): Promise<void> {${globBody}}
async function runHandles(): Promise<void> {${handlesSharedBody}${handlesAtomicTail}}
async function runFd(): Promise<void> {${fdBody}}
async function runStuck(): Promise<void> {
  const pipe = await fs.open("pipe", "r+");
  const fd = pipe.fd;
  void pipe.read(new Uint8Array(1));
  let closed = false;
  void pipe.close().then(() => { closed = true; });
  await sleep(50);
  console.log(closed, pipe.fd === fd);
  exit(0);
}

async function main(): Promise<void> {
  const cmd = argv[2];
  if (cmd === "wx") await runWx();
  else if (cmd === "full") await runFull();
  else if (cmd === "glob") await runGlob();
  else if (cmd === "handles") await runHandles();
  else if (cmd === "fd") await runFd();
  else if (cmd === "stuck") await runStuck();
  else throw new Error("unknown subcommand: " + String(cmd));
}
main();
`;

let buildDir;
const binaries = {};

before(async () => {
  buildDir = mkdtempSync(join(tmpdir(), "lith-fs-batch-"));
  const src = join(buildDir, "main.ts");
  writeFileSync(src, lithCombinedSource);
  await Promise.all(["dev", "release"].map(async (mode) => {
    const exe = join(buildDir, `fs-${mode}`);
    await buildProgramAsync([`--${mode}`, src, "-o", exe]);
    binaries[mode] = exe;
  }));
});

after(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

test("exclusive sync writes match node:fs, including EEXIST and preservation of the first writer", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-wx-"));
  const cwd = tmp.path;
  const oracle = join(cwd, "oracle.ts");
  writeFileSync(oracle, `import * as fs from "node:fs";\n${wxBody}`);
  const run = (exe, args) => {
    const dir = join(cwd, "out/tmp/lith-fs-wx");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    return execFileSync(exe, args, { cwd, encoding: "utf8" });
  };
  const expected = run(process.execPath, [oracle]);
  assert.match(expected, /^EEXIST: .*\nfirst ✓\nfirst ✓!\nreset\n$/);
  for (const mode of ["dev", "release"]) {
    assert.equal(run(binaries[mode], ["wx"]), expected);
  }
});

test("a failed write names no file, a failed read only without Sync", { skip: process.platform !== "linux" && "Linux only: /dev/full" }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-full-"));
  const oracle = join(tmp.path, "oracle.ts");
  writeFileSync(oracle, `import * as fs from "node:fs"; import * as f from "node:fs/promises";\nasync function run() {${fullBody}}\nrun();\n`);
  const expected = execFileSync(process.execPath, [oracle], { cwd: tmp.path, encoding: "utf8" });
  assert.match(expected, /^ENOSPC: .*, write undefined\n/);
  for (const mode of ["dev", "release"]) assert.equal(runProgram(binaries[mode], ["full"], { cwd: tmp.path }), expected);
});

test("glob and globSync walk directories with Node's include/exclude and symlink behavior", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-glob-"));
  const cwd = tmp.path;
  for (const sub of ["src/deep", "src/skip", ".data"]) mkdirSync(join(cwd, "tree", sub), { recursive: true });
  for (const name of ["x.ts", ".secret.ts", "src/a1.ts", "src/deep/a2.js", "src/skip/z.ts", ".data/x.ts"]) {
    writeFileSync(join(cwd, "tree", name), "");
  }
  symlinkSync(".", join(cwd, "tree", "loop"));
  const oracle = join(cwd, "oracle.ts");
  writeFileSync(oracle, `import { globSync } from "node:fs"; import { glob } from "node:fs/promises";\nasync function run() {${globBody}}\nrun();\n`);
  const expected = execFileSync(process.execPath, [oracle], { cwd, encoding: "utf8" });
  assert.match(expected, /src\/a1\.ts,src\/skip\/z\.ts,x\.ts/);
  assert.match(expected, /loop=link,src=dir,x\.ts=file/);
  for (const mode of ["dev", "release"]) {
    assert.equal(runProgram(binaries[mode], ["glob"], { cwd, timeout: 30000 }), expected);
  }
});

test("FileHandle.fd follows the open file through pending I/O, directory replacement and close", t => {
  const expected = ["true true", "EBADF", "-1 97 1"];
  if (process.platform === "win32") expected.push("ENOTSUP", "ENOTSUP");
  else {
    const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY } = constants;
    expected.push(`${O_RDONLY} ${O_NOFOLLOW} ${O_DIRECTORY}`, "second");
    if (process.platform === "linux") {
      expected.unshift("abc");
      expected.push("first", "first");
    }
    expected.push("-1 -1", "ELOOP", "ENOTDIR", "EINVAL");
  }
  for (const mode of ["dev", "release"]) {
    const cwd = mkdtempSync(join(tmpdir(), "lith-fd-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    assert.deepEqual(runProgram(binaries[mode], ["fd"], { cwd }).trimEnd().split("\n"), expected);
  }
});

test("exit does not wait for a read that never ends, nor for the close behind it", { skip: process.platform === "win32" && "named pipes in the file system" }, t => {
  const cwd = mkdtempSync(join(tmpdir(), "lith-stuck-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync("mkfifo", [join(cwd, "pipe")]);
  for (const mode of ["dev", "release"]) assert.equal(runProgram(binaries[mode], ["stuck"], { cwd, timeout: 10_000 }), "false true\n");
});

test("fs overloads, positions, view boundaries, close and atomic replacement", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-handle-"));
  const dir = tmp.path;
  const make = (name) => { const p = join(dir, name); mkdirSync(p); return p; };
  const oracle = join(dir, "oracle.ts");
  writeFileSync(oracle, `import * as fs from "node:fs"; import * as f from "node:fs/promises"; import { pathToFileURL } from "node:url";\nasync function run() {${handlesSharedBody}}\nrun();\n`);
  const expected = execFileSync(process.execPath, [oracle], { cwd: make("node"), encoding: "utf8" });
  assert.match(expected, /1 88\ntrue\nEBADF\nsample true\n2 Xé\n$/);
  for (const mode of ["dev", "release"]) {
    const actual = runProgram(binaries[mode], ["handles"], { cwd: make(mode), timeout: 30000 });
    assert.equal(actual, expected + "Xé new\nEEXIST\n3 last\n");
  }
});

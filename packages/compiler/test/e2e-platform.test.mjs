// Unified E2E suite for lith:path, lith:os & lith:process (consolidating e2e-path-platform + e2e-process-platform):
// Builds ONE multi-subcommand binary in `--dev` and ONE in `--release` concurrently (2 builds instead of 4 cold CLI builds),
// comparing host facts, POSIX/win32 path & file-URL handling, and child process I/O directly against Node.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildProgramAsync, runProgram } from "./support/build-program.mjs";

const pathBody = String.raw`
  console.log(posix.sep, posix.delimiter, win32.sep, win32.delimiter);
  console.log(posix.format({ dir: "/tmp", name: "abc", ext: "ts" }), posix.join("a", "../b"));
  const inputs = ["", "C:", "C:foo", "C:/", "C:/dir/.a", "C:\\dir\\..\\a.xyz", "\\\\host\\share", "\\\\host\\share\\dir", "//a/b/c", "a/b:/..", "/a", "..", ".a", "a.b/", "a/b//", "a\\b/.."];
  for (const p of inputs) {
    const parts = win32.parse(p);
    console.log(win32.normalize(p), win32.dirname(p), win32.basename(p), win32.extname(p), win32.isAbsolute(p));
    console.log(parts.root, parts.dir, parts.base, parts.name, parts.ext, win32.format(parts));
    console.log(win32.resolve("C:/base", p), win32.join("C:/base", p));
  }
  console.log(win32.join("//host", "share", "x"), win32.join("/", "a", "b"));
  console.log(win32.relative("C:/Foo/bar", "c:/FOO/next"), win32.relative("C:/Foo", "D:/B"));
  console.log(win32.relative("\\\\host\\share\\a", "\\\\host\\share\\B\\c"));
  for (const path of ["C:\\a b#%^!\\", "C:/é?a", "\\\\host\\share\\abc", "\\\\host\\share", "\\\\?\\UNC\\host\\share\\x"]) {
    const url = pathToFileURL(path, { windows: true });
    console.log(url.href, fileURLToPath(url, { windows: true }));
  }
  const u = pathToFileURL("/a b/#?%\\é");
  console.log(u.href, fileURLToPath(u.href));
  for (const path of ["file:///a%2fb", "https://example.com/", "file://host/a", "file:///%ff"]) {
    try { console.log(fileURLToPath(path)); } catch { console.log("rejected"); }
  }
  try { console.log(fileURLToPath("file:///c:/a%5Cb", { windows: true })); } catch { console.log("rejected"); }
`;

const processShared = `
  console.log(os.platform(), os.arch(), os.hostname(), os.homedir(), os.tmpdir());
  console.log(os.uptime() > 0, os.totalmem() > 0, os.freemem() >= 0, os.availableParallelism() >= 1);
  console.log(os.constants.signals.SIGTERM, os.constants.signals.SIGINT, os.EOL.length);
  console.log(process.ppid > 0, process.kill(process.pid, 0));
  const dir = process.cwd();
  process.chdir("/");
  console.log(process.cwd());
  process.chdir(dir);
  const text = spawnSync("sh", ["-c", "cat; printf err >&2; exit 3"], { input: "héllo", encoding: "utf8" });
  console.log(typeof text.stdout, text.stdout, text.stderr, text.status);
  console.log(spawnSync("cat", { encoding: "utf8", input: "no args" }).stdout);
  const data = spawnSync("cat", [], { input: new Uint8Array([9, 0, 255, 8]).subarray(1, 3) });
  console.log(data.stdout instanceof Uint8Array, data.stdout.length, data.stdout[0], data.stdout[1]);
  console.log(spawnSync("/no/such/command").error !== undefined);
`;

const processLithOnly = `
  const before = process.hrtime();
  const text2 = await process.spawnAsync("cat", [], { input: "ok", encoding: "utf8" });
  console.log(typeof text2.stderr, text2.stdout, process.hrtime() >= before);
  const controller = new AbortController();
  const pending = process.sleep(60000, { signal: controller.signal });
  controller.abort("stop");
  try { await pending; } catch (reason) { console.log(reason); }
  try { await process.sleep(60000, { signal: controller.signal }); } catch (reason) { console.log(reason); }
  console.log(process.stdout().isTTY, process.stderr().isTTY);
  {
    await using child = process.spawn("cat", [], { stdio: "pipe" });
    const writer = child.stdin!.getWriter();
    await writer.write(new TextEncoder().encode("pipe"));
    await writer.close();
    const reader = child.stdout!.getReader();
    const chunk = await reader.read();
    console.log(new TextDecoder().decode(chunk.value), (await reader.read()).done, (await child.exited).status);
  }
  let id = 0;
  {
    using child = process.spawnPiped("cat");
    id = child.pid;
  }
  console.log(process.alive(id));
`;

const lithCombinedSource = `
import { posix, win32, fileURLToPath, pathToFileURL } from "lith:path";
import * as os from "lith:os";
import * as process from "lith:process";
import { argv, spawnSync } from "lith:process";

function runPath(): void {${pathBody}}
async function runProcess(): Promise<void> {${processShared}${processLithOnly}}

async function main(): Promise<void> {
  const cmd = argv[2];
  if (cmd === "path") runPath();
  else if (cmd === "process") await runProcess();
  else throw new Error("unknown subcommand: " + String(cmd));
}
main();
`;

let buildDir;
const binaries = {};

before(async () => {
  buildDir = mkdtempSync(join(tmpdir(), "lith-plat-batch-"));
  const src = join(buildDir, "main.ts");
  writeFileSync(src, lithCombinedSource);
  await Promise.all(["dev", "release"].map(async (mode) => {
    const exe = join(buildDir, `platform-${mode}`);
    await buildProgramAsync([`--${mode}`, src, "-o", exe]);
    binaries[mode] = exe;
  }));
});

after(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

test("lith:path platform methods and drive/UNC file URLs match Node", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-path-"));
  const cwd = tmp.path;
  const oracle = join(cwd, "oracle.ts");
  writeFileSync(oracle, `import { posix, win32 } from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url";\n${pathBody}`);
  const expected = execFileSync(process.execPath, [oracle], { cwd, encoding: "utf8" });
  assert.match(expected, /(?:rejected\n){5}$/);
  for (const mode of ["dev", "release"]) {
    assert.equal(runProgram(binaries[mode], ["path"], { cwd }), expected);
  }
});

test("process and os agree with Node on host facts, UTF-8 and binary child output", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-process-"));
  const cwd = tmp.path;
  const oracle = join(cwd, "oracle.ts");
  writeFileSync(oracle, `import * as os from "node:os"; import { spawnSync } from "node:child_process";\n${processShared}`);
  const expected = execFileSync(process.execPath, [oracle], { cwd, encoding: "utf8" });
  assert.match(expected, /string héllo err 3\nno args\ntrue 2 0 255\ntrue\n$/);
  for (const mode of ["dev", "release"]) {
    const actual = runProgram(binaries[mode], ["process"], { cwd, timeout: 30000 });
    assert.equal(actual, expected + "string ok true\nstop\nstop\nfalse false\npipe true 0\nfalse\n");
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
// @requires-archives
import { runLith } from "./support/lith.mjs";

const root = resolve(import.meta.dirname, "../../..");
const fixture = join(root, "tests/trace/own/index-nullish");

async function run(source, mode, status = 0) {
  using dir = mkdtempDisposableSync(join(root, "index-nullish-"));
  const project = join(dir.path, "tsconfig.json");
  writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "indexed", type: "module" }));
  writeFileSync(project, JSON.stringify({
    extends: join(root, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
  }));
  writeFileSync(join(dir.path, "main.ts"), source);
  const exe = join(dir.path, "main");
  const build = await runLith(["build", mode, "--project", project, "-o", exe, "--jobs", "4"]);
  assert.equal(build.code, 0, build.output);
  const result = spawnSync(exe, { encoding: "utf8" });
  assert.equal(result.status, status, result.stderr);
  return status === 0 ? result.stdout : result.stderr;
}

// The dev half is the corpus case own/index-nullish (tests/pass-dev.txt), which mr runs; release corpus runs are daily.
test("--release tests indexed reads before unboxing", async () => {
  assert.equal(await run(readFileSync(fixture + ".ts", "utf8"), "--release"), readFileSync(fixture + ".expected", "utf8"));
});

test("the message of a caught TypeError has no place, and dev names function and line in the stack of an uncaught one", async () => {
  const source = `function broken(values: number[]): number {
  const index = 0;
  return values[index]! + 1;
}
try { console.log(broken([])); }
catch (e) { if (e instanceof TypeError) console.log(e.message); }
function 读取(x: unknown) { return x as string; }
try { console.log(读取(1)); }
catch (e) { if (e instanceof TypeError) console.log(String(e)); }
`;
  const missing = "expected a number, got undefined";
  const mismatch = "TypeError: value does not match its declared type";
  for (const mode of ["--dev", "--release"]) assert.equal(await run(source, mode), `${missing}\n${mismatch}\n`, mode);
  const functions = source.split("\n").filter(line => !/^(try|catch)/.test(line)).join("\n");
  assert.match(await run(`${functions}console.log(broken([]));\n`, "--dev", 1), /^Uncaught TypeError: expected a number, got undefined\n(?: +at .*\n)*? +at broken \(main\.ts:3:\d+\)$/m);
  assert.match(await run(`${functions}console.log(读取(1));\n`, "--dev", 1), /^Uncaught TypeError: value does not match its declared type\n(?: +at .*\n)*? +at 读取 \(main\.ts:5:\d+\)$/m);
});

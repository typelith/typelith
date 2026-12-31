// Macros of a file that is imported `with { type: "macro" }` (tests/macro-file): direct calls, functions that forward to a macro, and default values.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// @requires-archives
import { runLith } from "./support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const WORK = mkdtempSync(join(tmpdir(), "lith-e2e-macro-file-"));
after(() => rmSync(WORK, { recursive: true, force: true }));
cpSync(join(LITH, "tests/macro-file"), WORK, { recursive: true });
writeFileSync(join(WORK, "package.json"), JSON.stringify({ name: "mf", type: "module" }));
mkdirSync(join(WORK, "node_modules/@typelith"), { recursive: true });
symlinkSync(join(LITH, "packages/compiler"), join(WORK, "node_modules/@typelith/compiler"), "junction");

async function build(main) {
  const project = join(WORK, main + ".json"), exe = join(WORK, main + ".out");
  writeFileSync(project, JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"], allowImportingTsExtensions: true }, files: [main + ".ts"],
  }));
  return { exe, ...await runLith(["build", "--project", project, "--dev", "-o", exe, "--jobs", "4"]) };
}

test("macros expand where they and the functions that forward to them are called", async () => {
  const { code, exe, output } = await build("main");
  assert.equal(code, 0, output);
  const run = spawnSync(exe, { encoding: "utf8" });
  assert.equal(run.stderr, "");
  assert.equal(run.stdout, "3 0 101 1003 2 -2\n101 7 c\n");
});

test("a macro is no value", async () => {
  writeFileSync(join(WORK, "value.ts"), 'import { count } from "./api.ts";\nconst f = count;\nconsole.log(typeof f);\n');
  const { code, output } = await build("value");
  assert.equal(code, 1, output);
  assert.match(output, /value\.ts:2:11: error TSS0011: `count` is expanded where it is called/);
});

test("a function that hands on less than it gets is no other name of the macro: every argument is evaluated", async () => {
  writeFileSync(join(WORK, "less.ts"), `import { total } from "./answer.ts" with { type: "macro" };
function first(a: number, b: number): number { return total(a); }
function preset(a: number = 5): number { return total(a); }
let calls = 0;
console.log(first(1, ++calls), calls, preset());
`);
  const { code, exe, output } = await build("less");
  assert.equal(code, 0, output);
  assert.equal(spawnSync(exe, { encoding: "utf8" }).stdout, "101 1 101\n");
});

test("`if (atCaller)` in a function that hands on less is refused", async () => {
  writeFileSync(join(WORK, "guard.ts"), `import { total } from "./answer.ts" with { type: "macro" };
import { atCaller } from "lith:macro";
function preset(a: number = 5): number {
  if (atCaller) return total(a);
  return a;
}
console.log(preset());
`);
  const { code, output } = await build("guard");
  assert.equal(code, 1, output);
  assert.match(output, /guard\.ts:4:3: error TSS0011: `if \(atCaller\)` stands first in a function without default values/);
});

test("an edit of the macro that a function stands for reaches its callers", async () => {
  writeFileSync(join(WORK, "between.ts"), 'export { count as total } from "./answer.ts" with { type: "macro" };\n');
  const { code, exe, output } = await build("main");
  assert.equal(code, 0, output);
  assert.match(spawnSync(exe, { encoding: "utf8" }).stdout, /^3 0 1 1003 /);
});

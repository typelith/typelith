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
const value = first;
console.log(value(2, 3));
`);
  const { code, exe, output } = await build("less");
  assert.equal(code, 0, output);
  assert.equal(spawnSync(exe, { encoding: "utf8" }).stdout, "101 1 101\n101\n");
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

test("a default value that is a macro throws where undefined is passed, and is no silent undefined", async () => {
  // A module that leaves the compiler nothing else to expand
  writeFileSync(join(WORK, "loose.ts"), `import { total } from "./answer.ts" with { type: "macro" };
export class Loose { readonly size: unknown; constructor(name: string, size: unknown = total(name)) { this.size = size; } }
`);
  writeFileSync(join(WORK, "defaults.ts"), `import { total } from "./answer.ts" with { type: "macro" };
import { Loose } from "./loose.ts";
class Room {
  readonly size: number;
  constructor(name: string, size: number = total(name)) { this.size = size; }
}
const options: { size?: number } = {};
console.log(new Room("a").size, new Room("b", 7).size);
for (const make of [() => new Room("c", options.size), () => new Room("d", undefined), () => new Loose("e", undefined)]) {
  try { console.log(make().size); } catch (e) { console.log(e instanceof TypeError); }
}
`);
  const { code, exe, output } = await build("defaults");
  assert.equal(code, 0, output);
  assert.equal(spawnSync(exe, { encoding: "utf8" }).stdout, "101 7\ntrue\ntrue\ntrue\n");
});

test("a macro file can import the module whose functions stand for its macro, with several type parameters", async () => {
  writeFileSync(join(WORK, "own.ts"), `import { two } from "./two.ts" with { type: "macro" };
import { atCaller } from "lith:macro";
export const base = 40;
export function written<T, K>(a: T, b: K): number { if (atCaller) return two<T, K>(a, b); return base; }
export function inferred<T, K>(a: T, b: K): number { if (atCaller) return two(a, b); return base; }
`);
  writeFileSync(join(WORK, "two.ts"), `import { defineMacro } from "@typelith/compiler/macro-sdk";
import { base } from "./own.ts";
export const two = defineMacro<
  <T, K>(a: T, b: K) => number>(({ reader, editor, site }) => { editor.replaceNode(site, editor.litNum(reader.typeOf(site), base + 2)); });
`);
  writeFileSync(join(WORK, "both.ts"), 'import { inferred, written } from "./own.ts";\nconst f = written;\nconsole.log(written(1, "a"), inferred(1, "a"), f(1, "a"));\n');
  const { code, exe, output } = await build("both");
  assert.equal(code, 0, output);
  assert.equal(spawnSync(exe, { encoding: "utf8" }).stdout, "42 42 40\n");
});

const BOX = `import { total } from "./answer.ts" with { type: "macro" };
export class Box {
  total(a: number, b?: number): number { return total(this, a, b); }
  own(): number { return this.total(1); }
}
export class Sub extends Box {}
export const made = (): Box => { console.log("made"); return new Box(); };
`;

test("a method that is only a macro gets the object first, also for a subclass and in a module that does not name the class", async () => {
  writeFileSync(join(WORK, "box.ts"), BOX);
  writeFileSync(join(WORK, "method.ts"), `import { made, Sub } from "./box.ts";
interface HasTotal { total(a: number): number }
const sub = new Sub(), loose: HasTotal = sub;
console.log(sub.total(1), sub.total(1, 2), sub.own());
try { console.log(loose.total(1)); } catch (e) { console.log(e instanceof TypeError); }
`);
  writeFileSync(join(WORK, "unnamed.ts"), 'import { made } from "./box.ts";\nconst box = made();\nconsole.log(box.total(1));\n');
  for (const [main, expected] of [["method", "102 103 102\ntrue\n"], ["unnamed", "made\n102\n"]]) {
    const { code, exe, output } = await build(main);
    assert.equal(code, 0, output);
    assert.equal(spawnSync(exe, { encoding: "utf8" }).stdout, expected);
  }
});

test("a method that is only a macro is no value, and nothing takes its place", async () => {
  writeFileSync(join(WORK, "box.ts"), BOX);
  const lines = ["const f = box.total;", "box?.total(1);", 'box["total"] = (a: number): number => a;', "class A extends Box { override total(a: number): number { return a; } }",
    "class B extends Box { override total = (a: number): number => a; }", "class C extends Box { up(): number { return super.total(1); } }"];
  writeFileSync(join(WORK, "refused.ts"), 'import { made, Box } from "./box.ts";\nconst box = made();\n' + lines.join("\n") + "\n");
  const { code, output } = await build("refused");
  assert.equal(code, 1, output);
  for (const [i, line] of lines.entries()) assert.match(output, new RegExp(`refused\\.ts:${i + 3}:\\d+: error TSS1097`), `${line}\n${output}`);
});

test("an edit of the macro that a function stands for reaches its callers", async () => {
  writeFileSync(join(WORK, "between.ts"), 'export { count as total } from "./answer.ts" with { type: "macro" };\n');
  const { code, exe, output } = await build("main");
  assert.equal(code, 0, output);
  assert.match(spawnSync(exe, { encoding: "utf8" }).stdout, /^3 0 1 1003 /);
});

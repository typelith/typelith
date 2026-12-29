// Test the compiled projection against an in-process binding, independent of the archive loader.
import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runLith } from "./support/lith.mjs";
import { caseBinary } from "./support/case-binary.mjs";

const lith = resolve(import.meta.dirname, "../../..");

async function check(t, source) {
  const dir = mkdtempSync(join(lith, "lith-ffi-shape-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(join(dir, "main.ts"), source);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "ffi-test", type: "module" }));
  writeFileSync(project, JSON.stringify({
    extends: join(lith, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: LIBS, moduleDetection: "force" }, files: ["main.ts"],
  }));
  return runLith(["check", "--project", project]);
}

const LIBS = ["esnext", "lith.web", "lith", "lith.ffi"];
const programs = {
  callback: `
import { FfiCallback, type FfiCallbackFn } from "lith:ffi";
export function run() {
  const def = { arguments: ["int32"], return: "int32" } as const;
  function reg(cb: FfiCallbackFn<typeof def>): void {
    const callback = new FfiCallback(def, cb);
    console.log(callback.pointer !== 0n);
    callback.close();
  }
  reg((x: number) => x + 1);
}
`,
  projection: `
import { __ffiEnvironment, __ffiProject, __ffiShape as row } from "lith:ffi";
interface Item { n: number }
interface Addon { items: Item[] | { other?: number }; test(data: { items: Item[] }): boolean }
export function run() {
  const item = { n: 3 };
  const raw = { items: [item], test: () => false };
  const env = __ffiEnvironment(raw,
    (o: unknown, k: string): unknown => (o as { [key: string]: unknown })[k],
    (fn: unknown, self: unknown, args: unknown[], construct: boolean): unknown =>
      (args[0] as { items: Item[] }).items[0] === item,
    (): void => {}, (target: unknown): unknown => target,
  );
  const addon = __ffiProject<Addon>(env, [
    row("object", [1, 6], ["items", "test"], [0, 0]),
    row("union", [2, 3], [], []), row("object", [5], ["other"], [1]),
    row("array", [4], [], []), row("object", [5], ["n"], [0]), row("number", [], [], []),
    row("function", [7], [], []), row("call", [8, 9], [], [0]), row("boolean", [], [], []),
    row("object", [3], ["items"], [0]),
  ]);
  const items = addon.items;
  console.log(Array.isArray(items));
  if (Array.isArray(items)) console.log(addon.test({ items: [items[0]!] }));
}
`,
  reads: `
import { __ffiEnvironment, __ffiProject, __ffiShape as row } from "lith:ffi";
interface Addon { count: number }
export function run() {
  let reads = 0;
  const env = __ffiEnvironment({},
    (o: unknown, k: string): unknown => ++reads,
    (fn: unknown, self: unknown, args: unknown[], construct: boolean): unknown => undefined,
    (): void => {}, (target: unknown): unknown => target,
  );
  const addon = __ffiProject<Addon>(env, [
    row("object", [1], ["count"], [0], (read: (i: number) => unknown) => ({ get count() { return read(0); } })),
    row("number", [], [], []),
  ]);
  console.log(reads, addon.count, addon.count);
}
`,
};
// One dev and one release binary, a process per case.
const binaries = ["--dev", "--release"].map(mode => caseBinary(programs, { args: [mode, "--jobs", "4"], packageJson: { name: "ffi-test", type: "module" }, lib: LIBS }));
function prints(name, expected) {
  for (const binary of binaries) assert.equal(binary.run(name), expected);
}

it("FfiCallback accepts its declared callable interface", () => prints("callback", "true\n"));

for (const name of ["fromPointer", "FfiCallback"]) {
  it(`${name} escaped via an import alias is a source diagnostic`, async t => {
    const { code, output } = await check(t, `
      import { ${name} as factory } from "lith:ffi";
      const escaped = factory;
      ${name === "FfiCallback" ? 'new escaped({ arguments: [], return: "void" }, () => {});' : 'console.log(typeof escaped);'}
    `);
    assert.equal(code, 1, output);
    assert.match(output, /LITH-FFI-001/);
    assert.doesNotMatch(output, /TSS8001/);
  });
}

it("addon projection prefers an array to a structural object and unwraps nested arguments", () => prints("projection", "true\ntrue\n"));

it("addon property reads consult the binding each time", () => prints("reads", "0 1 2\n"));

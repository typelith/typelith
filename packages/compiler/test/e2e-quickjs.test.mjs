// lith:quickjs: the typed boundary in development and release builds (tests/quickjs/main.ts), the types that are refused when
// compiling, and that only programs with it have the engine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// @requires-archives
import { runLith } from "./support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const WORK = mkdtempSync(join(tmpdir(), "lith-e2e-quickjs-"));
after(() => rmSync(WORK, { recursive: true, force: true }));
cpSync(join(LITH, "tests/quickjs"), WORK, { recursive: true });
writeFileSync(join(WORK, "package.json"), JSON.stringify({ name: "quickjs-test", type: "module" }));

async function build(main, mode) {
  const project = join(WORK, main + "." + mode + ".json"), exe = join(WORK, main + "." + mode + ".out");
  writeFileSync(project, JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: [main + ".ts"] }));
  const { code, output } = await runLith(["build", "--project", project, "--" + mode, "-o", exe, "--jobs", "4"]);
  return { code, exe, output };
}

for (const mode of ["dev", "release"]) {
  test(`values, functions, promises, limits and endings (${mode})`, async () => {
    const { code, exe, output } = await build("main", mode);
    assert.equal(code, 0, output);
    const run = spawnSync(exe, { encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `${run.signal ?? ""} ${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /^\d+ checks\n$/, run.stdout + run.stderr);
  });
}

test("types without a codec are refused with their place", async () => {
  const cases = {
    "a class": ["js.evaluate<{ when: Date }>('0')", /LITH-QJS-001: The value\.when .*an instance of a class/],
    "a generic function": ["js.evaluate<Generic>('0')", /LITH-QJS-001: The value .*a generic function/],
    "a rest parameter": ["js.set('f', (...n: number[]): number => n.length)", /LITH-QJS-001: The value .*a rest parameter/],
    "two objects in a union": ["js.evaluate<{ a: 1 } | { b: 2 }>('0')", /LITH-QJS-001: The value .*both 'object'/],
    "a bigint": ["js.evaluate<(n: bigint) => void>('0')", /LITH-QJS-001: The value, parameter 'n' .*bigint/],
    "nothing": ["js.evaluate<{}>('0')", /LITH-QJS-001: The value .*Use `unknown`/],
  };
  const names = Object.keys(cases);
  writeFileSync(join(WORK, "refused.ts"), 'import { QuickJS } from "lith:quickjs";\ntype Generic = <T>(x: T) => T; const js = new QuickJS();\n' + names.map(name => cases[name][0] + ";\n").join(""));
  const { code, output } = await build("refused", "dev");
  assert.equal(code, 1, output);
  for (const [i, name] of names.entries()) {
    const line = output.split("\n").find(text => text.includes(`refused.ts:${i + 3}:`));
    assert.match(line ?? "", cases[name][1], `${name}:\n${output}`);
  }
});

test("a method taken out of its engine is refused", async () => {
  writeFileSync(join(WORK, "taken.ts"), 'import { QuickJS } from "lith:quickjs";\nconst { evaluate } = new QuickJS(); evaluate("1");\nconst { set: put } = new QuickJS(); put("a", 1);\n');
  const { code, output } = await build("taken", "dev");
  assert.equal(code, 1, output);
  assert.match(output, /taken\.ts:2:\d+: error TSS(1057|1097)/);
  assert.match(output, /taken\.ts:3:\d+: error TSS1097/);
});

test("a program without lith:quickjs has no engine", async () => {
  writeFileSync(join(WORK, "plain.ts"), 'console.log("plain");\n');
  const [plain, main] = [await build("plain", "release"), await build("main", "release")];
  assert.equal(plain.code, 0, plain.output);
  assert.equal(readFileSync(plain.exe).includes("QuickJS"), false);
  assert.equal(readFileSync(main.exe).includes("quickjs"), true);
});

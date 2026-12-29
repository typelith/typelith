// The source-level subset pass of the real checker (fe/checker/subset): each
// fixture under fixtures/checker/subset/ marks the expected diagnostics of the next line with `// @expect CODE…`; the
// TSS diagnostics lithEmitTir answers must be exactly those (file line + code). accept.ts expects no subset diagnostic:
// what remains may only be the emitter's "not supported by lithEmitTir yet" (lanes FE-A / FE-B), and once it compiles
// its HIR must verify. Without the binary the suite reports NOT RUN as a skipped test — it never passes silently.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyHirSeg } from "../src/hir/index.ts";
import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "checker", "subset");
const STD_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "std");
const CASES = ["syntax.ts", "equality.ts", "dense.ts", "this.ts", "types.ts", "rewritten.ts", "jsx.tsx", "accept.ts"];

async function compileProject(projectDir) {
  return compileFresh(projectDir, { stdRoot: STD_ROOT }, { stdClosure: true }); // the front end calls std's lang items for runtime operations
}

function expected(source) {
  const out = [];
  const lines = source.split("\n");
  lines.forEach((l, i) => {
    const m = /^\s*\/\/\s*@expect\s+(.*)$/.exec(l);
    if (!m) return;
    let next = i + 1; // the code line below; a comment between (`// @ts-ignore`) is not it
    while (/^\s*\/\//.test(lines[next] ?? "")) next++;
    for (const code of m[1].trim().split(/\s+/)) out.push(`${next + 1} ${code}`);
  });
  return [...new Set(out)].sort();
}

function project(source, main = "main.ts") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-subset-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "subset", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG, compilerOptions: { noUncheckedIndexedAccess: true, moduleDetection: "force", ...(main.endsWith(".tsx") ? { jsx: "preserve" } : {}) },
    files: [main],
  }));
  writeFileSync(join(dir, main), source);
  return dir;
}

describe("real checker lithEmitTir subset rules", () => {
  // Each row is an independent module. A parser error would mask binder errors in the same file.
  const strictReject = [
    ["var eval;", "TS1215"],
    ["eval = 1;", "TS1215"],
    ["function f(arguments) {}", "TS1215"],
    ["try {} catch (eval) {}", "TS1215"],
    ["class C { m(arguments) {} }", "TS1210"],
    ["function f(x, x) {}", "TS2300"],
    ["010;", "TS1121"],
    ["08;", "TS1489"],
    ["'\\07';", "TS1487"],
    ["'\\8';", "TS1488"],
    ["delete x;", "TS1102"],
    ["with ({}) {}", "TS1101"],
    ["let implements;", "TS1214"],
    ["let package;", "TS1214"],
    ["class eval {}", "TSS1070"],
    ["(arguments)++;", "TSS1070"],
    ["({ x: eval } = obj);", "TSS1070"],
    ["for (arguments of xs) {}", "TSS1070"],
    ["delete (x);", "TSS1071"],
    ["if (true) function f() {}", "TSS1072"],
    ["label: function f() {}", "TSS1072"],
    ["import { x as arguments } from './other.js';", "TSS1070"],
    ["let {x: eval} = obj;", "TS1215"],
    ["function f([x], x) {}", "TS2300"],
    ["const x = 1; const x = 2;", "TS2451"],
    ["{ const x = 1; const x = 2; }", "TS2451"],
    ["function f(x = 0) { 'use strict'; }", "TS1347"],
  ];
  for (const [source, code] of strictReject) {
    it("strict module rejects " + source + " with " + code, async () => {
      const dir = project(source);
      try {
        const out = await compileProject(dir);
        const codes = out.ok ? [] : out.diagnostics.map(d => d.code);
        assert.ok(codes.includes(code), "got " + JSON.stringify(codes));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("allows strict property names, modern octal, NUL and block functions", async () => {
    const dir = project(`
      const obj = { eval: 0o10, arguments: "\\0", implements: 1, package: 2 };
      obj.eval++;
      class C {
        get x(): number { return 1; }
        get ["x"](): number { return 2; }
      }
      console.log(new C().x);
      if (obj.implements) { function f() { return obj.arguments; } console.log(f()); }
    `);
    try {
      const out = await compileProject(dir);
      assert.ok(out.ok, JSON.stringify(out.diagnostics));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a nested type mismatch reports its innermost reason", async () => {
    const dir = project("const s = { a: { b: { c: \"\" } } };\nexport const x: { a: { b: { c: number } } } = s;\n");
    try {
      const out = await compileProject(dir);
      assert.match(out.ok ? "" : out.diagnostics.map(d => d.message).join("\n"), /'string' is not assignable to type 'number'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const name of CASES) {
    it(`${name}: exactly the expected TSS diagnostics`, async () => {
      const source = readFileSync(join(FIXTURES, name), "utf8");
      const dir = project(source, `main${extname(name)}`);
      try {
        const out = await compileProject(dir);
        const want = expected(source);
        if (want.length === 0) {
          assert.ok(out.ok, (out.diagnostics ?? []).map((d) => `${d.code} ${d.line} ${d.message}`).join("\n"));
          for (const [mod, hir] of out.hirModules) assert.equal(verifyHirSeg(hir).ok, true, `verifyHirSeg failed on ${mod}`);
          return;
        }
        assert.equal(out.ok, false);
        const got = [...new Set(out.diagnostics.filter((d) => String(d.code).startsWith("TSS")).map((d) => `${d.line} ${d.code}`))].sort();
        assert.deepEqual(got, want, out.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`).join("\n"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

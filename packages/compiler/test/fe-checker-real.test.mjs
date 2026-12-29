// End to end with the real checker: FrontendSession -> LTRE -> tv-verify-tir -> t3..t6 -> HIR. Each sample program is compiled twice with two
// fresh checkers; TIR must pass verifyTirSeg, HIR must pass verifyHirSeg, and the HIR dumps of both runs must be identical.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";
import { dumps, verifySegments } from "./support/verified.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "checker");
const STD_ROOT = resolve(HERE, "../../std");
const SAMPLES = [
  "hello", "arith", "control", "letconst", "class", "template", "forof",
  // lane FE-B constructs
  "tdz", "nullish", "optchain", "destructure", "tuple", "async", "generator",
  // class- and function-shaped constructs
  "param-props", "accessors", "obj-methods", "super-prop", "generic-class", "param-defaults", "nested-funcs", "type-args",
];

/**
 * Samples whose lowering calls std's language items, so the session needs std in the program: locals captured before their declaration ran start their capture boxes in the TDZ (`@lang tdzHole / tdzGet`,
 * and a static data write is OrdinarySet through the receiver (`@lang staticDataSet`).
 */
const TDZ_STD = { stdClosure: true };
const NEEDS_TDZ_STD = new Set(["nested-funcs", "destructure", "accessors"]);

export async function compileProject(projectDir, sessionOpts = {}) {
  return compileFresh(projectDir, { stdRoot: STD_ROOT }, sessionOpts);
}

export function makeSampleProject(source, fileName = "main.ts") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-checker-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"] },
      files: [fileName],
    }),
  );
  writeFileSync(join(dir, fileName), source);
  return dir;
}

function formatDiags(diags) {
  return diags.map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"}:${d.column ?? "?"} ${d.message}`).join("\n");
}

function hirDumps(out) {
  return dumps(out, "hir", () => true);
}

describe("real checker lithEmitTir -> FrontendSession -> HIR (milestone 1 samples)", () => {
  for (const name of SAMPLES) {
    it(`${name}.ts compiles to verified HIR, deterministically`, async () => {
      const source = readFileSync(join(FIXTURES, `${name}.ts`), "utf8");
      const dir = makeSampleProject(source);
      try {
        const extra = NEEDS_TDZ_STD.has(name) ? TDZ_STD : {};
        const first = await compileProject(dir, extra);
        assert.equal(first.ok, true, `compile failed:\n${formatDiags(first.diagnostics ?? [])}`);
        assert.ok(first.tirModules.size >= 1);
        verifySegments(first);
        const second = await compileProject(dir, extra);
        assert.equal(second.ok, true, `second compile failed:\n${formatDiags(second.diagnostics ?? [])}`);
        assert.equal(hirDumps(second), hirDumps(first), "HIR --emit dump differs between two runs");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("keys an ambient module (`declare module`) by its declaring file's ModuleKey on both sides", async () => {
    const dir = makeSampleProject('import { twice, Box } from "ext:thing";\nconsole.log(twice(new Box(2).n));\n');
    writeFileSync(
      join(dir, "thing.d.ts"),
      'declare module "ext:thing" {\n  export function twice(n: number): number;\n  export class Box {\n    constructor(n: number);\n    readonly n: number;\n  }\n}\n',
    );
    const cfg = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8"));
    cfg.compilerOptions.paths = { "ext:thing": ["./thing.d.ts"] };
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(cfg));
    try {
      const out = await compileProject(dir);
      assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
      const ambientKey = [...out.tirModules.keys()].find((k) => k.endsWith("thing.d.ts"));
      assert.ok(ambientKey !== undefined, `no TIR for thing.d.ts: ${[...out.tirModules.keys()]}`);
      const amb = out.tirModules.get(ambientKey);
      const exported = [];
      for (let i = 0; i < amb.exportCount; i++) exported.push(amb.getExport(i).exportName);
      assert.deepEqual(exported.sort(), ["Box", "twice"]);
      const decls = [];
      for (let i = 0; i < amb.declCount; i++) decls.push(amb.getDecl(i).declPath);
      assert.ok(decls.includes("Box.n") && decls.includes("twice"), decls.join(","));
      const main = out.tirModules.get([...out.tirModules.keys()].find((k) => k.endsWith("main.ts")));
      const imported = [];
      for (let i = 0; i < main.importCount; i++) imported.push(main.getImport(i).defKey);
      assert.deepEqual(imported.filter((k) => !k.startsWith("std:")).sort(), [`${ambientKey}#Box`, `${ambientKey}#twice`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks async functions and generators on their declarations (DECL_FLAG_ASYNC / DECL_FLAG_GENERATOR)", async () => {
    const dir = makeSampleProject(readFileSync(join(FIXTURES, "async.ts"), "utf8") + readFileSync(join(FIXTURES, "generator.ts"), "utf8"));
    try {
      const out = await compileProject(dir);
      assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
      const hir = [...out.hirModules.values()][0];
      const flagsOf = (name) => {
        for (let i = 0; i < hir.declCount; i++) if (hir.getDecl(i).declPath === name) return hir.getDecl(i).flags;
        throw new Error(`no decl ${name}`);
      };
      assert.equal(flagsOf("twice") & 512, 512);
      assert.equal(flagsOf("range") & 1024, 1024);
      assert.equal(flagsOf("delay") & (512 | 1024), 0);
      let asyncArrows = 0;
      for (let i = 0; i < hir.declCount; i++) {
        const d = hir.getDecl(i);
        if (d.declPath.includes("$fn") && (d.flags & 512) !== 0) asyncArrows++;
      }
      assert.equal(asyncArrows, 1, "the async arrow's function-value declaration (named `later` by NamedEvaluation, path `$local.$fn…`) carries DECL_FLAG_ASYNC");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lowers static members, defaulted parameters and block-scoped functions as real input needs (t4..t6 fixes)", async () => {
    const dumps = {};
    for (const name of ["accessors", "param-defaults", "nested-funcs"]) {
      const dir = makeSampleProject(readFileSync(join(FIXTURES, `${name}.ts`), "utf8"));
      try {
        const out = await compileProject(dir, NEEDS_TDZ_STD.has(name) ? TDZ_STD : {});
        assert.equal(out.ok, true, `compile failed:\n${formatDiags(out.diagnostics ?? [])}`);
        dumps[name] = hirDumps(out);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    // `Temp.count++`, `Temp.unit`, `Temp.#unit`: static members. Only the data write is OrdinarySet on the class value
    // (`@lang staticDataSet(Temp, "count", …)`, c15-sys2: a frozen class rejects it); nothing else takes the class as a value.
    const store = /\(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_CLOSURE :t\d+ decl#\d+\("Temp\.@new"\)\) \(HK_LIT_STR :t\d+ "count"\)/g;
    assert.match(dumps.accessors, store);
    assert.doesNotMatch(dumps.accessors.replace(store, "").replace(/\(decl #\d+ "Temp\.@new"/g, ""), /Temp\.@new/);
    assert.match(dumps.accessors, /HK_CALL_DIRECT[^\n]*target=/);
    // `x = d`: x stays the parameter (no synthesized `$p` parameter), the default is assigned in the body
    assert.doesNotMatch(dumps["param-defaults"], /\$p\d/);
    assert.match(dumps["param-defaults"], /HK_LOCAL_SET[^\n]*b\d+\("greeting"\)/);
    // block-scoped functions are local closures: calls to them are closure calls
    assert.match(dumps["nested-funcs"], /HK_CALL_CLOSURE[^\n]*\("square"\)/);
    assert.match(dumps["nested-funcs"], /decl #\d+ "outer\.square"/);
  });

  it("rejects calls and flows of method values without their receiver (TSS1057 from the subset pass)", async () => {
    const source = [
      "class C { static who(): string { return this.name; } static make(): C { return new C(); } }",
      "const o = { n: 1, get(): number { return this.n; }, pure(): number { return 2; } };",
      "const a = C.who; a();", // a static method using `this`, called without its receiver
      "const b = C.make;", // allowed: no `this`
      "const c = o.get; c.call(o);", // allowed: a method value bound to its own object
      "const d = o.pure;", // allowed: no `this`
      "const e: { get: () => number } = o;", // flows into a function-typed property
      "const f = o.get.call(o);", // allowed: same receiver
      "console.log(a, b, c, d, e, f, o.get(), (o.get)());",
    ].join("\n");
    const dir = makeSampleProject(source);
    try {
      const out = await compileProject(dir);
      assert.equal(out.ok, false);
      const got = out.diagnostics.map((d) => `${d.code}:${d.line}`).sort();
      assert.deepEqual(got, ["TSS1057:3", "TSS1057:7"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks `this` methods under well-known symbol keys of object literals in a typed context", async () => {
    // The member-by-member TSS1057 check named literal methods by Node.Text, which panics on a computed name
    // (`[Symbol.asyncIterator]() { return this; }` flowing into AsyncIterableIterator<T>); it now uses the checker
    // symbol, so a computed key is checked (line 6) and named like the checker names it.
    const source = [
      "const it: AsyncIterableIterator<number> = {",
      "  [Symbol.asyncIterator]() { return this; },",
      "  async next() { return { done: true, value: undefined }; },",
      "};",
      "const x: { [Symbol.iterator]: () => Iterator<number>; items: number[] } = {",
      "  items: [1], [Symbol.iterator]() { return this.items.values(); },",
      "};",
      "console.log(it, x);",
    ].join("\n");
    const dir = makeSampleProject(source);
    try {
      const out = await compileProject(dir);
      assert.equal(out.ok, false);
      assert.deepEqual(out.diagnostics.map((d) => `${d.code}:${d.line}`), ["TSS1057:6"]);
      assert.match(out.diagnostics[0].message, /the method '\[Symbol\.iterator\]' uses 'this'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an out-of-subset construct with a diagnostic frame (no TIR)", async () => {
    const dir = makeSampleProject("var x = 1;\nfor (const k in { a: 1 }) { console.log(k, x); }\n");
    try {
      const out = await compileProject(dir);
      assert.equal(out.ok, false);
      const codes = out.diagnostics.map((d) => d.code).sort();
      assert.deepEqual(codes, ["TSS1002"]); // for..in is in the subset again
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

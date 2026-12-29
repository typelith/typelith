import { registryIntrinsicDef } from "./support/registry-intrinsic.mjs";
// The real checker: machine types, the std export index
// and the program closure over std with lib-global binding (stdClosure + t5-stdbind), the complete
// LocalTypeId -> ProgramTypeId mapping over HIR and the structured parameter lists (SEC_PARAMS). Without the binary
// the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { dumpTreeSeg, verifyHirSeg } from "../src/hir/index.ts";
import { TypeTable, TY_FUNC, TY_MACHINE, MACH_I32, MACH_I64 } from "../src/hir/types/types.ts";
import { INTRINSICS, IN_ARR_ALLOC, IN_STR_CONCAT } from "../src/hir/intrinsics/registry-defs.ts";
import { INTR_ARRAY_LEN, INTR_IS_NUMBER } from "../src/fe/passes/t5/t5-libbind.ts";
import { registryIntrinsicId } from "../src/fe/shared/registry.ts";
import { LITH_TSCONFIG, compileFresh } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STD_ROOT = resolve(HERE, "../../std");
async function compile(app, stdRoot, opts) {
  return compileFresh(app, { stdRoot }, opts);
}

function makeApp(mainSource, extraFiles = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lith-std-closure-")));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts", ...extraFiles] }),
  );
  writeFileSync(join(root, "main.ts"), mainSource);
  return root;
}

const formatDiags = (diags) => diags.map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"} ${d.message}`).join("\n");

describe("real checker: machine types, std index, program closure, type mapping, parameter lists", () => {
  it("writes std's i32 / i64 brands as TY_MACHINE and rejects them in user code (TSS1040)", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-machine-"));
    const root = realpathSync(tmp.path);
    const std = join(root, "std");
    mkdirSync(join(std, "src"), { recursive: true });
    symlinkSync(join(STD_ROOT, "lib"), join(std, "lib"));
    writeFileSync(join(std, "internal-runtime.d.ts"), readFileSync(join(STD_ROOT, "internal-runtime.d.ts")));
    writeFileSync(join(std, "machine-types.d.ts"), readFileSync(join(STD_ROOT, "machine-types.d.ts")));
    writeFileSync(join(std, "primitives.d.ts"), readFileSync(join(STD_ROOT, "primitives.d.ts"), "utf8"));
    writeFileSync(
      join(std, "src", "probe.ts"),
      "export function width(x: i32, y: i64): number { return y === y ? x : 0; }\nexport const one = 1 as i32;\n",
    );
    const app = join(root, "app");
    mkdirSync(app);
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts", join(std, "src", "probe.ts")],
    }));
    writeFileSync(join(app, "main.ts"), 'console.log("x");\n');
    const out = await compile(app, std);
    assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
    const hir = out.hirModules.get("std:src/probe.ts");
    assert.ok(hir !== undefined);
    assert.equal(verifyHirSeg(hir).ok, true);
    const tt = TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s));
    const machines = [];
    for (let t = 1; t <= tt.size; t++) {
      const e = tt.getType(t);
      if (e?.tag === TY_MACHINE) machines.push(e.machine);
    }
    assert.deepEqual([...new Set(machines)].sort(), [MACH_I32, MACH_I64]);

    writeFileSync(join(app, "main.ts"), "const n: i32 = 3 as i32;\nconsole.log(n);\n");
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts"] }));
    const bad = await compile(app, std);
    assert.equal(bad.ok, false);
    assert.ok(bad.diagnostics.some((d) => d.code === "TSS1040"), formatDiags(bad.diagnostics));
  });

  it("binds imported scalar, container and standalone functions to HK_INTRINSIC by registry id", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-intrinsics-"));
    const root = realpathSync(tmp.path);
    const std = join(root, "std");
    mkdirSync(join(std, "src"), { recursive: true });
    symlinkSync(join(STD_ROOT, "lib"), join(std, "lib"));
    writeFileSync(join(std, "internal-runtime.d.ts"), readFileSync(join(STD_ROOT, "internal-runtime.d.ts")));
    writeFileSync(join(std, "machine-types.d.ts"), readFileSync(join(STD_ROOT, "machine-types.d.ts")));
    writeFileSync(join(std, "primitives.d.ts"), readFileSync(join(STD_ROOT, "primitives.d.ts"), "utf8"));
    writeFileSync(
      join(std, "src", "probe.ts"),
      'import type { Bytes } from "lith:internal:runtime"; import { arr, str, bytes, is, meta, i32 } from "lith:internal:core";\n' +
      "export function f(s: string, b: Bytes, x: i32, o: unknown): number {\n" +
        "  const a = arr.alloc(2);\n" +
        "  const t = str.concat(s, s);\n" +
        "  const y = i32.mul(x, x);\n" +
        "  const z = meta.stdBrand(t);\n" +
        "  return arr.len(a) + bytes.loadU16(b, 0) + (is.number(o) ? 1 : 0) + y + z;\n" +
        "}\n",
    );
    const app = join(root, "app");
    mkdirSync(app);
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({
      extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts", join(std, "src", "probe.ts")],
    }));
    writeFileSync(join(app, "main.ts"), 'console.log("x");\n');
    const out = await compile(app, std);
    assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
    const hir = out.hirModules.get("std:src/probe.ts");
    assert.equal(verifyHirSeg(hir).ok, true);
    const dump = dumpTreeSeg(hir);
    assert.doesNotMatch(dump, /HK_CALL_METHOD|HK_CALL_DIRECT|HK_CALL_CLOSURE/);
    const ids = [...dump.matchAll(/HK_INTRINSIC :t\d+ target=(\d+)/g)].map((m) => Number(m[1]));
    const index = (name) => INTRINSICS.findIndex((d) => d.name === name);
    assert.deepEqual(ids.sort((a, b) => a - b), [
      INTR_ARRAY_LEN, INTR_IS_NUMBER, registryIntrinsicId(IN_STR_CONCAT), registryIntrinsicId(IN_ARR_ALLOC),
      registryIntrinsicId(index("bytes.loadU16")), registryIntrinsicId(index("i32.mul")), registryIntrinsicId(index("meta.stdBrand")),
    ].sort((a, b) => a - b));
    assert.equal(registryIntrinsicDef(registryIntrinsicId(index("i32.mul")))?.name, "i32.mul");
  });

  it("leaves no call on a private std primitive in the std modules console.log pulls in (stdClosure)", async () => {
    const app = makeApp('console.log("hello");\n');
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      let intrinsics = 0;
      for (const [k, hir] of out.hirModules) {
        assert.equal(verifyHirSeg(hir).ok, true, k);
        const dump = dumpTreeSeg(hir);
        assert.doesNotMatch(dump, /\(HK_GLOBAL_GET :t\d+ imp#\d+\("std:primitives\.d\.ts#/, k);
        intrinsics += [...dump.matchAll(/HK_INTRINSIC /g)].length;
      }
      assert.ok(intrinsics > 1000, `${intrinsics} intrinsics`);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("keeps both literal and dynamic patterns independent of the retired compiler", async () => {
    for (const [source, usesRegExp] of [
      ['console.log("hello");', false],
      ['console.log(/a/.test("a"), "a".search("a"));', true],
      ['function re(p: string): RegExp { return new RegExp(p); } console.log(re("a").test("a"));', true],
      ['function search(p: string): number { return "a".search(p); } console.log(search("a"));', true],
    ]) {
      const app = makeApp(source);
      try {
        const out = await compile(app, STD_ROOT, { stdClosure: true });
        assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
        assert.equal(out.program.initOrder.includes("std:src/text/regexp.ts"), usesRegExp, source);
        for (const module of ["regexp-runtime", "regexp-compile", "regexp-unicode-tables"]) {
          assert.equal(out.program.initOrder.includes(`std:src/${module}.ts`), false, `${module}: ${source}`);
        }
      } finally { rmSync(app, { recursive: true, force: true }); }
    }
  });

  it("resolves privileged std exports to implementation declarations and files", async () => {
    const app = makeApp('console.log("x"); export function start(xs: number[]): void { xs[Symbol.iterator](); }\n');
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      const { lib, lang, errors } = out.std.index;
      assert.deepEqual(errors, []);
      const main = out.hirModules.get("demo:main.ts");
      const target = lib.get("Array.prototype.@@iterator")?.def;
      assert.equal(target, "std:src/collections/iter.ts#Array$values");
      assert.ok(Array.from({ length: main.importCount }, (_, i) => main.getImport(i).defKey).includes(target));
      assert.equal(lib.get("console.log")?.def, "std:src/text/console.ts#Console$log");
      assert.equal(lib.get("console.log")?.file, join(STD_ROOT, "src/text/console.ts"));
      assert.equal(lib.get("String.prototype.padStart")?.def, "std:src/text/string.ts#String$padStart");
      assert.equal(lib.get("Map")?.kind, "class");
      assert.equal(lib.get("String call")?.def, "std:src/values/core.ts#StringCtor$call");
      assert.equal(lang.get("rustCheckpoint")?.def, "std:src/async/promise.ts#__rt_rustCheckpoint");
      assert.equal(lang.has("arrayBuffer"), false);
      assert.equal(lib.get("ArrayBuffer")?.kind, "class");
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("resolves BigInt as a first-class callable to the same implementation as a direct call", async () => {
    const app = makeApp("function applyBigInt(f: (value: number) => bigint): bigint { return f(23); }\n" +
      "export function value(): bigint { return applyBigInt(BigInt); }\n");
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      const target = out.std.index.lib.get("BigInt call")?.def;
      assert.equal(target, "std:src/values/bigint.ts#BigIntCtor$call");
      assert.equal(out.std.index.lib.get("BigInt")?.def, target);
      const main = out.hirModules.get("demo:main.ts");
      assert.ok(Array.from({ length: main.importCount }, (_, i) => main.getImport(i).defKey).includes(target));
      assert.ok(verifyHirSeg(main).ok);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("pulls the std implementations of the lib globals a program uses into the program and binds them (stdClosure)", async () => {
    const app = makeApp(
      'const e = new Error("boom");\n' +
        'const t = TypeError("bad");\n' +
        "function g(a: number): number { return a; }\n" +
        "const M: unknown = Math;\n" +
        "export function f(): string { return e.message + t.message + g.name + g.length + (M === undefined); }\n",
    );
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      assert.ok(out.std !== undefined);
      for (const name of ["values/core", "values/errors", "values/function", "values/namespaces"]) assert.ok(out.std.modules.includes(`std:src/${name}.ts`));
      assert.ok(!out.std.modules.includes("std:src/collections/iter.ts"));
      // std initialises before the user module that reaches it only through lib declarations (no import edge)
      const order = out.program.initOrder;
      for (const m of out.std.modules) assert.ok(order.indexOf(m) < order.indexOf("demo:main.ts"), order.join(","));
      // the lib class canonicalises to its std implementation: the user's `Error` type is the std class type
      assert.equal(out.program.decls.canonicalDefKey("std:lib/lib.es5.d.ts#Error"), "std:src/values/errors.ts#Error");
      assert.equal(out.program.types.getType(out.program.types.toGlobalType("demo:main.ts", out.hirModules.get("demo:main.ts").getBind(1).typeId))?.def, "std:src/values/errors.ts#Error");
      assert.equal(out.std.index.lang.get("tdzHole")?.def, "std:src/values/tdz.ts#__rt_tdzHole");
      for (const [, hir] of out.hirModules) assert.equal(verifyHirSeg(hir).ok, true);
      const main = out.hirModules.get("demo:main.ts");
      const imports = [];
      for (let i = 0; i < main.importCount; i++) imports.push(main.getImport(i).defKey);
      for (const k of [
        "std:src/values/errors.ts#Error", "std:src/values/errors.ts#TypeErrorCtor$call", "std:src/values/namespaces.ts#Math$value",
        "std:src/values/function.ts#Function$name", "std:src/values/function.ts#Function$length",
      ]) {
        assert.ok(imports.includes(k), `${k} not imported: ${imports.join(",")}`);
      }
      const dump = dumpTreeSeg(main);
      // g.name: a prototype accessor implemented by a function, called with the receiver as its argument
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_CLOSURE :t\d+ decl#\d+\("g"\)\)/);
      // TypeError("bad"): the `call` behaviour of the global constructor
      assert.doesNotMatch(dump, /HK_CALL_CLOSURE/);
      assert.match(dump, /HK_NEW_DIRECT :t\d+ target=\d+ \(HK_LIT_STR :t\d+ "boom"\)/);
      // without stdClosure nothing changes: the lib globals stay imports of the lib modules
      const plain = await compile(app, STD_ROOT);
      assert.equal(plain.ok, true);
      assert.equal(plain.std, undefined);
      assert.equal([...plain.hirModules.keys()].join(","), "demo:main.ts");
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("packs rest arguments into one array at the call site; flat on ambient lib members only without std", async () => {
    const app = makeApp(
      "function f(a: number, b?: number, ...c: number[]): number { return a + c.length; }\n" +
        'console.log(f(1, 2, 3, 4), f(5), "x".concat("a", "b"));\n',
    );
    try {
      const plain = await compile(app, STD_ROOT);
      assert.equal(plain.ok, true, formatDiags(plain.diagnostics ?? []));
      const dump = dumpTreeSeg(plain.hirModules.get("demo:main.ts"));
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LIT_NUM :t\d+ 1\) \(HK_LIT_NUM :t\d+ 2\) \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_NUM :t\d+ 3\)\s*\(HK_LIT_NUM :t\d+ 4\)\)/);
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LIT_NUM :t\d+ 5\) \(HK_LIT_UNDEF :t\d+\) \(HK_ARRAY_LIT :t\d+\)/);
      // N10d: read console.log before evaluating the arguments, as ECMAScript requires.
      assert.match(dump, /HK_LET var=const b\d+\("\$t5_gRecv\d+"\) \(HK_GLOBAL_GET :t\d+ imp#\d+\("std:lib\/lith\.web\.d\.ts#console"\)\)/);
      assert.match(dump, /HK_CALL_CLOSURE :t\d+ flags=1 \(HK_LOCAL_GET :t\d+ b\d+\("\$t5_gFn\d+"\)\) \(HK_LOCAL_GET :t\d+ b\d+\("\$t5_gRecv\d+"\)\) \(HK_CALL_DIRECT/);
      assert.match(dump, /HK_CALL_METHOD :t\d+ member=\d+ \(HK_LIT_STR :t\d+ "x"\) \(HK_LIT_STR :t\d+ "a"\) \(HK_LIT_STR :t\d+ "b"\)/);
      const withStd = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(withStd.ok, true, formatDiags(withStd.diagnostics ?? []));
      const main = withStd.hirModules.get("demo:main.ts");
      assert.equal(verifyHirSeg(main).ok, true);
      const stdDump = dumpTreeSeg(main);
      // with std they are bound to the implementations (Console$log(...data), String$concat(s, ...strings)): packed
      assert.match(stdDump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LIT_STR :t\d+ "x"\) \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_STR :t\d+ "a"\)/);
      assert.match(stdDump, /HK_EXPR_STMT \(HK_CALL_DIRECT :t\d+ target=\d+ \(HK_ARRAY_LIT :t\d+\s*\(HK_CALL_DIRECT/);
      assert.doesNotMatch(stdDump, /HK_CALL_METHOD/);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("repacks the arguments of std-bound lib calls by the implementation's rest parameter", async () => {
    // String(x) -> StringCtor$call(...args); xs.reduce(f, init) -> Array$reduce(a, f, ...init); Math.max keeps its pack
    const app = makeApp(
      "const xs = [1, 2, 3];\n" +
        "console.log(String(5), xs.reduce((a, b) => a + b, 0), xs.reduce((a, b) => a + b), Math.max(1, 2), [[1]].reduce((a, b) => a.concat(b), [] as number[]));\n",
    );
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      const main = out.hirModules.get("demo:main.ts");
      assert.equal(verifyHirSeg(main).ok, true);
      const dump = dumpTreeSeg(main);
      // Declaration IDs include xs; callback identity comes from its call position, not numbering.
      assert.equal(Array.from({ length: main.declCount }, (_, i) => main.getDecl(i)).filter(d => d.kind === 1).length, 3);
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_NUM :t\d+ 5\)\)/, dump); // String(5)
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LOCAL_GET :t\d+ b\d+\("xs"\)\) \(HK_CLOSURE :t\d+ decl#\d+\("\$arrow\d+"\)\) \(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_NUM :t\d+ 0\)\)\)/, dump); // reduce(f, 0)
      assert.match(dump, /HK_CALL_DIRECT :t\d+ target=\d+ \(HK_LOCAL_GET :t\d+ b\d+\("xs"\)\) \(HK_CLOSURE :t\d+ decl#\d+\("\$arrow\d+"\)\) \(HK_ARRAY_LIT :t\d+\)\)/, dump); // reduce(f)
      assert.match(dump, /\(HK_ARRAY_LIT :t\d+\s*\(HK_LIT_NUM :t\d+ 1\)\s*\(HK_LIT_NUM :t\d+ 2\)\)\)/, dump); // Math.max(1, 2)
      // the initial value that is itself an array is one element of the rest pack (a widening D1 made arrays covariant)
      assert.match(dump, /\(HK_CLOSURE :t\d+ decl#\d+\("\$arrow\d+"\)\) \(HK_ARRAY_LIT :t\d+\s*\(HK_CONVERT :t\d+ conv=WIDEN \(HK_ARRAY_LIT :t\d+\)\)\)\)/, dump);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("lowers `using` and object rest patterns of open types to std (SuppressedError, @lang objectRest) instead of front-end intrinsics 4001 / 4002", async () => {
    const app = makeApp(
      "class R { [Symbol.dispose](): void { throw new Error(\"d\"); } }\n" +
        "function f(): void { using r = new R(); throw new Error(\"p\"); }\n" +
        "const d: Record<string, number> = { a: 1, b: 2 };\nconst { a, ...others } = d;\n" +
        "try { f(); } catch (e) { console.log(e, a, others); }\n",
    );
    try {
      const out = await compile(app, STD_ROOT, { stdClosure: true });
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      const main = out.hirModules.get("demo:main.ts");
      assert.equal(verifyHirSeg(main).ok, true);
      const dump = dumpTreeSeg(main);
      assert.doesNotMatch(dump, /HK_INTRINSIC :t\d+ target=400[12]/, dump);
      const imports = [];
      for (let i = 0; i < main.importCount; i++) imports.push(main.getImport(i).defKey);
      assert.ok(imports.includes("std:src/values/errors.ts#SuppressedError"), imports.join(","));
      assert.ok(imports.includes(out.std.index.lang.get("objectRest").def), imports.join(","));
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("maps every HIR LocalTypeId to a ProgramTypeId and lists each function's parameters in order", async () => {
    const app = makeApp(
      "function f(a: number, [b, c]: [number, number], d = 3): number { return a + b + c + d; }\n" +
        "class C { constructor(public x: number) {} m(y: string): string { return `${y}${this.x}`; } }\n" +
        "const g = (z: number, w = 1): number => z * w;\n" +
        "console.log(f(1, [2, 3]), new C(1).m(\"s\"), g(2));\n",
    );
    try {
      const out = await compile(app, STD_ROOT);
      assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
      const hir = out.hirModules.get("demo:main.ts");
      const tt = TypeTable.fromWords(hir.typeWords, (s) => hir.strings.get(s));
      for (let t = 1; t <= tt.size; t++) assert.notEqual(out.program.types.toGlobalType("demo:main.ts", t), 0, `t${t} unmapped`);
      const params = new Map();
      for (let i = 0; i < hir.declCount; i++) {
        const d = hir.getDecl(i);
        const ps = hir.declParamsOf(i);
        assert.ok(ps !== undefined);
        if (ps.length > 0 || d.kind === 1) params.set(d.declPath, ps.map((b) => hir.getBind(b).name).join(","));
        const ty = tt.getType(d.typeId);
        if (d.kind === 1 && ty?.tag === TY_FUNC) assert.equal(ps.length, ty.signatures[0].params.length, d.declPath);
      }
      assert.equal(params.get("f"), "a,__1,d");
      assert.equal(params.get("C.constructor"), "x");
      assert.equal(params.get("C.m"), "y");
      const g = Array.from({ length: hir.declCount }, (_, i) => hir.getDecl(i)).find(d => d.kind === 1 && d.name === "g");
      assert.ok(g);
      assert.equal(params.get(g.declPath), "z,w");
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });
});

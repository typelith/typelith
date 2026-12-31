// End to end against the real checker: local classes, class expressions and
// const class aliases, enums, members keyed by well-known symbols, generic function values and inferred type
// arguments. Each sample is compiled twice in two fresh the checker processes; TIR must pass verifyTirSeg, HIR verifyHirSeg,
// and both HIR dumps must be identical. Without the binary the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileSource } from "./support/front-end.mjs";
import { compileDiags, compileVerified, deterministicSamples, formatDiags } from "./support/verified.mjs";

const compileOk = (files) => compileVerified(files, mod => mod.startsWith("demo:"));
const SAMPLES = ["class-expr", "local-class", "enums", "symbol-members", "generic-values"];

describe("real checker lithEmitTir: local classes, class expressions, enums, symbol keys, generic values", () => {
  const compiled = deterministicSamples(SAMPLES, compileOk);

  it("gives local classes, class expressions and const class aliases stable decl paths in SEC_DECLS", async () => {
    const { tir, hir } = await compiled("class-expr");
    // const class aliases are class declarations under the variable's name; static members are static (under `@static.`)
    for (const path of ["Point", "Point.@static.created", "Named", "Named.@static.make", "Derived", "Derived.@super", "Sub.@super", "factory.Local"]) {
      assert.match(tir, new RegExp(`decl #\\d+ "${path.replace(/[$.@]/g, "\\$&")}" `), path);
    }
    assert.doesNotMatch(tir, /TK_CLASS_EXPR/);
    assert.match(hir, /HK_GLOBAL_GET[^\n]*"Point\.@static\.created"/);
    const local = await compiled("local-class");
    for (const path of ["local.Local", "local.Local.bump", "shadow.Top", "make.Sub", "make.Sub.@super"]) {
      assert.match(local.tir, new RegExp(`decl #\\d+ "${path.replace(/[$.@]/g, "\\$&")}" kind=`), path);
    }
    assert.match(local.tir, /TK_CLASS_DECL decl#\d+\("local\.Local"\)/);
  });

  it("writes a class expression that is a value as TK_CLASS_EXPR", async () => {
    const src = [
      "class Base { v(): number { return 1; } }",
      "function pick(two: boolean) { return two ? class extends Base { override v(): number { return 2; } } : Base; }",
      "let K = class { k = 3; };",
      "console.log(new (pick(true))().v(), new K().k);",
    ].join("\n");
    const { tir, hir } = await compileOk({ "main.ts": src });
    assert.match(tir, /TK_CLASS_EXPR[^\n]*decl#\d+\("pick\.\$class"\)/);
    assert.match(tir, /TK_CLASS_EXPR[^\n]*decl#\d+\("\$local\.\$class"\)/);
    assert.match(hir, /"pick\.\$class\.@new"/);
  });

  it("names anonymous functions and classes alike by NamedEvaluation (one implementation, checker/tir/names.ts)", async () => {
    const src = [
      "type Ctor = new () => object;",
      "type Fn = () => number;",
      "const fnConst: Fn = () => 1;",
      "const clsConst = class {};",
      "let fnLet: Fn = () => 1;",
      "let clsLet: Ctor = class {};",
      "const fnAs = (() => 2) as Fn;",
      "const clsAs = (class {}) as Ctor;",
      "const fnNn = ((() => 3) as Fn | null)!;",
      "const clsNn = ((class {}) as Ctor | null)!;",
      "let fnAsg: Fn | null = null;",
      "let clsAsg: Ctor | null = null;",
      "fnAsg ??= () => 4;",
      "clsAsg ??= class {};",
      "const o = { fnProp: () => 5, clsProp: class {}, [Symbol.iterator]: () => 6, [Symbol.asyncIterator]: class {} };",
      "function dflt(fnDef: Fn = () => 7, clsDef: Ctor = class {}) { return fnDef() + (new clsDef() ? 1 : 0); }",
      "const own = class Own {};",
      "console.log(fnConst, clsConst, fnLet, clsLet, fnAs, clsAs, fnNn, clsNn, fnAsg, clsAsg, o, dflt(), own);",
    ].join("\n");
    const { decls } = await compileOk({ "main.ts": src });
    const named = (kind) => decls.filter((d) => d.kind === kind).map((d) => d.name).sort();
    // kind 1 = DECL_FUNC, kind 2 = DECL_CLASS: each anonymous one is named by its position, functions and classes alike
    assert.deepEqual(named(1), "dflt fnAs fnAsg fnConst fnDef fnLet fnNn fnProp [Symbol.iterator]".split(" ").sort());
    assert.deepEqual(named(2),
      "Own clsAs clsAsg clsConst clsDef clsLet clsNn clsProp [Symbol.asyncIterator]".split(" ").sort());
  });

  it("inlines enum members as constants and declares enums in SEC_DECLS (DECL_ENUM)", async () => {
    const { tir, hir } = await compiled("enums");
    assert.match(tir, /decl #\d+ "Color" kind=4 /);
    assert.match(tir, /decl #\d+ "Dir" kind=4 /);
    assert.match(tir, /decl #\d+ "shade\.Level" kind=4 /);
    assert.match(hir, /HK_CASE \(HK_LIT_NUM :t\d+ 5\)/);
    assert.match(hir, /HK_LIT_STR :t\d+ "DOWN"/);
    assert.doesNotMatch(tir, /"Color"\)\)/); // no binding of the enum object is read
  });

  it("inlines an imported enum's members (enum imports are type imports; no binding)", async () => {
    const lib = "export enum Mode { A = 1, B = 4 }\n";
    const main = 'import { Mode } from "./lib.js";\nconsole.log(Mode.B, Mode["A"]);\n';
    const { hir } = await compileOk({ "main.ts": main, "lib.ts": lib });
    assert.match(hir, /HK_LIT_NUM :t\d+ 4\)/);
    assert.doesNotMatch(hir, /imp#\d+\("[^"]*#Mode"\)/);
  });

  it("names members keyed by well-known symbols @\\x01<name> (declarations, accesses, object literals)", async () => {
    const { tir, hir } = await compiled("symbol-members");
    assert.match(tir, /decl #\d+ "Range\.@\\x01iterator" kind=5/);
    assert.match(tir, /HK_PROP :t\d+ "@\\x01iterator"/);
    assert.match(tir, /TK_OBJ_METHOD[^\n]*"@\\x01iterator"/);
    assert.match(hir, /HK_OBJ_PROP :t\d+ "@\\x01iterator"/);
  });

  it("writes the default tail after explicit arguments", async () => {
    const { tir } = await compileOk({ "main.ts": "function f<T, U = T[]>(x: T): T { return x; } console.log(f<number>(1));" });
    assert.match(tir, /TK_CALL :t\d+ targs=\[t\d+ t\d+\] \(TK_IDENT :t\d+ b\d+\("f"\)\)/);
  });

  it("gives type parameters of generic function values a stable owner and writes inferred type arguments", async () => {
    const { tir } = await compiled("generic-values");
    // pair(1, "two"): A = number, B = string; new Box(true): T = boolean; inner("x") inside outer
    assert.match(tir, /TK_CALL :t\d+ targs=\[t\d+ t\d+\] \(TK_IDENT :t\d+ b\d+\("pair"\)\)/);
    assert.match(tir, /TK_NEW :t\d+ targs=\[t\d+\] \(TK_IDENT :t\d+ b\d+\("Box"\)\)/);
    assert.match(tir, /TK_CALL :t\d+ targs=\[t\d+\] \(TK_IDENT :t\d+ b\d+\("inner"\)\)/);
    assert.match(tir, /decl #\d+ "outer\.inner" kind=1/);
  });

  it("rejects local classes capturing locals (TSS1010) and enum objects used as values (TSS8001)", async () => {
    const capture = await compileDiags({
      "main.ts": "function f(n: number): number { class L { m(): number { return n; } } return new L().m(); }\nconsole.log(f(1));\n",
    });
    assert.ok(capture.some((d) => d.code === "TSS1010" && /capture local `n`/.test(d.message)), formatDiags(capture));
    const shorthand = await compileDiags({
      "main.ts": "function f(n: number): number { class L { m(): { n: number } { return { n }; } } return new L().m().n; }\nconsole.log(f(1));\n",
    });
    assert.ok(shorthand.some((d) => d.code === "TSS1010" && /capture local `n`/.test(d.message)), formatDiags(shorthand));
    const exprCapture = await compileDiags({
      "main.ts": "function g(k: number) { const C = class { v = k; }; return new C().v; }\nconsole.log(g(2));\n",
    });
    assert.ok(exprCapture.some((d) => d.code === "TSS1010"), formatDiags(exprCapture));
    // A class that is a const of a function belongs to that call, so another class cannot name it. Its own name, and a const class of the module, are no captures.
    const aliasCapture = await compileDiags({
      "main.ts": "function f(): number { const A = class { v = 1; }; const B = class { make(): number { return new A().v; } }; return new B().make(); }\nconsole.log(f());\n",
    });
    assert.ok(aliasCapture.some((d) => d.code === "TSS1010" && /capture local `A`/.test(d.message)), formatDiags(aliasCapture));
    await compileOk({
      "main.ts": "{ const A = class { v = 1; }; const B = class { make(): number { return new A().v; } }; console.log(new B().make()); }\nfunction g(): boolean { const C = class { own(): boolean { return this instanceof C; } }; return new C().own(); }\nconsole.log(g());\n",
    });
    const enumValue = await compileDiags({
      "main.ts": "enum E { A, B }\nconst k: number = 1;\nconsole.log(E[k], Object.keys(E).length);\n",
    });
    assert.ok(enumValue.some((d) => d.code === "TSS8001" && /non-constant key/.test(d.message)), formatDiags(enumValue));
    assert.ok(enumValue.some((d) => d.code === "TSS8001" && /enum object used as a value/.test(d.message)), formatDiags(enumValue));
  });

  it("a package.json without a name inside a package only sets how its files are read (zod's v4/core and v4/mini)", async () => {
    // Both directories hold checks.d.cts and checks.d.ts; named after their own nameless package.json the two would be one module.
    const nested = JSON.stringify({ type: "module" });
    const checks = (name, type) => `export interface ${name} { readonly v: ${type} }\n`;
    const pkg = "node_modules/dual/";
    const out = await compileSource(
      'import type { Core } from "dual/core";\nimport type { CoreC } from "dual/core-cjs";\nimport type { Mini } from "dual/mini";\nimport type { MiniC } from "dual/mini-cjs";\n' +
        "export function sum(a: Core, b: CoreC, c: Mini, d: MiniC): number { return a.v + b.v + c.v.length + d.v.length; }\n",
      {}, {}, undefined, undefined, undefined, {
        [pkg + "package.json"]: JSON.stringify({
          name: "dual", type: "module",
          exports: {
            "./core": { types: "./v4/core/checks.d.ts" }, "./core-cjs": { types: "./v4/core/checks.d.cts" },
            "./mini": { types: "./v4/mini/checks.d.ts" }, "./mini-cjs": { types: "./v4/mini/checks.d.cts" },
          },
        }),
        [pkg + "v4/core/package.json"]: nested, [pkg + "v4/mini/package.json"]: nested,
        [pkg + "v4/core/checks.d.ts"]: checks("Core", "number"), [pkg + "v4/core/checks.d.cts"]: checks("CoreC", "number"),
        [pkg + "v4/mini/checks.d.ts"]: checks("Mini", "string"), [pkg + "v4/mini/checks.d.cts"]: checks("MiniC", "string"),
      });
    assert.deepEqual([...out.tirModules.keys()].filter((k) => k.includes("checks")).sort(), [
      "dual:v4/core/checks.d.cts", "dual:v4/core/checks.d.ts", "dual:v4/mini/checks.d.cts", "dual:v4/mini/checks.d.ts",
    ]);
  });

  it("an import that needs JavaScript is reported at the import (TSS1089)", async () => {
    const pkg = (name) => ({ [`node_modules/${name}/package.json`]: JSON.stringify({ name, type: "module", exports: "./index.js" }) });
    const files = {
      ...pkg("plain"), "node_modules/plain/index.js": "export const v = 1;\n",
      ...pkg("typed"), "node_modules/typed/index.js": "export const v = 1;\nexport class C {}\n",
      "node_modules/typed/index.d.ts": "export declare const v: number;\nexport declare class C { n: number }\nexport interface T { n: number }\nexport declare enum E { A = 3 }\n",
    };
    const problems = async (source, more = {}) => {
      try {
        await compileSource(source, {}, {}, undefined, undefined, undefined, { ...files, ...more });
        return "";
      } catch (e) {
        return String(e.message);
      }
    };
    const shown = { ...files, "barrel.ts": 'export { C, v } from "typed";\nexport * from "typed";\n' };
    for (const [line, file, use] of [
      ['import { v } from "plain";', "plain/index.js", "v"], ['import "plain";', "plain/index.js", "0"], ['import "typed";', "typed/index.d.ts", "0"], ['import {} from "typed";', "typed/index.d.ts", "0"],
      ['import { v } from "typed";', "typed/index.d.ts", "v + 1"], ['import { v } from "typed";', "typed/index.d.ts", "{ v }"],
      ['import { C } from "typed";', "typed/index.d.ts", "new C()"], ['import { C } from "typed";', "typed/index.d.ts", "class extends C {}"],
      ['import * as ns from "typed";', "typed/index.d.ts", "ns.v"], ['import * as ns from "./barrel.js";', "typed/index.d.ts", "ns.v"],
      ['import { v } from "./barrel.js";', "typed/index.d.ts", "v"], ['', "typed/index.d.ts", 'await import("typed")'],
    ]) {
      const got = await problems(`const a = 1;\n${line}\nexport const b = [a, ${use}];\n`, shown);
      assert.match(got, /"code":"TSS1089"/, `${line} ${use}`);
      assert.match(got, line === "" ? /"line":3/ : /"line":2/, line);
      assert.ok(got.includes(file) && !got.includes("TS7016"), `${line}: ${got}`);
    }
    // a binding that is only a type needs no code, with or without `type`; nor does a re-export, or an enum (inlined)
    for (const source of [
      'import type { C } from "typed";\nimport { type T, E } from "typed";\nexport const f = (c: C, t: T): number => c.n + t.n + E.A;\n',
      'import { C, v } from "typed";\nclass X implements C { n = 1 }\nexport const f = (c: C, x: X): typeof v => c.n + x.n;\n',
      'import * as ns from "typed";\nexport const f = (c: ns.C): number => c.n;\n',
      'import { C } from "./barrel.js";\nimport * as ns from "./barrel.js";\nexport const f = (c: C, d: ns.C): number => c.n + d.n;\n',
      'export { C, v } from "typed";\nexport * from "typed";\n',
    ]) assert.equal(await problems(source, shown), "", source);
    // a relative import: the JavaScript file beside the declarations is the evidence
    const relative = 'import { v } from "./local.js";\nexport const b = v;\n';
    const decl = { "local.d.ts": "export declare const v: number;\n" };
    assert.equal(await problems(relative, decl), "");
    assert.match(await problems(relative, { ...decl, "local.js": "export const v = 1;\n" }), /TSS1089/);
    // an import without bindings runs the module: a declaration file alone has nothing to run
    const effect = 'import "./local.js";\nexport const b = 1;\n';
    assert.equal(await problems(effect, decl), "");
    assert.match(await problems(effect, { ...decl, "local.js": "globalThis.console.log(1);\n" }), /TSS1089/);
    const requests = [
      'import type { T as Only } from "./local.js";',
      'import { type T } from "./local.js";',
      'await import("./local.js");',
      'import "./empty.js";',
      'export const b: T & Only = 1;',
    ].join("\n");
    const missing = await problems(requests, {
      "local.d.ts": "export type T = number;\n", "local.js": "globalThis.console.log(1); export {};\n",
      "empty.d.ts": "export {};\n", "empty.js": "globalThis.console.log(1);\n",
    });
    assert.equal(missing.match(/"code":"TSS1089"/g)?.length, 3, missing);
    assert.deepEqual([...missing.matchAll(/"line":(\d+)/g)].map(m => Number(m[1])).sort(), [2, 3, 4], missing);
  });

  it("a declaration file may export its declarations by a list, before or after them", async () => {
    const files = {
      "model.d.ts": [
        "export { Row, Early as Renamed, make };", "declare class Row { x: number }", "declare class Early { y: number }", "declare function make(): Row;",
        "interface Shape { z: number }", "declare const size: number;", "export { size, type Shape };", "export { size as default };",
      ].join("\n"),
      "main.ts": [
        'import type { Row, Renamed, Shape, make, size } from "./model.js";', 'import type size2 from "./model.js";',
        "export function read(r: Row, e: Renamed, s: Shape, m: ReturnType<typeof make>, n: typeof size, d: typeof size2): number { return r.x + e.y + s.z + m.x + n + d; }",
      ].join("\n"),
    };
    await compileOk(files);
  });
});

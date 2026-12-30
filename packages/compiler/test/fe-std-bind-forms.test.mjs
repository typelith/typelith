// Binding forms of t5-stdbind: real checker with the std program closure;
// new / static calls / reads on lib paths (globals, static member chains, const aliases), owner fallback of receiver types, union receivers dispatched by type tests,
// and no padded undefined passed as an argument when rebinding to an implementation with a rest parameter.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dumpTreeSeg, makeImportDefRef, verifyHirSeg } from "../src/hir/index.ts";
import { compileSource } from "./support/front-end.mjs";

/** HIR of main and the imported DefRef found by DefKey (the n of `target=<n>` in the dump) */
async function compileMain(source) {
  const out = await compileSource(source, { stdClosure: true });
  const main = out.hirModules.get("demo:main.ts");
  assert.ok(main !== undefined);
  assert.equal(verifyHirSeg(main).ok, true);
  const imports = new Map();
  for (let i = 0; i < main.importCount; i++) imports.set(main.getImport(i).defKey, makeImportDefRef(i));
  const ref = (defKey) => {
    const r = imports.get(defKey);
    assert.ok(r !== undefined, `${defKey} not imported: ${[...imports.keys()].join(", ")}`);
    return r;
  };
  return { dump: dumpTreeSeg(main), ref };
}

describe("t5-stdbind: binding forms on lib paths", () => {
  it("new on a lib global that is not a static class and on a namespace member; static call on a namespaced std class", async () => {
    const { dump, ref } = await compileMain(
      "const xs = new Array<number>(3);\n" +
        'const f = new Intl.NumberFormat("en");\n' +
        'const l = Intl.NumberFormat.supportedLocalesOf(["en"]);\n' +
        "console.log(xs.length, f, l);\n",
    );
    // `Array new` is a function: a direct call with the implementation's rest pack
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${ref("std:src/collections/array.ts#ArrayCtor$new")} \\(HK_ARRAY_LIT :t\\d+\\s*\\(HK_LIT_NUM :t\\d+ 3\\)\\)`), dump);
    // `Intl.NumberFormat` is a std class: constructed directly
    assert.match(dump, new RegExp(`HK_NEW_DIRECT :t\\d+ target=${ref("std:src/intl/number.ts#NumberFormat")} \\(HK_LIT_STR :t\\d+ "en"\\)`), dump);
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${ref("std:src/intl/number.ts#NumberFormat.@static.supportedLocalesOf")} `), dump);
    assert.doesNotMatch(dump, /HK_CALL_CLOSURE|HK_CALL_METHOD/);
  });

  it("const aliases of lib globals bind like the globals; the alias read stays as the first operand of HK_SEQ", async () => {
    const { dump, ref } = await compileMain(
      "const M = Math;\nconst N = Number;\nconst M2 = M;\n" +
        "function h(): number[] { const Mx = Math; return [1.5, 2.5].map((x) => Mx.round(x)); }\n" +
        "console.log(M.max(1, 2), M.PI, N.isInteger(4), M2.min(1, 2), h());\n",
    );
    const seqCall = (alias, impl) =>
      new RegExp(`HK_SEQ :t\\d+ \\(HK_LOCAL_GET :t\\d+ b\\d+\\("${alias}"\\)\\) \\(HK_CALL_DIRECT :t\\d+ target=${ref(impl)} `);
    assert.match(dump, seqCall("M", "std:src/numbers/math.ts#Math$max"), dump);
    assert.match(dump, new RegExp(`HK_SEQ :t\\d+ \\(HK_LOCAL_GET :t\\d+ b\\d+\\("M"\\)\\) \\(HK_GLOBAL_GET :t\\d+ imp#\\d+\\("std:src/numbers/math.ts#Math\\$PI"\\)\\)`), dump);
    assert.match(dump, seqCall("N", "std:src/numbers/number.ts#NumberCtor$isInteger"), dump);
    assert.match(dump, seqCall("M2", "std:src/numbers/math.ts#Math$min"), dump); // an alias of an alias
    // a local alias captured by an arrow
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${ref("std:src/numbers/math.ts#Math$round")} `), dump);
    assert.doesNotMatch(dump, /HK_CALL_METHOD/);
  });

  it("falls back to the receiver type's owner when the lib global has no static member (NaN.toFixed)", async () => {
    const { dump, ref } = await compileMain("console.log(NaN.toFixed(2));\n");
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${ref("std:src/numbers/number.ts#Number$toFixed")} \\(HK_GLOBAL_GET :t\\d+ imp#\\d+\\("std:src/numbers/number.ts#NaN"\\)\\) \\(HK_LIT_NUM :t\\d+ 2\\)\\)`), dump);
  });

  it("snapshots structural getters only on the object arm and keeps primitive method dispatch", async () => {
    const { dump, ref } = await compileMain(
      "function fixed(x: { toFixed(digits?: number): string }): string { return x.toFixed(1); }\n" +
        'console.log(fixed(2.25), fixed({ get toFixed() { return (d?: number) => "obj" + String(d); } }));\n',
    );
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${ref("std:src/numbers/number.ts#Number$toFixed")} `), dump);
    // The saved function is undefined on the number arm; only the object arm reads the property.
    assert.match(dump, /HK_COND :t\d+ \(HK_INTRINSIC .*\(HK_LIT_UNDEF :t\d+\) \(HK_PROP /, dump);
    assert.match(dump, /HK_CALL_CLOSURE .*\("\$t5_gFn\d+"\)/, dump);
    assert.doesNotMatch(dump, /HK_CALL_METHOD/);
  });

  it("does not pass t5's undefined fill for a missing optional argument into a rest-taking implementation (xs.toSpliced(1))", async () => {
    const { dump, ref } = await compileMain("const xs = [1, 2, 3];\nconsole.log(xs.toSpliced(1), xs.toSpliced(1, undefined));\n");
    const target = ref("std:src/collections/array.ts#Array$toSpliced");
    // the call without deleteCount: only the start index in the rest pack
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${target} \\(HK_LOCAL_GET :t\\d+ b\\d+\\("xs"\\)\\) \\(HK_ARRAY_LIT :t\\d+\\s*\\(HK_LIT_NUM :t\\d+ 1\\)\\)\\)`), dump);
    // an explicit undefined is an argument
    assert.match(dump, new RegExp(`HK_CALL_DIRECT :t\\d+ target=${target} \\(HK_LOCAL_GET :t\\d+ b\\d+\\("xs"\\)\\) \\(HK_ARRAY_LIT :t\\d+\\s*\\(HK_LIT_NUM :t\\d+ 1\\)\\s*\\(HK_LIT_UNDEF :t\\d+\\)\\)\\)`), dump);
  });

  it("dispatches a method on a union of primitive / array receivers by type test; a class next to a primitive is asked by its own method", async () => {
    const { dump, ref } = await compileMain(
      "function f(x: string | number[]): number { return x.slice(1).length; }\n" +
        "class S { slice(n: number): string { return `s${n}`; } }\n" +
        "function g(y: string | S): string { return y.slice(1); }\n" +
        'console.log(f("abc"), f([1, 2, 3]), g("ab"), g(new S()));\n',
    );
    const str = ref("std:src/text/string.ts#String$slice");
    const arr = ref("std:src/collections/array.ts#Array$slice");
    assert.match(
      dump,
      new RegExp(`HK_BLOCK_EXPR :t\\d+ \\(HK_COND :t\\d+ \\(HK_INTRINSIC :t\\d+ target=\\d+ \\(HK_LOCAL_GET :t\\d+ b\\d+\\("\\$t5_std0"\\)\\)\\) \\(HK_CALL_DIRECT :t\\d+ target=${str} .*\\(HK_CALL_DIRECT :t\\d+ target=${arr} `),
      dump,
    );
    // `string | S`: S has no lib owner, so String$slice must not take an S receiver
    assert.match(
      dump,
      new RegExp(`HK_COND :t\\d+ \\(HK_INTRINSIC :t\\d+ target=\\d+ \\(HK_LOCAL_GET :t\\d+ (b\\d+)\\("[^"]+"\\)\\)\\) \\(HK_CALL_DIRECT :t\\d+ target=${str} \\(HK_LOCAL_GET :t\\d+ \\1\\(.*\\(HK_CALL_CLOSURE :t\\d+ flags=1 `),
      dump,
    );
  });

  it("pulls in the std implementation of a lib class that appears only as a type", async () => {
    const out = await compileSource(
      "function f(x: ReadableStream<Uint8Array> | undefined): number { return x === undefined ? 0 : 1; }\nconsole.log(f(undefined));\n",
      { stdClosure: true },
    );
    assert.ok(out.std.modules.includes("std:src/streams/readable.ts"), out.std.modules.join(","));
    assert.equal(out.program.decls.canonicalDefKey("std:lib/lith.web.d.ts#ReadableStream"), "std:src/streams/readable.ts#ReadableStream");
  });

  it("C47: a const alias at the root of a static member chain is still read (it may be in its TDZ)", async () => {
    const { dump, ref } = await compileMain(
      "function f(): unknown { return new I.NumberFormat(\"en\"); }\n" +
        "function g(): string[] { return I.NumberFormat.supportedLocalesOf([\"en\"]); }\n" +
        "const I = Intl;\nconsole.log(f(), g());\n",
    );
    const aliasSeq = (kind, impl) =>
      new RegExp(`HK_SEQ :t\\d+ \\(HK_GLOBAL_GET :t\\d+ decl#\\d+\\("I"\\)\\) \\(${kind} :t\\d+ target=${ref(impl)} `);
    assert.match(dump, aliasSeq("HK_NEW_DIRECT", "std:src/intl/number.ts#NumberFormat"), dump);
    assert.match(dump, aliasSeq("HK_CALL_DIRECT", "std:src/intl/number.ts#NumberFormat.@static.supportedLocalesOf"), dump);
  });

  it("S12: through a const alias of a std namespace, instanceof stays HK_INSTANCEOF; the alias read follows the left operand", async () => {
    const { dump } = await compileMain(
      "const I = Intl;\nconst T = Temporal;\n" +
        "function t(x: unknown): boolean[] { const y: unknown = x; return [y instanceof I.NumberFormat, y instanceof T.Instant, x instanceof T.PlainDate]; }\n" +
        "function f(): unknown { return 1; }\n" +
        "console.log(t(1), f() instanceof I.Collator, typeof I, String(T));\n",
    );
    const inst = (key, left) => `\\(HK_INSTANCEOF :t\\d+ imp#\\d+\\("${key.replace(/[.$]/g, "\\$&")}"\\) \\(HK_LOCAL_GET :t\\d+ b\\d+\\("${left}"\\)\\)\\)`;
    // a trivially pure left operand (a `const`, nothing can reassign it): HK_SEQ(alias read, HK_INSTANCEOF)
    const aliasRead = (name) => `\\(HK_\\w+_GET :t\\d+ [^()]*\\("[^"]*\\b${name}"\\)\\)`;
    assert.match(dump, new RegExp(`HK_SEQ :t\\d+ ${aliasRead("I")} ${inst("std:src/intl/number.ts#NumberFormat", "y")}`), dump);
    assert.match(dump, new RegExp(`HK_SEQ :t\\d+ ${aliasRead("T")} ${inst("std:src/time/temporal.ts#Instant", "y")}`), dump);
    // a parameter is reassignable (isTrivialPureExprInSeg counts only unwritten bindings as trivial,
    // instanceof included), so it is held in a temp first, then the alias read
    assert.match(dump, new RegExp(inst("std:src/time/temporal.ts#PlainDate", "\\$instanceof\\d+")), dump);
    // a call on the left is evaluated first, held in a temp, then the alias read
    assert.match(dump, new RegExp(inst("std:src/intl/text.ts#Collator", "\\$instanceof\\d+")), dump);
    // no runtime class value on the right of instanceof, and the namespace values are the std objects
    assert.doesNotMatch(dump, /HK_BINARY :t\d+ instanceof/, dump);
    assert.doesNotMatch(dump, /HK_GLOBAL_GET :t\d+ imp#\d+\("std:lib\/[^"]*#(Temporal|Intl)"\)/, dump);
  });

  it("a const that a nested function may read in its TDZ is still read before the alias on the right of instanceof", async () => {
    // with both uninitialized, `y` is the binding the ReferenceError names
    const { dump } = await compileMain(
      "function early(): boolean { const g = (): boolean => y instanceof I.NumberFormat; const r = g(); const y: unknown = 1; return r; }\n" +
        "const run = (): boolean => early();\nconsole.log(typeof run);\nconst I = Intl;\nconsole.log(run());\n",
    );
    assert.match(dump, /HK_BLOCK_EXPR[^]*HK_INSTANCEOF :t\d+ imp#\d+\("std:src\/intl\/number\.ts#NumberFormat"\) \(HK_LOCAL_GET :t\d+ b\d+\("\$instanceof\d+"\)\)/, dump);
  });

  it("a namespace-qualified std class on the right of instanceof and as a value names the std class", async () => {
    const { dump } = await compileMain(
      "function t(x: unknown): boolean[] {\n" +
        "  return [x instanceof Temporal.Instant, x instanceof Temporal.PlainDate, x instanceof Intl.DateTimeFormat, x instanceof Intl.NumberFormat];\n" +
        "}\n" +
        "const NF = Intl.NumberFormat;\n" +
        'console.log(t(Temporal.Instant.from("2024-01-01T00:00:00Z")), new NF("en").format(1));\n',
    );
    for (const key of ["std:src/time/temporal.ts#Instant", "std:src/time/temporal.ts#PlainDate", "std:src/intl/datetime.ts#DateTimeFormat", "std:src/intl/number.ts#NumberFormat"]) {
      const esc = key.replace(/[.$]/g, "\\$&");
      assert.match(dump, new RegExp(`HK_INSTANCEOF :t\\d+ imp#\\d+\\("${esc}"\\) \\(HK_LOCAL_GET :t\\d+ b\\d+\\("x"\\)\\)`), dump);
    }
    // the value position is the class's @new factory closure, not a read of the type-only namespace
    assert.doesNotMatch(dump, /HK_GLOBAL_GET :t\d+ imp#\d+\("std:lib\/[^"]*#(Temporal|Intl)"\)/, dump);
    assert.doesNotMatch(dump, /HK_BINARY/, dump);
  });

  it("a dynamic spread into a lib method binds to the std implementation and is cut by its rest parameter (acc.push(...xs))", async () => {
    const { dump, ref } = await compileMain(
      "const acc: number[] = [];\nconst ys = [1, 2];\nacc.push(...ys);\nacc.push(0, ...ys);\nconsole.log(acc.length);\n",
    );
    const push = ref("std:src/collections/array.ts#Array$push");
    assert.equal([...dump.matchAll(new RegExp(`HK_CALL_DIRECT :t\\d+ target=${push} `, "g"))].length, 2, dump);
    assert.doesNotMatch(dump, /HK_CALL_METHOD|HK_INTRINSIC/, dump);
  });
});

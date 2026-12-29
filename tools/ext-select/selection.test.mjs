import test from "node:test";
import assert from "node:assert/strict";
import * as ts from "../lib/typescript.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitFiles } from "./conformance.mjs";
import { exclude, staticReason } from "./test262.mjs";
import { assemble } from "./harness-convert.mjs";
import { oracle } from "./oracle.mjs";
import { sources } from "./sources.mjs";
import { SYNTAX_CODE, negatives, variantsOf, verdicts } from "./negative.mjs";

test("dynamic features are individually accounted for", () => {
  const reason = src => staticReason(ts.parse("case.ts", src));
  for (const text of ["eval('')", "with (a) {}", "new Proxy(a,b)", "arguments[0]",
    "Object.defineProperty(x,y,z)", "function f(){return this}", "[1,,2]"]) assert.ok(reason(text), text);
  for (const text of ["class A { f(){ return this; } }", "Promise.try(f)", "Atomics.waitAsync(a,0,0)",
    "for (const k in {a: 1}) {}", "new Set().union(s)", "Uint8Array.fromHex('AB')", "Temporal.Now.instant()", "Iterator.from(a)"])
    assert.equal(reason(text), undefined, text);
});
test("virtual paths cannot escape or silently overwrite a file", () => {
  for (const names of [["../a.ts"], ["//a.ts"], ["a.ts", "a.ts"], ["a.d.ts"]])
    assert.equal(typeof splitFiles("x.ts", names.map(n => "// @filename: " + n + "\n").join("")), "string");
});
test("multi-file import and re-export preserve Node output, failed assertions fail", async () => {
  const files = splitFiles("x.ts", `// @filename: a.ts
export const x = 7;
// @filename: b.ts
export {x} from './a';
// @filename: main.ts
import {x} from './b';
console.log(x);`);
  const dir = mkdtempSync(join(tmpdir(), "corp1-"));
  try {
    const refs = await oracle(dir, [["ok", Object.fromEntries(files)],
      ["throw", { harness: "const x=1;", body: "throw Error('failure')" }],
      ["empty", { harness: "const x=1;", body: "" }]]);
    assert.equal(refs.get(0).error, "");
    assert.equal(refs.get(0).stdout, "7\n");
    assert.match(refs.get(1).error, /failure/);
    assert.match(refs.get(2).error, /assertion output/);
  } finally { rmSync(dir, { recursive: true }); }
});
test("negatives pass the same exclude() filter as positives", () => {
  const meta = (over = {}) => ({ flags: [], features: [], includes: [], negative: { phase: "parse", type: "SyntaxError" }, ...over });
  const id = "language/expressions/x/y.js";
  assert.equal(exclude(id, meta(), "var x = ;"), undefined);
  assert.match(exclude(id, meta({ features: ["decorators"] }), "x"), /unsupported feature:decorators/);
  assert.match(exclude(id, meta({ flags: ["module"] }), "x"), /script mode:module/);
  assert.match(exclude(id, meta({ flags: ["noStrict"] }), "x"), /script mode:noStrict/);
  assert.match(exclude(id, meta({ includes: ["nonexistent-harness.js"] }), "x"), /unsupported harness/);
  assert.match(exclude("built-ins/Proxy/x.js", meta(), "x"), /outside the selected directories/);
  assert.match(exclude(id, meta({ negative: { phase: "runtime", type: "TypeError" } }), "x"), /runtime or resolution negative:runtime/);
  assert.match(exclude(id, meta(), "with (a) {}"), /with/);
});

test("a negative runs sloppy and strict, onlyStrict runs strict only, and nothing forces module mode", () => {
  const variants = variantsOf([["a", { body: "x", strictOnly: false }], ["b", { body: "y", strictOnly: true }], ["c", "z"]]);
  assert.deepEqual(variants.map(v => v.id + ":" + v.variant), ["a:sloppy", "a:strict", "b:strict", "c:sloppy", "c:strict"]);
  assert.deepEqual(variants.map(v => v.text), ["x", '"use strict";\nx', '"use strict";\ny', "z", '"use strict";\nz']);
});

test("only syntax / early-error rejections of the lith front end count, in every variant", () => {
  const variants = variantsOf([["both", "x"], ["typeonly", "x"], ["accepted", "x"], ["crash", "x"], ["regex", { body: "x", strictOnly: true }]]);
  const rejected = code => ({ outcome: "rejected", diags: [{ code }] });
  const results = [rejected("TS1005"), rejected("TS2300"), rejected("TS2304"), rejected("TS1005"), { outcome: "ok" }, { outcome: "ok" },
    { outcome: "crash", error: "timeout" }, rejected("TS1005"), rejected("TSS1037")];
  assert.deepEqual(verdicts(variants, results).map(r => [r.id, r.category]), [["both", "pass"], ["typeonly", "missing-syntax-rejection"],
    ["accepted", "missing-syntax-rejection"], ["crash", "frontend-error"], ["regex", "pass"]]);
  for (const code of ["TS1005", "TS1117", "TS2451", "TSS1037"]) assert.ok(SYNTAX_CODE.test(code), code);
  for (const code of ["TS2304", "TS2322", "TSS1001", "TS7006"]) assert.ok(!SYNTAX_CODE.test(code), code);
});

test("real Lith front end: a syntax error is rejected, a missing harness name and a valid file are not rejections", async () => {
  const rows = await negatives([["parse", "const = ;"], ["type", "$DONOTEVALUATE();"], ["ok", "const n = 1;"],
    ["regex", { body: "var r = /(?<a>x)(?<a>y)/;", strictOnly: false }], ["strict-only", { body: "const = ;", strictOnly: true }]]);
  const by = Object.fromEntries(rows.map(r => [r.id, r.category]));
  assert.deepEqual([by.parse, by.type, by.ok], ["pass", "missing-syntax-rejection", "missing-syntax-rejection"]);
  assert.equal(by["strict-only"], "pass", JSON.stringify(rows));
  assert.equal(by.regex, "pass", "the regex literal scanner behind TSS1037 must reject duplicate group names: " + JSON.stringify(rows));
});

test("test262 reference distinguishes NaN and signed zero and waits for async completion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corp1-"));
  try {
    const harness = "function $DONE(error?: unknown): void { console.log(error ? 'FAIL' : 'PASS'); }";
    const refs = await oracle(dir, [
      ["async", { ...assemble({ flags: ["async"], includes: [] }, "Promise.resolve().then(() => $DONE());"), async: true }],
      ["duplicate", { harness, body: "$DONE(); $DONE();" }],
      ["negative", { harness, body: "$DONE(Object.is(-0,0) || !Object.is(NaN, NaN));" }],
    ]);
    assert.equal(refs.get(0).error, "");
    assert.match(refs.get(1).error, /assertion output/);
    assert.equal(refs.get(2).error, "");
  } finally { rmSync(dir, { recursive: true }); }
});

test("refuse a corrupt test262 archive before extraction", () => {
  const saved = process.env.TEST262_ARCHIVE;
  try {
    process.env.TEST262_ARCHIVE = import.meta.filename;
    assert.throws(sources, /SHA-256 mismatch/);
  } finally {
    if (saved === undefined) delete process.env.TEST262_ARCHIVE;
    else process.env.TEST262_ARCHIVE = saved;
  }
});

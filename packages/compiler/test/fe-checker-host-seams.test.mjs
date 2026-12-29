// (hotspot lane, landed) end to end against the real checker: the two subset
// bugs of an earlier front end. ① A constant `new RegExp(…)` pattern with a raw line terminator (U+2028 / U+2029 / \n / \r)
// is that character: no TSS1037 (and no scanner crash for an escaped one), its HIR verifies; a pattern that is
// invalid in V8 is still rejected. ② A spread argument does not exempt `.call` / `.bind` / Reflect / a lib `thisArg`
// from the receiver rule (TSS1019). Without the binary the suite reports NOT RUN as a skipped test.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyHirSeg } from "../src/hir/index.ts";
import { LITH_TSCONFIG, openFresh } from "./support/front-end.mjs";

const STD_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "std");

async function compile(source) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-hs1-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "hs1", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts"] }));
  writeFileSync(join(dir, "main.ts"), source);
  const session = openFresh(dir, { stdRoot: STD_ROOT }, { stdClosure: true });
  try {
    return await session.compile();
  } finally {
    await session.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

const codes = (out) => (out.ok ? [] : out.diagnostics.map((d) => d.code));
const describeDiags = (out) => (out.ok ? "ok" : out.diagnostics.map((d) => `${d.code} ${d.line} ${d.message}`).join("\n"));

describe("real checker subset fixes", () => {
  it("accepts constant RegExp patterns with raw line terminators and verifies their HIR", async () => {
    const out = await compile([
      `const a = new RegExp("\\u2028");`,
      `const b = new RegExp("[\\u2029]", "g");`,
      `const c = new RegExp("[a-\\u2028]", "u");`,
      `const d = new RegExp("\\\\\\u2028");`,
      `const e = new RegExp("x\\ny\\r");`,
      `console.log(a.test("\\u2028"), b.test("\\u2029"), c.test("b"), d.test("\\u2028"), e.test("x\\ny\\r"));`,
    ].join("\n"));
    assert.ok(out.ok, describeDiags(out));
    for (const [mod, hir] of out.hirModules) assert.equal(verifyHirSeg(hir).ok, true, `verifyHirSeg failed on ${mod}`);
  });

  for (const [source, why] of [
    [`const r = new RegExp("[\\u2028-a]");`, "a range out of order keeps its code point"],
    [`const r = new RegExp("\\\\\\u2028", "u");`, "an escaped line terminator is no identity escape in Unicode mode"],
  ]) {
    it(`still rejects an invalid pattern with TSS1037: ${why}`, async () => {
      const out = await compile(`${source}\nconsole.log(r.source);`);
      assert.ok(codes(out).includes("TSS1037"), describeDiags(out));
    });
  }

  const prelude = [
    "class A { x = 1; m(n: number): number { return this.x + n; } }",
    "class B { x = 1; m(n: number): number { return this.x + n; } }",
    "const a = new A();",
    "const b = new B();",
    "const one: [number] = [1];",
    "const pairB: [B, number] = [b, 1];",
    "const pairA: [A, number] = [a, 1];",
  ].join("\n");
  for (const line of [
    "console.log(a.m.call(b, ...one));",
    "console.log(a.m.bind(b, ...one)());",
    "console.log(a.m.call(...pairB));",
    "console.log(Reflect.apply(a.m, ...([b, [1]] as [B, [number]])));",
  ]) {
    it(`rejects a borrowed receiver next to a spread with TSS1019: ${line}`, async () => {
      const out = await compile(`${prelude}\n${line}`);
      assert.ok(codes(out).includes("TSS1019"), describeDiags(out));
    });
  }
  for (const line of [
    "console.log(a.m.call(a, ...one));",
    "console.log(a.m.call(...pairA));",
    "console.log(((n: number) => n).call(b, ...one));",
  ]) {
    it(`accepts the method's own receiver or a receiver-free function next to a spread: ${line}`, async () => {
      const out = await compile(`${prelude}\n${line}`);
      assert.ok(!codes(out).includes("TSS1019"), describeDiags(out));
    });
  }
});

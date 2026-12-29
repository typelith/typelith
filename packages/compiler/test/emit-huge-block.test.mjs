// M5 emitting a huge basic block must not spread the whole block text into call arguments (`out.push(...lines)` beyond V8's argument limit throws
// `RangeError: Maximum call stack size exceeded`; the Unicode identifier table of test262 is one such block of 100k+ instructions).
// This compiles a straight-line function through the real checker: one MIR basic block emitting ≥ 100,000 lines must succeed in dev and release.

import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

const STMTS = 8_000;
const MIN_LINES = 100_000;

/**
 * A straight-line function: no branches, the body is one MIR basic block; `%` emits its own LLVM sub-labels (fmod fast and slow paths), so block length is measured by the
 * `bbN:` labels of MIR blocks, not LLVM labels. A statement is about 28 lines, 8000 give about 220k lines (at 4000, about 110k lines, V8 may not overflow yet).
 * Not more, shorter statements: the checker's check of 40k straight-line assignments is superlinear (minutes) and unrelated to emission.
 */
function hugeSource() {
  const body = [];
  for (let i = 0; i < STMTS; i++) body.push(`  s = (s * 3 + ${i}) % 1000003;`);
  return `export function big(x: number): number {\n  let s = x;\n${body.join("\n")}\n  return s;\n}\nconsole.log(big(7));\n`;
}

/** Number of lines of the longest MIR basic block in a function definition (from `bbN:` to the next MIR block / landing pad / exit label). */
function largestBlock(fnText) {
  let best = 0, cur = -1;
  for (const line of fnText.split("\n")) {
    if (line === "}") break;
    if (/^(bb\d+|lp\d+|exc|entry|stk\.trap):/.test(line)) { best = Math.max(best, cur); cur = line.startsWith("bb") ? 0 : -1; } else if (cur >= 0) cur++;
  }
  return Math.max(best, cur);
}

describe("M5 huge basic blocks", () => {
  let fe;
  const frontend = async () => (fe ??= await compileSource(hugeSource(), { stdClosure: true }));

  for (const [mode, lowering] of [["dev", undefined], ["release", releaseLowering()]]) {
    it(`${mode}: a function with a single block of ≥ ${MIN_LINES} lines emits without RangeError`, { timeout: 600_000 }, async (t) => {
      const units = emitDevUnits(await frontend(), { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi }, lowering);
      const main = units.find((unit) => unit.name === sym.moduleUnit("demo:main.ts"));
      assert.ok(main);
      const fn = main.llText.split("\ndefine ").find((chunk) => chunk.split("\n")[0].includes(sym.fn("demo:main.ts#big")));
      assert.ok(fn, "no definition of big");
      const lines = largestBlock(fn);
      assert.ok(lines >= MIN_LINES, `largest block has ${lines} lines, want >= ${MIN_LINES}`);
    });
  }
});

// Run after lake build. Compare the same raw words as the linked poison test.
// Node-only suites do not require an installed Lean toolchain.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { program, value, words } from "../../packages/compiler/test/numeric-vectors.mjs";
import { BOP_ADD, BOP_EQ, BOP_MUL, BOP_NE, BOP_SUB } from "../../packages/compiler/src/hir/schema.ts";
import {
  binopRange, foldStrictEq, saturatedRange, strictEqSense,
} from "../../packages/compiler/src/mir/optimization/opt-rules.gen.ts";

const actual = execFileSync("lake", ["env", "lean", "--run", "canaries/Numeric.lean", ...words.map(String)],
  { cwd: new URL("../", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const expected = words.map(w => {
  const x = value(w);
  const eq = op => foldStrictEq(strictEqSense(op), x, 0);
  return [x | 0, x >>> 0, x & 255, x ^ 7, ~x, x << 3, x >> 3, x >>> 3, 1 << x, eq(BOP_EQ), eq(BOP_NE)].join(" ");
});
// Bind these observations to the exact Node oracle used by both linked builds.
const oracle = execFileSync(process.execPath, ["--no-warnings", "--input-type=module-typescript", "-"],
  { input: program, encoding: "utf8" });
assert.deepEqual(oracle.trimEnd().split("\n"), expected);
const point = n => ({ lo: n, hi: n });
const limit = 2 ** 53;
for (const z of [-limit, 1 - limit, -1, 0, 1, limit - 1, limit]) {
  for (const d of [-1, 1]) {
    const x = point(z), y = point(d);
    for (const r of [saturatedRange(BOP_ADD, x, y), saturatedRange(BOP_ADD, y, x), saturatedRange(BOP_SUB, x, y),
      binopRange(BOP_ADD, x, y), binopRange(BOP_SUB, x, y), binopRange(BOP_MUL, x, x)]) {
      expected.push(r === undefined ? "none" : [r.lo, r.hi].join(" "));
    }
  }
}
assert.deepEqual(actual.trimEnd().split("\n"), expected);
console.log(`PASS ${words.length} binary64 words and ${expected.length - words.length} generated interval transfers`);

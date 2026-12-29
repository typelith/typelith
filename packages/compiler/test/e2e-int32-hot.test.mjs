import { checkoutAbi } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { compileSource } from "./support/front-end.mjs";

it("int32-hot release IR uses machine multiply and count-leading-zeros", async () => {
  const fe = await compileSource(`
    export function hot(n: number): number {
      let h = 1;
      for (let i = 0; i < n; i++) h = Math.imul(h ^ i, 31) + Math.clz32(h);
      return h;
    }
    console.log(hot(100));
  `, { stdClosure: true });
  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi }, releaseLowering());
  const main = units.find((unit) => unit.name === sym.moduleUnit("demo:main.ts"));
  assert.ok(main, "missing main module unit");
  const hotSym = sym.fn("demo:main.ts#hot");
  const hotMatch = main.llText.match(new RegExp(`define\\s+[^\\n]*@"?${hotSym}"?\\([^\\n]*\\)\\s*\\{[\\s\\S]*?\\n\\}`));
  assert.ok(hotMatch, `missing ${hotSym} definition in main.llText`);
  const hotBody = hotMatch[0];
  assert.ok(!/call\s+[^\n]*@"?lithrt_math_/.test(main.llText), "main module calls runtime math");
  assert.ok(!/call\s+[^\n]*@"?lithfn_/.test(hotBody), "hot loop calls @lithfn_");
  assert.ok(/mul i32/.test(hotBody), "missing machine multiply in hot");
  assert.ok(/call i32 @"?llvm\.ctlz\.i32/.test(hotBody), "missing llvm.ctlz.i32 in hot");
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

it("release table calls specialize known keys and keep unknown keys boxed", async () => {
  const fe = await compileSource(`
    export function probe(n: number, s: string, k: unknown) {
      const m = new Map<unknown, number>();
      m.set(n, 1); m.set(s, 2); m.set(k, 3);
      console.log(m.get(n), m.get(s), m.get(k), m.has(n), m.delete(s), m.getOrInsert(n, 5));
    }
    probe(4, "a", true);
  `, { stdClosure: true });
  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi }, releaseLowering());
  const main = units.find((unit) => unit.name === sym.moduleUnit("demo:main.ts"));
  assert.ok(main, "missing main module unit");
  const calls = main.llText.match(/call .*lithrt_table_\w+/g) ?? [];
  for (const op of ["set_number", "set_string", "set", "get_number", "get_string", "get", "has_number", "delete_string", "get_or_insert_number"]) {
    assert.ok(calls.some(line => line.endsWith("lithrt_table_" + op)), op + " missing in " + calls.join("\n"));
  }
});

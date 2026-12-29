// Emit actual M5 conversions as leaf functions for the bare-metal Rust harness.
import { readFileSync, writeFileSync } from "node:fs";
import { UnitBuilder } from "../../packages/compiler/src/emit/ir/m5-unit.ts";
import { CodeGen } from "../../packages/compiler/src/emit/functions/m5-codegen.ts";
import { loadAbiManifest } from "../../packages/compiler/src/emit/runtime/rt-signature.ts";
import { atomsPredicate, emptyAtoms, unboxTo } from "../../packages/compiler/src/emit/functions/m5-type-check.ts";
import { REP_I32, REP_I64, REP_F32, REP_VALUE } from "../../packages/compiler/src/mir/ir/ops.ts";

const abi = JSON.parse(readFileSync(process.argv[2], "utf8"));
const unit = new UnitBuilder("embedded32", loadAbiManifest(abi, 32));
function emit(name, result, param, body) {
  const cg = new CodeGen(unit);
  cg.startLabel("entry");
  const value = body(cg);
  cg.line(`ret ${result} ${value}`);
  if (cg.excUsed) {
    cg.startLabel("exc");
    cg.line(`ret i32 ${cg.codec.exception}`);
  }
  unit.define(name, { ret: result, params: ["ptr %iso", `${param} %x`], bare: true }, [ ...cg.lines, "}"].join("\n"));
}
for (const [type, rep] of [["float", REP_F32], ["i32", REP_I32], ["i64", REP_I64]]) {
  emit("box_" + type, "i32", type, cg => cg.box("%x", rep));
  emit("unbox_" + type, type, "i32", cg => unboxTo(cg, "%x", REP_VALUE, "%x", rep));
}
emit("is_number", "i1", "i32", cg => atomsPredicate(cg, "%x", { ...emptyAtoms(), num: true }));
emit("is_heap", "i1", "i32", cg => cg.codec.isHeap(cg, "%x"));
emit("is_nullish", "i1", "i32", cg => {
  const out = cg.tmp();
  cg.line(`${out} = ${cg.codec.nullish(cg, "%x")}`);
  return out;
});
writeFileSync("out/embedded32/codec.ll", unit.finish('target triple = "thumbv8m.main-none-eabihf"').llText);

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";

test("sentinel returns require an isolate and heap-only Value lookups are direct", () => {
  for (const { symbol, params, ret } of checkoutAbi.entries) {
    if (ret.convention === "value_exc_sentinel") {
      assert.ok(params.some(p => p.role === "isolate"), symbol);
    }
    if (ret.kind === "Value" && !params.some(p => p.role === "isolate")) {
      assert.equal(ret.convention, "direct", symbol);
    }
  }
});

test("reflection and output receive the caller's isolate first", () => {
  for (const name of ["reflect_has", "reflect_class_name", "opaque_class_name", "reflect_function_name",
    "reflect_function_length", "host_write", "host_write_bytes", "output_flush"]) {
    const entry = checkoutAbi.entries.find(e => e.symbol === "lithrt_" + name);
    assert.equal(entry.params[0]?.role, "isolate", name);
  }
});

test("BigInt boxing propagates the runtime exception to the active landing pad", () => {
  const cg = new CodeGen(new UnitBuilder("box", checkoutRtBindings()));
  cg.excLabel = "lp42";
  cg.boxBigInt("%lo", "%hi");
  const ir = cg.lines.join("\n");
  assert.match(ir, /@lithrt_bigint_box\(ptr %iso, i64 %lo, i64 %hi\)/);
  assert.match(ir, /icmp eq i64 %\w+, 4/);
  assert.match(ir, /br i1 %\w+, label %lp42,/);
  assert.ok(cg.excTargets.has("lp42"));
});

test("workerData propagates adoption failures while weak lookups are direct", () => {
  const convention = name => checkoutAbi.entries.find(e => e.symbol === "lithrt_" + name).ret.convention;
  assert.equal(convention("worker_data"), "value_exc_sentinel");
  assert.equal(convention("weak_get"), "direct");
});

test("number array storage and BigInt registers follow the target Value width", async () => {
  const { JS_FLOAT } = await import("../src/emit/ir/m5-abi.gen.ts");
  const { loadAbiManifest } = await import("../src/emit/runtime/rt-signature.ts");
  for (const width of [32, 64]) {
    const cg = new CodeGen(new UnitBuilder("width", loadAbiManifest(checkoutAbi, width)));
    assert.equal(cg.codec.floatSuffix, JS_FLOAT[width]);
    cg.unboxBigIntLow("%v");
    cg.boxBigInt("%lo", "%hi");
    const ir = cg.lines.join("\n");
    assert.ok(ir.includes(`@lithrt_bigint_reg(i${width} %v, ptr`));
    assert.ok(ir.includes(`call i${width} @lithrt_bigint_box(ptr %iso, i64 %lo, i64 %hi)`));
    assert.match(ir, new RegExp(`icmp eq i${width} %\\w+, ${width === 32 ? 16 : 4}`));
  }
});

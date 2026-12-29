// Private std declarations, registry signatures and LLVM emission.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ts from "../../../tools/lib/typescript.mjs";

import {
  INTRINSICS as REGISTRY, ST_BYTES, ST_F32, ST_I32, ST_I64, ST_NUMBER, ST_READONLY_UNKNOWN_ARRAY, ST_THIS_FN,
  ST_UNKNOWN, ST_VOID, sigText,
} from "../src/hir/intrinsics/registry-defs.ts";
import { SCALAR_OPS as SCALAR_OPS_FOR_TEST } from "../src/hir/intrinsics/registry-defs.ts";
import { INTR_REGISTRY_BASE } from "../src/fe/shared/registry.ts";
import { intrinsicInfo, registryReps } from "../src/mir/lowering/intrinsics.ts";
import { IN_STRBUF_APPEND, IN_STRBUF_NEW, IN_STRBUF_STRING, IN_STR_CODE_UNITS, IN_STR_HASH, OP_ARR_GET, OP_ARR_LEN, OP_ARR_SET, opInfo, REP_F32, REP_F64, REP_I32, REP_I64, REP_REF, REP_VALUE, REP_VOID } from "../src/mir/ir/ops.ts";
import { emitMachine, registryEmitterNames } from "../src/emit/ir/m5-registry.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { compileSource } from "./support/front-end.mjs";
import { checkoutAbi } from "./support/rt-table.mjs";
import { devModuleUnit, rtBindingsOf } from "../src/driver/pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";

describe("registry intrinsics (dev)", () => {
  it("every registry row resolves to an emitted operation", () => {
    const table = REGISTRY.filter((d) => d.op < 0);
    const mirOps = [OP_ARR_GET, OP_ARR_LEN, OP_ARR_SET].map(op => opInfo(op).name);
    // MIR-internal intrinsics (string buffers, scalar-replaced code units, the switch-dispatch string hash) have an emitter but no std registry row
    const mirIntrinsics = [IN_STRBUF_NEW, IN_STRBUF_APPEND, IN_STRBUF_STRING, IN_STR_CODE_UNITS, IN_STR_HASH].map(id => intrinsicInfo(id).name);
    assert.deepEqual([...table.map(d => d.name), "string.at", ...mirIntrinsics].sort(), [...registryEmitterNames(), ...mirOps].sort());
    REGISTRY.forEach((d, k) => {
      const id = INTR_REGISTRY_BASE + k;
      assert.ok(intrinsicInfo(id), d.name);
    });
  });

  it("checked-in std declarations match every registry signature", () => {
    const declarations = new Map();
    function members(prefix, node, file) {
      for (const member of node.members) {
        const name = prefix + "." + member.name.text;
        if (ts.isPropertySignatureDeclaration(member) && ts.isTypeLiteralNode(member.type)) members(name, member.type, file);
        else declarations.set(name, file.text.slice(member.name.end, member.end).trim().replace(/;$/, ""));
      }
    }
    for (const path of ["primitives.d.ts"]) {
      const source = readFileSync(new URL("../../std/" + path, import.meta.url), "utf8");
      const file = ts.parse(path, source);
      function visit(node) {
        if (ts.isFunctionDeclaration(node) && node.parameters.at(-1)?.type?.getText(file) !== "ClassDecoratorContext") declarations.set(node.name.text, source.slice(node.name.end, node.end).trim().replace(/;$/, ""));
        if (ts.isVariableDeclaration(node)) members(node.name.text, node.type, file);
        node.forEachChild(visit);
      }
      visit(file);
    }
    assert.deepEqual([...declarations.keys()].sort(), REGISTRY.map((d) => d.name).sort());
    for (const def of REGISTRY) assert.equal(declarations.get(def.name), sigText(def.sig), def.name);
  });

  it("array element writes are marked as mutations", () => {
    assert.equal(REGISTRY.find(d => d.name === "arr.get").writes, false);
    for (const name of ["arr.set", "arr.push", "arr.fill", "arr.copy"]) {
      const writer = REGISTRY.find((d) => d.name === name);
      assert.equal(writer.writes, true, name);
    }
  });

  it("signature reps (structured ST_* types, no text parsing)", () => {
    const sig = (params, ret) => ({ params: params.map((type, k) => ({ name: `p${k}`, type })), ret });
    assert.deepEqual(registryReps(sig([ST_I32, ST_I64], ST_F32)), { params: [REP_I32, REP_I64], ret: REP_F32 });
    assert.deepEqual(registryReps(sig([ST_BYTES, ST_NUMBER], ST_NUMBER)), { params: [REP_REF, REP_F64], ret: REP_F64 });
    assert.deepEqual(registryReps(sig([ST_THIS_FN, ST_UNKNOWN], ST_UNKNOWN)), { params: [REP_VALUE, REP_VALUE], ret: REP_VALUE });
    assert.deepEqual(registryReps(sig([ST_READONLY_UNKNOWN_ARRAY, ST_NUMBER], ST_VOID)), { params: [REP_REF, REP_F64], ret: REP_VOID });
    assert.equal(registryReps(sig([-1], ST_I64)), undefined);
    // the d.ts text is printed from the same structure
    assert.equal(sigText(REGISTRY.find((d) => d.name === "str.code").sig), "(s: string, i: number): number");
  });

  it("keeps unsigned scalar operands in words until a floating consumer", async () => {
    const fe = await compileSource(`
      import { type u32, uint } from "lith:scalar";
      function choose(a: u32, b: u32): number { return a > b ? a : b; }
      function decimal(a: u32): string { return "" + a; }
      function explicit(a: u32): string { return String(a); }
      console.log(choose(uint(-1), uint(1)), decimal(uint(-1)), explicit(uint(-1)));
    `, { stdClosure: true });
    const view = programViewOf(fe.program, fe.std.index.lang, fe.hirModules, fe.std.index.lib);
    const rt = rtBindingsOf({ abi: checkoutAbi, pointerWidth: 32 });
    const ll = devModuleUnit({ ...fe, view, rt }, "demo:main.ts").llText;
    assert.match(ll, /icmp ugt i32 /);
    assert.match(ll, /uitofp i32 .* to float/);
    assert.match(ll, /zext i32 .* to i64[\s\S]*lithrt_bigint_to_string/);
    assert.equal(ll.match(/call ptr .*lithrt_bigint_to_string/g)?.length, 2);
  });

  it("scalar pairs preserve width, zero counts, signedness and overflow behavior", () => {
    const unit = new UnitBuilder("pairs");
    const ir = name => {
      const op = SCALAR_OPS_FOR_TEST.find(row => row.name === name);
      assert.ok(op, name);
      const cg = new CodeGen(unit);
      emitMachine(cg, op, op.params.map((_, k) => "%a" + k), "%r");
      return cg.lines.join("\n");
    };
    for (const t of ["i32", "i64"]) {
      for (const [op, fn] of [["clz", "ctlz"], ["ctz", "cttz"], ["popcnt", "ctpop"], ["bswap", "bswap"]]) {
        const ll = ir(t + "." + op);
        assert.ok(ll.includes("llvm." + fn + "." + t), ll);
        if (op === "clz" || op === "ctz") assert.match(ll, /i1 false\)/);
      }
      for (const [op, instr] of [["shrS", "ashr"], ["shrU", "lshr"], ["ltS", "icmp slt"], ["ltU", "icmp ult"]]) {
        assert.ok(ir(t + "." + op).includes(instr + " " + t), op);
      }
      assert.match(ir(t + ".divS"), /icmp ne .*%a1, 0[\s\S]*icmp eq .*%a1, -1[\s\S]*sdiv/);
      assert.match(ir(t + ".remS"), /select i1 .* 1, .* %a1[\s\S]*srem/);
      assert.doesNotMatch(ir(t + ".divU"), /sdiv|icmp eq .*%a1, -1/);
    }
    assert.match(ir("i32.bswap16"), /trunc i32 .* to i16[\s\S]*llvm\.bswap\.i16[\s\S]*zext i16 .* to i32/);
    for (const t of ["f32", "f64"]) {
      for (const [op, fn] of [["roundEven", "roundeven"], ["nearest", "roundeven"], ["min", "minimum"], ["max", "maximum"]]) {
        assert.ok(ir(t + "." + op).includes("llvm." + fn + "." + t), op);
      }
    }
  });

  it("every scalar op translates", () => {
    const unit = new UnitBuilder("t");
    const ty = (k) => ["", "i32", "i64", "float", "double"][k];
    for (const op of SCALAR_OPS_FOR_TEST) {
      const cg = new CodeGen(unit);
      emitMachine(cg, op, op.params.map((p, k) => `%a${k}`), "%r");
      assert.ok(cg.lines.length > 0, op.name);
      assert.ok(cg.lines.some((l) => l.includes("%r =")), `${op.name}: ${cg.lines.join(" | ")} (${op.params.map(ty)})`);
    }
  });
});

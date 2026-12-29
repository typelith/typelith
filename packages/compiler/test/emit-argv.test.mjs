import { checkoutRtBindings } from "./support/rt-table.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { emitFlatArgv, emitPackRest } from "../src/emit/functions/m5-argv.ts";
import { TUP_OPT, TUP_REQ, TUP_REST, TY_CLASS, TY_NUMBER, TY_STRING, TY_TUPLE } from "../src/hir/types/types.ts";
import { VAL_UNDEFINED } from "../src/emit/ir/m5-abi.gen.ts";

it("compares what the spread arguments take with the stack that is left, before it takes it", () => {
  const cg = new CodeGen(new UnitBuilder("flat", checkoutRtBindings()));
  cg.startLabel("entry");
  emitFlatArgv(cg, ["1"], "%tail");
  const ir = cg.lines.join("\n");
  assert.match(ir, /lithrt_array_length[\s\S]*stacksave[\s\S]*add i64 %\w+, 1\n[\s\S]*mul i64[\s\S]*icmp ult i64[\s\S]*br i1[\s\S]*alloca i64/);
});

it("checks allocation, accepts optional undefined and checks each variadic class capture", () => {
  const cg = new CodeGen(new UnitBuilder("rest", checkoutRtBindings()));
  cg.startLabel("entry");
  const pool = [undefined, { tag: TY_TUPLE, elements: [{ kind: TUP_OPT, type: 2 }, { kind: TUP_REST, type: 3 }] },
    { tag: TY_STRING }, { tag: TY_CLASS, def: "app#Dog", typeArgs: [] }];
  emitPackRest(cg, { types: { getType: (t) => pool[t] } }, 1, "%argv", "%argc", 0);
  const ir = cg.lines.join("\n");
  assert.match(ir, /lithrt_array_new[^\n]*\n[^\n]*icmp ne ptr/);
  assert.match(ir, new RegExp(`icmp eq i64 %\\w+, ${VAL_UNDEFINED}`));
  assert.match(ir.slice(ir.indexOf("rest.body", ir.indexOf("rest.head"))), /lith_pre/);
});

it("emitPackRest guards required minimum tuple length before allocating rest array", () => {
  const cg = new CodeGen(new UnitBuilder("rest_req", checkoutRtBindings()));
  cg.startLabel("entry");
  const pool = [
    undefined,
    { tag: TY_TUPLE, elements: [{ kind: TUP_REQ, type: 2 }, { kind: TUP_REQ, type: 3 }, { kind: TUP_OPT, type: 2 }] },
    { tag: TY_STRING },
    { tag: TY_NUMBER },
  ];
  emitPackRest(cg, { types: { getType: (t) => pool[t] } }, 1, "%argv", "%argc", 1);
  const ir = cg.lines.join("\n");
  const minPos = ir.search(/icmp uge i32 %\w+, 2/);
  const allocPos = ir.indexOf("lithrt_array_new");
  assert.ok(minPos >= 0 && minPos < allocPos, `expected required tuple count guard before lithrt_array_new:\n${ir}`);
});

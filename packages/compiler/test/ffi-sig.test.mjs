// The one encoding of a static C signature (hir/intrinsics/ffi-sig.ts) that packages/std/macros/ffi.ts writes and emit/runtime/m5-ffi.ts reads.
import { it } from "node:test";
import assert from "node:assert/strict";

import { decodeFfiSig, encodeFfiSig } from "../src/hir/intrinsics/ffi-sig.ts";

it("ffi signatures round-trip, variadic tails after ';'", () => {
  const cases = [
    [{ ret: "void", args: [], fixedArgs: 0 }, "void()"],
    [{ ret: "int32", args: ["pointer", "int32"], fixedArgs: 2 }, "int32(pointer,int32)"],
    [{ ret: "int32", args: ["pointer", "uint64", "pointer", "int32", "double"], fixedArgs: 3 }, "int32(pointer,uint64,pointer;int32,double)"],
    [{ ret: "double", args: ["double"], fixedArgs: 0 }, "double(;double)"],
    [{ ret: "pointer", args: ["char", "bool", "float"], fixedArgs: 3 }, "pointer(char,bool,float)"],
  ];
  for (const [sig, text] of cases) {
    assert.equal(encodeFfiSig(sig), text);
    assert.deepEqual(decodeFfiSig(text), sig);
  }
});

it("ffi signatures reject unknown types and bad fixedArgs", () => {
  assert.throws(() => decodeFfiSig("int32(string)"), /bad argument type/);
  assert.throws(() => decodeFfiSig("struct()"), /bad return type/);
  assert.throws(() => decodeFfiSig("int32"), /malformed/);
  assert.throws(() => encodeFfiSig({ ret: "void", args: ["int32"], fixedArgs: 2 }), /out of range/);
  for (const fixedArgs of [0.5, NaN]) assert.throws(() => encodeFfiSig({ ret: "void", args: ["int32"], fixedArgs }), /out of range/);
});

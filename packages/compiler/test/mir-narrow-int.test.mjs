// Unit tests of m3-narrow-int (mir/optimization/m3-narrow-int.ts): on hand-built MIR bodies, which values become MTY_INT (printed
// `int`) and which stay number, the clamp flag of `x ± 1`, and convert.widen inserted before use sites that do not accept the integer representation. Each rewrite must pass STAGE_OPT verification.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  MTY_BOOLEAN, MTY_NUMBER, OP_ARR_LEN, OP_CONVERT_CHECK, OP_FIELD_GET, OP_INTRINSIC, OP_NUM_BINOP, OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_UNOP, VK_PARAM, F_CTOR_STORE, F_ENTRY_CHECK, F_TDZ_STATIC,
} from "../src/mir/ir/ops.ts";
import { printFunc } from "../src/mir/ir/print.ts";
import { STAGE_OPT, verifyFunc } from "../src/mir/verification/verify.ts";
import { narrowInts } from "../src/mir/optimization/m3-narrow-int.ts";
import { INTRINSICS } from "../src/hir/intrinsics/registry-defs.ts";
import { INTR_REGISTRY_BASE } from "../src/fe/shared/registry.ts";
import { MACH_U32, TY_MACHINE } from "../src/hir/types/types.ts";
import { BOP_ADD, BOP_LT, BOP_MUL, NO_TYPES, newFunc, numConst } from "./support/mir.mjs";

/** A call of registry primitive `name`. */
function intrinsic(b, name, type, args) {
  const id = INTR_REGISTRY_BASE + INTRINSICS.findIndex((d) => d.name === name);
  return b.emit(OP_INTRINSIC, type, id, b.body.allocExtra([args.length, ...args]));
}

const VIEW = { types: NO_TYPES };
const BOP_SUB = 2;
const BOP_MOD = 5;
const BOP_BIT_AND = 9;
const BOP_USHR = 12;
const BOP_LE = 16;
const UOP_NEG = 2;

/** Runs m3-narrow-int, asserts STAGE_OPT verifies clean and returns the printed text. */
function narrowed(t) {
  narrowInts(t.body, VIEW);
  t.body.flattenAliases();
  assert.deepEqual(verifyFunc(t.mod, t.fn, STAGE_OPT), []);
  return printFunc(t.mod, t.fn);
}

/** `for (i = start; i CMP bound; i += step) acc = acc OP f(i)`: returns { t, i, next, acc }; bodyFn(b, i, acc) gives the new acc. */
function counterLoop({ params = 1, start, bound, cmp = BOP_LT, step = 1, accStart = 0, bodyFn }) {
  const t = newFunc(params);
  const { b } = t;
  const I = 1;
  const A = 2;
  b.declareVar(I, MTY_NUMBER);
  b.declareVar(A, MTY_NUMBER);
  b.writeVar(I, b.cur, numConst(b, start));
  b.writeVar(A, b.cur, numConst(b, accStart));
  const header = b.newBlock();
  const loopBody = b.newBlock();
  const exit = b.newBlock();
  b.jump(header);
  b.cur = header;
  const limit = typeof bound === "number" ? numConst(b, bound) : bound(t);
  b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), limit, cmp), loopBody, exit);
  b.sealBlock(loopBody);
  b.cur = loopBody;
  const i = b.readVar(I);
  b.writeVar(A, b.cur, bodyFn(b, i, b.readVar(A), t));
  b.writeVar(I, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, step), BOP_ADD));
  b.jump(header);
  b.sealBlock(header);
  b.sealBlock(exit);
  b.cur = exit;
  b.ret(b.readVar(A));
  t.body.flattenAliases();
  return t;
}

/** The type name of the result of an instruction line (matched by regex) in the printed text. */
function typeOfLine(text, re) {
  const line = text.split("\n").find((l) => re.test(l));
  assert.ok(line !== undefined, `no line ${re} in\n${text}`);
  return /: (\w+) =/.exec(line)?.[1];
}

describe("m3-narrow-int", () => {
  it("counting loop with a constant bound: the counter with carry and its constants are int, plus one is not clamped; unbounded accumulation stays number", () => {
    const t = counterLoop({
      start: 0, bound: 64,
      bodyFn: (b, i, acc) => b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 255), BOP_BIT_AND), BOP_ADD),
    });
    const text = narrowed(t);
    assert.match(text, /^b1\(v\d+: int, v\d+: number\):/m, text);
    // the result of `i & 255` only enters an f64 accumulation: stays number (sitofp at emission, as before the pass)
    assert.equal(typeOfLine(text, /num\.binop & /), "number");
    assert.equal(typeOfLine(text, /const\.num 64/), "int");
    assert.equal(typeOfLine(text, /const\.num 1$/), "int");
    assert.doesNotMatch(text, /!sat53/);
    assert.match(text, /num\.cmp < v\d+, v\d+/);
  });

  it("when the bound is a parameter (unknown) the counter is still int: `i + 1` carries the clamp flag; accumulation would pass 2^53 and stays number", () => {
    const t = counterLoop({
      start: 0, bound: (t) => t.params[0],
      bodyFn: (b, i, acc) => b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 7), BOP_BIT_AND), BOP_ADD),
    });
    const text = narrowed(t);
    assert.match(text, /^b1\(v\d+: int, v\d+: number\):/m, text);
    assert.match(text, /num\.binop \+ v\d+, v\d+ !sat53/);
  });

  it("a counter used only as f64 is unchanged (every use would need sitofp; no gain from bit ops / index / `%`)", () => {
    const t = counterLoop({
      start: 0, bound: 100,
      bodyFn: (b, i, acc) => b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0.5), BOP_MUL), BOP_ADD),
    });
    const text = narrowed(t);
    assert.match(text, /^b1\(v\d+: number, v\d+: number\):/m, text);
    assert.doesNotMatch(text, /: int =/);
  });

  it("step not ±1 and unclear bound: the counter stays number", () => {
    const t = counterLoop({ start: 0, step: 2, bound: (t) => t.params[0], bodyFn: (_b, _i, acc) => acc });
    assert.match(narrowed(t), /^b1\(v\d+: number\):/m);
  });

  it("fractional steps, multiplication and remainder that may give -0, negation of a possible 0: all unchanged", () => {
    const t = counterLoop({
      start: -2, bound: 3, cmp: BOP_LE,
      bodyFn: (b, i, acc) => {
        const p = b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0), BOP_MUL);
        const m = b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 2), BOP_MOD);
        const n = b.emit(OP_NUM_UNOP, MTY_NUMBER, i, 0, UOP_NEG);
        const h = b.emit(OP_NUM_BINOP, MTY_NUMBER, i, numConst(b, 0.5), BOP_MUL);
        return b.emit(OP_NUM_BINOP, MTY_NUMBER, b.emit(OP_NUM_BINOP, MTY_NUMBER, p, m, BOP_ADD), b.emit(OP_NUM_BINOP, MTY_NUMBER, n, h, BOP_ADD), BOP_ADD);
      },
    });
    const text = narrowed(t);
    assert.equal(typeOfLine(text, /num\.binop \* v\d+, v\d+$/), "number");
    assert.equal(typeOfLine(text, /num\.binop % /), "number");
    assert.equal(typeOfLine(text, /num\.unop neg|num\.unop -/), "number");
    // the counter itself is an integer in [-2, 4] but has only f64 use sites: unchanged
    assert.match(text, /^b1\(v\d+: number, v\d+: number\):/m, text);
  });

  it("`%` with non-negative dividend and positive divisor, non-zero negation, `>>> 0` and lengths are int; uses not accepting int get a convert.widen", () => {
    const t = newFunc(1);
    const { b, params } = t;
    const len = b.emit(OP_ARR_LEN, MTY_NUMBER, params[0], 0);
    const m = b.emit(OP_NUM_BINOP, MTY_NUMBER, len, numConst(b, 97), BOP_MOD);
    const u = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], numConst(b, 0), BOP_USHR);
    const s = b.emit(OP_NUM_BINOP, MTY_NUMBER, b.emit(OP_NUM_BINOP, MTY_NUMBER, m, u, BOP_ADD), numConst(b, 1), BOP_ADD);
    const n = b.emit(OP_NUM_UNOP, MTY_NUMBER, s, 0, UOP_NEG);
    const d = b.emit(OP_NUM_BINOP, MTY_NUMBER, n, numConst(b, 3), BOP_SUB);
    b.emit(OP_NUM_IS_I32, MTY_BOOLEAN, d, 0);
    b.ret(b.emit(OP_CONVERT_CHECK, MTY_NUMBER, d, MTY_NUMBER));
    const text = narrowed(t);
    for (const re of [/arr\.len/, /num\.binop % /, /num\.binop >>> /, /num\.unop/, /num\.binop - /]) assert.equal(typeOfLine(text, re), "int", String(re));
    assert.match(text, /v(\d+): number = convert\.widen v\d+, number\n\s+v\d+: boolean = num\.is_i32 v\1/);
    // checking whether an integer is a number: it is itself (passthrough)
    assert.doesNotMatch(text, /convert\.check/);
  });

  it("index arguments of primitives (offset of bytes.load*) are integer use sites; index results (bytes.len) are int; the integer argument of a rounding primitive is the result", () => {
    const t = counterLoop({
      start: 0, bound: 1024,
      bodyFn: (b, i, acc, t) => {
        const at = b.emit(OP_NUM_BINOP, MTY_NUMBER, intrinsic(b, "f64.trunc", MTY_NUMBER, [i]), numConst(b, 8), BOP_MUL);
        return b.emit(OP_NUM_BINOP, MTY_NUMBER, acc, intrinsic(b, "bytes.loadF64", MTY_NUMBER, [t.params[0], at]), BOP_ADD);
      },
    });
    const text = narrowed(t);
    assert.match(text, /^b1\(v\d+: int, v\d+: number\):/m, text);
    assert.equal(typeOfLine(text, /num\.binop \* /), "int");
    // f64.trunc(i) is i; the offset is passed as an integer directly, with no convert.widen before it
    assert.doesNotMatch(text, /f64\.trunc|convert\.widen/);
    const t2 = newFunc(1);
    const n = intrinsic(t2.b, "bytes.len", MTY_NUMBER, [t2.params[0]]);
    t2.b.ret(t2.b.emit(OP_NUM_BINOP, MTY_NUMBER, n, numConst(t2.b, 7), BOP_BIT_AND));
    assert.equal(typeOfLine(narrowed(t2), /intrinsic bytes\.len/), "int");
  });

  it("sums past 2^53 are unchanged; without integer values nothing changes", () => {
    const t = newFunc(1);
    const { b, params } = t;
    const u = b.emit(OP_NUM_BINOP, MTY_NUMBER, params[0], numConst(b, 0), BOP_USHR);
    const big = b.emit(OP_NUM_BINOP, MTY_NUMBER, u, numConst(b, 2 ** 53), BOP_ADD);
    b.ret(big);
    const text = narrowed(t);
    assert.equal(typeOfLine(text, /num\.binop \+ /), "number");
    const t2 = newFunc(2);
    t2.b.ret(t2.b.emit(OP_NUM_BINOP, MTY_NUMBER, t2.params[0], t2.params[1], BOP_ADD));
    assert.equal(narrowInts(t2.body, VIEW), 0);
  });

  it("nested loop critical edge condition: keep the bound when the outer loop header's comparison dominates the inner header; (i + round) & 255 narrows to int", () => {
    const t = newFunc(0);
    const { b } = t;
    const R = 1;
    const I = 2;
    const A = 3;
    b.declareVar(R, MTY_NUMBER);
    b.declareVar(I, MTY_NUMBER);
    b.declareVar(A, MTY_NUMBER);
    b.writeVar(R, b.cur, numConst(b, 0));
    b.writeVar(A, b.cur, numConst(b, 0));
    const outerHdr = b.newBlock();
    const innerHdr = b.newBlock();
    const innerBody = b.newBlock();
    const outerLatch = b.newBlock();
    const exit = b.newBlock();
    b.jump(outerHdr);
    b.cur = outerHdr;
    // the outer header jumps straight to the inner header (critical edge: innerHdr has both outerHdr and innerBody as predecessors)
    b.writeVar(I, b.cur, numConst(b, 0));
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(R), numConst(b, 1000), BOP_LT), innerHdr, exit);
    b.cur = innerHdr;
    b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), numConst(b, 65536), BOP_LT), innerBody, outerLatch);
    b.sealBlock(innerBody);
    b.cur = innerBody;
    const sum = b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(I), b.readVar(R), BOP_ADD);
    const idx = b.emit(OP_NUM_BINOP, MTY_NUMBER, sum, numConst(b, 255), BOP_BIT_AND);
    b.writeVar(A, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(A), idx, BOP_ADD));
    b.writeVar(I, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(I), numConst(b, 1), BOP_ADD));
    b.jump(innerHdr);
    b.sealBlock(innerHdr);
    b.sealBlock(outerLatch);
    b.cur = outerLatch;
    b.writeVar(R, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(R), numConst(b, 1), BOP_ADD));
    b.jump(outerHdr);
    b.sealBlock(outerHdr);
    b.sealBlock(exit);
    b.cur = exit;
    b.ret(b.readVar(A));
    t.body.flattenAliases();
    const text = narrowed(t);
    // outerHdr's round (first block parameter) and the inner i + round should both narrow to int
    assert.match(text, /^b1\(v\d+: int,/m, text);
    assert.equal(typeOfLine(text, /num\.binop \+ v\d+, v\d+/), "int");
  });

  it("field integer range (M2 fieldIntRange): a field.get initial value with a U32 bound narrows bit-op variables in the loop to int; without a range nothing narrows", () => {
    /** `x = s.h0; for (i = 0; i < 64; i++) x = (x + 7) >>> 0; return x`; the range of field.get is given by `range`. */
    const run = (range) => {
      const t = newFunc(1);
      const { b, mod, params } = t;
      const cls = mod.internDef("test:m.ts#S");
      const fld = mod.internString("h0");
      const init = b.emit(OP_FIELD_GET, MTY_NUMBER, params[0], b.body.allocExtra([cls, fld]));
      const X = 1;
      const I = 2;
      b.declareVar(X, MTY_NUMBER);
      b.declareVar(I, MTY_NUMBER);
      b.writeVar(X, b.cur, init);
      b.writeVar(I, b.cur, numConst(b, 0));
      const hdr = b.newBlock();
      const bodyBlk = b.newBlock();
      const exit = b.newBlock();
      b.jump(hdr);
      b.cur = hdr;
      b.br(b.emit(OP_NUM_CMP, MTY_BOOLEAN, b.readVar(I), numConst(b, 64), BOP_LT), bodyBlk, exit);
      b.sealBlock(bodyBlk);
      b.cur = bodyBlk;
      const next = b.emit(OP_NUM_BINOP, MTY_NUMBER, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(X), numConst(b, 7), BOP_ADD), numConst(b, 0), BOP_USHR);
      b.writeVar(X, b.cur, next);
      b.writeVar(I, b.cur, b.emit(OP_NUM_BINOP, MTY_NUMBER, b.readVar(I), numConst(b, 1), BOP_ADD));
      b.jump(hdr);
      b.sealBlock(hdr);
      b.sealBlock(exit);
      b.cur = exit;
      b.ret(b.readVar(X));
      t.body.flattenAliases();
      narrowInts(t.body, VIEW, (i) => (mod.def(t.body.fixOperand(i, 0)) === "test:m.ts#S" && mod.string(t.body.fixOperand(i, 1)) === "h0" ? range : undefined));
      t.body.flattenAliases();
      assert.deepEqual(verifyFunc(mod, t.fn, STAGE_OPT), []);
      return printFunc(mod, t.fn);
    };
    const text = run({ lo: 0, hi: 0xffffffff });
    assert.match(text, /^b1\(v\d+: number, v\d+: int\):/m, text);
    assert.equal(typeOfLine(text, /num\.binop >>> /), "int");
    // without the fact the field may hold 1.5: x stays a number
    assert.doesNotMatch(run(undefined), /^b1\(v\d+: number, v\d+: int\):/m);
  });
});

it("F_SAT53 covers both step directions and commuted addition at the rounded endpoints", () => {
  for (const [op, left, right] of [
    [BOP_ADD, 2 ** 53, 1], [BOP_ADD, -1, -(2 ** 53)],
    [BOP_SUB, -(2 ** 53), 1], [BOP_SUB, 2 ** 53, -1],
  ]) {
    const t = newFunc();
    const { b } = t;
    const step = b.emit(OP_NUM_BINOP, MTY_NUMBER, numConst(b, left), numConst(b, right), op);
    b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, step, numConst(b, 255), BOP_BIT_AND));
    const text = narrowed(t);
    assert.match(text, /: int = num\.binop [+-] v\d+, v\d+ !sat53/, text);
  }
});

it("Embedded32 keeps the rounding point in (2^24 + 1) - 2^24 and skips SAT53", () => {
  const { b, body } = newFunc();
  const x = numConst(b, 2 ** 24);
  const sum = b.emit(OP_NUM_BINOP, MTY_NUMBER, x, numConst(b, 1), BOP_ADD);
  const diff = b.emit(OP_NUM_BINOP, MTY_NUMBER, sum, x, BOP_SUB);
  b.ret(b.emit(OP_NUM_BINOP, MTY_NUMBER, diff, numConst(b, 1), BOP_BIT_AND));
  const view = { types: NO_TYPES, target: { pointerWidth: 32, precision: 24 } };
  assert.equal(narrowInts(body, view), 0);
  assert.equal(body.valueType(sum), MTY_NUMBER);
  const loop = counterLoop({ start: 0, bound: t => t.params[0], bodyFn: (_, i) => i });
  assert.equal(narrowInts(loop.body, view), 0);
  assert.doesNotMatch(printFunc(loop.mod, loop.fn), /!sat53/);
});

it("an unsigned parameter has the u32 range, and every flag of an instruction is printed", () => {
  const u32 = { getType: () => ({ tag: TY_MACHINE, machine: MACH_U32 }) };
  // 3e9 times 3e6 passes 2^53, which a signed 32-bit bound would not
  const t = newFunc(1);
  const x = t.body.newValue(VK_PARAM, 1000, 0);
  t.fn.params[0] = x;
  const out = t.b.emit(OP_NUM_BINOP, MTY_NUMBER, x, numConst(t.b, 3e6), BOP_MUL);
  t.b.ret(out);
  narrowInts(t.body, { types: u32 });
  assert.equal(t.body.valueType(t.body.resolve(out)), MTY_NUMBER);
  const inst = t.body.valueDef(out);
  t.body.setFlags(inst, t.body.flags(inst) | F_CTOR_STORE | F_ENTRY_CHECK | F_TDZ_STATIC);
  assert.match(printFunc(t.mod, t.fn), /!static !ctorstore !entry/);
});

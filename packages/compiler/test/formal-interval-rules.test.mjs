// Compare the generated transfers with the frozen pre-migration oracle.
// The independent BigInt checks below also exercise binary64 endpoint rounding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_DIV, BOP_EQ, BOP_EXP, BOP_GE, BOP_MOD, BOP_MUL, BOP_NE, BOP_SHL,
  BOP_SHR, BOP_SUB, BOP_USHR, UOP_BIT_NOT, UOP_NEG, UOP_NOT, UOP_POS,
} from "../src/hir/schema.ts";
import {
  binopRange, exactRange, modAdmits, mulMayBeNegZero, negAdmits, saturatedRange, strictEqSense, unopRange,
} from "../src/mir/optimization/opt-rules.gen.ts";

// ---- the handwritten transfer functions (m3-narrow-int.ts) --------------------------------------
const I32_MIN = -(2 ** 31);
const I32_MAX = 2 ** 31 - 1;
const U32_MAX = 2 ** 32 - 1;
const I32_RANGE = { lo: I32_MIN, hi: I32_MAX };
const U32_RANGE = { lo: 0, hi: U32_MAX };
const range = (lo, hi) => (exactRange(lo, hi) ? { lo, hi } : null);
const within = (r, lo, hi) => r.lo >= lo && r.hi <= hi;
const int32Of = (r) => (r !== null && within(r, I32_MIN, I32_MAX) ? r : I32_RANGE);

const reference = {
  binop(sub, a, b) {
    switch (sub) {
      case BOP_ADD: return a === null || b === null ? null : range(a.lo + b.lo, a.hi + b.hi);
      case BOP_SUB: return a === null || b === null ? null : range(a.lo - b.hi, a.hi - b.lo);
      case BOP_MUL: {
        if (a === null || b === null) return null;
        if (mulMayBeNegZero(a.lo, a.hi, b.lo, b.hi)) return null;
        const ps = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi];
        return range(Math.min(...ps), Math.max(...ps));
      }
      case BOP_MOD: return a !== null && b !== null && modAdmits(a.lo, b.lo) ? range(0, Math.min(a.hi, b.hi - 1)) : null;
      case BOP_BIT_AND: {
        const caps = [a, b].filter((r) => r !== null && within(r, 0, I32_MAX)).map((r) => r.hi);
        return caps.length > 0 ? range(0, Math.min(...caps)) : I32_RANGE;
      }
      case BOP_BIT_OR: case BOP_BIT_XOR: {
        if (a !== null && b !== null && within(a, 0, I32_MAX) && within(b, 0, I32_MAX)) {
          return range(0, 2 ** Math.ceil(Math.log2(Math.max(a.hi, b.hi) + 1)) - 1);
        }
        return I32_RANGE;
      }
      case BOP_SHL: return I32_RANGE;
      case BOP_SHR: {
        const x = int32Of(a);
        if (b === null || b.lo !== b.hi) return x.lo >= 0 ? range(0, x.hi) : I32_RANGE;
        const s = b.lo & 31;
        return range(Math.floor(x.lo / 2 ** s), Math.floor(x.hi / 2 ** s));
      }
      case BOP_USHR: {
        const x = a !== null && within(a, 0, U32_MAX) ? a : U32_RANGE;
        if (b === null || b.lo !== b.hi) return x === a ? range(0, x.hi) : U32_RANGE;
        const s = b.lo & 31;
        return range(Math.floor(x.lo / 2 ** s), Math.floor(x.hi / 2 ** s));
      }
      default: return null;
    }
  },
  unop(sub, a) {
    if (sub === UOP_NEG) return a !== null && negAdmits(a.lo, a.hi) ? range(-a.hi, -a.lo) : null;
    if (sub === UOP_BIT_NOT) {
      const x = int32Of(a);
      return range(-x.hi - 1, -x.lo - 1);
    }
    return null;
  },
};

test("production consumes the generated transfer and equality decisions", () => {
  const mir = name => readFileSync(new URL(`../src/mir/${name}.ts`, import.meta.url), "utf8");
  const narrow = mir("optimization/m3-narrow-int");
  for (const rule of ["binopRange", "unopRange", "saturatedRange"]) {
    assert.ok(narrow.includes(`${rule}(body.subop(i),`), rule);
  }
  assert.doesNotMatch(narrow, /function (?:binop|unop|satStep)\(/);
  const gvn = mir("optimization/m3-gvn-fold");
  assert.match(gvn, /strictEqSense\(body\.subop\(i\)\)/);
  assert.doesNotMatch(gvn, /\bBOP_(?:EQ|NE)\b/);
});

const EDGES = [
  -(2 ** 53), -(2 ** 53) + 1, -(2 ** 32), -(2 ** 31) - 1, -(2 ** 31), -(2 ** 31) + 1, -1000, -33, -32, -31, -2, -1, 0, 1,
  2, 3, 4, 7, 8, 31, 32, 33, 1000, 2 ** 30, 2 ** 31 - 2, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 52,
  2 ** 53 - 1, 2 ** 53,
];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function facts() {
  const out = [null];
  for (const lo of EDGES) for (const hi of EDGES) if (lo <= hi) out.push({ lo, hi });
  const r = rng(7);
  const value = () => {
    const k = r();
    if (k < 0.3) return Math.floor(r() * 64) - 32;
    if (k < 0.6) return Math.floor(r() * 2 ** 32) - 2 ** 31;
    if (k < 0.8) return Math.floor(r() * 2 ** 33) - 2 ** 32;
    return Math.floor(r() * 2 ** 54) - 2 ** 53;
  };
  for (let i = 0; i < 3000; i++) {
    const a = value(), b = r() < 0.2 ? a : value();
    out.push({ lo: Math.min(a, b), hi: Math.max(a, b) });
  }
  return out;
}

const norm = (f) => (f === null || f === undefined ? null : { lo: f.lo, hi: f.hi });
const gen = (f) => (f === null ? undefined : f);

test("binopRange / unopRange equal the handwritten transfer functions on edge and random intervals", () => {
  const all = facts();
  const subs = [BOP_ADD, BOP_SUB, BOP_MUL, BOP_DIV, BOP_MOD, BOP_EXP, BOP_BIT_OR, BOP_BIT_XOR, BOP_BIT_AND, BOP_SHL,
    BOP_SHR, BOP_USHR, BOP_GE];
  const r = rng(11);
  const pick = () => all[Math.floor(r() * all.length)];
  let n = 0;
  for (const sub of subs) {
    const pairs = [];
    for (let i = 0; i < 40000; i++) pairs.push([pick(), pick()]);
    // every edge interval against the shift counts that matter and TOP
    for (const a of all.slice(0, 600)) for (const c of [0, 1, 5, 31, 32, 33, -1, 2 ** 40]) pairs.push([a, { lo: c, hi: c }], [a, null]);
    for (const [a, b] of pairs) {
      assert.deepEqual(norm(binopRange(sub, gen(a), gen(b))), norm(reference.binop(sub, a, b)),
        `sub ${sub} ${JSON.stringify(a)} ${JSON.stringify(b)}`);
      n++;
    }
  }
  for (const sub of [UOP_NEG, UOP_BIT_NOT, UOP_POS, UOP_NOT]) {
    for (const a of all) assert.deepEqual(norm(unopRange(sub, gen(a))), norm(reference.unop(sub, a)), `unop ${sub} ${JSON.stringify(a)}`);
  }
  assert.ok(n > 500000);
});

test("strictEqSense pins strict.eq's sub-operations to hir/schema.ts BOP_EQ / BOP_NE", () => {
  assert.equal(strictEqSense(BOP_EQ), true);
  assert.equal(strictEqSense(BOP_NE), false);
  for (let sub = 0; sub < 32; sub++) if (sub !== BOP_EQ && sub !== BOP_NE) assert.equal(strictEqSense(sub), undefined);
});

test("rounded endpoints cannot enter exactRange and saturation only admits unit steps", () => {
  const limit = 2 ** 53;
  const point = n => ({ lo: n, hi: n });
  for (const a of EDGES) for (const b of EDGES) {
    const x = BigInt(a), y = BigInt(b);
    for (const [op, z] of [[BOP_ADD, x + y], [BOP_SUB, x - y], [BOP_MUL, x * y]]) {
      const negativeZero = op === BOP_MUL && Object.is(a * b, -0);
      const safe = -BigInt(limit) < z && z < BigInt(limit);
      assert.deepEqual(binopRange(op, point(a), point(b)), safe && !negativeZero ? point(Number(z)) : undefined);
      const unit = (op === BOP_ADD && Math.abs(a) === 1) || (op !== BOP_MUL && Math.abs(b) === 1);
      assert.deepEqual(saturatedRange(op, point(a), point(b)), unit ? point(Number(z)) : undefined);
    }
  }
});

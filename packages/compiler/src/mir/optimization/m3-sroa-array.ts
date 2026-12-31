// Scalar-replace a literal array when every use is an immutable projection.
import { joinF64, splitF64 } from "../../hir/tree/ops.ts";
import { BOP_EQ } from "../../hir/schema.ts";
import { DECL_FUNC } from "../../hir/tree/segment.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import type { MirBody, MirModule } from "../ir/body.ts";
import { computeUseCounts } from "../analysis/derived.ts";
import { arrayStorage } from "../legalization/m4-legalize-rep.ts";
import {
  IN_STR_CODE_UNITS, CALLC_THIS, OP_CALL_CLOSURE, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_INTRINSIC, MTY_BOOLEAN, MTY_INT, MTY_NUMBER, MTY_UNDEFINED, MTY_UNKNOWN, OP_CONST_UNDEF, OP_STRICT_EQ, T_BR, T_JUMP, VK_BLOCK_PARAM, packWord0, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_CONST_NUM, REP_F64, VK_INST,
} from "../ir/ops.ts";
import type { AllocationFates } from "../analysis/escape-report.ts";
import type { ProgramView } from "../ir/program-view.ts";
import type { ProvenNarrow } from "../facts/release-facts.ts";
import { funcThisTypeOf, repOfType } from "../ir/type-class.ts";
import { readAs } from "./read-as.ts";

/** Tells of a value whether it can only be a closure made in `body` whose function has no `this` parameter: its thunk ignores
 *  this_val (m5-thunks). The result of an inlined call is still a block parameter here, so all that reaches one is looked at. */
export function receiverIgnored(view: ProgramView, mod: MirModule, body: MirBody): (v: number) => boolean {
  let incoming: Map<number, number[]> | undefined;
  const sources = (param: number): readonly number[] => {
    if (incoming === undefined) {
      incoming = new Map();
      for (const b of body.blockOrder()) for (const e of body.edges(b)) body.blockParams(e.target).forEach((p, k) => {
        const list = incoming!.get(p);
        if (list === undefined) incoming!.set(p, [e.args[k]!]);
        else list.push(e.args[k]!);
      });
    }
    return body.handlerBlocks().has(body.valueDef(param)) ? [] : incoming.get(param) ?? [];
  };
  const ignores = (v: number, seen: Set<number>): boolean => {
    const x = body.stripWiden(v, () => true);
    if (body.valueKind(x) === VK_BLOCK_PARAM) {
      if (seen.has(x)) return true; // around a loop: the other sources decide
      seen.add(x);
      const from = sources(x);
      return from.length > 0 && from.every(s => ignores(s, seen));
    }
    if (body.valueKind(x) !== VK_INST) return false;
    const make = body.valueDef(x);
    if (body.op(make) !== OP_CLOSURE_MAKE && body.op(make) !== OP_CLOSURE_STATIC) return false;
    const decl = view.decl(view.canonical(mod.def(body.a(make))));
    return decl?.kind === DECL_FUNC && funcThisTypeOf(view.types, decl.type) === 0;
  };
  return v => ignores(v, new Set());
}

export function scalarReplaceArrays(body: MirBody, view: ProgramView, narrowOf: () => ProvenNarrow, fates?: AllocationFates, receiverUnused: (elem: number) => boolean = () => false): number {
  const uses = computeUseCounts(body);
  let facts: ProvenNarrow | undefined;
  const narrow: ProvenNarrow = (v) => (facts ??= narrowOf())(v);
  const unboxedNumber = (v: number): boolean => narrow(v) && repOfType(view.types, body.valueType(v)) === REP_F64;
  const arrays = new Map<number, { elems: number[]; length: number; reads: { result: number; index?: number; key?: number }[]; calls: number[] }>();
  for (const block of body.blockOrder()) {
    for (const i of body.instsOf(block)) {
      if (body.op(i) !== OP_ARR_NEW) continue;
      const elems = body.listOperands(i);
      // Removing a numeric allocation must preserve checked element unboxing.
      if (arrayStorage(view, body.a(i)).rep === REP_F64 &&
          !elems.every(unboxedNumber)) continue;
      arrays.set(body.result(i), { elems, length: body.literalLength(i) || elems.length, reads: [], calls: [] });
    }
  }
  if (arrays.size === 0) return 0;
  for (const block of body.blockOrder()) {
    for (const i of body.instsOf(block)) {
      const op = body.op(i);
      if (op === OP_CALL_CLOSURE && body.subop(i) === CALLC_THIS) {
        // `a[k]()` passes the array as `this`. That is no use of it when no element looks at its `this`.
        const self = body.listOperands(i)[0]!, candidate = arrays.get(self);
        const get = candidate && body.stripWiden(body.a(i), () => true, true);
        if (get !== undefined && body.valueKind(get) === VK_INST && body.op(body.valueDef(get)) === OP_ARR_GET &&
            body.resolve(body.a(body.valueDef(get))) === self && candidate!.elems.every(receiverUnused)) candidate!.calls.push(i);
        continue;
      }
      const len = op === OP_ARR_LEN;
      const codes = op === OP_INTRINSIC && intrinsicInfo(body.a(i))?.name === "str.fromCodes";
      if (!len && !codes && op !== OP_ARR_GET) continue;
      const [array, key, end] = body.valueOperands(i);
      const candidate = arrays.get(array!);
      if (!candidate) continue;
      const result = body.result(i);
      if (result < 0) continue;
      if (codes) {
        // Only replace the whole [0, array.length) slice. All uses must
        // still pass the immutable projection check below. Bound the stack
        // buffer and conversion code, and keep boxed coercions in the runtime.
        const start = key;
        const elems = candidate.elems;
        if (elems.length === 0 || elems.length > 4 ||
            !elems.every(unboxedNumber)) continue;
        if (body.valueKind(start!) !== VK_INST || body.valueKind(end!) !== VK_INST) continue;
        const lo = body.valueDef(start!), hi = body.valueDef(end!);
        if (body.op(lo) === OP_CONST_NUM && joinF64(body.a(lo), body.b(lo)) === 0 &&
            body.op(hi) === OP_ARR_LEN && body.resolve(body.a(hi)) === array)
          candidate.reads.push({ result });
      } else if (len) candidate.reads.push({ result });
      else if (key !== undefined) {
        const def = body.valueDef(key);
        if (body.valueKind(key) !== VK_INST || body.op(def) !== OP_CONST_NUM) {
          const keyType = body.valueType(key);
          // Inlining can copy an index already narrowed in the callee.
          if (candidate.length <= 4 && narrow(key) && (keyType === MTY_INT || repOfType(view.types, keyType) === REP_F64))
            candidate.reads.push({ result, key });
          continue;
        }
        const index = joinF64(body.a(def), body.b(def));
        if (Number.isInteger(index) && index >= 0 && index < candidate.length)
          candidate.reads.push({ result, index });
      }
    }
  }
  let removed = 0;
  for (const [array, { elems, length, reads, calls }] of arrays) {
    if ((uses.get(array) ?? 0) !== reads.length + calls.length) continue;
    for (const i of calls) {
      const args = body.listOperands(i).slice(1);
      body.setOp(i, OP_CALL_CLOSURE, 0);
      body.setB(i, body.allocExtra([args.length, ...args]));
    }
    for (const read of reads) {
      const i = body.valueDef(read.result);
      if (body.op(i) === OP_INTRINSIC) {
        // The only admitted intrinsic projection is the full code-unit slice.
        body.setA(i, IN_STR_CODE_UNITS);
        body.setB(i, body.allocExtra([elems.length, ...elems.map(v => body.resolve(v))]));
      } else if (read.key !== undefined) {
        projectDynamic(view, body, i, read.key, elems);
      } else if (read.index === undefined) {
        const bits = splitF64(length);
        body.setOp(i, OP_CONST_NUM, 0);
        body.setA(i, bits.lo);
        body.setB(i, bits.hi);
      } else {
        let elem: number;
        if (elems.length === 0) {
          const bits = body.literalBits(body.valueDef(array), read.index);
          elem = body.newValue(VK_INST, MTY_NUMBER, -1);
          body.insertInstBefore(body.instBlock(i), i, OP_CONST_NUM, elem, bits.lo, bits.hi, body.instSites.get(i));
        } else elem = body.resolve(elems[read.index]!);
        const t = body.valueType(read.result);
        if (body.valueType(elem) === t) {
          body.makeAlias(body.result(i), elem);
          body.removeInst(i);
        } else {
          readAs(view, body, body.instBlock(i), i, body.result(i), elem, body.instSites.get(i));
          body.removeInst(i);
        }
      }
    }
    fates?.scalarReplaced(array);
    body.removeInst(body.valueDef(array));
    removed++;
  }
  return removed;
}

// A bounded literal with a variable numeric index needs only equality tests. The
// default edge returns undefined for fractional, negative, NaN and out-of-range keys.
function projectDynamic(view: ProgramView, body: MirBody, i: number, operand: number, elems: readonly number[]): void {
  // Earlier projections in this pass may have turned the key or an element into an alias.
  const key = body.resolve(operand);
  const indexType = body.valueType(key) === MTY_INT ? MTY_INT : MTY_NUMBER;
  let block = body.instBlock(i);
  const tail = body.splitAfter(i);
  const r = body.result(i);
  body.removeInst(i);
  const element = body.newValue(VK_BLOCK_PARAM, MTY_UNKNOWN, tail);
  body.setBlockParams(tail, [element]);
  readAs(view, body, tail, body.firstInst(tail), r, element, body.instSites.get(i));
  for (let k = 0; k < elems.length; k++) {
    const bits = splitF64(k);
    const index = body.emitValue(block, packWord0(OP_CONST_NUM), indexType, bits.lo, bits.hi);
    const eq = body.emitValue(block, packWord0(OP_STRICT_EQ, BOP_EQ), MTY_BOOLEAN, key, index);
    const next = body.newBlockLike(block);
    body.setTerm(block, T_BR, eq, body.encodeEdge({ target: tail, args: [body.resolve(elems[k]!)] }), body.encodeEdge({ target: next, args: [] }));
    block = next;
  }
  const undef = body.emitValue(block, packWord0(OP_CONST_UNDEF), MTY_UNDEFINED, 0, 0);
  body.setTerm(block, T_JUMP, -1, body.encodeEdge({ target: tail, args: [undef] }), -1);
}

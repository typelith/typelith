// Trace the inlined byte access checks along their successful path. Every
// conditional edge must be implied by a guard below. Unrecognized operations,
// values unavailable at entry, and observable calls keep the original loop.
import type { FuncEmitter } from "./m5-function.ts";
import { atomsOf } from "./m5-type-check.ts";
import { BYTES_SHARED, byteLength, bytePointer, sourceTag } from "../ir/m5-registry.ts";
import { BYTES_DETACHED } from "../ir/m5-abi.gen.ts";
import { BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_GE, BOP_GT, BOP_LT, BOP_MUL, BOP_NE } from "../../hir/schema.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import { dominates, type CfgInfo } from "../../mir/analysis/derived.ts";
import { intrinsicInfo } from "../../mir/lowering/intrinsics.ts";
import {
  OP_BOOL_NOT, OP_CONST_NUM, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_INTRINSIC, OP_NUM_BINOP, OP_NUM_CMP, OP_REP_BOX,
  OP_REP_CONV, OP_REP_UNBOX, OP_STRICT_EQ, OP_TRUTHY, REP_F64, REP_I32, REP_I64, REP_REF, REP_VALUE,
  T_BR, T_JUMP, VK_BLOCK_PARAM, VK_INST, VK_PARAM, F_PROVEN,
} from "../../mir/ir/ops.ts";

type Fact = "index" | "false" | "next" | "acc" | "sum" | "wrapped" | "byte" | "xor" | "masked" |
  { readonly kind: "word" | "address" | "end" | "storage" | "length"; readonly id: number };
interface Access { storage: number; checked: number; offset: number }

export function byteLoop(fe: FuncEmitter, cfg: CfgInfo, pre: number): string[] | undefined {
  const body = fe.body, cg = fe.cg;
  if (body.termOp(pre) !== T_JUMP || cg.codec.narrow) return;
  const entry = body.edges(pre)[0]!, h = entry.target;
  if (entry.args.length !== 2 || body.termOp(h) !== T_BR) return;
  const head = fe.instsOf(h);
  if (head.length !== 2 || body.op(head[0]!) !== OP_NUM_CMP || body.subop(head[0]!) !== BOP_LT ||
      body.op(head[1]!) !== OP_BOOL_NOT || body.resolve(body.a(head[1]!)) !== body.result(head[0]!) ||
      body.resolve(body.termVal(h)) !== body.result(head[1]!)) return;
  const [index, acc] = body.blockParams(h) as [number, number];
  const n = body.resolve(body.b(head[0]!)), floating = body.valueRep(acc) === REP_F64;
  if (body.resolve(body.a(head[0]!)) !== index || body.valueRep(index) !== REP_I64 || body.valueRep(n) !== REP_I64 ||
      (!floating && body.valueRep(acc) !== REP_I64)) return;
  const external = (v: number, rep: number): boolean => {
    if (body.valueRep(v) !== rep) return false;
    const kind = body.valueKind(v), d = body.valueDef(v);
    return kind === VK_PARAM || (kind === VK_INST && dominates(cfg, body.instBlock(d), pre)) ||
      (kind === VK_BLOCK_PARAM && dominates(cfg, d, pre));
  };
  if (dominates(cfg, h, pre) || !external(n, REP_I64)) return;
  const literal = (v: number, x: number): boolean => {
    if (body.valueKind(v) !== VK_INST) return false;
    const i = body.valueDef(v);
    return body.op(i) === OP_CONST_NUM && joinF64(body.a(i), body.b(i)) === x;
  };
  const facts = new Map<number, Fact>([[index, "index"], [acc, "acc"]]); // detour-ok: local SSA trace, never published to MIR
  const read = (v: number) => facts.get(body.resolve(v));
  let added = false;
  let mask = -1, result: Fact | undefined;
  let load: Access | undefined, store: Access | undefined;
  let pending: { offset: number; checked: number } | undefined;
  const lengths: number[] = []; // detour-ok: preheader bounds accumulated on this one trace
  let edge = body.edges(h)[1]!;
  for (let depth = 0; edge.target !== h; depth++) {
    const b = edge.target;
    if (depth >= 32 || !dominates(cfg, h, b) || (body.termOp(b) !== T_BR && body.termOp(b) !== T_JUMP)) return;
    const params = body.blockParams(b);
    for (let k = 0; k < params.length; k++) {
      const arg = read(edge.args[k]!);
      if (!arg) return;
      facts.set(params[k]!, arg);
    }
    for (const i of fe.instsOf(b)) {
      const op = body.op(i), r = body.result(i), sub = body.subop(i);
      if (op === OP_CONST_UNDEF) continue; // discarded return value of bytes.store8
      result = undefined;
      if (op === OP_INTRINSIC) {
        const name = intrinsicInfo(body.a(i))?.name;
        const args = body.listOperands(i);
        if (!args.length) return;
        const storage = body.resolve(args[0]!);
        if (name === "bytes.len") {
          const ref = read(storage);
          if (typeof ref !== "object" || ref.kind !== "storage") return;
          result = { kind: "length", id: ref.id };
        } else {
          if (!pending || args.length < 2 || !external(storage, REP_REF)) return;
          const at = read(args[1]!);
          if (typeof at !== "object" || at.kind !== "address" || at.id !== pending.offset) return;
          if (name === "bytes.loadU8" && !load && body.valueRep(r) === REP_I64) {
            load = { storage, ...pending };
            result = "byte";
          } else if (name === "bytes.store8" && load && !store && args.length === 3 && read(args[2]!) === "masked") {
            store = { storage, ...pending };
          } else return;
          pending = undefined;
        }
      } else if (op === OP_NUM_BINOP || op === OP_NUM_CMP || op === OP_STRICT_EQ) {
        const x = body.resolve(body.a(i)), y = body.resolve(body.b(i)), a = read(x), z = read(y);
        if (op === OP_STRICT_EQ) {
          if (sub !== BOP_NE || a !== "index" || z !== "index") return;
          result = "false";
        } else if (op === OP_NUM_CMP) {
          if (sub === BOP_GE && a === "index" && typeof z === "object" && z.kind === "word") lengths.push(z.id);
          else if (sub === BOP_GT && typeof a === "object" && a.kind === "end" && typeof z === "object" && z.kind === "length" && !pending)
            pending = { offset: a.id, checked: z.id };
          else if (sub !== BOP_LT || !literal(y, 0) || (a !== "index" && !(typeof a === "object" && a.kind === "address"))) return;
          result = "false";
        } else if (sub === BOP_BIT_OR && literal(y, 0) && (a === "index" || a === "sum")) result = a === "sum" ? "wrapped" : a;
        else if (sub === BOP_MUL && a === "index" && literal(y, 1)) result = a;
        else if (sub === BOP_ADD && a === "index" && literal(y, 1)) result = "next";
        else if (sub === BOP_ADD && typeof a === "object" && a.kind === "word" && z === "index") result = { kind: "address", id: a.id };
        else if (sub === BOP_ADD && typeof a === "object" && a.kind === "address" && literal(y, 1)) result = { kind: "end", id: a.id };
        else if (sub === BOP_BIT_XOR && a === "byte" && external(y, REP_I64) && mask < 0 && !added) { mask = y; result = "xor"; }
        else if (sub === BOP_BIT_AND && a === "xor" && literal(y, 255)) result = "masked";
        else if (sub === BOP_ADD && a === "acc" && (z === "byte" || z === "masked")) {
          if (z === "byte" && mask >= 0) return;
          added = true;
          result = "sum";
        } else return;
      } else if (op === OP_REP_CONV || op === OP_REP_BOX || op === OP_REP_UNBOX || op === OP_TRUTHY || op === OP_CONVERT_CHECK) {
        const x = body.resolve(body.a(i)), fact = read(x);
        if (op === OP_REP_CONV && external(x, REP_I32) && body.valueRep(r) === REP_I64) result = { kind: "word", id: x };
        else if (op === OP_REP_UNBOX && external(x, REP_VALUE) && (body.flags(i) & F_PROVEN) && body.valueRep(r) === REP_REF)
          result = { kind: "storage", id: x };
        else if (op === OP_TRUTHY && fact === "false") result = fact;
        else if (fact === "byte" || fact === "masked") {
          if (op === OP_REP_CONV && body.valueRep(r) === REP_F64 || op === OP_REP_BOX && body.valueRep(x) === REP_F64 ||
              op === OP_CONVERT_CHECK && atomsOf(fe.view.types, body.valueType(r)).num && body.valueRep(r) === REP_F64) result = fact;
          else return;
        } else return;
      } else return;
      if (r >= 0) {
        if (!result) return;
        facts.set(r, result);
      }
    }
    const branch = body.termOp(b) === T_BR;
    if (branch && read(body.termVal(b)) !== "false") return;
    edge = body.edges(b)[branch ? 1 : 0]!;
  }
  if (!load || pending || read(edge.args[0]!) !== "next" || read(edge.args[1]!) !== "wrapped" || (mask >= 0) !== !!store) return;
  return emitBytes(fe, entry.args, n, floating, lengths, load, mask, store);
}

// The reduction is explicitly wrapped by |0 on every back edge. Guard the
// initial accumulator before lowering the sum to modular i32 arithmetic.
function emitBytes(fe: FuncEmitter, args: readonly number[], limit: number, floating: boolean, lengths: number[],
  load: Access, mask: number, store?: Access): string[] {
  const cg = fe.cg, n = fe.val(limit), seed = fe.val(args[1]!), start = fe.val(args[0]!);
  const initial = cg.assign(floating ? `freeze i32 ${cg.assign(`fptosi double ${seed} to i32`)}` : `trunc i64 ${seed} to i32`);
  const widen = (x: string) => cg.assign(floating ? `sitofp i32 ${x} to double` : `sext i32 ${x} to i64`);
  const exact = cg.assign(`${floating ? "fcmp oeq double" : "icmp eq i64"} ${seed}, ${widen(initial)}`);
  let valid = cg.assign(`and i1 ${exact}, ${cg.nonemptyPrefix(start, n)}`);
  const requireTest = (test: string): void => { valid = cg.assign(`and i1 ${valid}, ${cg.assign(test)}`); };
  requireTest(`icmp ule i64 ${n}, 2147483647`);
  for (const length of lengths) {
    const l = fe.val(length);
    requireTest(`icmp sge i32 ${l}, 0`);
    requireTest(`icmp ule i64 ${n}, ${cg.assign(`zext i32 ${l} to i64`)}`);
  }
  const accesses = store ? [load, store] : [load];
  for (const a of accesses) {
    const ptr = fe.val(a.storage);
    requireTest(`icmp ne ptr ${ptr}, null`);
    requireTest(`icmp eq i64 ${fe.val(a.checked)}, ${cg.assign(`ptrtoint ptr ${ptr} to i64`)}`);
  }
  const check = cg.newLabel("viewBounds"), slow = cg.newLabel("viewSlow"), done = cg.newLabel("viewDone");
  cg.enterIf(valid, check, slow);
  valid = "true";
  const offsets = accesses.map(a => {
    const ptr = fe.val(a.storage), tag = sourceTag(cg, ptr);
    requireTest(`icmp ne i32 ${tag}, ${BYTES_SHARED}`);
    requireTest(`icmp ne i32 ${tag}, ${BYTES_DETACHED}`);
    const offset = fe.val(a.offset);
    requireTest(`icmp sge i32 ${offset}, 0`);
    const base = cg.assign(`zext i32 ${offset} to i64`);
    const end = cg.assign(`add nuw i64 ${base}, ${n}`);
    requireTest(`icmp ule i64 ${end}, ${byteLength(cg, ptr)}`);
    return base;
  });
  const setup = cg.newLabel("viewData"), hot = cg.newLabel("privateBytes"), finish = cg.newLabel("viewFinish");
  cg.enterIf(valid, setup, slow);
  const src = bytePointer(cg, fe.val(load.storage), offsets[0]!);
  const dst = store && bytePointer(cg, fe.val(store.storage), offsets[1]!);
  const bits = store && cg.assign(`trunc i64 ${fe.val(mask)} to i8`);
  cg.continueAt(hot);
  const next = cg.tmp(), sum = cg.tmp();
  const k = cg.assign(`phi i64 [ 0, %${setup} ], [ ${next}, %${hot} ]`);
  const partial = cg.assign(`phi i32 [ ${initial}, %${setup} ], [ ${sum}, %${hot} ]`);
  const p = cg.assign(`getelementptr inbounds i8, ptr ${src}, i64 ${k}`);
  let byte = cg.assign(`load i8, ptr ${p}, align 1`);
  if (dst) {
    byte = cg.assign(`xor i8 ${byte}, ${bits}`);
    const q = cg.assign(`getelementptr inbounds i8, ptr ${dst}, i64 ${k}`);
    cg.line(`store i8 ${byte}, ptr ${q}, align 1`);
  }
  cg.line(`${sum} = add i32 ${partial}, ${cg.assign(`zext i8 ${byte} to i32`)}`);
  cg.line(`${next} = add nuw i64 ${k}, 1`);
  cg.line(`br i1 ${cg.assign(`icmp ult i64 ${next}, ${n}`)}, label %${hot}, label %${finish}`);
  cg.startLabel(finish);
  const final = widen(sum);
  cg.line(`br label %${done}`);
  cg.startLabel(slow);
  cg.continueAt(done);
  return [cg.assign(`phi i64 [ ${start}, %${slow} ], [ ${n}, %${finish} ]`),
    cg.assign(`phi ${floating ? "double" : "i64"} [ ${seed}, %${slow} ], [ ${final}, %${finish} ]`)];
}

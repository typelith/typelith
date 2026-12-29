// Version a counted arithmetic reduction after legalization. Match the whole
// cycle, including the optional second length test of inlined Array.reduce.
// A failed guard enters the unchanged general loop with its original values.
// Success re-enters the header at i == length, preserving all exit uses.
import { dominates, type CfgInfo } from "../../mir/analysis/derived.ts";
import type { FuncEmitter } from "./m5-function.ts";
import { atomsOf } from "./m5-type-check.ts";
import { TYPE_NUMBER_ARRAY } from "../ir/m5-abi.gen.ts";
import { BOP_ADD, BOP_LT, BOP_MUL, BOP_SUB } from "../../hir/schema.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import {
  OP_ARR_SET, OP_ARR_GET, OP_ARR_LEN, OP_BOOL_NOT, OP_CONST_NUM, OP_CONVERT_CHECK, OP_NUM_BINOP, OP_NUM_CMP,
  OP_REP_CONV, OP_REP_BOX, OP_REP_UNBOX, OP_TRUTHY, REP_F64, REP_I64, REP_VALUE, T_BR, T_JUMP, VK_INST,
} from "../../mir/ir/ops.ts";

export function numberArrayLoop(fe: FuncEmitter, cfg: CfgInfo, pre: number): string[] | undefined {
  const body = fe.body, cg = fe.cg;
  if (body.termOp(pre) !== T_JUMP || cg.codec.narrow) return;
  const entry = body.edges(pre)[0]!;
  const h = entry.target;
  const store = entry.args.length === 1;
  if ((!store && entry.args.length !== 2) || body.termOp(h) !== T_BR) return;
  const params = body.blockParams(h), index = params[0]!, sum = store ? -1 : params[1]!;
  if (body.valueRep(index) !== REP_I64) return;
  const def = (v: number): number => {
    const u = body.resolve(v);
    return body.valueKind(u) === VK_INST ? body.valueDef(u) : -1;
  };
  const constant = (v: number, n: number): boolean => {
    const d = def(v);
    return d >= 0 && body.op(d) === OP_CONST_NUM && joinF64(body.a(d), body.b(d)) === n;
  };
  if (dominates(cfg, h, pre)) return;
  const boxed = !store && body.valueRep(sum) === REP_VALUE;
  let seed = store ? -1 : entry.args[1]!;
  if (boxed) {
    const d = def(seed);
    if (d < 0 || body.op(d) !== OP_REP_BOX) return;
    seed = body.resolve(body.a(d));
  }
  if (!store && body.valueRep(seed) !== REP_F64) return;
  const header = [...fe.instsOf(h)];
  const compare = (i: number): boolean => body.op(i) === OP_NUM_CMP && body.subop(i) === BOP_LT && body.resolve(body.a(i)) === index;
  const negates = (b: number, i: number, v: number): boolean => body.op(i) === OP_BOOL_NOT &&
    body.resolve(body.a(i)) === v && body.resolve(body.termVal(b)) === body.result(i);
  let latch: number;
  let array: number;
  let limit = -1;
  // M4 can materialize exit arguments after the comparison. A pure
  // integer-to-double conversion will still run on the final header visit.
  if (header.length === 4 && body.op(header[3]!) === OP_REP_CONV &&
      body.valueRep(body.resolve(body.a(header[3]!))) === REP_I64 && body.valueRep(body.result(header[3]!)) === REP_F64)
    header.pop();
  if (header.length === 3) {
    const [len, cmp, neg] = header as [number, number, number];
    if (body.op(len) !== OP_ARR_LEN || !compare(cmp) || body.resolve(body.b(cmp)) !== body.result(len) ||
        !negates(h, neg, body.result(cmp))) return;
    array = body.resolve(body.a(len));
    latch = body.edges(h)[1]!.target;
  } else if (!store && header.length === 1 && compare(header[0]!) && body.resolve(body.termVal(h)) === body.result(header[0]!)) {
    limit = body.resolve(body.b(header[0]!));
    const len = def(limit);
    if (len < 0 || body.op(len) !== OP_ARR_LEN || body.valueRep(limit) !== REP_I64) return;
    array = body.resolve(body.a(len));
    const [yes, no] = body.edges(h);
    const test = yes!.target, merge = no!.target;
    const check = fe.instsOf(test), join = fe.instsOf(merge);
    if (body.termOp(test) !== T_JUMP || body.termOp(merge) !== T_BR || check.length !== 2 || join.length !== 2 ||
        body.blockParams(test).length || body.blockParams(merge).length !== 1 || body.op(check[0]!) !== OP_ARR_LEN ||
        body.resolve(body.a(check[0]!)) !== array || !compare(check[1]!) || body.resolve(body.b(check[1]!)) !== body.result(check[0]!)) return;
    const pass = body.edges(test)[0]!;
    if (pass.target !== merge || body.resolve(pass.args[0]!) !== body.result(check[1]!) ||
        body.resolve(no!.args[0]!) !== body.termVal(h) || body.op(join[0]!) !== OP_TRUTHY ||
        body.resolve(body.a(join[0]!)) !== body.blockParams(merge)[0] || !negates(merge, join[1]!, body.result(join[0]!))) return;
    latch = body.edges(merge)[1]!.target;
  } else return;
  if (body.termOp(latch) !== T_JUMP || body.blockParams(latch).length) return;
  const edge = body.edges(latch)[0]!;
  if (edge.target !== h) return;
  const ops = fe.instsOf(latch);
  if (ops.length < 4) return;
  const get = ops[0]!, step = ops[ops.length - 1]!;
  if (body.op(get) !== OP_ARR_GET || body.resolve(body.a(get)) !== array || body.resolve(body.b(get)) !== index ||
      body.op(step) !== OP_NUM_BINOP || body.subop(step) !== BOP_ADD || body.resolve(body.a(step)) !== index ||
      !constant(body.b(step), 1) || body.resolve(edge.args[0]!) !== body.result(step)) return;
  let scalar = -1, operation = "";
  if (store) {
    // xs[i] = xs[i] op invariant. No intervening calls, aliases or effects.
    if (ops.length !== 6) return;
    const unbox = ops[1]!, math = ops[2]!, box = ops[3]!, set = ops[4]!;
    // Indexed ! emits a type check instead of a representation unbox.
    // Only the dense number fast path proves a full number guard redundant.
    if (body.op(unbox) === OP_CONVERT_CHECK) {
      if (!atomsOf(fe.view.types, body.valueType(body.result(unbox))).num) return;
    } else if (body.op(unbox) !== OP_REP_UNBOX) return;
    if (body.resolve(body.a(unbox)) !== body.result(get) ||
        body.valueRep(body.result(unbox)) !== REP_F64 || body.op(math) !== OP_NUM_BINOP ||
        body.resolve(body.a(math)) !== body.result(unbox) || body.valueRep(body.result(math)) !== REP_F64 ||
        body.op(box) !== OP_REP_BOX || body.resolve(body.a(box)) !== body.result(math) ||
        body.op(set) !== OP_ARR_SET || body.resolve(body.a(set)) !== array ||
        body.resolve(body.fixOperand(set, 0)) !== index || body.resolve(body.fixOperand(set, 1)) !== body.result(box)) return;
    scalar = body.resolve(body.b(math));
    if (body.valueRep(scalar) !== REP_F64 || scalar === body.result(unbox)) return;
    const sub = body.subop(math);
    operation = sub === BOP_ADD ? "fadd" : sub === BOP_MUL ? "fmul" : sub === BOP_SUB ? "fsub" : "";
    if (!operation) return;
  } else {
    let item = body.result(get), acc = sum;
    for (let k = 1; k < ops.length - 1; k++) {
      const i = ops[k]!, op = body.op(i);
      if (op !== OP_REP_UNBOX && op !== OP_CONVERT_CHECK && op !== OP_NUM_BINOP && op !== OP_REP_BOX) return;
      const a = body.resolve(body.a(i)), r = body.result(i);
      if (op === OP_REP_UNBOX || op === OP_CONVERT_CHECK) {
        if (op === OP_CONVERT_CHECK) {
          const guard = atomsOf(fe.view.types, body.valueType(r));
          if (!guard.num && !guard.any) return;
        }
        if (body.valueRep(r) !== REP_F64 && body.valueRep(r) !== REP_VALUE) return;
        if (a === item) item = r;
        else if (a === acc) acc = r;
        else return;
      } else if (op === OP_NUM_BINOP && body.subop(i) === BOP_ADD && a === acc &&
                 body.resolve(body.b(i)) === item && body.valueRep(r) === REP_F64) {
        acc = r;
        item = -1;
      } else if (op === OP_REP_BOX && a === acc && item === -1) acc = r;
      else return;
    }
    if (item !== -1 || body.resolve(edge.args[1]!) !== acc) return;
  }
  const ptr = fe.val(array);
  const { len, cap, tid, flags } = cg.arrayHeader(ptr);
  const n = limit < 0 ? cg.assign(`zext i32 ${len} to i64`) : fe.val(limit);
  const numeric = cg.assign(`icmp eq i32 ${tid}, ${TYPE_NUMBER_ARRAY}`);
  const available = cg.assign(`icmp ule i64 ${n}, ${cg.assign(`zext i32 ${cap} to i64`)}`);
  const bounds = cg.assign(`icmp ule i64 ${n}, ${cg.assign(`zext i32 ${len} to i64`)}`);
  const initial = fe.val(entry.args[0]!);
  const valid = [cg.nonemptyPrefix(initial, n), available, bounds, cg.writable(flags)].reduce((x, y) => cg.assign(`and i1 ${x}, ${y}`), numeric);
  const start = cg.newLabel("reduceStart"), hot = cg.newLabel("reduceNumber"), done = cg.newLabel("reduceDone");
  const slow = cg.curLabel;
  cg.enterIf(valid, start, done);
  const data = cg.arrayData(ptr);
  cg.continueAt(hot);
  const next = cg.tmp(), total = cg.tmp();
  const k = cg.assign(`phi i64 [ 0, %${start} ], [ ${next}, %${hot} ]`);
  const partial = store ? "" : cg.assign(`phi double [ ${fe.val(seed)}, %${start} ], [ ${total}, %${hot} ]`);
  const p = cg.assign(`getelementptr inbounds double, ptr ${data}, i64 ${k}`);
  const x = cg.assign(`load double, ptr ${p}, align 8`);
  if (store) {
    const y = cg.assign(`${operation} double ${x}, ${fe.val(scalar)}`);
    const canonical = cg.assign(`bitcast i64 ${cg.canonicalNumberBits(y)} to double`);
    cg.line(`store double ${canonical}, ptr ${p}, align 8`);
  } else cg.line(`${total} = fadd double ${partial}, ${x}`);
  cg.line(`${next} = add nuw i64 ${k}, 1`);
  const more = cg.assign(`icmp ult i64 ${next}, ${n}`);
  const finish = cg.newLabel("reduceFinish");
  cg.line(`br i1 ${more}, label %${hot}, label %${finish}`);
  cg.startLabel(finish);
  const result = boxed ? cg.box(total, REP_F64) : total;
  cg.continueAt(done);
  const finalIndex = cg.assign(`phi i64 [ ${initial}, %${slow} ], [ ${n}, %${finish} ]`);
  if (store) return [finalIndex];
  return [finalIndex, cg.assign(`phi ${boxed ? "i64" : "double"} [ ${fe.val(entry.args[1]!)}, %${slow} ], [ ${result}, %${finish} ]`)];
}

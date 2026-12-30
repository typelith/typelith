// @typelith/compiler/emit: flat arguments of closure calls and packing of rest parameters:
//   - indirect calls (`call.closure`) and method calls (`send.table`) lay arguments flat in argv[0..argc); calls with spread (CALLC_SPREAD /
//     SEND_SPREAD) flatten the last array argument into argv (emitFlatArgv);
//   - the callee's closure adapter entry (`@lith_cthunk`) packs argv[r..argc) into an array / tuple by its declared rest parameter (emitPackRest); the direct entry still takes
//     the pack; a dispatch adapter entry that hits an implementation with a rest parameter packs once too.
// Elements are checked by the rest element type (R1 / R1', emitTypeCheckAndUnbox), and the array storage kind is that of array literals (arrayStorage).

import { arrayStorage } from "../../mir/legalization/m4-legalize-rep.ts";
import { BIRTH_REGISTER_ZCT, MTY_UNKNOWN, REP_VALUE } from "../../mir/ir/ops.ts";
import type { ProgramView } from "../../mir/ir/program-view.ts";
import { arrayElemOf } from "../../mir/ir/type-class.ts";
import { entryOf } from "../../hir/types/subtype.gen.ts";
import { TUP_OPT, TUP_REST, TY_TUPLE } from "../../hir/types/types.ts";
import type { CodeGen } from "./m5-codegen.ts";
import { RAISE_RANGE_ERROR, RAISE_TYPE_ERROR } from "../ir/m5-support.ts";
import { CG_ARRAY_GET } from "../ir/m5-mangle.ts";
import { STATUS_OK } from "../ir/m5-abi.gen.ts";
import { argumentType, emitTypeCheckAndUnbox } from "./m5-type-check.ts";

/**
 * Flat argv: `fixed` (i64 Value texts) followed by all elements of array `arr` (i64 Value, must be an array). Returns the argv pointer and count (i32), and the stack position
 * to pass to llvm.stackrestore after the call (dynamic alloca, emitStackRestore). TypeError if not an array. The count has no fixed limit (like V8, only the stack):
 * RangeError if it does not fit the remaining thread stack (the stack_limit of the isolate ABI header, the one function entries check). The alloca stays on the stack, so conservative scanning sees the arguments.
 */
export function emitFlatArgv(cg: CodeGen, fixed: readonly string[], arr: string): { readonly argv: string; readonly argc: string; readonly stack: string } {
  const isArr = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_value_is_array")}(${cg.codec.word} ${arr})`);
  cg.guard(isArr);
  const [ap, len, n, stack, buf] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
  cg.line(`${ap} = inttoptr ${cg.codec.word} ${arr} to ptr`);
  cg.line(`${len} = call i32 ${cg.unit.useRt("lithrt_array_length")}(ptr ${cg.heap()}, ptr ${ap})`);
  cg.line(`${stack} = call ptr ${cg.unit.useExternFn("llvm.stacksave.p0", "ptr", [])}()`);
  // i64 throughout: on a 32-bit target the size of a huge array does not fit a word
  const lp = cg.assign(`getelementptr inbounds i8, ptr %iso, ${cg.codec.word} ${cg.codec.layout.OFF_ISOLATE_STACK_LIMIT}`);
  const limit = cg.assign(`load ${cg.codec.word}, ptr ${lp}, align ${cg.codec.align}`);
  const wide = (v: string, type: string): string => type === "i64" ? v : cg.assign(`zext ${type} ${v} to i64`);
  const count = cg.assign(`add i64 ${wide(len, "i32")}, ${fixed.length}`);
  const bytes = cg.assign(`mul i64 ${count}, ${cg.codec.align}`);
  const end = cg.assign(`add i64 ${wide(limit, cg.codec.word)}, ${bytes}`);
  const sp = cg.assign(`ptrtoint ptr ${stack} to i64`);
  cg.guard(cg.assign(`icmp ult i64 ${end}, ${sp}`), RAISE_RANGE_ERROR, "RangeError: call stack exhausted by spread arguments");
  cg.line(`${n} = add i32 ${len}, ${fixed.length}`);
  cg.line(`${buf} = alloca ${cg.codec.word}, i32 ${n}, align ${cg.codec.align}`);
  fixed.forEach((v, k) => {
    const p = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr ${buf}, ${cg.codec.word} ${k}`);
    cg.line(`store ${cg.codec.word} ${v}, ptr ${p}, align ${cg.codec.align}`);
  });
  const start = cg.curLabel;
  const head = cg.newLabel("flat.head");
  const body = cg.newLabel("flat.body");
  const done = cg.newLabel("flat.done");
  cg.continueAt(head);
  const [j, more, jn] = [cg.tmp(), cg.tmp(), cg.tmp()];
  cg.line(`${j} = phi i32 [ 0, %${start} ], [ ${jn}, %${body} ]`);
  cg.line(`${more} = icmp ult i32 ${j}, ${len}`);
  cg.enterIf(more, body, done);
  const jd = cg.assign(`uitofp i32 ${j} to double`);
  const v = cg.assign(`call ${cg.codec.word} ${cg.unit.useExternFn(CG_ARRAY_GET, cg.codec.word, ["ptr", "ptr", "double"])}(ptr ${cg.heap()}, ptr ${ap}, double ${jd})`);
  const at = cg.assign(`add i32 ${j}, ${fixed.length}`);
  const p = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr ${buf}, i32 ${at}`);
  cg.line(`store ${cg.codec.word} ${v}, ptr ${p}, align ${cg.codec.align}`);
  cg.line(`${jn} = add i32 ${j}, 1`);
  cg.line(`br label %${head}`);
  cg.startLabel(done);
  return { argv: buf, argc: n, stack };
}

export function emitStackRestore(cg: CodeGen, stack: string): void {
  cg.line(`call void ${cg.unit.useExternFn("llvm.stackrestore.p0", "void", ["ptr"])}(ptr ${stack})`);
}

/**
 * The value of a rest parameter (type `restType`: array or tuple): argv[start..argc) (`argv` ptr, `argc` i32 text), an empty array if argc ≤ start. Elements are checked
 * by element type; tuples by the element type at each position, with extra positions (a type lie) taken as Value. Returns the ptr of the new array.
 */
export function emitPackRest(cg: CodeGen, view: ProgramView, restType: number, argv: string, argc: string, start: number): string {
  const tuple = entryOf(view.types, restType);
  // Tuples already use Value storage, including all-number tuples. Only an explicit TUP_REST constrains the tail.
  const storage = arrayStorage(view, restType);
  let tailType = tuple?.tag === TY_TUPLE ? MTY_UNKNOWN : arrayElemOf(view.types, restType) ?? 0;
  const [over, cnt, a] = [cg.tmp(), cg.tmp(), cg.tmp()];
  cg.line(`${over} = icmp ugt i32 ${argc}, ${start}`);
  const diff = cg.assign(`sub i32 ${argc}, ${start}`);
  cg.line(`${cnt} = select i1 ${over}, i32 ${diff}, i32 0`);
  if (tuple?.tag === TY_TUPLE) {
    let required = 0;
    for (const element of tuple.elements) {
      if (element.kind === TUP_OPT || element.kind === TUP_REST) break;
      required++;
    }
    if (required > 0) {
      const min = cg.assign(`icmp uge i32 ${cnt}, ${required}`);
      cg.guard(min, RAISE_TYPE_ERROR, "TypeError: too few arguments for tuple rest parameter");
    }
  }
  cg.line(`${a} = call ptr ${cg.unit.useRt("lithrt_array_new")}(ptr ${cg.heap()}, i32 ${storage.kind}, i32 ${cnt}, i32 ${BIRTH_REGISTER_ZCT})`);
  const allocated = cg.assign(`icmp ne ptr ${a}, null`);
  cg.guard(allocated, RAISE_RANGE_ERROR, "RangeError: rest array allocation failed");
  const load = (j: string): string => {
    const at = cg.assign(`add i32 ${j}, ${start}`);
    const p = cg.assign(`getelementptr inbounds ${cg.codec.word}, ptr ${argv}, i32 ${at}`);
    return cg.assign(`load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
  };
  const store = (j: string, v: string, type: number, optional = false): void => {
    if (storage.rep === REP_VALUE) {
      emitTypeCheckAndUnbox(cg, view.types, v, REP_VALUE, argumentType(view.types, type), REP_VALUE, optional, true);
      const st = cg.assign(`call i32 ${cg.unit.useRt("lithrt_array_set_value")}(ptr ${cg.heap()}, ptr ${a}, i32 ${j}, ${cg.codec.word} ${v})`);
      cg.terminalIf(cg.assign(`icmp ne i32 ${st}, ${STATUS_OK}`), "lith_trap_array_init", "array literal initialization failed");
      return;
    }
    const u = emitTypeCheckAndUnbox(cg, view.types, v, REP_VALUE, argumentType(view.types, type), storage.rep, optional);
    const data = cg.arrayData(a);
    const p = cg.assign(`getelementptr inbounds ${cg.codec.numberType}, ptr ${data}, i32 ${j}`);
    cg.line(`store ${cg.codec.numberType} ${u}, ptr ${p}, align ${cg.codec.align}`);
  };
  // Tuples: the leading positions are unrolled and checked by position; the rest (all of an array, extra positions of a tuple) go through the loop
  let from = 0;
  if (tuple?.tag === TY_TUPLE) {
    for (let k = 0; k < tuple.elements.length; k++) {
      const element = tuple.elements[k]!;
      if (element.kind === TUP_REST) {
        tailType = element.type;
        break;
      }
      from++;
      const has = cg.tmp();
      const yes = cg.newLabel("rest.el");
      const no = cg.newLabel("rest.next");
      cg.line(`${has} = icmp ugt i32 ${cnt}, ${k}`);
      cg.enterIf(has, yes, no);
      store(`${k}`, load(`${k}`), element.type, element.kind === TUP_OPT);
      cg.continueAt(no);
    }
  }
  const pre = cg.curLabel;
  const head = cg.newLabel("rest.head");
  const body = cg.newLabel("rest.body");
  const done = cg.newLabel("rest.done");
  cg.continueAt(head);
  const [j, more, jn] = [cg.tmp(), cg.tmp(), cg.tmp()];
  const bodyEnd = `${body}.end`;
  cg.line(`${j} = phi i32 [ ${from}, %${pre} ], [ ${jn}, %${bodyEnd} ]`);
  cg.line(`${more} = icmp ult i32 ${j}, ${cnt}`);
  cg.enterIf(more, body, done);
  store(j, load(j), tailType);
  cg.continueAt(bodyEnd);
  cg.line(`${jn} = add i32 ${j}, 1`);
  cg.line(`br label %${head}`);
  cg.startLabel(done);
  return a;
}

/** The k-th argument of flat argv (undefined when k ≥ count). */
export function argvAt(cg: CodeGen, argv: string, count: string, k: number): string {
  const [has, p, v, out] = [cg.tmp(), cg.tmp(), cg.tmp(), cg.tmp()];
  const ld = cg.newLabel("av.ld");
  const df = cg.newLabel("av.df");
  const join = cg.newLabel("av");
  cg.line(`${has} = icmp ugt i32 ${count}, ${k}`);
  cg.enterIf(has, ld, df);
  cg.line(`${p} = getelementptr inbounds ${cg.codec.word}, ptr ${argv}, ${cg.codec.word} ${k}`);
  cg.line(`${v} = load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
  cg.line(`br label %${join}`);
  cg.startLabel(df);
  cg.continueAt(join);
  cg.line(`${out} = phi ${cg.codec.word} [ ${v}, %${ld} ], [ ${cg.codec.undef}, %${df} ]`);
  return out;
}

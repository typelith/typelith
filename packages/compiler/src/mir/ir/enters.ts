// How a value enters a type that the source does not assert: an argument, a result, a stored value.
import type { MirBody } from "./body.ts";
import { MTY_UNKNOWN, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, REP_REF, VK_INST, packWord0 } from "./ops.ts";
import { guardsTuple, isArrayLike, repOfType, type TypeLookup } from "./type-class.ts";

/**
 * The value `v` enters type `t`: through convert.check, a tuple through its unboxing only (guardsTuple). A pointer that is not known to point to an
 * array is boxed for that, else nothing would be tested. The instructions go before `before` (-1: at the end of `block`), and the returned value is
 * `result` where the caller has made it.
 */
export function enters(types: TypeLookup, body: MirBody, t: number, v: number, block: number, before: number, site = -1, result = -1): number {
  const place = (op: number, type: number, from: number, to: number): number => {
    body.insertInstBefore(block, before, packWord0(op), to, from, type, site);
    return to;
  };
  const have = body.valueType(v), tuple = guardsTuple(types, t);
  const boxed = tuple && repOfType(types, have) === REP_REF && !isArrayLike(types, have) ? place(OP_CONVERT_WIDEN, MTY_UNKNOWN, v, body.newValue(VK_INST, MTY_UNKNOWN, -1)) : v;
  return place(tuple ? OP_CONVERT_WIDEN : OP_CONVERT_CHECK, t, boxed, result < 0 ? body.newValue(VK_INST, t, -1) : result);
}

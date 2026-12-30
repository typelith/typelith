// How a value enters a type that the source does not assert: an argument, a result, a stored value.
import type { MirBody } from "./body.ts";
import { MTY_UNKNOWN, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, REP_REF } from "./ops.ts";
import { guardsTuple, isArrayLike, repOfType, type TypeLookup } from "./type-class.ts";

/**
 * The value `v` enters type `t`: through convert.check, a tuple through its unboxing only (guardsTuple). A pointer that is not known to point to an
 * array is boxed for that, else nothing would be tested. `emit` places `op` with a result of `type`, in order, and returns the result.
 */
export function enters(types: TypeLookup, body: MirBody, t: number, v: number, emit: (op: number, type: number, v: number) => number): number {
  if (!guardsTuple(types, t)) return emit(OP_CONVERT_CHECK, t, v);
  const have = body.valueType(v);
  return emit(OP_CONVERT_WIDEN, t, repOfType(types, have) === REP_REF && !isArrayLike(types, have) ? emit(OP_CONVERT_WIDEN, MTY_UNKNOWN, v) : v);
}

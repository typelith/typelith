// A pass that replaces a read or a call by a value it found keeps the type the source gave the result. That type may be narrower than
// what is known of the value: the checker narrows by a type guard of the user, or takes a property to have the type of its last write.
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import type { MirBody } from "../ir/body.ts";
import { F_CHECK_AT_USE, MTY_UNKNOWN, OP_CONVERT_WIDEN, REP_REF, VK_INST, packWord0 } from "../ir/ops.ts";
import { subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { CLS_STRING, classOf, repOfType } from "../ir/type-class.ts";

/** Whether an unboxing to `want` could find nothing wrong with a value of type `have`. */
function unboxesAs(view: ProgramView, have: number, want: number): boolean {
  if (have === want || (have > 0 && want > 0 && isSubtypeOf(subtypeCtxOf(view), have, want))) return true;
  const cls = classOf(view.types, have);
  return cls === classOf(view.types, want) && repOfType(view.types, have) === repOfType(view.types, want) &&
    (cls === CLS_STRING || repOfType(view.types, have) !== REP_REF);
}

/**
 * Defines `result` as `v`, before the instruction `before` (-1: at the end of `block`). It keeps its type, and what the read or call
 * did stays: a type that `v` is not known to have is checked where the result is used, never here. For that the value is boxed first,
 * since an unboxed one counts as proven.
 */
export function readAs(view: ProgramView, body: MirBody, block: number, before: number, result: number, v: number, site: number): void {
  const type = body.valueType(result);
  let source = v;
  if (!unboxesAs(view, body.valueType(v), type)) {
    source = body.newValue(VK_INST, MTY_UNKNOWN, -1);
    body.insertInstBefore(block, before, packWord0(OP_CONVERT_WIDEN), source, v, MTY_UNKNOWN, site);
  }
  body.setValueKind(result, VK_INST);
  body.insertInstBefore(block, before, packWord0(OP_CONVERT_WIDEN, 0, F_CHECK_AT_USE), result, source, type, site);
}

// Calling convention shared by T4 optional member calls and explicit receivers of Function.prototype.
// callee, receiver and args are evaluated in order; bind keeps the original prefix here and T5 classifies it once.
import type { ExprId } from "../../../hir/ids.ts";

export interface Invocation {
  readonly callee: ExprId;
  readonly receiver: ExprId | undefined;
  readonly args: readonly ExprId[];
}

export function invocation(
  callee: ExprId, args: readonly ExprId[], applyArgs?: (array: ExprId | undefined) => ExprId[],
): Invocation {
  return { callee, receiver: args[0], args: applyArgs === undefined ? args.slice(1) : applyArgs(args[1]) };
}

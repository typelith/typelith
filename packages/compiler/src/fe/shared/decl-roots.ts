import { NO_NODE, type NodeId } from "../../hir/ids.ts";

export interface DeclExecRoots {
  readonly parameterInit: NodeId;
  readonly bodyNode: NodeId;
}

export function forEachDeclExecRoot(d: DeclExecRoots, visit: (root: NodeId, phase: "parameters" | "body") => void): void {
  if (d.parameterInit !== NO_NODE) visit(d.parameterInit, "parameters");
  if (d.bodyNode !== NO_NODE) visit(d.bodyNode, "body");
}

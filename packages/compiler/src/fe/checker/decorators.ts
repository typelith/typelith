// What a decorator refers to.
import { declarations, expression, kind, nodeName, parent, symbolAt, symbolName, text, type Checker, type Node } from "./checker.gen.ts";
import { K_Identifier, K_ModuleBlock, K_StringLiteral } from "./flags.gen.ts";
import { unalias } from "./nodes.ts";

/** A mark of the library: `internal` or `nonEnumerable` of lith:internal:core. */
export function isLibraryMark(c: Checker, d: Node, mark: "internal" | "nonEnumerable"): boolean {
  const x = expression(d);
  if (kind(x) !== K_Identifier) return false;
  const sym = unalias(c, symbolAt(c, x)), first = sym && symbolName(sym) === mark ? declarations(sym)[0] : undefined;
  if (first === undefined || kind(parent(first)) !== K_ModuleBlock) return false;
  const name = nodeName(parent(parent(first)));
  return kind(name) === K_StringLiteral && text(name) === "lith:internal:core";
}

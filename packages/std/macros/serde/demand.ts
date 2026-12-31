// The methods of a codec that are made, for the macros and for the tables of the browser (packages/web).
import { HK_PROP, NO_NODE, TK_CALL, TK_IDENT, TK_VAR_STMT, VAR_CONST, type NodeId, type TirReader } from "@typelith/compiler/macro-sdk";

/** A demand has a bit for each of them. */
export const codecMethods = ["decode", "safeDecode", "encode"];
export const ALL = (1 << codecMethods.length) - 1;

/**
 * The methods of a codec that the module calls: only those are made. A codec that is called at once, or a private constant of which nothing
 * but methods is called, shows them all; any other use needs the whole object.
 */
export function demandOf(reader: TirReader, site: NodeId): number {
  const called = (parent: NodeId, outer: NodeId): number => {
    if (parent === NO_NODE || outer === NO_NODE || !reader.is(parent, HK_PROP) || !reader.is(outer, TK_CALL) || reader.readCallee(reader.at(outer, TK_CALL)) !== parent) return ALL;
    const index = codecMethods.indexOf(reader.readProp(reader.at(parent, HK_PROP)).name);
    return index < 0 ? ALL : 1 << index;
  };
  let of: { readonly parent: NodeId; readonly outer: NodeId } | undefined;
  const uses = new Map<number, number>(), seen = new Set<NodeId>();
  const walk = (node: NodeId, parent: NodeId, outer: NodeId): void => {
    if (node === NO_NODE || seen.has(node)) return;
    seen.add(node);
    if (node === site) of = { parent, outer };
    if (reader.is(node, TK_IDENT) && !(parent !== NO_NODE && reader.is(parent, TK_VAR_STMT) && reader.readVarStmt(parent).target === node)) {
      const bind = reader.readIdent(reader.at(node, TK_IDENT)).binding;
      uses.set(bind, (uses.get(bind) ?? 0) | called(parent, outer));
    }
    reader.forEachChild(node, child => { walk(child, node, parent); });
  };
  for (const root of reader.roots()) walk(root, NO_NODE, NO_NODE);
  for (let i = 0; i < reader.declCount(); i++) walk(reader.getDecl(i).bodyNode, NO_NODE, NO_NODE);
  if (of === undefined || of.parent === NO_NODE) return ALL;
  if (!reader.is(of.parent, TK_VAR_STMT)) return called(of.parent, of.outer);
  const { kind, decls, target } = reader.readVarStmt(of.parent), only = decls[0];
  if (kind !== VAR_CONST || only === undefined || only.init !== site || !reader.is(target, TK_IDENT) || reader.isExported(only.binding)) return ALL;
  return uses.get(only.binding) || ALL;
}

// Proof search may assume ancestors. Only the generated replay accepts a
// positive answer (SubtypeReplay.lean, replay_denotes_sound).
import type { LocalTypeId } from "../ids.ts";
import { classifyConvertWith, replaySubtype, resolvedId, subtypeRowOk, subtypeStep, type SubtypeEdge } from "./subtype.gen.ts";
import type { ConvertKind, TypeContext } from "./template-match.ts";

/** DFS finishing order supplies the rank for rows_acyclic. The generated
 * predicate chooses the edges, including live interface/class expansions.
 * Discard the visitor when the table changes or validation fails. */
export function subtypeOrder<Id extends number>(ctx: TypeContext<Id>): (id: Id) => boolean {
  // A proof can start at any type ID and follow forward references. IDs are not visit offsets.
  const state = new Map<Id, number>();
  function visit(id: Id): boolean {
    const mark = state.get(id);
    if (id === 0 || mark === 2) return true;
    if (mark === 1 || ctx.getType(id) === undefined) return false;
    state.set(id, 1);
    if (!subtypeRowOk(ctx, visit, id)) return false;
    state.set(id, 2);
    return true;
  }
  return visit;
}

/** A depth-first proof, with the root left implicit. A failed alternative
 * rolls back its entire suffix, including successes conditional on that
 * alternative. A surviving edge may be shared by later siblings. */
export function subtypeEvidence<Id extends number>(
  ctx: TypeContext<Id>, x: Id, y: Id,
): readonly SubtypeEdge<Id>[] | undefined {
  const edges: SubtypeEdge<Id>[] = [];
  const a = resolvedId(ctx, x);
  const b = resolvedId(ctx, y);
  function visit(rawSub: Id, rawSup: Id): boolean {
    const sub = resolvedId(ctx, rawSub);
    const sup = resolvedId(ctx, rawSup);
    if (sub === sup) return true;
    const start = edges.length;
    for (let i = start - 1; i >= 0; i--) {
      const e = edges[i]!;
      if (e.sub === sub && e.sup === sup) return true;
    }
    edges.push({ rawSub, rawSup, sub, sup });
    if (subtypeStep(ctx, visit, sub, sup)) return true;
    edges.length = start;
    return false;
  }
  return subtypeStep(ctx, visit, a, b) ? edges : undefined;
}

/** subId <: supId. */
export function isSubtypeOf<Id extends number = LocalTypeId>(ctx: TypeContext<Id>, subId: Id, supId: Id): boolean {
  const edges = subtypeEvidence(ctx, subId, supId);
  return edges !== undefined && replaySubtype(ctx, edges, subId, supId);
}

/** noop / widen / check for a conversion fromId -> toId (t3-normalize HK_CONVERT, tv-verify-tir). */
export function classifyConvert<Id extends number = LocalTypeId>(ctx: TypeContext<Id>, fromId: Id, toId: Id): ConvertKind {
  return classifyConvertWith(ctx, (a, b) => isSubtypeOf(ctx, a, b), fromId, toId);
}

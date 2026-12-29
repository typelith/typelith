// @typelith/compiler/fe/assemble The program's macro collections: every module's SEC_COLLECTIONS entries
// (ctx.emitCollection, cached with its L2 segment) gathered in module init order; the first entry of a namespace + key
// wins, so the result depends only on the program, not on which modules were recompiled. It is what a macro package's
// finalize entry receives.

import type { ModuleKey } from "../../hir/ids.ts";
import type { CollectionEntry, ReadableSeg } from "../../hir/tree/segment.ts";

export function gatherCollections(
  initOrder: readonly ModuleKey[],
  hirModules: ReadonlyMap<ModuleKey, ReadableSeg>,
): CollectionEntry[] {
  const out: CollectionEntry[] = [];
  const seen = new Map<string, Set<string>>();
  for (const mod of initOrder) {
    const seg = hirModules.get(mod);
    if (seg === undefined || seg.collectionWords === undefined) continue;
    for (const entry of seg.collections()) {
      let keys = seen.get(entry.namespace);
      if (keys === undefined) seen.set(entry.namespace, (keys = new Set()));
      if (keys.has(entry.key)) continue;
      keys.add(entry.key);
      out.push(entry);
    }
  }
  return out;
}

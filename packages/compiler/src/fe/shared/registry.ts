// Private std operations bind by their exported declaration keys.

import { makeDefKey, makeModuleKey, type DefKey, type ModuleKey } from "../../hir/ids.ts";
import { INTRINSICS } from "../../hir/intrinsics/registry-defs.ts";

/** Base of intrinsic ids of registry primitives (the front end's INTR_* are base + registry index). */
export const INTR_REGISTRY_BASE = 6000 as const;

/** Declaration keys of `lith:internal:core`: scalar machine operations and managed object primitives are all inlined by the compiler from the registry. */
export const PRIMITIVES_MODULE: ModuleKey = makeModuleKey("std", "primitives.d.ts");

/** IntrinsicId of registry entry i (`IN_*`). */
export function registryIntrinsicId(index: number): number {
  return INTR_REGISTRY_BASE + index;
}

/** Declaration key and registry number of each registry entry (entry order). */
export function registryIntrinsicKeys(): Array<readonly [DefKey, number]> {
  const out: Array<readonly [DefKey, number]> = [];
  for (const [i, def] of INTRINSICS.entries()) {
    out.push([makeDefKey(PRIMITIVES_MODULE, def.name), i]);
  }
  return out;
}

import { INTRINSICS } from "../../src/hir/intrinsics/registry-defs.ts";
import { INTR_REGISTRY_BASE } from "../../src/fe/shared/registry.ts";
export function registryIntrinsicDef(id) { return INTRINSICS[id - INTR_REGISTRY_BASE]; }

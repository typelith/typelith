// Compare the actual ABI encoded by packages/std/macros/ffi.ts. A body edit that leaves these
// signatures alone can still be patched. Keep the cache local to one watcher.
import { asNodeId, asStrId } from "../../hir/ids.ts";
import { HK_INTRINSIC, HK_LIT_STR } from "../../hir/schema.ts";
import { readCallArgAt } from "../../hir/tree/ops.ts";
import { IN_FFI_CALL, IN_FFI_CALLBACK, IN_FFI_CALL_POINTER } from "../../hir/intrinsics/registry-defs.ts";
import type { ReadableSeg } from "../../hir/tree/segment.ts";
import { INTR_REGISTRY_BASE } from "../../fe/shared/registry.ts";

export class FfiSurface {
  private cache = new Map<string, { seg: ReadableSeg; signatures: string[] }>();

  describe(modules: ReadonlyMap<string, ReadableSeg>, napi: boolean): string {
    const next = new Map<string, { seg: ReadableSeg; signatures: string[] }>();
    const result = new Set<string>();
    if (napi) result.add("napi");
    for (const [key, seg] of modules) {
      let row = this.cache.get(key);
      if (row?.seg !== seg) {
        const signatures: string[] = [];
        // Reachability can trim the root list without discarding nested
        // wrappers emitted by packages/std/macros/ffi.ts. Inspect each segment slot exactly once.
        for (let i = 1; i < seg.nodeCount; i++) {
          const n = asNodeId(i);
          if (seg.is(n, HK_INTRINSIC)) {
            const id = seg.slotA(n) - INTR_REGISTRY_BASE;
            if (id === IN_FFI_CALL || id === IN_FFI_CALLBACK || id === IN_FFI_CALL_POINTER) {
              const arg = readCallArgAt(seg, n, 0);
              if (!seg.is(arg, HK_LIT_STR)) throw Error("missing static FFI signature");
              signatures.push(key + ":" + id + ":" + seg.strings.get(asStrId(seg.slotA(arg))));
            }
          }
        }
        row = { seg, signatures };
      }
      next.set(key, row);
      for (const sig of row.signatures) result.add(sig);
    }
    this.cache = next;
    return [...result].sort().join("\n");
  }
}

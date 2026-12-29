// String-keyed dispatch (a `switch` over string cases, m1-lower-ctl; a release strict-equality chain on a string, m3-simplify-cfg
// dispatchInitializedCases — the FE lowers `o[k]` with a finite literal-union key to such a chain, t5-containers literalKeyAccess).
//
// Few keys: one strict equality per key. Otherwise the header hash (`string.hash`: the StringHeader hash field, computed from the
// code units when it is still 0, emit/ir/m5-registry.ts) selects the only key that can match; one strict equality confirms it:
//
//   root:      h = string.hash disc; switch h, miss [H(k0) -> t0, ...]
//   t_i:       jump confirm(const.str k_i, const.i32 i)          (one per distinct hash)
//   confirm(s, i): br strict.eq(disc, s), select, miss
//   select:    switch i, unreachable [0 -> hit(k0), ...]
//
// Keys whose hashes collide get a short strict-equality chain under their hash instead of a trampoline. Equal strings have equal
// hashes, so a hash outside the table is a miss without any comparison.

/** Strings with fewer keys compare one by one. */
export const HASH_DISPATCH_MIN_KEYS = 4;

export const FNV_OFFSET = 2166136261;
export const FNV_PRIME = 16777619;

/** FNV-1a over UTF-16 code units, 0 mapped to 1 (0 marks "not computed" in StringHeader.hash). The runtime's `hash`
 *  (lith-runtime object/string/mod.rs) and the literal globals (emit/ir/m5-unit.ts staticStringDef) use the same function. */
export function stringHash(s: string): number {
  let hash = FNV_OFFSET;
  for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), FNV_PRIME);
  return (hash >>> 0) || 1;
}

/** The same hash as an LLVM / MIR `i32` immediate. */
export function stringHashI32(s: string): number {
  return stringHash(s) | 0;
}

/** Where a dispatch edge goes: a block the dispatcher made, the hit of `keys[hit]`, or the miss. */
export type DispatchDest = { readonly block: number } | { readonly hit: number } | "miss";

/** How a lowering stage builds the dispatch. Each made block is filled once, after all its incoming edges exist. */
export interface DispatchSink {
  block(): number;
  /** A block parameter (`string` ref or `i32`), made before any edge into the block. */
  param(block: number, kind: "string" | "i32"): number;
  /** `string.hash` of the discriminant, appended to `block`. */
  hash(block: number): number;
  str(block: number, key: string): number;
  i32(block: number, value: number): number;
  /** `strict.eq` of the discriminant and the string value `s`. */
  equals(block: number, s: number): number;
  br(block: number, cond: number, yes: DispatchDest, no: DispatchDest): void;
  jump(block: number, to: DispatchDest, args: readonly number[]): void;
  switchOn(block: number, value: number, otherwise: DispatchDest, cases: readonly { readonly value: number; readonly to: DispatchDest }[]): void;
  unreachable(block: number): void;
}

/** Dispatch the discriminant on distinct `keys`, starting in `root` (which has no terminator yet). */
export function stringDispatch(sink: DispatchSink, root: number, keys: readonly string[]): void {
  if (keys.length === 0) return;
  if (keys.length < HASH_DISPATCH_MIN_KEYS) {
    chain(sink, root, keys.map((_, k) => k), keys);
    return;
  }
  const byHash = new Map<number, number[]>();
  keys.forEach((key, k) => {
    const h = stringHashI32(key);
    const list = byHash.get(h);
    if (list === undefined) byHash.set(h, [k]);
    else list.push(k);
  });
  const h = sink.hash(root);
  const groups = [...byHash].sort((a, b) => a[0] - b[0]);
  const heads = groups.map(() => sink.block());
  sink.switchOn(root, h, "miss", groups.map(([value], g) => ({ value, to: { block: heads[g]! } })));
  const single = groups.some(([, ks]) => ks.length === 1);
  const confirm = single ? sink.block() : -1;
  const s = single ? sink.param(confirm, "string") : -1;
  const index = single ? sink.param(confirm, "i32") : -1;
  groups.forEach(([, ks], g) => {
    const head = heads[g]!;
    if (ks.length === 1) sink.jump(head, { block: confirm }, [sink.str(head, keys[ks[0]!]!), sink.i32(head, ks[0]!)]);
    else chain(sink, head, ks, keys);
  });
  if (!single) return;
  const select = sink.block();
  sink.br(confirm, sink.equals(confirm, s), { block: select }, "miss");
  const none = sink.block();
  const cases = groups.filter(([, ks]) => ks.length === 1).map(([, ks]) => ({ value: ks[0]!, to: { hit: ks[0]! } as DispatchDest }));
  sink.switchOn(select, index, { block: none }, cases);
  sink.unreachable(none);
}

/** `disc === keys[k]` for each k in order; the last miss is the dispatch's miss. */
function chain(sink: DispatchSink, start: number, ks: readonly number[], keys: readonly string[]): void {
  let at = start;
  ks.forEach((k, j) => {
    const next = j + 1 < ks.length ? sink.block() : -1;
    sink.br(at, sink.equals(at, sink.str(at, keys[k]!)), { hit: k }, next < 0 ? "miss" : { block: next });
    at = next;
  });
}

// Release whole-program fact: module-level constant arrays that are never written.
//
// A global qualifies when, across every function of the program (M1 bodies, before M3 copies anything):
//   - its only `global.set` is in its own module's <module_init> and stores an `arr.new` of the global's declared type whose
//     elements are all constants (`const T = ["a", "b"] as const`), and that array has no other use;
//   - every value read from it (`global.get`, followed through `convert.check` / `convert.widen`) is only read: `arr.len`,
//     `arr.get` / `elem.get` on it, `prop.get` of "length", `strict.eq`, `truthy`, `typeof`, `nullish.test`, a registry
//     intrinsic that writes nothing, or an argument of a direct call whose parameter is (recursively) only read the same way.
//     Anything else (another call, a send, a store, a capture, a block argument, a return or throw) may write its elements
//     through an alias.
// Such a global holds exactly its initializer at every read after initialization, so its elements always have the declared
// tuple's element types: m3-gvn-fold lets element reads use a dominating array check instead of re-validating the tuple.

import type { MirBody, MirFunc, MirModule } from "../ir/body.ts";
import { FK_INIT } from "../ir/body.ts";
import { computeUseCounts } from "../analysis/derived.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import {
  OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_CALL, OP_CONST_BOOL, OP_CONST_NULL, OP_CONST_NUM, OP_CONST_STR, OP_CONST_UNDEF, OP_CONVERT_CHECK,
  OP_CONVERT_WIDEN, OP_ELEM_GET, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_INTRINSIC, OP_NULLISH_TEST, OP_PROP_GET, OP_STRICT_EQ, OP_TRUTHY,
  OP_TYPEOF, VK_INST,
} from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { typeMapper } from "../optimization/m3-instantiate.ts";

const CONSTS: ReadonlySet<number> = new Set([OP_CONST_STR, OP_CONST_NUM, OP_CONST_BOOL, OP_CONST_NULL, OP_CONST_UNDEF]);
/** Uses that only read the array (any operand position). */
const READS: ReadonlySet<number> = new Set([OP_ARR_GET, OP_ARR_LEN, OP_ELEM_GET, OP_STRICT_EQ, OP_TRUTHY, OP_TYPEOF, OP_NULLISH_TEST]);

/** Canonical DefKeys of the frozen constant-array globals. */
export function frozenConstArrays(view: ProgramView, mods: readonly MirModule[]): ReadonlySet<string> {
  const funcs = new Map<string, { readonly mod: MirModule; readonly fn: MirFunc }>();
  for (const mod of mods) for (const fn of mod.funcs) funcs.set(view.canonical(mod.def(fn.defIdx)), { mod, fn });
  // parameter `defKey#k` only read; a parameter still being decided counts as escaping (no optimistic cycles)
  const params = new Map<string, boolean>();
  const paramReadOnly = (def: string, k: number): boolean => {
    const id = `${def}#${k}`;
    const known = params.get(id);
    if (known !== undefined) return known;
    params.set(id, false);
    const entry = funcs.get(def);
    const p = entry?.fn.params[k];
    const ok = entry !== undefined && p !== undefined && writers(view, entry.mod, entry.fn.body, new Map([[p, id]]), paramReadOnly).size === 0;
    params.set(id, ok);
    return ok;
  };

  const sets = new Map<string, number>();
  const candidates = new Set<string>();
  const spoiled = new Set<string>();
  for (const mod of mods) for (const fn of mod.funcs) {
    const body = fn.body;
    const def = (v: number): number => {
      const r = body.resolve(v);
      return body.valueKind(r) === VK_INST ? body.valueDef(r) : -1;
    };
    const reads = new Map<number, string>();
    let uses: Map<number, number> | undefined;
    const types = typeMapper(view, mod);
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (code !== OP_GLOBAL_GET && code !== OP_GLOBAL_SET) continue;
      const g = view.canonical(mod.def(body.a(i)));
      if (code === OP_GLOBAL_GET) {
        reads.set(body.result(i), g);
        continue;
      }
      sets.set(g, (sets.get(g) ?? 0) + 1);
      const init = def(body.b(i));
      const decl = view.decl(g);
      // its own module's initializer stores a fresh constant array of the declared type, used for nothing else;
      // entry exports remain open to external callers mutating array elements
      if (fn.kind === FK_INIT && decl?.moduleKey === mod.moduleKey && !decl.entryExport && init >= 0 && body.op(init) === OP_ARR_NEW
          && types(body.valueType(body.result(init))) === decl.type && (uses ??= computeUseCounts(body)).get(body.result(init)) === 1
          && body.listOperands(init).every((e) => def(e) >= 0 && CONSTS.has(body.op(def(e))))) candidates.add(g);
      else spoiled.add(g);
    }
    if (reads.size > 0) for (const g of writers(view, mod, body, reads, paramReadOnly)) spoiled.add(g);
  }
  return new Set([...candidates].filter((g) => !spoiled.has(g) && sets.get(g) === 1));
}

/** The keys of `seeds` (value -> key) that some use in `body` (followed through checks and widenings) may write through. */
function writers(view: ProgramView, mod: MirModule, body: MirBody, seeds: ReadonlyMap<number, string>,
    paramReadOnly: (def: string, k: number) => boolean): Set<string> {
  const derived = new Map<number, string>();
  for (const [v, key] of seeds) derived.set(body.resolve(v), key);
  for (let grew = true; grew;) {
    grew = false;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const code = body.op(i);
      const r = body.result(i);
      if ((code !== OP_CONVERT_CHECK && code !== OP_CONVERT_WIDEN) || r < 0 || derived.has(r)) continue;
      const key = derived.get(body.resolve(body.a(i)));
      if (key === undefined) continue;
      derived.set(r, key);
      grew = true;
    }
  }
  const out = new Set<string>();
  const spoil = (vs: readonly number[]): void => {
    for (const v of vs) {
      const key = derived.get(body.resolve(v));
      if (key !== undefined) out.add(key);
    }
  };
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (code === OP_CONVERT_CHECK || code === OP_CONVERT_WIDEN || READS.has(code)) continue;
      if (code === OP_PROP_GET && mod.string(body.b(i)) === "length") continue;
      if (code === OP_INTRINSIC && intrinsicInfo(body.a(i))?.reg?.writes === false) continue;
      if (code === OP_CALL) {
        const callee = view.canonical(mod.def(body.a(i)));
        body.listOperands(i).forEach((a, k) => {
          const key = derived.get(body.resolve(a));
          if (key !== undefined && !paramReadOnly(callee, k)) out.add(key);
        });
        continue;
      }
      spoil(body.valueOperands(i));
    }
    const tv = body.termVal(b);
    if (tv >= 0) spoil([tv]);
    for (const e of body.edges(b)) spoil(e.args);
  }
  return out;
}

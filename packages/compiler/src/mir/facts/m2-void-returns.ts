// m2-void-returns (release only): which functions declared to return `void` return nothing.
//
// TypeScript lets `function relay(cb: () => void): void { return cb(); }` return whatever cb returned, and a caller can read it.
// The direct entry of a `void` function (m4-legalize-rep.ts calleeSig) has no result only when no return of its body can carry a
// value other than undefined: every returned value is `undefined` itself, the result of a call or an intrinsic without a result,
// or the result of another such function. That takes every body, so it is a closed-world fact; dev passes the value on.
//
// Greatest fixpoint: every candidate starts as "returns nothing"; one with a return that may carry a value leaves the set, and so
// does every function that returns its result.

import { FK_CTOR, FK_INIT, type MirBody, type MirFunc, type MirModule } from "../ir/body.ts";
import { computeCfg } from "../analysis/derived.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import { calleeSig } from "../legalization/m4-legalize-rep.ts";
import {
  OP_CALL, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_INTRINSIC, OP_LOCAL_GET, OP_LOCAL_SET, REP_VOID, T_RETURN,
  VK_BLOCK_PARAM, VK_INST,
} from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { CLS_VOID, classOf, funcSigOf } from "../ir/type-class.ts";

/** Canonical DefKeys of the `void` functions that return nothing. */
export function returnsNothing(view: ProgramView, mods: readonly MirModule[]): ReadonlySet<string> {
  const candidates = new Map<string, { readonly mod: MirModule; readonly fn: MirFunc }>();
  for (const mod of mods) for (const fn of mod.funcs) {
    if (fn.kind === FK_INIT || fn.kind === FK_CTOR || fn.coroStep === true) continue;
    const key = view.canonical(mod.def(fn.defIdx));
    const sig = funcSigOf(view.types, view.decl(key)?.type ?? 0);
    if (sig !== undefined && classOf(view.types, sig.ret) === CLS_VOID) candidates.set(key, { mod, fn });
  }
  const nothing = new Set(candidates.keys());
  /** Callee → the candidates that return its result. */
  const forwarders = new Map<string, string[]>();
  const work: string[] = [];
  for (const [key, { mod, fn }] of candidates) {
    const callees = returnedCalls(fn.body, def => view.canonical(mod.def(def)));
    if (callees === undefined || callees.some(c => !candidates.has(c) && calleeSig(view, c).ret !== REP_VOID)) {
      nothing.delete(key);
      work.push(key);
      continue;
    }
    for (const callee of callees) {
      const list = forwarders.get(callee);
      if (list === undefined) forwarders.set(callee, [key]);
      else list.push(key);
    }
  }
  while (work.length > 0) {
    for (const key of forwarders.get(work.pop()!) ?? []) if (nothing.delete(key)) work.push(key);
  }
  return nothing;
}

/** The direct callees whose results the body returns, or undefined when it may return any other value than undefined. */
function returnedCalls(body: MirBody, def: (idx: number) => string): string[] | undefined {
  const out: string[] = [];
  const work: number[] = [];
  for (const b of body.blockOrder()) if (body.termOp(b) === T_RETURN && body.termVal(b) >= 0) work.push(body.termVal(b));
  if (work.length === 0) return out;
  const preds = computeCfg(body).preds;
  const seen = new Set<number>();
  while (work.length > 0) {
    const v = body.resolve(work.pop()!);
    if (seen.has(v)) continue;
    seen.add(v);
    if (body.valueKind(v) === VK_BLOCK_PARAM) {
      const block = body.valueDef(v), pos = body.blockParams(block).indexOf(v);
      // An exception handler's parameter has no edge argument
      const args = (preds.get(block) ?? []).flatMap(p => body.edges(p).filter(e => e.target === block).map(e => e.args[pos]));
      if (args.length === 0) return undefined;
      for (const a of args) {
        if (a === undefined) return undefined;
        work.push(a);
      }
      continue;
    }
    if (body.valueKind(v) !== VK_INST) return undefined;
    const i = body.valueDef(v);
    switch (body.op(i)) {
      case OP_CONST_UNDEF: break;
      case OP_CONVERT_WIDEN: case OP_CONVERT_CHECK: work.push(body.a(i)); break;
      case OP_CALL: out.push(def(body.a(i))); break;
      case OP_INTRINSIC:
        if (intrinsicInfo(body.a(i))?.ret !== REP_VOID) return undefined;
        break;
      case OP_LOCAL_GET:
        // The slot a return leaves its value in while a finally runs
        for (const b of body.blockOrder()) for (const j of body.instsOf(b)) {
          if (body.op(j) === OP_LOCAL_SET && body.a(j) === body.a(i)) work.push(body.b(j));
        }
        break;
      default: return undefined;
    }
  }
  return out;
}

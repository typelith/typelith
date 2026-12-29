// Escape summaries. Solve on the final M3 call graph, after inlining and capture
// rewriting. The very same rows feed placement and both sides of MirCert.
import { IntVec } from "../../hir/types/int-tuples.ts";
import { stronglyConnected } from "../../hir/shared/scc.ts";
import { FK_INIT, type MirFunc } from "../ir/body.ts";
import { CertScratch } from "../verification/cert-scratch.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import { calleeSig } from "../legalization/m4-legalize-rep.ts";
import { ARG_NO_ESCAPE, ARG_NO_REF_WRITE } from "../verification/mir-cert-verify.gen.ts";
import { OP_CALL, OP_FIELD_GET, OP_FIELD_SET, OP_RC_DEC, REP_REF, VK_INST } from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";

export const BORROW = ARG_NO_ESCAPE | ARG_NO_REF_WRITE;

export interface EscapeSummary {
  params(fn: MirFunc): Int32Array | undefined;
  use(fn: MirFunc, i: number, k: number): number;
}

/** On the SCC DAG the meet reaches its fixed point in one callee-first
 * sweep. Only unboxed reference positions can receive an alloc.stack.
 * A conversion inserted by legalization would itself violate StackArg. */
export function solveEscape(view: ProgramView, instances: readonly MirInstance[], funcs: ReadonlyMap<string, MirInstance>,
  nonCallRefs: ReadonlySet<string>): EscapeSummary {
  const { postorder, recursive } = callOrder(view, instances, funcs);
  const rows = new Map<MirFunc, Int32Array>(); // detour-ok: the build-local certificate S indexed by instantiated body
  const owners = new Map<MirFunc, MirInstance>(); // detour-ok: resolve module-local call slots for this build only
  const target = (inst: MirInstance, i: number) => funcs.get(view.canonical(inst.module.def(inst.func.body.a(i))));
  const lang = view.langDefs();
  const scratch = new CertScratch();
  const use = (fn: MirFunc, i: number, k: number): number => {
    if (i < 0 || fn.body.op(i) !== OP_CALL) return 0;
    const owner = owners.get(fn);
    const dest = owner && target(owner, i);
    return dest ? rows.get(dest.func)?.[k] ?? 0 : 0;
  };
  for (const inst of postorder) {
    const fn = inst.func;
    owners.set(fn, inst);
    const key = view.canonical(inst.defKey);
    if (view.hotLayout || fn.kind === FK_INIT || fn.coroStep || fn.env >= 0 || recursive.has(inst) ||
        nonCallRefs.has(key) || lang.has(key) || view.decl(inst.defKey) === undefined) continue;
    const sig = calleeSig(view, inst.defKey, fn);
    const bits = Int32Array.from(fn.params, (_, k) => sig.params[k] === REP_REF ? BORROW : 0);
    if (!bits.some(Boolean)) continue;
    const { useValues, useSlots, useInsts } = scratch.project(fn);
    const body = fn.body;
    for (let u = 0; u < useValues.length; u++) {
      const v = useValues[u]!, i = useInsts[u]!, slot = useSlots[u]!;
      const op = i < 0 ? -1 : body.op(i);
      const j = fn.params.indexOf(v);
      if (j >= 0) {
        const mask = slot === 0 && op === OP_FIELD_GET ? BORROW :
          slot === 0 && op === OP_FIELD_SET ? ARG_NO_ESCAPE : use(fn, i, slot);
        bits[j] = bits[j]! & mask;
      }
      if (op === OP_RC_DEC && body.valueKind(v) === VK_INST) {
        const d = body.valueDef(v);
        if (body.op(d) !== OP_FIELD_GET) continue;
        const p = fn.params.indexOf(body.resolve(body.a(d)));
        if (p >= 0) bits[p] = bits[p]! & ~ARG_NO_REF_WRITE;
      }
    }
    if (bits.some(Boolean)) rows.set(fn, bits);
  }
  return { params: fn => rows.get(fn), use };
}

/**
 * The direct `call` graph. `postorder` puts callees before callers: depth-first post-order, roots in module order then
 * function order (deterministic; inside a recursion cycle the first one reached is finished last). `recursive` holds every
 * member of a cycle, self-calls included: they get no borrow claims, even for a cycle which only forwards a reference.
 */
function callOrder(view: ProgramView, insts: readonly MirInstance[], funcs: ReadonlyMap<string, MirInstance>) {
  const nodes = [...insts];
  const ids = new Map<MirInstance, number>(nodes.map((inst, i) => [inst, i + 1])); // detour-ok: dense vertex ids for this traversal
  const offsets = [0];
  const edges = new IntVec(nodes.length * 2 + 8);
  for (let v = 0; v < nodes.length; v++) { // a callee outside `insts` is appended as it is found
    const inst = nodes[v]!, body = inst.func.body;
    offsets.push(edges.len);
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) !== OP_CALL) continue;
      const callee = funcs.get(view.canonical(inst.module.def(body.a(i))));
      if (!callee) continue;
      let id = ids.get(callee);
      if (id === undefined) ids.set(callee, id = nodes.push(callee));
      edges.push(id);
    }
  }
  offsets.push(edges.len);
  const finished: number[] = [];
  const { inCycle } = stronglyConnected(nodes.length, Int32Array.from(offsets), edges.buf, finished);
  return {
    postorder: finished.map(id => nodes[id - 1]!),
    recursive: new Set(nodes.filter((_, i) => inCycle[i + 1] !== 0)), // detour-ok: recursive components of this graph only
  };
}

export function bottomUp(view: ProgramView, insts: readonly MirInstance[], funcs: ReadonlyMap<string, MirInstance>): MirInstance[] {
  return callOrder(view, insts, funcs).postorder;
}

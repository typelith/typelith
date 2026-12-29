// What a finished MIRᵢ function refers to: computed from the final body by whoever needs it (live-instance pruning in
// driver/pipeline.ts, adapter-entry demand and closure entries in emit/runtime/m5-program-units.ts), never recorded mid-pass on MirBody.
// Anything a pass after m4-legalize-rep adds (m4-insert-drc, the release switch rewrite) is therefore seen.
import { OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_CONVERT_WIDEN, OP_GET_TABLE, OP_OBJ_NEW, OP_REP_BOX, OP_SEND_TABLE, VK_INST } from "../ir/ops.ts";
import { shapeKey } from "../../hir/ids.ts";
import { joinReceivers, OPEN_RECEIVERS, type ProvenReceiverDemand } from "../../hir/types/receiver-demand.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { classCtorOf } from "../ir/type-class.ts";

export interface MirReferences {
  /** Canonical DefKeys in SLOT_DEF / SLOT_DEF_OPT operands (direct calls, closures, globals, classes). */
  readonly defs: ReadonlySet<string>;
  /** Functions made into closure values (`closure.make` / `closure.static`): their closure entries are demanded. */
  readonly closures: ReadonlySet<string>;
  /** Classes whose class value a closure here is (a constructor function value). */
  readonly classes: ReadonlySet<string>;
  /** Property names read through `get.table`. */
  readonly reads: ReadonlyMap<string, ProvenReceiverDemand>;
  /** Selectors sent through `send.table`. */
  readonly sends: ReadonlyMap<string, ProvenReceiverDemand>;
}

/** The adapter and its dispatch row must use the same allocation proof. */
export function receiverOf(view: ProgramView, inst: MirInstance, value: number): ProvenReceiverDemand {
  const body = inst.func.body;
  let v = body.resolve(value);
  while (body.valueKind(v) === VK_INST) {
    const i = body.valueDef(v);
    const op = body.op(i);
    if (op === OP_CLASS_NEW) return { kind: "Closed", keys: [view.canonical(inst.module.def(body.a(i)))] };
    if (op === OP_OBJ_NEW) return { kind: "Closed", keys: [shapeKey(inst.module.shapeNames(body.fixOperand(i, 0)))] };
    if (op !== OP_REP_BOX && op !== OP_CONVERT_WIDEN) break;
    v = body.resolve(body.a(i));
  }
  return OPEN_RECEIVERS;
}

export function referencesOf(view: ProgramView, inst: MirInstance): MirReferences {
  const mod = inst.module;
  const body = inst.func.body;
  const defs = new Set<string>(), closures = new Set<string>(), classes = new Set<string>();
  const reads = new Map<string, ProvenReceiverDemand>(), sends = new Map<string, ProvenReceiverDemand>(); // detour-ok: join receiver proofs per selector within this body
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      body.forEachDef(i, (ref) => defs.add(view.canonical(mod.def(ref))));
      const code = body.op(i);
      if (code === OP_CLOSURE_MAKE || code === OP_CLOSURE_STATIC) {
        closures.add(view.canonical(mod.def(body.a(i))));
        const cls = classCtorOf(view.types, body.valueType(body.result(i)));
        if (cls !== undefined) classes.add(view.canonical(cls));
      } else if (code === OP_GET_TABLE || code === OP_SEND_TABLE) {
        const uses = code === OP_GET_TABLE ? reads : sends;
        const name = mod.string(code === OP_GET_TABLE ? body.b(i) : body.fixOperand(i, 0));
        uses.set(name, joinReceivers(uses.get(name), receiverOf(view, inst, body.a(i))));
      }
    }
  }
  return { defs, closures, classes, reads, sends };
}

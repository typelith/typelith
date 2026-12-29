// Key presence is an allocation fact, not a type fact. Follow aliases forward,
// including every phi edge even when another input makes its type flow TOP.
import type { MirBody, MirModule } from "../ir/body.ts";
import { classDefOf, type TypeLookup } from "../ir/type-class.ts";
import {
  CALLC_THIS, F_CTOR_STORE, OP_CALL_CLOSURE, OP_CLOSURE_MAKE, OP_FIELD_SET, VK_INST, OP_CALL, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_FIELD_GET, OP_NULLISH_TEST,
  OP_PROP_GET, OP_PROP_HAS, OP_PROP_SET, OP_SEND, OP_STRICT_EQ, OP_TRUTHY, OP_TYPEOF, T_RETURN, T_THROW,
} from "../ir/ops.ts";

export type KeyUse =
  | { kind: "call"; callee: string; index: number; discarded: boolean }
  | { kind: "get" | "send" | "set"; name: string }
  /** A constructor's store into its own field (F_CTOR_STORE), also once inlined at the allocation. */
  | { kind: "init"; name: string }
  /** Captured as environment slot `index` of a closure of `callee` (m2-solve-tfa follows its environment reads). */
  | { kind: "capture"; callee: string; index: number }
  /** Stored into field `name` of an object whose class is `cls` (undefined: not a class). */
  | { kind: "store"; cls: string | undefined; name: string }
  | { kind: "return" | "open" };

/** Structural method syntax lowers to get + call.closure(this, ...).
 * Do not conflate an extracted method applied to another receiver with it. */
export function methodRead(body: MirBody, i: number): number {
  if (body.op(i) !== OP_CALL_CLOSURE || body.subop(i) !== CALLC_THIS) return -1;
  const fn = body.resolve(body.a(i));
  if (body.valueKind(fn) !== VK_INST) return -1;
  const get = body.valueDef(fn);
  const self = body.listOperands(i)[0];
  return self !== undefined && body.op(get) === OP_PROP_GET &&
    body.resolve(self) === body.resolve(body.a(get)) ? get : -1;
}

export class ShapeUses {
  private readonly uses = new Map<number, (number | KeyUse)[]>(); // detour-ok: adjacency lists for a single MIR body, only KeyUse summaries leave the graph

  constructor(mod: MirModule, body: MirBody, types: TypeLookup = mod.localTypes) {
    const add = (v: number, use: number | KeyUse): void => {
      const key = body.resolve(v);
      const list = this.uses.get(key);
      if (list === undefined) this.uses.set(key, [use]);
      else list.push(use);
    };
    for (const b of body.blockOrder()) {
      for (const e of body.edges(b)) {
        const params = body.blockParams(e.target);
        e.args.forEach((a, k) => add(a, params[k]!));
      }
      const term = body.termOp(b);
      if ((term === T_RETURN || term === T_THROW) && body.termVal(b) >= 0)
        add(body.termVal(b), { kind: term === T_RETURN ? "return" : "open" });
      for (const i of body.instsOf(b)) {
        const op = body.op(i);
        switch (op) {
          case OP_PROP_HAS: case OP_FIELD_GET: case OP_NULLISH_TEST: case OP_STRICT_EQ: case OP_TRUTHY: case OP_TYPEOF: break;
          case OP_CONVERT_CHECK: case OP_CONVERT_WIDEN: add(body.a(i), body.result(i)); break;
          case OP_PROP_GET: add(body.a(i), { kind: "get", name: mod.string(body.b(i)) }); break;
          case OP_CALL_CLOSURE: {
            const get = methodRead(body, i);
            add(body.a(i), { kind: "open" });
            body.listOperands(i).forEach((v, k) => add(v, k === 0 && get >= 0
              ? { kind: "send", name: mod.string(body.b(get)) } : { kind: "open" }));
            break;
          }
          case OP_CALL:
            body.listOperands(i).forEach((v, index) => add(v, { kind: "call", callee: mod.def(body.a(i)), index, discarded: body.result(i) < 0 }));
            break;
          case OP_SEND:
            add(body.a(i), { kind: "send", name: mod.string(body.fixOperand(i, 0)) });
            for (const v of body.valueOperands(i).slice(1)) add(v, { kind: "open" });
            break;
          case OP_PROP_SET: {
            const name = mod.string(body.fixOperand(i, 0));
            add(body.a(i), { kind: "set", name });
            add(body.fixOperand(i, 1), { kind: "store", cls: classDefOf(types, body.valueType(body.resolve(body.a(i)))), name });
            break;
          }
          case OP_FIELD_SET: {
            const name = mod.string(body.fixOperand(i, 1));
            add(body.a(i), { kind: (body.flags(i) & F_CTOR_STORE) !== 0 ? "init" : "set", name });
            const owner = body.fixOperand(i, 0);
            add(body.fixOperand(i, 2), { kind: "store", cls: owner < 0 ? undefined : mod.def(owner), name });
            break;
          }
          case OP_CLOSURE_MAKE:
            body.listOperands(i).forEach((v, index) => add(v, { kind: "capture", callee: mod.def(body.a(i)), index }));
            break;
          default:
            // Includes index writes, stores, captures and unknown calls.
            for (const v of body.valueOperands(i)) add(v, { kind: "open" });
        }
      }
    }
  }

  of(value: number): KeyUse[] {
    const out: KeyUse[] = [];
    const seen = new Set<number>(); // detour-ok: cycle guard for a single walk through phi edges
    const work = [value];
    while (work.length) {
      const v = work.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      for (const use of this.uses.get(v) ?? []) {
        if (typeof use === "number") work.push(use);
        else out.push(use);
      }
    }
    return out;
  }
}

// Class writes use the same old / retain / store / release sequence as globals.
// A checked old read owns the throwing guard. A scalar write guards at the store.
import { FK_CTOR, type MirFunc, type MirModule } from "../ir/body.ts";
import { BORROW, type EscapeSummary } from "../facts/m2-escape.ts";
import { MirIce } from "../verification/ice.ts";
import { fieldWriteTier } from "./drc-plan.gen.ts";
import { isUnreachableByName, fieldDeletable, objectFieldSlot } from "../ir/object-layout.ts";
import { fieldNamed, type ProgramView } from "../ir/program-view.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import { arrayStorage } from "./m4-legalize-rep.ts";
import { TYPE_VALUE_ARRAY } from "../../emit/ir/m5-abi.gen.ts";
import {
  STACK_SHAPE, shapeBase, FIELD_FIRST, FIELD_RUNTIME, FIELD_STACK, MTY_UNKNOWN, OP_CALL, OP_CLASS_NEW, OP_FIELD_GET, F_RT_COUNTS, F_TDZ_STATIC, OP_ALLOC_STACK, OP_ARR_NEW, OP_ARR_SET, OP_BOX_GET, OP_BOX_NEW, OP_BOX_SET, OP_CLOSURE_MAKE, OP_CORO_LOAD, OP_CORO_SAVE, OP_ENV_SET, OP_FIELD_SET,
  OP_GLOBAL_GET, OP_GLOBAL_SET, OP_OBJ_NEW, OP_RC_DEC, OP_RC_INC, OP_SET_TABLE, REP_VALUE, VK_INST, packWord0,
} from "../ir/ops.ts";

/** Until publication a fresh receiver cannot be frozen. Only field receiver uses
 * preserve freshness. Passing self to super, boxing it or storing it ends the proof. "first": the field was not
 * written since the allocation either; the certificate proves it again (FirstStore.lean). */
function unpublished(fn: MirFunc, i: number, obj: number): "first" | "writable" | undefined {
  const body = fn.body;
  const self = fn.kind === FK_CTOR && obj === fn.params[0] && body.instBlock(i) === body.entryBlock;
  const def = body.valueKind(obj) === VK_INST ? body.valueDef(obj) : -1;
  if (!self && (def < 0 || body.op(def) !== OP_CLASS_NEW || body.instBlock(def) !== body.instBlock(i))) return undefined;
  let first = true;
  for (let j = body.prevInst(i); j >= 0; j = body.prevInst(j)) {
    if (j === def) return first ? "first" : "writable";
    const set = body.op(j) === OP_FIELD_SET, field = set || body.op(j) === OP_FIELD_GET;
    if (body.valueOperands(j).some((v, k) => v === obj && (!field || k !== 0))) return undefined;
    if (set && body.resolve(body.a(j)) === obj && body.fixOperand(j, 1) === body.fixOperand(i, 1)) first = false;
  }
  return self ? "writable" : undefined;
}

/** Replayed at certification from the actual receiver and slot, never from flags. */
export function fieldTier(view: ProgramView | undefined, mod: MirModule, fn: MirFunc, i: number): number {
  const body = fn.body;
  const obj = body.resolve(body.a(i));
  const stack = body.isStackObject(obj);
  let fixed = false, hidden = false, slot = false;
  // On a layout miss the migration itself owns retain/store/release.
  // Splitting that transaction would also type-check an uninitialized old
  // slot as a user read in a base constructor on a derived receiver.
  if (!stack && view !== undefined && !view.hotLayout) {
    const cls = view.classInfo(view.canonical(mod.def(body.fixOperand(i, 0))));
    const f = cls === undefined ? undefined : fieldNamed(cls, mod.string(body.fixOperand(i, 1)));
    fixed = f !== undefined && !fieldDeletable(view, f);
    // Object.freeze does not reach #private and internal fields, and nothing else makes an instance read-only: only strings, bigints and
    // closures are emitted into constant storage (emit-members.test.mjs).
    hidden = f !== undefined && isUnreachableByName(f);
    // An inherited member of a built-in Error has a slot that says so until it is written, and the runtime writes it.
    slot = f !== undefined && f.inherited === undefined;
  }
  const state = fixed || slot ? unpublished(fn, i, obj) : undefined;
  return fieldWriteTier(stack, fixed, fixed && (hidden || state !== undefined), slot && state === "first");
}

export function insertDrc(view: ProgramView, inst: MirInstance, escape?: EscapeSummary): void {
  const body = inst.func.body;
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      // Direct arguments are borrowed. Recheck the legalized ordinal before
      // omitting any ownership transfer. MirCert also checks the callee body.
      if (code === OP_CALL) {
        if (escape) body.listOperands(i).forEach((v, k) => {
          if (body.isStackObject(v) && escape.use(inst.func, i, k) !== BORROW) {
            throw new MirIce(inst.module.moduleKey, body.instSites.get(i), `uncertified stack argument ${k}`);
          }
        });
        continue;
      }
      if (code === OP_OBJ_NEW && body.subop(i) === STACK_SHAPE) {
        const layout = shapeBase(body.b(i));
        const slots = objectFieldSlot(body.listOperands(i).length);
        body.setOp(i, OP_ALLOC_STACK);
        body.setA(i, layout);
        body.setB(i, slots);
        continue;
      }
      if (code === OP_ARR_NEW && arrayStorage(view, body.a(i)).kind === TYPE_VALUE_ARRAY) {
        body.setFlags(i, body.flags(i) | F_RT_COUNTS);
        continue;
      }
      const site = body.instSites.get(i);
      if (code === OP_FIELD_SET) {
        const tier = fieldTier(view, inst.module, inst.func, i);
        body.setOp(i, code, tier);
        if (tier === FIELD_STACK) continue;
        if (tier === FIELD_RUNTIME) {
          body.setFlags(i, body.flags(i) | F_RT_COUNTS);
          continue;
        }
      }
      if (code === OP_ARR_SET || code === OP_SET_TABLE) {
        body.setFlags(i, body.flags(i) | F_RT_COUNTS);
        continue;
      }
      if (code === OP_ENV_SET) {
        const v = body.resolve(body.fixOperand(i, 1));
        if (body.valueRep(v) === REP_VALUE) body.insertInstBefore(b, i, packWord0(OP_RC_INC), -1, v, 0, site);
        continue;
      }
      if (code === OP_CLOSURE_MAKE || code === OP_OBJ_NEW || code === OP_BOX_NEW) {
        // The rc.inc of an initial value goes after the allocation returns (right after it, same block, no throw point between): a failed allocation
        // has no extra count to roll back, and this leaves room for BIRTH_SKIP_ZCT pairing. Inserted in reverse, the final order matches operand order.
        const init = code === OP_BOX_NEW ? [body.resolve(body.a(i))] : body.listOperands(i);
        for (let k = init.length - 1; k >= 0; k--) {
          const v = init[k]!;
          if (body.valueRep(v) === REP_VALUE) body.insertInstAfter(i, packWord0(OP_RC_INC), -1, v, 0, site);
        }
        continue;
      }
      if (code !== OP_GLOBAL_SET && code !== OP_BOX_SET && code !== OP_CORO_SAVE && code !== OP_FIELD_SET) continue;
      const v = body.resolve(code === OP_FIELD_SET ? body.fixOperand(i, 2) : code === OP_CORO_SAVE ? body.fixOperand(i, 1) : body.b(i));
      if (body.valueRep(v) !== REP_VALUE) continue;
      if (code === OP_FIELD_SET && body.subop(i) === FIELD_FIRST) {
        body.insertInstBefore(b, i, packWord0(OP_RC_INC), -1, v, 0, site);
        continue;
      }
      const old = body.newValue(VK_INST, code === OP_FIELD_SET ? MTY_UNKNOWN : body.valueType(v), -1);
      body.setValueRep(old, REP_VALUE);
      if (code === OP_FIELD_SET) {
        const slot = body.allocExtra([body.fixOperand(i, 0), body.fixOperand(i, 1)]);
        body.insertInstBefore(b, i, packWord0(OP_FIELD_GET, body.subop(i)), old, body.resolve(body.a(i)), slot, site);
      } else if (code === OP_GLOBAL_SET) {
        body.insertInstBefore(b, i, packWord0(OP_GLOBAL_GET, 0, F_TDZ_STATIC), old, body.a(i), 0, site);
      } else if (code === OP_CORO_SAVE) {
        // Overwriting a coroutine frame slot (m1-corosplit): like a field write
        body.insertInstBefore(b, i, packWord0(OP_CORO_LOAD), old, body.a(i), body.fixOperand(i, 0), site);
      } else {
        body.insertInstBefore(b, i, packWord0(OP_BOX_GET), old, body.resolve(body.a(i)), 0, site);
      }
      body.insertInstBefore(b, i, packWord0(OP_RC_INC), -1, v, 0, site);
      body.insertInstAfter(i, packWord0(OP_RC_DEC), -1, old, 0, site);
    }
  }
}


// Pass 18 `m4-peephole-drc`: in-block DRC peephole optimization; the output is STAGE_INSTANCE.
//   1. Birth upgrade 0->1: when a new allocation result (or its rep.box) is counted by the rc.inc m4-insert-drc inserted, in the same block with only
//      non-throwing instructions between (birthQuietAt), the birth does not register in the ZCT (BIRTH_SKIP_ZCT); the test is the one the certificate uses
//      (birthQuietAt / BIRTH_WINDOW of mir-cert-verify.gen.ts).
//   2. Adjacent RC cancellation: `rc.inc v` and the immediately following `rc.dec v` in one block cancel (rcPairCancels of opt-rules.gen.ts).
// The caller runs the STAGE_INSTANCE verifier and the certificate (assertCertified) on the output.

import { instTables } from "../verification/verify.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import { type CertBody, BIRTH_WINDOW, birthAllocOp, birthQuietAt, birthOf } from "../verification/mir-cert-verify.gen.ts";
import {
  BIRTH_SKIP_ZCT, BIRTH_REGISTER_ZCT,
  OP_BOX_NEW, OP_CLASS_NEW, OP_OBJ_NEW, OP_RC_INC, OP_REP_BOX, VK_INST,
} from "../ir/ops.ts";
import { rcPairCancels } from "../optimization/opt-rules.gen.ts";

export function peepholeDrc(inst: MirInstance, pointerWidth?: 32 | 64): number {
  const body = inst.func.body;
  let hits = upgradeBirths(inst, pointerWidth);
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      if (body.instBlock(i) < 0) continue;
      const next = body.nextInst(i);
      // opt-rules.gen.ts rcPairCancels; the pass checks the operand.
      if (next >= 0 && rcPairCancels(body.op(i), body.op(next)) && body.resolve(body.a(next)) === body.resolve(body.a(i))) {
        body.removeInst(i);
        body.removeInst(next);
        hits += 2;
      }
    }
  }
  return hits;
}

/** Upgrades an allocation with a registered birth (0) to unregistered (1) when it pairs with a following rc.inc. */
function upgradeBirths(inst: MirInstance, pointerWidth?: 32 | 64): number {
  const body = inst.func.body;
  const tables = instTables(inst.func, pointerWidth);
  let upgradedCount = 0;
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (!birthAllocOp(code)) continue;
      if (birthOf(tables, i) !== BIRTH_REGISTER_ZCT || !pairedInc(inst, tables, i)) continue;
      if (code === OP_CLASS_NEW || code === OP_BOX_NEW) body.setB(i, BIRTH_SKIP_ZCT);
      else if (code === OP_OBJ_NEW) body.setA(i, BIRTH_SKIP_ZCT);
      else body.writeSlot(i, body.b(i), BIRTH_SKIP_ZCT);
      upgradedCount++;
    }
  }
  return upgradedCount;
}

/** Within BIRTH_WINDOW instructions after allocation i, an rc.inc counts its result (or the result's rep.box) and everything before is birthQuietAt. */
function pairedInc(inst: MirInstance, tables: CertBody, i: number): boolean {
  const body = inst.func.body;
  const v = body.result(i);
  for (let j = body.nextInst(i), m = 0; j >= 0 && m < BIRTH_WINDOW; j = body.nextInst(j), m++) {
    const code = body.op(j);
    if (code === OP_RC_INC) {
      const u = body.resolve(body.a(j));
      if (u === v || (body.valueKind(u) === VK_INST && body.op(body.valueDef(u)) === OP_REP_BOX && body.resolve(body.a(body.valueDef(u))) === v)) return true;
    }
    // One quiet predicate for the upgrade, the certificate and Engine-HotReload.
    if (!birthQuietAt(tables, j)) return false;
  }
  return false;
}

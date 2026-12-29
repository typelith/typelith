// The MIR part of a dev build. Per module: m1-lower-hir, verify STAGE_GENERIC. Per function: m3-instantiate (the default
// instance), verify STAGE_OPT, m4-lower-open-poly, m4-legalize-rep, m4-insert-drc, m4-peephole-drc, verify STAGE_INSTANCE. Serial, no cache.

import type { ReadableSeg } from "../../hir/tree/segment.ts";
import type { MirModule } from "../ir/body.ts";
import { lowerModuleHirToMir1 } from "../lowering/m1-lower-hir.ts";
import { foldUnshadowedProbes, instantiateDefault, type MirInstance } from "../optimization/m3-instantiate.ts";
import { insertDrc } from "../legalization/m4-insert-drc.ts";
import { legalizeRep } from "../legalization/m4-legalize-rep.ts";
import { lowerOpenPoly } from "../legalization/m4-lower-open-poly.ts";
import { peepholeDrc } from "../legalization/m4-peephole-drc.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { STAGE_GENERIC, STAGE_INSTANCE, STAGE_OPT, assertCertified, assertVerified, certOraclesOf } from "../verification/verify.ts";

export interface ModuleMirInstances {
  readonly mir1: MirModule;
  readonly instances: readonly MirInstance[];
}

export function lowerModuleMir1(seg: ReadableSeg, view: ProgramView, selected?: ReadonlySet<string>): MirModule {
  const plan = view.overloads?.get(seg.moduleKey);
  const mod = lowerModuleHirToMir1(seg, view, selected);
  for (const fn of mod.funcs) foldUnshadowedProbes(view, mod, fn.body);
  if (plan?.entries.size) {
    // Share the read-only generic body until m3-instantiate clones it.
    for (const fn of mod.funcs.slice()) {
      const entries = plan.entries.get(mod.def(fn.defIdx));
      if (entries) for (const key of [...entries].sort()) mod.funcs.push({ ...fn, overload: true, defIdx: mod.internDef(key) });
    }
  }
  assertVerified(mod, mod.funcs, STAGE_GENERIC, "m1-lower-hir");
  return mod;
}

export function instantiateModuleDev(view: ProgramView, mir1: MirModule, selected?: ReadonlySet<string>, verifyEachPass = false): MirInstance[] {
  const out: MirInstance[] = [];
  for (const fn of mir1.funcs) {
    if (selected !== undefined && !selected.has(mir1.def(fn.defIdx))) continue;
    const inst = instantiateDefault(view, mir1, fn);
    assertVerified(mir1, [inst.func], STAGE_OPT, "m3-instantiate");
    legalizeInstance(view, inst, undefined, verifyEachPass);
    out.push(inst);
  }
  return out;
}

/** The four M4 passes, for dev and release: an instance at STAGE_OPT becomes the final MIR (STAGE_INSTANCE), which has to pass the certificate checker. */
export function legalizeInstance(view: ProgramView, inst: MirInstance, oracles = certOraclesOf(view), verifyEachPass = false): void {
  const mir1 = inst.module;
  lowerOpenPoly(view, inst);
  if (verifyEachPass) assertVerified(mir1, [inst.func], STAGE_OPT, "m4-lower-open-poly");
  legalizeRep(view, inst);
  if (verifyEachPass) assertVerified(mir1, [inst.func], STAGE_INSTANCE, "m4-legalize-rep");
  insertDrc(view, inst, oracles.escape);
  if (verifyEachPass) assertVerified(mir1, [inst.func], STAGE_INSTANCE, "m4-insert-drc");
  peepholeDrc(inst, view.target?.pointerWidth);
  assertVerified(mir1, [inst.func], STAGE_INSTANCE, "m4-peephole-drc");
  assertCertified(mir1, [inst.func], view.types, "m4-peephole-drc", oracles, view.certScratch);
}

export function lowerProgramDev(view: ProgramView, hirModules: ReadonlyMap<string, ReadableSeg>, verifyEachPass = false): ModuleMirInstances[] {
  const mods: MirModule[] = [];
  for (const key of view.initOrder) {
    const seg = hirModules.get(key);
    if (seg !== undefined) mods.push(lowerModuleMir1(seg, view));
  }
  return mods.map((mir1) => ({ mir1, instances: instantiateModuleDev(view, mir1, undefined, verifyEachPass) }));
}

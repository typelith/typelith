// Cross-epoch proofs use an append-only type pool. Never compare IDs from two independent assemblies.
import { ProgramTypePool } from "../../fe/assemble/types-canon.ts";
import { asStrId } from "../../hir/ids.ts";
import { programTypeContext } from "../../mir/ir/program-view.ts";
import type { ReadableSeg } from "../../hir/tree/segment.ts";
import { subtypeEvidence } from "../../hir/types/subtype-driver.ts";
import type { TypeContext } from "../../hir/types/template-match.ts";
import type { MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { calleeSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { fieldStorageRep } from "../../mir/ir/object-layout.ts";
import type { ClassView, ProgramView } from "../../mir/ir/program-view.ts";
import { REP_VALUE } from "../../mir/ir/ops.ts";
import { certBody, certOraclesOf, certPredicates } from "../../mir/verification/verify.ts";
import { gcVerifyMirInstanceCertWith } from "../../mir/verification/mir-cert-verify.gen.ts";
import { funcSigOf } from "../../mir/ir/type-class.ts";
import type { HotBody, HotReturn, HotSignature } from "./hot-admit.gen.ts";
import type { EmissionContext } from "../pipeline.ts";

interface BoundReturn extends HotReturn<number> {
  readonly target: string;
  readonly generation: number;
}

export interface BoundBody extends HotBody<number> {
  readonly returns: readonly BoundReturn[];
}

export function bindBody(body: BoundBody, generations: ReadonlyMap<string, number>): BoundBody {
  return { ...body, returns: body.returns.map(r => ({ ...r, generation: generations.get(r.target) ?? 0 })) };
}

export class HotTypes {
  readonly pool: ProgramTypePool;
  readonly ctx: TypeContext<number>;
  private readonly ids = new Map<number, number>();
  private readonly names: Map<string, number>;

  constructor(input: EmissionContext, previous?: HotTypes, dirty: readonly ReadableSeg[] = []) {
    const { types, decls } = input.program;
    this.pool = previous === undefined ? types : ProgramTypePool.extendFromBase(previous.pool, dirty, decls);
    this.names = previous?.names ?? new Map();
    this.ctx = programTypeContext(input.program, this.pool);
    for (const mod of types.moduleKeys()) {
      const local = types.localToGlobalMapOf(mod)!;
      const joined = this.pool.localToGlobalMapOf(mod);
      if (joined === undefined) continue;
      for (let i = 1; i < local.length; i++) this.ids.set(local[i]!, joined[i]!);
    }
  }

  id(type: number): number {
    const id = this.ids.get(type);
    if (!id) throw new Error(`missing hot type ${type}`);
    return id;
  }

  private binding(name: string): number {
    if (!this.names.has(name)) this.names.set(name, this.names.size);
    return this.names.get(name)!;
  }

  /** Literal getters and methods close over private slots of the literal object.
   * These are environments too, even when the function has no separate env parameter. */
  literalCaptures(view: ProgramView, cls: ClassView): Int32Array {
    const words: number[] = [];
    for (const f of cls.fields) if (f.hidden) {
      words.push(this.binding(f.name), this.binding(f.ownerDef), f.ordinal, 3, f.slot, 0, fieldStorageRep(view, f), this.id(f.type));
    }
    return Int32Array.from(words);
  }

  signature(input: EmissionContext, seg: ReadableSeg, row: number, inst: Pick<MirInstance, "defKey" | "func">): HotSignature<number> {
    const { view } = input;
    const decl = seg.getDecl(row);
    const sig = calleeSig(view, inst.defKey, inst.func);
    const start = decl.captureOffset;
    const words: number[] = [];
    if (start !== 0) {
      const end = start + 2 + seg.extraAt(start + 1);
      if (end > seg.extra.length || (end - start - 2) % 7 !== 0) throw new Error("invalid capture vector");
      for (let p = start + 2; p < end; p += 7) {
        const name = seg.strings.get(asStrId(seg.extraAt(p)));
        const local = seg.extraAt(p + 6);
        words.push(this.binding(name), seg.extraAt(p + 1), seg.extraAt(p + 2), seg.extraAt(p + 3),
          seg.extraAt(p + 4), seg.extraAt(p + 5), REP_VALUE, local === 0 ? 0 : this.id(view.toGlobalType(seg.moduleKey, local)));
      }
    }
    return { signature: this.id(view.decl(inst.defKey)!.type), decls: seg.declWords, row,
      hasEnv: inst.func.env >= 0, params: Int32Array.from(sig.params), result: sig.ret, captures: Int32Array.from(words) };
  }

  /** Retained thunks stay bound to their own generation. Recompute ReturnFits
   * only where publication changes the implementation behind that exact slot. */
  replay(body: BoundBody, key: number, view: ProgramView, changed: ReadonlySet<string>,
      generations: ReadonlyMap<string, number>): BoundBody {
    const returns = body.returns.map(r => {
      if (!changed.has(r.target) || r.generation !== (generations.get(r.target) ?? 0)) return r;
      const decl = view.decl(r.target);
      const ret = decl && funcSigOf(view.types, decl.type)?.ret;
      if (ret === undefined) throw new Error("missing effective return type");
      const actualType = this.id(ret);
      return { ...r, actualType, edges: subtypeEvidence(this.ctx, actualType, r.expectedType) ?? [] };
    });
    return { ...body, key, returns };
  }

  body(input: EmissionContext, inst: MirInstance, key: number): BoundBody {
    const { view } = input;
    const body = certBody(inst.func, undefined, undefined, view.target?.pointerWidth);
    const { top, callableType, repFits, narrow, tier, complete, retSub } = certPredicates(inst.module, inst.func, view.types, certOraclesOf(view));
    const returns: BoundReturn[] = [];
    // Ask the strict decoder itself which calls depend on ReturnFits. Keep its local indices for replay.
    const record = (callee: number, expected: number): boolean => {
      if (!retSub(callee, expected)) return false;
      const decl = view.decl(inst.module.def(callee));
      const ret = decl && funcSigOf(view.types, decl.type)?.ret;
      if (ret === undefined) return false;
      const actualType = this.id(ret), expectedType = this.id(expected);
      returns.push({ target: view.canonical(inst.module.def(callee)), generation: 0,
        callee, expected, actualType, expectedType, edges: subtypeEvidence(this.ctx, actualType, expectedType) ?? [] });
      return true;
    };
    if (!gcVerifyMirInstanceCertWith(body, top, record, callableType, repFits, narrow, tier, complete)) throw new Error(`invalid hot MIR: ${inst.defKey}`);
    return { key, body, top, callable: callableType, repFits, narrow, tier, complete, returns };
  }
}

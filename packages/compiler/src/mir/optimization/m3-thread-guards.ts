import { indexIncomingEdges } from "../analysis/derived.ts";
// Pass `m3-thread-guards` (release only): jump threading over failing type guards.
// Kept for typed-array reads that join as `number | undefined`: without it tests/bench/typed-loop.ts executes 18% more instructions.
//
// A block parameter p whose type is represented as a Value (`number | undefined` from a typed-array read `xs[i]!`, a
// `string | null` join ...) is, on every path out of its block, checked as one primitive domain (number / boolean / string)
// before anything observable happens: an explicit `convert.check` / `convert.widen` of p to the whole domain, or (number
// only) an arithmetic operand that M4 unboxes with a check (release-facts.ts canThrowAfterRepLegalize). An incoming edge whose
// argument is proven to be of another primitive class (or a fresh object) makes that check throw, so the edge is redirected to
// a new block in the same unwind region that performs the same check on the same value (keeping the check's source site)
// and ends in `unreachable`: the exception, its value and its handler are unchanged. When every remaining argument is a
// narrow value of the domain, p's type becomes the domain (number arguments that are all MTY_INT make it MTY_INT), so M4
// no longer boxes the arguments and unboxes p.
// The one mechanism for these joins: m3-narrow-int keeps no `number | undefined` special case of its own.

import { UOP_POS } from "../../hir/schema.ts";
import type { MirBody } from "../ir/body.ts";
import { TY_BOOLEAN, TY_NUMBER, TY_STRING } from "../../hir/types/types.ts";
import { intrinsicInfo, intrinsicParamRep } from "../lowering/intrinsics.ts";
import { canThrowAfterRepLegalize, type ProvenNarrow } from "../facts/release-facts.ts";
import type { ProgramView } from "../ir/program-view.ts";
import {
  CLS_BIGINT, CLS_BOOLEAN, CLS_NULLISH, CLS_NUMBER, CLS_STRING, type TypeClass, classOf, repOfType,
} from "../ir/type-class.ts";
import {
  EFF_PURE, MTY_BOOLEAN, MTY_INT, MTY_NUMBER, MTY_STRING, OP_ARR_LEN, OP_ARR_NEW, OP_BOX_NEW, OP_CLASS_NEW, OP_CLOSURE_MAKE,
  F_CHECK_AT_USE, OP_CLOSURE_STATIC, OP_CONST_NULL, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_FIELD_GET, OP_GLOBAL_GET, OP_INTRINSIC, OP_NUM_BINOP,
  OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_NUM_UNOP, OP_OBJ_NEW, REP_F64, REP_NONE,
  REP_VALUE, T_BR, T_JUMP, T_SWITCH, T_UNREACHABLE, VALUE_READS, VK_BLOCK_PARAM, VK_INST, opInfo, packWord0,
} from "../ir/ops.ts";

interface Domain {
  readonly cls: TypeClass;
  /** The whole domain as a MIR type (the fail block's check target and p's new type). */
  readonly type: number;
  /** The HIR type tag of the whole domain. */
  readonly tag: number;
}

const DOMAINS: readonly Domain[] = [
  { cls: CLS_NUMBER, type: MTY_NUMBER, tag: TY_NUMBER },
  { cls: CLS_BOOLEAN, type: MTY_BOOLEAN, tag: TY_BOOLEAN },
  { cls: CLS_STRING, type: MTY_STRING, tag: TY_STRING },
];

/** Disjoint primitive classes. A void callback can return a value of any class. */
function primitive(c: TypeClass): boolean {
  return c === CLS_NUMBER || c === CLS_BOOLEAN || c === CLS_STRING || c === CLS_BIGINT || c === CLS_NULLISH;
}
/** Results that are freshly allocated objects: never a primitive. */
const FRESH_OBJECT: ReadonlySet<number> = new Set([OP_CLASS_NEW, OP_ARR_NEW, OP_OBJ_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_BOX_NEW]);
/** Number operations whose Value operands M4 unboxes with a number check, in operand order. */
const NUMBER_OPERANDS: ReadonlySet<number> = new Set([OP_NUM_BINOP, OP_NUM_UNOP, OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32]);
/** Blocks visited per (block, parameter) when proving that every path checks the parameter. */
const PATH_BUDGET = 32;

/**
 * Sweeps until nothing changes: narrowing one join can make the operands before another join's check narrow (`xs[i]! * ys[i]!`
 * checks the left join first). `narrowOf` recomputes the narrow facts of the current body.
 */
export function threadGuards(body: MirBody, view: Pick<ProgramView, "types">, narrowOf: () => ProvenNarrow): number {
  const failBlocks = new Set<number>();
  let total = 0;
  for (;;) {
    const n = sweep(body, view, narrowOf, failBlocks);
    if (n === 0) return total;
    total += n;
  }
}

function sweep(body: MirBody, view: Pick<ProgramView, "types">, narrowOf: () => ProvenNarrow, failBlocks: Set<number>): number {
  // Of the body as this sweep found it: asked for at the first question, at the latest before the edit
  let facts: ProvenNarrow | undefined;
  const known = (): ProvenNarrow => facts ??= narrowOf();
  const narrow: ProvenNarrow = (v) => known()(v);
  const types = view.types;
  const handlers = body.handlerBlocks();
  let incoming: ReturnType<typeof indexIncomingEdges> | undefined;
  const isDomainType = (t: number, d: Domain): boolean => t === d.type || (t > 0 && types.getType(t)?.tag === d.tag);
  /** The value an edge argument carries, through widenings that cannot fail (M4 turns the rest into checks). */
  const source = (v: number): number => body.stripWiden(v, (_, widen) => !canThrowAfterRepLegalize(view, body, widen, narrow));
  const failsDomain = (v: number, d: Domain): boolean => {
    const c = classOf(types, body.valueType(v));
    if (body.valueKind(v) === VK_INST) {
      const code = body.op(body.valueDef(v));
      if (code === OP_CONST_NULL || code === OP_CONST_UNDEF) return true;
      if (FRESH_OBJECT.has(code)) return narrow(v);
    }
    return primitive(c) && c !== d.cls && narrow(v);
  };

  /** Instruction i checks p as domain d (the first thing that can fail on p). */
  const checks = (i: number, p: number, d: Domain): boolean => {
    const code = body.op(i);
    const ops = body.valueOperands(i).map((v) => body.resolve(v));
    if (code === OP_CONVERT_CHECK || code === OP_CONVERT_WIDEN) {
      const r = body.result(i);
      return r >= 0 && (body.flags(i) & F_CHECK_AT_USE) === 0 && ops[0] === p && isDomainType(body.valueType(r), d);
    }
    if (d.cls !== CLS_NUMBER) return false;
    const at = ops.indexOf(p);
    if (at < 0) return false;
    if (NUMBER_OPERANDS.has(code) && !(code === OP_NUM_UNOP && body.subop(i) === UOP_POS)) return ops.slice(0, at).every((v) => narrow(v));
    if (code === OP_INTRINSIC) {
      const info = intrinsicInfo(body.a(i));
      if (info === undefined || intrinsicParamRep(info, at) !== REP_F64) return false;
      return ops.slice(0, at).every((v, k) => {
        const need = intrinsicParamRep(info, k);
        return need !== undefined && (need === REP_NONE || need === REP_VALUE || narrow(v));
      });
    }
    return false;
  };
  /** Instruction i has no observable effect and cannot throw. */
  const quiet = (i: number): boolean => {
    const code = body.op(i);
    if (code === OP_GLOBAL_GET) return true;
    if (code === OP_ARR_LEN || code === OP_FIELD_GET) return narrow(body.a(i));
    if (code === OP_INTRINSIC) {
      const info = intrinsicInfo(body.a(i));
      if (info === undefined || info.throws || info.reg === undefined || !info.reg.fieldFree || info.reg.writes) return false;
      return body.valueOperands(i).every((v, k) => {
        const need = intrinsicParamRep(info, k);
        return need !== undefined && (need === REP_NONE || need === REP_VALUE || narrow(v));
      });
    }
    if (code === OP_CONVERT_WIDEN || opInfo(code).effect === EFF_PURE || VALUE_READS.has(code)) {
      return !canThrowAfterRepLegalize(view, body, i, narrow);
    }
    return false;
  };
  /** Every path from `start` checks p as d before any other use of p or anything observable; the first check's site. */
  const mustCheck = (start: number, p: number, d: Domain): number | undefined => {
    const uw = body.unwindBlock(start);
    const memo = new Map<number, boolean>();
    const visiting = new Set<number>();
    let budget = PATH_BUDGET;
    let site: number | undefined;
    let mixedSites = false;
    const visit = (blk: number): boolean => {
      const hit = memo.get(blk);
      if (hit !== undefined) return hit;
      if (visiting.has(blk) || budget <= 0 || body.unwindBlock(blk) !== uw) return false;
      budget--;
      visiting.add(blk);
      const ok = ((): boolean => {
        for (const i of body.instsOf(blk)) {
          if (checks(i, p, d)) {
            const s = body.instSites.get(i) ?? -1;
            if (site === undefined) site = s;
            else if (site !== s) mixedSites = true;
            return true;
          }
          if (body.valueOperands(i).some((v) => body.resolve(v) === p) || !quiet(i)) return false;
        }
        const term = body.termOp(blk);
        if (term !== T_JUMP && term !== T_BR && term !== T_SWITCH) return false;
        if (term !== T_JUMP) {
          const tv = body.resolve(body.termVal(blk));
          if (tv === p || !narrow(tv)) return false;
        }
        const edges = body.edges(blk);
        return edges.length > 0 && edges.every((e) => !e.args.some((a) => body.resolve(a) === p) && visit(e.target));
      })();
      visiting.delete(blk);
      memo.set(blk, ok);
      return ok;
    };
    return visit(start) && !mixedSites ? site ?? -1 : undefined;
  };

  // One join per sweep: the caller recomputes the narrow facts (and the incoming edges) before the next
  for (const b of body.blockOrder()) {
    if (b === body.entryBlock || handlers.has(b) || failBlocks.has(b)) continue;
    const params = body.blockParams(b);
    const uw = body.unwindBlock(b);
    for (let k = 0; k < params.length; k++) {
      const p = params[k]!;
      if (repOfType(types, body.valueType(p)) !== REP_VALUE) continue;
      const edges = ((incoming ??= indexIncomingEdges(body)).get(b) ?? []).filter((e) => body.edges(e.from)[e.k]?.target === b);
      for (const d of DOMAINS) {
        // An edge from another unwind region would enter this one through the fail block: left alone
        const failing = edges.filter((e) => body.unwindBlock(e.from) === uw && failsDomain(source(body.edges(e.from)[e.k]!.args[k]!), d));
        if (failing.length === 0) continue;
        const site = mustCheck(b, p, d);
        if (site === undefined) continue;
        known();
        const fail = body.newBlockLike(b);
        failBlocks.add(fail);
        const q = body.newValue(VK_BLOCK_PARAM, body.valueType(p), fail, body.valueAux(p));
        body.setBlockParams(fail, [q]);
        body.emitValue(fail, packWord0(OP_CONVERT_CHECK), d.type, q, d.type, site);
        body.setTerm(fail, T_UNREACHABLE, -1, -1, -1);
        for (const { from, k: ek } of failing) {
          body.setEdges(from, body.edges(from).map((e, j) => (j === ek ? { target: fail, args: [e.args[k]!] } : e)));
        }
        const keeping = edges.filter((e) => !failing.includes(e));
        const narrowed = keeping.map((e) => source(body.edges(e.from)[e.k]!.args[k]!));
        const ints = narrowed.filter((s) => body.valueType(s) === MTY_INT).length;
        if (narrowed.length > 0 && (ints === 0 || ints === narrowed.length) &&
          narrowed.every((s) => narrow(s) && classOf(types, body.valueType(s)) === d.cls && repOfType(types, body.valueType(s)) !== REP_VALUE)) {
          keeping.forEach((e, j) => {
            body.setEdges(e.from, body.edges(e.from).map((x, n) => {
              if (n !== e.k) return x;
              const args = [...x.args];
              args[k] = narrowed[j]!;
              return { target: x.target, args };
            }));
          });
          body.setValueType(p, ints > 0 ? MTY_INT : d.type);
        }
        return failing.length;
      }
    }
  }
  return 0;
}

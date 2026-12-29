import { indexIncomingEdges } from "../analysis/derived.ts";
// Pass 3 `m2-extract-summary` (release only): the type-flow constraint summary of one module; `m2-solve-tfa` connects the summaries of the
// whole program and solves the fixpoint.
//
// It tracks concrete classes and ordered literal shapes, enough for `m3-specialize-access` to devirtualize across calls:
//   - Source term FlowTerm of a value: walk the pass-through SSA edges back (block parameter <- the argument of each incoming edge,
//     `convert.check / convert.widen` <- operand; a check against a class also filters by it). Ends: obj.new, `class.new C` (exactly C),
//     the k-th parameter of this function, the result of a direct call (`call @F`), or "unknown" (TOP: field / array / global reads,
//     results of dispatch and closure calls, handler block parameters; all take the upper bound of the declared type). `const.null` /
//     `const.undef` are recorded separately (nullish), so that folding cannot swallow a receiver check. The walk is graph reachability, so
//     cycles (loop block parameters) converge by themselves.
//   - Per function: the source term of the return value and of each argument at each direct call site, plus how allocations are used.
//   - The DefKey references of the module that are not the callee of a direct call (`closure.static / closure.make` taking a function
//     value, `global.get`, any SLOT_DEF slot): a function referenced this way may have unseen callers, so `m2-solve-tfa` does not narrow
//     its parameters.
//   - Per `field.set` / `prop.set` (in MIR₁ the class's own code still writes fields with prop.set; M3 / M4 turn it into field.set):
//     the field (class DefKey and name; for prop.set the class of the receiver's static type, undefined if it is no class) and the integer
//     range of the stored value, seen only from the value's own definition (integer constants, bit operations, `arr.len`, arithmetic with
//     both ranges known, ... by the range rules of opt-rules.gen.ts; parameters, call results and loaded values are unknown).
//     `m2-solve-tfa` uses it to union all writes of hidden fields (`#x`, writable only by field.set) into ClosedWorldPlan.fieldIntRange.
// The summary is an in-memory structure and is not cached (release has no MIR cache). It has no write sets of visible fields (name or
// reflective writes need object flow and escape facts), array elements, closure targets, knownStorage or constants.

import { ShapeUses, type KeyUse } from "../analysis/shape-uses.ts";
import { CLS_NUMBER, classDefOf, classOf, type TypeLookup } from "../ir/type-class.ts";
import { FK_CTOR, type FuncKind, type MirBody, type MirFunc, type MirModule, POS_A } from "../ir/body.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import { type IntRange, binopRange, exactRangeFor, unopRange } from "../optimization/opt-rules.gen.ts";
import {
  OP_OBJ_NEW, OP_ARR_LEN, OP_CALL, OP_CALL_CLOSURE, OP_CLASS_NEW, OP_CONST_I32, OP_CONST_NULL, OP_CONST_NUM, OP_CONST_UNDEF, OP_CONVERT_CHECK,
  OP_CONVERT_WIDEN, OP_ENV_GET, OP_FIELD_GET, OP_FIELD_SET, OP_PROP_GET, OP_PROP_HAS, OP_NUM_BINOP, OP_PROP_SET, OP_NUM_UNOP, T_RETURN, VK_BLOCK_PARAM, VK_INST, VK_PARAM,
} from "../ir/ops.ts";

export interface Allocation {
  readonly object: string | readonly string[];
  readonly uses: readonly KeyUse[];
}

/** Sources of a value (union of atoms): when `top` is true the rest is meaningless. Classes and callees are DefKeys of the MIR module's defs table (not canonicalized). */
export interface FlowTerm {
  readonly checked?: readonly { readonly target: string; readonly source: FlowTerm }[];
  readonly top: boolean;
  readonly allocations: readonly Allocation[];
  readonly nullish: boolean;
  /** Positions of parameters of this function (indices into MirFunc.params). */
  readonly params: readonly number[];
  /** Callees of direct calls (their results flow here). */
  readonly results: readonly string[];
}

export const FLOW_TOP: FlowTerm = { top: true, allocations: [], nullish: false, params: [], results: [] };
export const FLOW_NONE: FlowTerm = { top: false, allocations: [], nullish: false, params: [], results: [] };

export interface CallSummary {
  readonly resultUses: readonly KeyUse[];
  readonly callee: string;
  readonly args: readonly FlowTerm[];
}

/**
 * One `field.set` / `prop.set`: cls is a DefKey of the MIR module's defs table (not canonicalized; undefined when the static type of a
 * prop.set receiver is no class: it then counts as a write to every field of that name). range is the integer range of the stored value, undefined = not provably an integer.
 */
export interface FieldWrite {
  readonly cls: string | undefined;
  readonly name: string;
  readonly range: IntRange | undefined;
}

export interface FuncSummary {
  /** DefKey of this function (as written in the module's defs table, not canonicalized). */
  readonly defKey: string;
  readonly kind: FuncKind;
  readonly paramUses: readonly (readonly KeyUse[])[];
  readonly paramCount: number;
  readonly calledParamsMask: bigint;
  /** Has self, has an environment, or is a coroutine step function: parameters are filled by an unseen calling convention, so they are not narrowed. */
  readonly opaqueParams: boolean;
  readonly returns: FlowTerm;
  readonly calls: readonly CallSummary[];
  readonly fieldWrites: readonly FieldWrite[];
  /**
   * Uses of each environment slot's reads (`env.get` of the own environment; empty without an environment); undefined when the
   * environment itself is used otherwise (a coroutine frame, a nested environment read): its slots may be read elsewhere.
   */
  readonly envUses: readonly (readonly KeyUse[])[] | undefined;
  /**
   * A method's reads of its own receiver's fields (`prop.get` / `field.get` on self): the field and the read value's uses;
   * undefined when self is used as anything but a receiver (another function could read its fields).
   */
  readonly selfReads: readonly { readonly name: string; readonly uses: readonly KeyUse[] }[] | undefined;
}

export interface ModuleSummary {
  readonly moduleKey: string;
  readonly funcs: readonly FuncSummary[];
  /** DefKey references that do not occur as the callee of `call` (deduplicated, in order of occurrence). */
  readonly nonCallRefs: readonly string[];
}

/** Source-term walk over one function body (incoming-edge arguments and handler blocks are computed up front). */
export class FlowGraph {
  private readonly incoming: ReturnType<typeof indexIncomingEdges>;
  private readonly handlers: ReadonlySet<number>;
  private readonly mod: MirModule;
  private readonly body: MirBody;
  private readonly params: readonly number[];

  private readonly types: TypeLookup;
  private readonly activeChecks = new Set<number>();
  private readonly sources = new Map<number, FlowTerm>();

  constructor(mod: MirModule, body: MirBody, params: readonly number[], types: TypeLookup = mod.localTypes) {
    this.types = types;
    this.mod = mod;
    this.body = body;
    this.params = params;
    this.handlers = body.handlerBlocks();
    this.incoming = indexIncomingEdges(body);
  }

  private uses?: ShapeUses;
  private readonly origins = new Map<number, Allocation>(); // detour-ok: one FlowGraph interns allocations by SSA value so joins preserve allocation identity

  usesOf(v: number): readonly KeyUse[] {
    this.uses ??= new ShapeUses(this.mod, this.body, this.types);
    return this.uses.of(v);
  }

  termOf(v: number): FlowTerm {
    const { body, mod } = this;
    const checked: { target: string; source: FlowTerm }[] = [];
    const allocations = new Set<Allocation>(); // detour-ok: deduplicate origins within one flow term before joining the bounded receiver set
    let nullish = false;
    const params = new Set<number>();
    const results = new Set<string>();
    const seen = new Set<number>();
    const work = [v];
    while (work.length > 0) {
      const u = body.resolve(work.pop()!);
      if (u < 0 || seen.has(u)) continue;
      seen.add(u);
      const kind = body.valueKind(u);
      if (kind === VK_PARAM) {
        const k = this.params.indexOf(u);
        if (k < 0) return FLOW_TOP;
        params.add(k);
      } else if (kind === VK_BLOCK_PARAM) {
        const b = body.valueDef(u);
        const pos = body.blockParams(b).indexOf(u);
        if (pos < 0 || this.handlers.has(b) || b === body.entryBlock) return FLOW_TOP;
        for (const { args } of this.incoming.get(b) ?? []) {
          const a = args[pos];
          if (a === undefined) return FLOW_TOP;
          work.push(a);
        }
      } else if (kind === VK_INST) {
        const i = body.valueDef(u);
        if (i < 0) return FLOW_TOP;
        const op = body.op(i);
        if (op === OP_CLASS_NEW || op === OP_OBJ_NEW) {
          let origin = this.origins.get(u);
          if (origin === undefined) {
            const object = op === OP_CLASS_NEW ? mod.def(body.a(i)) : mod.shapeNames(body.fixOperand(i, 0));
            origin = { object, uses: this.usesOf(u) };
            this.origins.set(u, origin);
          }
          allocations.add(origin);
        } else if (op === OP_CALL) results.add(mod.def(body.a(i)));
        else if (op === OP_CONVERT_CHECK) {
          const target = classDefOf(this.types, body.b(i));
          if (target === undefined) work.push(body.a(i));
          else {
            // A loop backedge through the same guard gives no additional finite source proof.
            if (this.activeChecks.has(i)) return FLOW_TOP;
            let source = this.sources.get(i);
            if (source === undefined) {
              this.activeChecks.add(i);
              source = this.termOf(body.a(i));
              this.activeChecks.delete(i);
              this.sources.set(i, source);
            }
            checked.push({ target, source });
          }
        } else if (op === OP_CONVERT_WIDEN) work.push(body.a(i));
        else if (op === OP_CONST_NULL || op === OP_CONST_UNDEF) nullish = true;
        else return FLOW_TOP;
      } else {
        return FLOW_TOP;
      }
    }
    return { top: false, checked, allocations: [...allocations], nullish, params: [...params].sort((a, b) => a - b), results: [...results] };
  }
}

export function unionTerms(terms: readonly FlowTerm[]): FlowTerm {
  if (terms.some((t) => t.top)) return FLOW_TOP;
  const checked = terms.flatMap((term) => term.checked ?? []);
  const allocations = new Set<Allocation>(); // detour-ok: deduplicate origins within one flow term before joining the bounded receiver set
  const nullish = terms.some(t => t.nullish);
  const params = new Set<number>();
  const results = new Set<string>();
  for (const t of terms) {
    for (const c of t.allocations) allocations.add(c);
    for (const p of t.params) params.add(p);
    for (const r of t.results) results.add(r);
  }
  return { top: false, checked, allocations: [...allocations], nullish, params: [...params].sort((a, b) => a - b), results: [...results] };
}

/** Instructions whose operand 0 is only accessed as an object (summarizeFunc's selfReads). */
const RECEIVER_OPS: ReadonlySet<number> = new Set([OP_PROP_GET, OP_FIELD_GET, OP_PROP_SET, OP_FIELD_SET, OP_PROP_HAS]);

const U32_RANGE: IntRange = { lo: 0, hi: 2 ** 32 - 1 };
/** How far storedIntRange walks back along operands (values are expression trees; block parameters and cycles are not followed). */
const RANGE_DEPTH = 8;

/**
 * The integer range value v always falls in, decided only by its own definition (no branches, no other functions): integer constants,
 * `arr.len`, widening / checks to number pass through, `num.binop` / `num.unop` follow the range rules of opt-rules.gen.ts (bit
 * operations are int32 / uint32 whatever the operands). undefined = unknown.
 */
function storedIntRange(body: MirBody, types: TypeLookup, v0: number, depth: number, width: 32 | 64): IntRange | undefined {
  if (depth > RANGE_DEPTH) return undefined;
  const v = body.resolve(v0);
  if (body.valueKind(v) !== VK_INST) return undefined;
  const i = body.valueDef(v);
  if (i < 0) return undefined;
  const sub = (x: number): IntRange | undefined => storedIntRange(body, types, x, depth + 1, width);
  let out: IntRange | undefined;
  switch (body.op(i)) {
    case OP_CONST_NUM: {
      const c = joinF64(body.a(i), body.b(i));
      out = Number.isInteger(c) && !Object.is(c, -0) ? { lo: c, hi: c } : undefined;
      break;
    }
    case OP_CONST_I32: out = { lo: body.a(i), hi: body.a(i) }; break;
    case OP_ARR_LEN: out = U32_RANGE; break;
    case OP_NUM_BINOP: out = binopRange(body.subop(i), sub(body.a(i)), sub(body.b(i))); break;
    case OP_NUM_UNOP: out = unopRange(body.subop(i), sub(body.a(i))); break;
    case OP_CONVERT_WIDEN: case OP_CONVERT_CHECK:
      out = classOf(types, body.valueType(v)) === CLS_NUMBER ? sub(body.a(i)) : undefined;
      break;
    default: out = undefined;
  }
  return out !== undefined && exactRangeFor(width, out.lo, out.hi) ? out : undefined;
}

function summarizeFunc(mod: MirModule, fn: MirFunc, width: 32 | 64): FuncSummary {
  const body = fn.body;
  const g = new FlowGraph(mod, body, fn.params);
  const rets: FlowTerm[] = [];
  const calls: CallSummary[] = [];
  const fieldWrites: FieldWrite[] = [];
  let calledParamsMask = 0n;
  const envUses: KeyUse[][] = [];
  const selfReads: { name: string; uses: readonly KeyUse[] }[] = [];
  const self = fn.hasSelf ? fn.params[0] : undefined;
  const env = fn.env >= 0 ? body.resolve(fn.env) : -1;
  let envEscapes = fn.coroStep === true;
  const selfVal = self === undefined ? -1 : body.resolve(self);
  let selfEscapes = fn.coroStep === true;
  for (const b of body.blockOrder()) {
    // A constructor returning its receiver exposes no additional field
    // reads inside the constructor. ShapeUses still tracks the returned alias.
    const forwardsSelf = fn.kind === FK_CTOR && body.termOp(b) === T_RETURN;
    if (selfVal >= 0 && ((!forwardsSelf && body.termVal(b) >= 0 && body.resolve(body.termVal(b)) === selfVal) ||
        body.edges(b).some(e => e.args.some(a => body.resolve(a) === selfVal)))) selfEscapes = true;
    if (env >= 0 && (body.termVal(b) >= 0 && body.resolve(body.termVal(b)) === env || body.edges(b).some(e => e.args.some(a => body.resolve(a) === env)))) envEscapes = true;
    for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (selfVal >= 0 && body.valueOperands(i).some((v, k) => v === selfVal && !(k === 0 && RECEIVER_OPS.has(op)))) selfEscapes = true;
      if (env >= 0 && body.valueOperands(i).some((v, k) => v === env && !(op === OP_ENV_GET && k === 0))) envEscapes = true;
      if (op === OP_ENV_GET && fn.env >= 0 && body.resolve(body.a(i)) === body.resolve(fn.env)) {
        const k = body.b(i);
        while (envUses.length <= k) envUses.push([]);
        envUses[k]!.push(...g.usesOf(body.result(i)));
      } else if ((op === OP_PROP_GET || op === OP_FIELD_GET) && self !== undefined && body.result(i) >= 0 && body.resolve(body.a(i)) === body.resolve(self)) {
        selfReads.push({ name: mod.string(op === OP_PROP_GET ? body.b(i) : body.fixOperand(i, 1)), uses: g.usesOf(body.result(i)) });
      }
      if (body.op(i) === OP_CALL_CLOSURE) {
        for (const k of g.termOf(body.a(i)).params) calledParamsMask |= 1n << BigInt(k);
      }
      if (body.op(i) === OP_CALL) calls.push({ resultUses: body.result(i) < 0 ? [] : g.usesOf(body.result(i)), callee: mod.def(body.a(i)), args: body.listOperands(i).map((a) => g.termOf(a)) });
      if (body.op(i) === OP_FIELD_SET) {
        fieldWrites.push({
          cls: mod.def(body.fixOperand(i, 0)), name: mod.string(body.fixOperand(i, 1)),
          range: storedIntRange(body, mod.localTypes, body.fixOperand(i, 2), 0, width),
        });
      } else if (body.op(i) === OP_PROP_SET) {
        fieldWrites.push({
          cls: classDefOf(mod.localTypes, body.valueType(body.resolve(body.a(i)))), name: mod.string(body.fixOperand(i, 0)),
          range: storedIntRange(body, mod.localTypes, body.fixOperand(i, 1), 0, width),
        });
      }
    }
    if (body.termOp(b) === T_RETURN) rets.push(body.termVal(b) >= 0 ? g.termOf(body.termVal(b)) : { ...FLOW_NONE, nullish: true });
  }
  return {
    defKey: mod.def(fn.defIdx),
    kind: fn.kind,
    paramCount: fn.params.length,
    paramUses: fn.params.map(v => g.usesOf(v)),
    calledParamsMask,
    opaqueParams: fn.hasSelf || fn.env >= 0 || fn.coroStep === true,
    returns: unionTerms(rets),
    calls,
    fieldWrites,
    envUses: envEscapes ? undefined : envUses,
    selfReads: selfEscapes ? undefined : selfReads,
  };
}

export function extractSummary(mod: MirModule, target: { readonly pointerWidth?: 32 | 64 | undefined } = {}): ModuleSummary {
  const refs = new Set<string>();
  for (const fn of mod.funcs) {
    const body = fn.body;
    for (const b of body.blockOrder()) {
      for (const i of body.instsOf(b)) {
        const isCall = body.op(i) === OP_CALL;
        body.forEachDef(i, (d, pos) => { if (!isCall || pos !== POS_A) refs.add(mod.def(d)); });
      }
    }
  }
  return { moduleKey: mod.moduleKey, funcs: mod.funcs.map((fn) => summarizeFunc(mod, fn, target.pointerWidth ?? 64)), nonCallRefs: [...refs] };
}

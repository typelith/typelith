// The three-level verifier of @typelith/compiler/mir: CFG / SSA / dominance (all levels) + the stage rules of STAGE_GENERIC / STAGE_OPT / STAGE_INSTANCE.
// At STAGE_INSTANCE, representations, R1 / R1' unboxing, closure return guards, exception edges and the DRC / Birth rules are decided by the Lean-proven certificate checker
// mir-cert-verify.gen.ts (formal/LithFormal/EngineMirCert); assertCertified runs on every instance at the M4 exit.
// The five alloc.stack conditions (no escape, not across iterations, no callee write, uncounted slot writes, frame budget) are in the certificate too.
// Not implemented: the subtype check of convert.widen, the MSEC_TYPES range.
// Returns a problem list; assertVerified / assertCertified turn a non-empty list into an ICE.

import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import type { MirBody, MirFunc, MirModule } from "../ir/body.ts";
import { computeSplitCfg, dominates } from "../analysis/derived.ts";
import type { EscapeSummary } from "../facts/m2-escape.ts";
import { CertScratch } from "./cert-scratch.ts";
import { MirIce } from "./ice.ts";
import {
  CERT_BARRIER, CERT_BIRTH, CERT_CALLEE, CERT_COUNTS, CERT_INIT, CERT_OK, CERT_RC, CERT_REP, CERT_RETURN, CERT_STACK, CERT_UNBOX,
  STACK_OBJECTS_MAX, type CertBody, birthAllocOp, birthOf, stackInitValue, blockCertOk, certFailureWith, gcCertFailureWith, fixedResultRep, hasRep, stackObjects, stackUseOk, paramUseOk,
  birthEffectsOk, birthQuietAt, handlersOk, replayFirst, replayStack, returnTypeUnconstrained, gcVerifyMirInstanceCertWith,
} from "./mir-cert-verify.gen.ts";
import {
  ALLOW_GENERIC, ALLOW_INSTANCE, FIELD_FIRST, F_CHECK_AT_USE, OP_DBG_SAFEPOINT, F_RT_COUNTS, F_TDZ_STATIC, OP_GLOBAL_GET, OP_TDZ_CHECK, BIRTH_REGISTER_ZCT, BIRTH_SKIP_ZCT, OP_FIELD_GET, OP_FIELD_SET, OP_RC_INC, OP_RC_DEC, OP_REP_BOX, OP_CONVERT_WIDEN, OP_ALLOC_STACK, STACK_SHAPE, REP_VALUE, shapeBase, FIELD_RUNTIME, FIELD_STACK, OP_CALL, OP_CALL_CLOSURE, OP_INTRINSIC, OP_LOCAL_GET, OP_LOCAL_SET, OP_SEND_TABLE,
  REP_BOOL, REP_F64, REP_NONE, REP_REF, SLOT_VAL, T_BR, T_NONE, T_RETURN, T_SWITCH, T_THROW,
  VK_ALIAS, VK_BLOCK_PARAM, VK_INST, VK_PARAM, OP_CORO_LOAD_MODE, OP_CORO_LOAD_VALUE, opInfo, EFF_THROWS, T_JUMP, type SlotKind,
} from "../ir/ops.ts";
import { arrayElemOf, classDefOf, funcSigOf, isPureCallableGuard, repOfType, type TypeLookup } from "../ir/type-class.ts";
import { fieldNamed, subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { fieldTier } from "../legalization/m4-insert-drc.ts";
import { shapeSlot } from "../legalization/m4-lower-open-poly.ts";
import { stackRanks } from "../optimization/m3-stack-reuse.ts";
import { classSlotReps, objectFieldSlot } from "../ir/object-layout.ts";
import { slotRep } from "../legalization/m4-legalize-rep.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

/** The result of call-like opcodes may be omitted (void callee, or nobody uses it). */
const OPTIONAL_RESULT: readonly number[] = [OP_CALL, OP_SEND_TABLE, OP_INTRINSIC, OP_CALL_CLOSURE];

export const STAGE_GENERIC = 1 as const;
export const STAGE_OPT = 2 as const;
export const STAGE_INSTANCE = 3 as const;
export type MirStage = typeof STAGE_GENERIC | typeof STAGE_OPT | typeof STAGE_INSTANCE;

/** The site named in a report (label): instruction (operand, result), block terminator value / outgoing argument / block parameter, function parameter. */
const AT_INST = 0;
const AT_TERM = 1;
const AT_EDGE = 2;
const AT_BLOCK_PARAM = 3;
const AT_PARAM = 4;

export function verifyFunc(mod: MirModule, fn: MirFunc, stage: MirStage): string[] {
  const body = fn.body;
  const problems: string[] = [];
  const where = `${mod.def(fn.defIdx)}`;
  const report = (msg: string): void => { problems.push(`${where}: ${msg}`); };
  const split = computeSplitCfg(body);
  const live = new Set(body.blockOrder());
  const debugSites = body.debugScopes && new Set<number>();
  if (body.debugSuspends) for (const [exit, resume] of body.debugSuspends) {
    if (!live.has(exit) || !live.has(resume) || body.termOp(exit) !== T_RETURN) {
      report(`invalid suspend edge b${exit} -> b${resume}`);
    }
  }
  const reach = new Set<number>(); // detour-ok: reachable block set projected from split.rpo without a duplicate computeCfg(body)
  for (const n of split.rpo) if ((n & 1) === 0) reach.add(n >> 1);
  const instPos = new Map<number, number>();
  const tdz = new Map<number, number[]>();
  for (const b of live) body.instsOf(b).forEach((i, k) => {
    instPos.set(i, k);
    if (body.op(i) !== OP_TDZ_CHECK) return;
    const g = body.a(i);
    const checks = tdz.get(g);
    if (checks === undefined) tdz.set(g, [i]);
    else checks.push(i);
  });
  const params = new Set(fn.env >= 0 ? [...fn.params, fn.env] : fn.params);
  let tables: CertBody | undefined;

  const defBlock = (v: number): number | undefined => {
    const kind = body.valueKind(v);
    if (kind === VK_PARAM) return params.has(v) ? body.entryBlock : undefined;
    if (kind === VK_BLOCK_PARAM) {
      const b = body.valueDef(v);
      return live.has(b) && body.blockParams(b).includes(v) ? b : undefined;
    }
    if (kind === VK_INST) {
      const i = body.valueDef(v);
      if (i < 0 || body.result(i) !== v) return undefined;
      const b = body.instBlock(i);
      return live.has(b) ? b : undefined;
    }
    return undefined;
  };

  // Site names are built only when there is a problem: the verifier runs after every pass, and building names first is one string per instruction
  const label = (block: number, inst: number, at: number): string =>
    at === AT_INST ? `b${block} ${opInfo(body.op(inst)).name}#${inst}` : at === AT_TERM ? `b${block} terminator`
      : at === AT_EDGE ? `b${block} edge arg` : at === AT_BLOCK_PARAM ? `b${block} param` : "param";

  /** A use of v in block (inst ≥ 0 is that instruction, -1 the block end: terminator value and outgoing arguments). */
  const checkUse = (v: number, block: number, inst: number, at: number): void => {
    if (v < 0 || v >= body.valueCount) { report(`${label(block, inst, at)}: bad value v${v}`); return; }
    if (body.valueKind(v) === VK_ALIAS) { report(`${label(block, inst, at)}: unflattened alias v${v}`); return; }
    const db = defBlock(v);
    if (db === undefined) { report(`${label(block, inst, at)}: v${v} has no live definition`); return; }
    if (!reach.has(block)) return;
    if (db === block) {
      if (body.valueKind(v) === VK_INST && inst >= 0) {
        const di = instPos.get(body.valueDef(v));
        const ui = instPos.get(inst);
        if (di === undefined || ui === undefined || di >= ui) report(`${label(block, inst, at)}: v${v} used before its definition`);
      }
      return;
    }
    // Split-block graph: block parameters at the entry node, instruction results at the body node; uses are all at the body node
    const defNode = body.valueKind(v) === VK_INST ? db * 2 + 1 : db * 2;
    if (!dominates(split, defNode, block * 2 + 1)) report(`${label(block, inst, at)}: definition of v${v} (b${db}) does not dominate use in b${block}`);
  };

  const checkRep = (v: number, block: number, inst: number, at: number): void => {
    const rep = body.valueRep(v);
    if (stage !== STAGE_INSTANCE && rep !== REP_NONE) report(`${label(block, inst, at)}: v${v} has rep ${rep} before m4-legalize-rep`);
  };
  // Operand slot checks: one closure that reads the current instruction (not one per instruction)
  let slotBlock = -1;
  let slotInst = -1;
  const checkSlot = (kind: SlotKind, pos: number): void => {
    if (kind === SLOT_VAL) checkUse(body.readSlot(slotInst, pos), slotBlock, slotInst, AT_INST);
  };

  for (const p of params) checkRep(p, -1, -1, AT_PARAM);
  // Contiguous exception regions: a block with a single normal incoming edge and a JUMP out, whose predecessor and successor are in the same try (equal unwindBlock
  // ≥ 0), but itself in no try while it has throwing instructions: those exceptions would bypass the handler (a new block that forgot to copy unwindBlock).
  // Blocks of nested try point to the inner handler (≠ -1) and do not count.
  const normalPreds = new Map<number, number[]>();
  for (const b of live) for (const t of body.edgeTargets(b)) {
    const list = normalPreds.get(t);
    if (list === undefined) normalPreds.set(t, [b]); else list.push(b);
  }
  for (const b of live) {
    const ps = normalPreds.get(b) ?? [];
    if (body.unwindBlock(b) !== -1 || ps.length !== 1 || body.termOp(b) !== T_JUMP) continue;
    const u = body.unwindBlock(ps[0]!);
    if (u < 0 || body.unwindBlock(body.edgeTargets(b)[0]!) !== u) continue;
    const thrower = body.instsOf(b).find((i) => (opInfo(body.op(i)).effect & EFF_THROWS) !== 0);
    if (thrower !== undefined) report(`b${b}: ${opInfo(body.op(thrower)).name}#${thrower} can throw but the block has no unwindBlock while its predecessor b${ps[0]} and successor unwind to b${u} (block created without inheriting the try region)`);
  }
  for (const b of live) {
    const term = body.termOp(b);
    if (term === T_NONE) report(`b${b}: missing terminator`);
    for (const p of body.blockParams(b)) checkRep(p, b, -1, AT_BLOCK_PARAM);
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      const info = opInfo(code);
      if (code === OP_DBG_SAFEPOINT) {
        const offset = body.b(i);
        const count = offset >= 0 && offset < body.extra.len ? body.extra.get(offset) : -1;
        if (count < 0 || offset + count >= body.extra.len) {
          report(`${label(b, i, AT_INST)}: malformed root vector`);
          continue;
        }
        if (body.a(i) < 0 || !body.debugScopes?.has(body.a(i))) {
          report(`${label(b, i, AT_INST)}: no lexical scope for inspect site ${body.a(i)}`);
        }
        // Each initialized binding consumes one leading operand. TDZ entries
        // consume none. M4 appends additional GC roots after this prefix.
        const site = body.a(i);
        if (debugSites?.has(site)) report(`${label(b, i, AT_INST)}: duplicate inspect site ${site}`);
        debugSites?.add(site);
        let prefix = 0;
        const locations = body.debugLocations?.get(site);
        let guards = 0;
        for (let scope = body.debugScopes?.get(site); scope; scope = scope.parent) {
          for (const id of scope.bindings) {
            if (!body.debugOrigins?.has(id)) report(`${label(b, i, AT_INST)}: missing binding ${id}`);
            const loc = locations?.get(id);
            if (!loc) continue;
            if (loc.operand !== prefix++) report(`${label(b, i, AT_INST)}: invalid binding order`);
            if (loc.guard >= 0 && loc.guard !== locations!.size + guards++) report(`${label(b, i, AT_INST)}: invalid initialization guard`);
          }
        }
        if (prefix !== (locations?.size ?? 0)) report(`${label(b, i, AT_INST)}: unknown debug binding`);
        prefix += guards;
        if (prefix > count || (stage !== STAGE_INSTANCE && prefix !== count)) {
          report(`${label(b, i, AT_INST)}: missing debug operands for site ${site}`);
        }
        tables ??= instTables(fn);
        if (body.word0(i) !== OP_DBG_SAFEPOINT || body.result(i) !== -1 || birthQuietAt(tables, i)) {
          report(`${label(b, i, AT_INST)}: invalid observation barrier`);
        }
        // The normal checkUse below proves the definition dominates this exact
        // row, including split exception edges. Only managed reps are roots.
        // Before legalization these are lexical uses with REP_NONE. checkUse
        // still validates them at every stage. Only M4 builds the root vector.
        if (stage === STAGE_INSTANCE) for (const v of body.listOperands(i)) {
          if (v < 0 || v >= body.valueCount || !hasRep(tables, v) ||
              (body.valueRep(v) !== REP_REF && body.valueRep(v) !== REP_VALUE)) {
            report(`${label(b, i, AT_INST)}: invalid root representation v${v}`);
          }
        }
      }
      if (code === OP_CORO_LOAD_VALUE || code === OP_CORO_LOAD_MODE) {
        const param = fn.params[code === OP_CORO_LOAD_VALUE ? 2 : 1];
        if (!fn.coroStep || param !== body.a(i) || body.valueType(body.result(i)) !== body.valueType(param))
          report(`${label(b, i, AT_INST)}: invalid coroutine resume parameter`);
      }
      if (code === OP_GLOBAL_GET && (body.flags(i) & F_TDZ_STATIC) === 0 && reach.has(b)) {
        // Unwind leaves the block before its checks have necessarily succeeded.
        const checked = tdz.get(body.a(i))?.some(check => {
          const from = body.instBlock(check);
          return from === b ? instPos.get(check)! < instPos.get(i)! : dominates(split, from * 2 + 1, b * 2 + 1);
        });
        if (!checked) report(`${label(b, i, AT_INST)}: no dominating tdz.check for global ${body.a(i)}`);
      }
      if (stage === STAGE_GENERIC && (info.stage & ALLOW_GENERIC) === 0) report(`${label(b, i, AT_INST)}: instance-only op in MIR1`);
      if (stage === STAGE_INSTANCE && (info.stage & ALLOW_INSTANCE) === 0) report(`${label(b, i, AT_INST)}: generic op left in MIRi`);
      slotBlock = b;
      slotInst = i;
      body.forEachSlot(i, checkSlot);
      if (code === OP_ALLOC_STACK && body.subop(i) === STACK_SHAPE) {
        // The sealed layout uses a negative handle instead of obj.new's list.
        tables ??= instTables(fn);
        for (let slot = 1; slot < body.b(i); slot++) {
          const v = stackInitValue(tables, i, slot);
          checkUse(v, b, i, AT_INST);
          if (v >= 0 && v < body.valueCount && body.valueRep(v) !== REP_VALUE) {
            report(`${label(b, i, AT_INST)}: unboxed shape initializer v${v}`);
          }
        }
      }
      const r = body.result(i);
      if (r >= 0 && !info.result) report(`${label(b, i, AT_INST)}: op has no result but defines v${r}`);
      if (r < 0 && info.result && !OPTIONAL_RESULT.includes(code)) report(`${label(b, i, AT_INST)}: missing result`);
      if (r >= 0) {
        checkRep(r, b, i, AT_INST);
        if (stage === STAGE_INSTANCE) {
          const fixed = fixedResultRep(code);
          if (fixed !== REP_NONE && body.valueRep(r) !== fixed) report(`${label(b, i, AT_INST)}: expected rep ${fixed}`);
        }
      }
      if (code === OP_LOCAL_GET || code === OP_LOCAL_SET) {
        if (body.a(i) < 0 || body.a(i) >= fn.localSlots.length) report(`${label(b, i, AT_INST)}: local slot ${body.a(i)} out of range`);
      }
      if (stage !== STAGE_INSTANCE && birthAllocOp(code)) {
        if (tables === undefined) tables = instTables(fn);
        const birth = birthOf(tables, i);
        if (birth !== BIRTH_REGISTER_ZCT) report(`${label(b, i, AT_INST)}: birth ${birth} (only m4-peephole-drc may upgrade to 1)`);
      }
    }
    const tv = body.termVal(b);
    if (term === T_BR || term === T_SWITCH || term === T_THROW || (term === T_RETURN && tv >= 0)) checkUse(tv, b, -1, AT_TERM);
    for (const e of body.edges(b)) {
      if (!live.has(e.target)) { report(`b${b}: edge to dead block b${e.target}`); continue; }
      const n = body.blockParams(e.target).length;
      if (n !== e.args.length) report(`b${b}: edge to b${e.target} passes ${e.args.length} args for ${n} params`);
      for (const a of e.args) checkUse(a, b, -1, AT_EDGE);
    }
    const u = body.unwindBlock(b);
    if (u >= 0 && (!live.has(u) || body.blockParams(u).length !== 1)) report(`b${b}: unwind target b${u} must be a live block with exactly one param`);
  }
  return problems;
}

export function verifyModule(mod: MirModule, funcs: readonly MirFunc[], stage: MirStage): string[] {
  const out: string[] = [];
  for (const fn of funcs) pushAll(out, verifyFunc(mod, fn, stage));
  return out;
}

export function assertVerified(mod: MirModule, funcs: readonly MirFunc[], stage: MirStage, after: string): void {
  const problems = verifyModule(mod, funcs, stage);
  if (problems.length > 0) throw new MirIce(mod.moduleKey, -1, `MIR verification failed after ${after}:\n  ${problems.join("\n  ")}`);
}

/**
 * Result types with no return contract besides the internal raw ones (`rawType`): exactly `unknown` and `void`, through
 * deferred links (ValueSemantics.lean `ReturnFits`: a `void` return drops the word). A union is never exempt, not even
 * `void | undefined` or `T | void`: `Denotes (T | void)` is `Denotes T` plus `undefined`, not every word.
 * The certificate's oracle and m4-legalize-rep's guard decision share it.
 */
export function unconstrainedReturn(types: TypeLookup): (t: number) => boolean {
  return (t: number): boolean => returnTypeUnconstrained(types, t);
}

/**
 * The four tables of `fn`'s body and its layout, as the certificate reads them (MirCertSpec.lean `CertBody`).
 * With a `scratch` the layout arrays are reused: the result is valid until the next call with the same scratch.
 */
export function certBody(fn: MirFunc, scratch?: CertScratch, escape?: EscapeSummary, pointerWidth?: 32 | 64): CertBody {
  const layout = (scratch ?? new CertScratch()).project(fn);
  const { useInsts, useSlots } = layout;
  let useSummary: Int32Array | undefined;
  if (escape) for (let u = 0; u < useInsts.length; u++) {
    const bits = escape.use(fn, useInsts[u]!, useSlots[u]!);
    if (bits) (useSummary ??= new Int32Array(useInsts.length))[u] = bits;
  }
  return projectTables(fn, layout, pointerWidth, escape?.params(fn), useSummary);
}

const NO_LAYOUT = new Int32Array(0);
const table = (v: { readonly buf: Int32Array; readonly len: number }): Int32Array => v.buf.subarray(0, v.len);

/**
 * The four tables without the layout projection (empty order / use lists): enough for readers of one instruction such as
 * `birthOf`, which the STAGE_GENERIC / STAGE_OPT check calls after every pass (no CertScratch, no projection).
 */
export function instTables(fn: MirFunc, pointerWidth?: 32 | 64): CertBody {
  return projectTables(fn, EMPTY_LAYOUT, pointerWidth);
}

const EMPTY_LAYOUT = {
  order: NO_LAYOUT, orderBlock: NO_LAYOUT, liveBlocks: NO_LAYOUT, params: NO_LAYOUT, useInsts: NO_LAYOUT, useSlots: NO_LAYOUT, useValues: NO_LAYOUT,
};

function projectTables(fn: MirFunc, layout: ReturnType<CertScratch["project"]>,
  pointerWidth?: 32 | 64, paramSummary?: Int32Array, useSummary?: Int32Array): CertBody {
  const body = fn.body;
  return {
    insts: table(body.insts), values: table(body.values), blocks: table(body.blocks), extra: table(body.extra),
    order: layout.order, orderBlock: layout.orderBlock, liveBlocks: layout.liveBlocks, params: layout.params,
    useInsts: layout.useInsts, useSlots: layout.useSlots, useValues: layout.useValues, paramSummary, useSummary, pointerWidth,
  };
}

const CERT_RULES: readonly (readonly [number, string])[] = [
  [CERT_REP, "invalid producer representation, definition or flags in MIRi"],
  [CERT_UNBOX, "rep.unbox without a tag check or local proof evidence (R1 / R1′)"],
  [CERT_RETURN, "call.closure result typed without a return guard"],
  [CERT_CALLEE, "call.closure with F_CALLEE_PROVEN whose callee is not a proven closure object"],
  [CERT_RC, "rc.* on a value that cannot be a heap reference"],
  [CERT_BIRTH, "Birth 1 without a paired rc.inc right after the allocation"],
  [CERT_INIT, "initialising Value write without its rc.inc right after the allocation"],
  [CERT_BARRIER, "bare Value store without the rc.inc / old-value rc.dec write barrier"],
  [CERT_COUNTS, "store through a counting runtime entry without F_RT_COUNTS"],
  [CERT_STACK, "alloc.stack over the per-object budget, counted store into a stack object, or release of a value read from one"],
];

/**
 * Narrow field storage, a trusted oracle beside `top`: field `name` of
 * class `cls` is FieldView.narrowStorage and a read of it unboxes to `rep` without a tag check — for REP_REF to class `target`
 * when there is one. undefined target = no class.
 */
export type NarrowField = (cls: string, name: string, rep: number, target: string | undefined) => boolean;

export const NO_NARROW_FIELDS: NarrowField = () => false;

/** The narrow-storage oracle of a program (program-view.ts FieldView.narrowStorage); m4-legalize-rep's PROOF_FIELD producer asks the same. */
export function narrowFieldOracle(view: ProgramView): NarrowField {
  return (cls, name, rep, target) => {
    const info = view.classInfo(view.canonical(cls));
    const f = info === undefined ? undefined : fieldNamed(info, name);
    if (f === undefined || !f.narrowStorage || slotRep(repOfType(view.types, f.type)) !== rep) return false;
    if (rep !== REP_REF || target === undefined) return rep === REP_REF || rep === REP_F64 || rep === REP_BOOL;
    // the field's class must be the target or one of its subclasses
    const want = view.canonical(target);
    for (let c = classDefOf(view.types, f.type); c !== undefined; c = view.classInfo(view.canonical(c))?.superDef) {
      if (view.canonical(c) === want) return true;
    }
    return false;
  };
}

/** The declared type of the slot that field.set `i` writes, when reads of it are unchecked pointers (narrow storage); undefined for any other slot. */
export function narrowStoreType(view: ProgramView, mod: MirModule, body: MirBody, i: number): number | undefined {
  if (body.fixOperand(i, 0) < 0) return undefined;
  const info = view.classInfo(view.canonical(mod.def(body.fixOperand(i, 0))));
  const f = info === undefined ? undefined : fieldNamed(info, mod.string(body.fixOperand(i, 1)));
  return f !== undefined && f.narrowStorage && slotRep(repOfType(view.types, f.type)) === REP_REF ? f.type : undefined;
}

/** Behind the type an inlined call site claims for a result (F_CHECK_AT_USE): the claim is no evidence, the operand may be. */
function viewedOperand(body: MirBody, value: number): number {
  let v = body.resolve(value);
  while (body.valueKind(v) === VK_INST && (body.flags(body.valueDef(v)) & F_CHECK_AT_USE) !== 0) v = body.resolve(body.a(body.valueDef(v)));
  return v;
}

/**
 * What lets `value` into such a slot unchecked: it is a pointer (every way to one is an allocation, a checked unboxing or a checked
 * parameter) of a subtype of `type`, or it was read from another slot of the same kind and type. An array is a pointer to an array
 * whatever its elements: every read of one looks at the header and checks the element where it is used. m4-legalize-rep checks any
 * other value; certifyFunc rejects a store without such evidence.
 */
export function narrowStoreProven(view: ProgramView, mod: MirModule, body: MirBody, value: number, type: number): boolean {
  let v = viewedOperand(body, value);
  if (body.valueRep(v) === REP_VALUE) {
    if (body.valueKind(v) !== VK_INST) return false;
    const d = body.valueDef(v);
    if (body.op(d) === OP_FIELD_GET) return narrowStoreType(view, mod, body, d) === type;
    if (body.op(d) !== OP_REP_BOX) return false;
    v = viewedOperand(body, body.a(d));
  }
  if (body.valueRep(v) !== REP_REF) return false;
  // m4 turns a widening of a pointer into an alias of it: its type is a claim of the source, the evidence is the pointer's own
  while (body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_CONVERT_WIDEN) {
    const from = body.resolve(body.a(body.valueDef(v)));
    if (body.valueRep(from) !== REP_REF) break;
    v = from;
  }
  const have = body.valueType(v);
  return have === type || have > 0 && (isSubtypeOf(subtypeCtxOf(view), have, type) ||
    arrayElemOf(view.types, have) !== undefined && arrayElemOf(view.types, type) !== undefined);
}

function unprovenNarrowStore(view: ProgramView, mod: MirModule, fn: MirFunc): string | undefined {
  const body = fn.body;
  for (const b of body.blockOrder()) {
    for (let i = body.firstInst(b); i >= 0; i = body.nextInst(i)) {
      if (body.op(i) !== OP_FIELD_SET) continue;
      const type = narrowStoreType(view, mod, body, i);
      if (type !== undefined && !narrowStoreProven(view, mod, body, body.fixOperand(i, 2), type)) {
        return `${mod.def(fn.defIdx)}: b${b} field.set#${i}: unchecked value for the narrow field ${mod.string(body.fixOperand(i, 1))}`;
      }
    }
  }
  return undefined;
}

/** Declared return type of closure function `defKey` is a subtype of call-site `targetType`. */
export type RetSubOracle = (defKey: string, targetType: number) => boolean;

export const NO_RET_SUB: RetSubOracle = () => false;

export function retSubOracle(view: ProgramView): RetSubOracle {
  const ctx = subtypeCtxOf(view);
  return (defKey, targetType) => {
    const decl = view.decl(defKey);
    const ret = decl === undefined ? undefined : funcSigOf(view.types, decl.type)?.ret;
    return ret !== undefined && isSubtypeOf(ctx, ret, targetType);
  };
}

/** Program-level host oracles passed to the strict Engine-MirCert certificate (`gcVerifyMirInstanceCertWith`). */
export interface CertOracles {
  readonly escape?: EscapeSummary | undefined;
  readonly stackView?: ProgramView | undefined;
  readonly retSub?: RetSubOracle | undefined;
  readonly narrowField?: NarrowField | undefined;
}

export const NO_CERT_ORACLES: CertOracles = {};

const certOraclesCache = new WeakMap<ProgramView, CertOracles>();

export function certOraclesOf(view: ProgramView): CertOracles {
  let cached = certOraclesCache.get(view);
  if (cached !== undefined) return cached;
  cached = {
    stackView: view,
    retSub: retSubOracle(view),
    narrowField: narrowFieldOracle(view),
  };
  certOraclesCache.set(view, cached);
  return cached;
}

const valueOperand = (op: number, p: number): boolean => {
  const info = opInfo(op);
  return (p === 0 ? info.a : p === 1 ? info.b : info.xfix[p - 2]) === SLOT_VAL;
};

// These describe the opcode grammar, independent of forEachSlot, edges and
// the projected use vectors. Lean decodes the actual operands and edge words.
function stackProjectionOk(cert: CertBody, mod: MirModule, fn: MirFunc, view: ProgramView | undefined): boolean {
  if (stackObjects(cert) === 0) return true;
  if (view === undefined) return false;
  const layout = (id: number) => id >= 0 && id < mod.defs.length ? view.classInfo(view.canonical(mod.def(id))) : undefined;
  return replayStack(cert, stackRanks(fn.body), op => opInfo(op).xfix.length, op => opInfo(op).xlist,
    valueOperand,
    id => {
      if (id < 0) {
        const shape = mod.shapes[fn.body.extra.get(shapeBase(id))];
        return shape === undefined ? -1 : objectFieldSlot(shape.names.length);
      }
      const cls = layout(id);
      return cls === undefined || cls.fields.some(f => f.inherited !== undefined) ? -1 : classSlotReps(view, cls).length;
    },
    (id, owner, name) => {
      if (id < 0) return owner === id ? shapeSlot(mod, fn.body.extra.get(shapeBase(id)), name) : -1;
      const cls = layout(id), base = layout(owner);
      if (cls === undefined || base === undefined || name < 0 || name >= mod.strings.length) return -1;
      const f = fieldNamed(base, mod.string(name));
      if (f === undefined || !cls.fields.some(g => g.slot === f.slot && g.name === f.name)) return -1;
      return f.slot;
    });
}

export function certPredicates(mod: MirModule, fn: MirFunc, types: TypeLookup, oracles: CertOracles) {
  const top = unconstrainedReturn(types);
  const retSubFn = oracles.retSub ?? NO_RET_SUB;
  const narrowField = oracles.narrowField ?? NO_NARROW_FIELDS;
  const retSub = (defIdx: number, t: number): boolean => defIdx >= 0 && defIdx < mod.defs.length && retSubFn(mod.def(defIdx), t);
  const callableType = (t: number): boolean => isPureCallableGuard(types, t);
  const repFits = (t: number, rep: number): boolean => slotRep(repOfType(types, t)) === rep;
  const narrow = (cls: number, name: number, rep: number, target: number): boolean =>
    cls >= 0 && cls < mod.defs.length && name >= 0 && name < mod.strings.length && target < mod.defs.length &&
    narrowField(mod.def(cls), mod.string(name), rep, target >= 0 ? mod.def(target) : undefined);
  const complete = (shape: number, slots: number): boolean => mod.shapes[shape]?.names.length === slots - objectFieldSlot(0);
  const tier = (i: number): number => {
    const body = fn.body;
    if (body.op(i) === OP_FIELD_GET) {
      // Ordinary reads never guard. A tagged old read must start a barrier.
      if (body.subop(i) === FIELD_RUNTIME) return FIELD_RUNTIME;
      const inc = body.nextInst(i);
      if (inc < 0 || body.op(inc) !== OP_RC_INC) return -1;
      const set = body.nextInst(inc);
      if (set < 0 || body.op(set) !== OP_FIELD_SET) return -1;
    }
    return fieldTier(oracles.stackView, mod, fn, i);
  };
  return { top, retSub, callableType, repFits, narrow, tier, complete };
}

/** The certificate's verdict on one MIRᵢ function; on rejection, every failing instruction, block and parameter. */
export function certifyFunc(
  mod: MirModule,
  fn: MirFunc,
  types: TypeLookup,
  oracles: CertOracles = NO_CERT_ORACLES,
  scratch?: CertScratch,
): string[] {
  const cert = certBody(fn, scratch, oracles.escape, oracles.stackView?.target?.pointerWidth);
  const { top, retSub, callableType, repFits, narrow, tier, complete } = certPredicates(mod, fn, types, oracles);
  if (gcVerifyMirInstanceCertWith(cert, top, retSub, callableType, repFits, narrow, tier, complete)) {
    // Engine-MirCert verifies Birth, DRC, producers and non-escape over
    // the complete instruction/use vectors, including every poll. Its host
    // projection owns SSA initialization and the physical operand grammar.
    // Replay those checks even when the caller invokes certifyFunc directly.
    if (fn.body.debugScopes || cert.order.some(i => fn.body.op(i) === OP_DBG_SAFEPOINT)) {
      const errors = verifyFunc(mod, fn, STAGE_INSTANCE);
      if (errors.length) return errors;
    }
    if (!birthEffectsOk(op => opInfo(op).effect)) return ["Birth quiet opcode has an observing or exceptional effect"];
    if (!stackProjectionOk(cert, mod, fn, oracles.stackView)) return ["alloc.stack operand projection, lifetime or field layout mismatch"];
    if (cert.order.some(i => fn.body.op(i) === OP_FIELD_SET && fn.body.subop(i) === FIELD_FIRST) &&
        !replayFirst(cert, op => opInfo(op).xfix.length, op => opInfo(op).xlist, valueOperand)) {
      return [`${mod.def(fn.defIdx)}: a first store into an object that may have been touched before`];
    }
    const bare = oracles.stackView === undefined ? undefined : unprovenNarrowStore(oracles.stackView, mod, fn);
    if (bare !== undefined) return [bare];
    return [];
  }
  // The boolean verdict is final. Replaying host oracles and formatting rows
  // may fail independently, so keep that work outside the acceptance path.
  try {
    const where = `${mod.def(fn.defIdx)}`;
    const problems: string[] = [];
    for (let k = 0; k < cert.order.length; k++) {
      const code = gcCertFailureWith(cert, top, retSub, callableType, repFits, narrow, tier, complete, k);
      if (code === CERT_OK) continue;
      const i = cert.order[k]!;
      if (code === CERT_BIRTH && birthOf(cert, i) !== BIRTH_SKIP_ZCT) {
        problems.push(`${where}: invalid Birth ${birthOf(cert, i)} at ${opInfo(fn.body.op(i)).name}#${i}`);
        continue;
      }
      // The GC entry checks release pairing before the ordinary stack and
      // representation rules. Replay the local rule to distinguish the cause.
      if (code === CERT_RC && fn.body.op(i) === OP_RC_DEC) {
        const local = certFailureWith(cert, top, retSub, callableType, repFits, narrow, k);
        if (local === CERT_OK || local === CERT_STACK) {
          const reason = local === CERT_STACK ? "release of a value read from a stack object" : "orphan rc.dec";
          problems.push(`${where}: b${cert.orderBlock[k]} rc.dec#${i}: ${reason}`);
          continue;
        }
      }
      if (code === CERT_BARRIER && fn.body.op(i) === OP_FIELD_SET &&
          tier(i) === FIELD_STACK && (fn.body.flags(i) & F_RT_COUNTS) !== 0) {
        problems.push(`${where}: b${cert.orderBlock[k]} field.set#${i}: counted store into a stack object`);
        continue;
      }
      const missingCounts = code === CERT_BARRIER && fn.body.op(i) === OP_FIELD_SET &&
        tier(i) === FIELD_RUNTIME && (fn.body.flags(i) & F_RT_COUNTS) === 0;
      const rule = CERT_RULES.find(([c]) => c === (missingCounts ? CERT_COUNTS : code))?.[1] ?? `rule ${code}`;
      problems.push(`${where}: b${cert.orderBlock[k]} ${opInfo(fn.body.op(i)).name}#${i}: ${rule}`);
    }
    for (const b of cert.liveBlocks) {
      if (!blockCertOk(cert, b)) problems.push(`${where}: b${b}: block parameter without rep, or exception edge not onto one Value parameter`);
    }
    for (const p of cert.params) if (!hasRep(cert, p)) problems.push(`${where}: param v${p} has no rep in MIRi`);
    for (let u = 0; u < cert.useValues.length; u++) {
      if (cert.paramSummary && !paramUseOk(cert, u)) {
        const i = cert.useInsts[u]!;
        const at = i < 0 ? "terminator or edge" : `${opInfo(fn.body.op(i)).name}#${i} operand ${cert.useSlots[u]}`;
        problems.push(`${where}: parameter summary violated by v${cert.useValues[u]} at ${at}`);
      }
      if (stackUseOk(cert, u)) continue;
      const i = cert.useInsts[u]!;
      problems.push(`${where}: stack object v${cert.useValues[u]} escapes: used by ${i < 0 ? "a terminator or edge" : `${opInfo(fn.body.op(i)).name}#${i} (operand ${cert.useSlots[u]})`} (alloc.stack)`);
    }
    if (stackObjects(cert) > STACK_OBJECTS_MAX) problems.push(`${where}: ${stackObjects(cert)} stack objects over the frame budget of ${STACK_OBJECTS_MAX} (alloc.stack)`);
    // The certificate's own handler rule names the remaining failure. A stateful
    // oracle can disagree on replay even with valid handlers.
    if (!handlersOk(cert)) problems.push(`${where}: invalid exception edge (handler ownership or liveness)`);
    if (problems.length === 0) problems.push(`${where}: MIR certificate rejected without a reproducible diagnostic`);
    return problems;
  } catch (error) {
    return [`${mod.moduleKey} def#${fn.defIdx}: MIR certificate rejected, diagnostic replay failed: ${String(error)}`];
  }
}

/** M4 exit: the certificate must accept every instance before M5 sees it (Engine-MirCert). */
export function assertCertified(
  mod: MirModule,
  funcs: readonly MirFunc[],
  types: TypeLookup,
  after: string,
  oracles: CertOracles = NO_CERT_ORACLES,
  scratch?: CertScratch,
): void {
  const reusable = scratch ?? (funcs.length > 0 ? new CertScratch() : undefined);
  const problems: string[] = [];
  for (const fn of funcs) pushAll(problems, certifyFunc(mod, fn, types, oracles, reusable));
  if (problems.length > 0) throw new MirIce(mod.moduleKey, -1, `MIR certificate rejected after ${after}:\n  ${problems.join("\n  ")}`);
}

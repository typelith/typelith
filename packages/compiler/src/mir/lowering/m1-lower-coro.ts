// Coroutines in m1-lower-hir:
//   - `async function`, `function*` and `async function*`, methods and closures too, become two functions. The start function has the original
//     DefKey and signature: it makes the coroutine frame and calls std's language item (asyncStart / genStart / agStart). The step function
//     `<declaration path>@step` is the code of the frame's closure, with the signature `(co, mode, value)`; std calls it for every resumption.
//   - A suspension point returns at once and registers the block to resume at. m1-corosplit builds the dispatch at the entry and moves values
//     that are live across a suspension into the frame.
// The frame (the environment of the step closure, all SlotKind::Value): [state, captures 0..nc), self (methods), parameters…, locals of parameter
// initializers…, local slots…, values live across a suspension…]. The state is in slot 0 of every step, where the runtime reads it for the
// `stack` of an error (lith-runtime `lithrt_error_frames_awaiting`); a step reads capture k of the function at slot 1 + k (`envBase`).

import { INTERNAL_KEY_PREFIX, asBindingId, asNodeId, isLibraryModule, makeDefKey, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { forEachChild, splitF64 } from "../../hir/tree/ops.ts";
import { FLAG_YIELD_DELEGATE, HK_CAPTURE_GET, HK_LET } from "../../hir/schema.ts";
import { FK_INIT, FK_NORMAL, type FuncKind, type MirFunc } from "../ir/body.ts";
import { walk } from "./m1-scan.ts";
import { lowerReturn } from "./m1-lower-ctl.ts";
import type { FuncLowerer } from "./m1-lower-hir.ts";
import { coroSplit } from "./m1-corosplit.ts";
import {
  F_CHECK_AT_USE, IN_CORO_AG_DELEGATE_CALL, IN_CORO_AG_DELEGATE_NO_THROW, IN_CORO_AG_DELEGATE_STEP, IN_CORO_AG_START, IN_CORO_ASYNC_ITER_OPEN,
  IN_CORO_ASYNC_START, IN_CORO_GEN_DELEGATE, IN_CORO_GEN_START, IN_CORO_ITER_OPEN, IN_CORO_MODULE_START, MTY_BOOLEAN, MTY_I32, MTY_NUMBER,
  MTY_UNDEFINED, MTY_UNKNOWN, MTY_VOID, OP_CLOSURE_MAKE, OP_CONST_NUM, OP_CONST_UNDEF, OP_CONVERT_WIDEN, OP_CORO_LOAD_MODE, OP_CORO_LOAD_VALUE, OP_CORO_SAVE, packWord0,
  OP_ENV_GET, OP_INTRINSIC, OP_NUM_TO_I32, OP_PROP_GET, IN_CORO_AG_YIELD, IN_CORO_ASYNC_AWAIT, IN_CORO_GEN_YIELD, VK_PARAM,
} from "../ir/ops.ts";
import { CLS_OTHER, CLS_VOID, classOf } from "../ir/type-class.ts";
import { DECL_FLAG_ASYNC, DECL_FLAG_GENERATOR } from "../../hir/tree/segment.ts";

export const CORO_ASYNC = 1 as const;
export const CORO_GEN = 2 as const;
export const CORO_AGEN = 3 as const;
export type CoroKind = typeof CORO_ASYNC | typeof CORO_GEN | typeof CORO_AGEN;

/** State while lowering a step function: the kind of coroutine and the three parameters (std calls `step(co, mode, value)`). */
export interface CoroCtx {
  readonly kind: CoroKind;
  readonly stateSlot: number;
  /** Of the `await`s outside the standard library: the state each suspends in and its source position. */
  readonly awaits: { state: number; site: number }[];
  readonly suspends: { stateId: number; resumeBlock: number; from: number }[];
  readonly co: number;
  readonly mode: number;
  readonly value: number;
}

/** Slot numbers of the coroutine frame. */
export interface FrameLayout {
  readonly captures: number;
  /** -1 when it is no method. */
  readonly selfSlot: number;
  readonly paramBase: number;
  /** Invocation-prologue locals (including captured parameter boxes), carried into the step. */
  readonly initBinds?: readonly number[];
  readonly stateSlot: number;
  /** The first slot for locals (findEhSharedLocals, return values that cross a finally) and values live across a suspension. */
  readonly frameBase: number;
}

/** Suffix of the declaration path of a step function (`@` cannot occur in a user's identifier, as in the front end's `@new` / `@super`). */
export const CORO_STEP_SUFFIX = "@step";

const START_INTRINSIC: Readonly<Record<CoroKind, number>> = {
  [CORO_ASYNC]: IN_CORO_ASYNC_START, [CORO_GEN]: IN_CORO_GEN_START, [CORO_AGEN]: IN_CORO_AG_START,
};

export function coroKindOf(flags: number): CoroKind {
  const isAsync = (flags & DECL_FLAG_ASYNC) !== 0;
  const isGen = (flags & DECL_FLAG_GENERATOR) !== 0;
  return isAsync && isGen ? CORO_AGEN : isGen ? CORO_GEN : CORO_ASYNC;
}

/** The number of capture slots a body uses: the highest slot of an HK_CAPTURE_GET, plus 1. Bodies of nested closures are other declarations. */
function captureCount(fl: FuncLowerer, root: NodeId): number {
  let n = 0;
  walk(fl.seg, root, (x) => {
    if (fl.seg.kindOf(x) === HK_CAPTURE_GET) n = Math.max(n, fl.seg.slotA(x) + 1);
  });
  return n;
}

/**
 * A coroutine declaration becomes [start function, step function]. `make(kind)` makes a FuncLowerer of m1-lower-hir.ts, passed as a factory so
 * that the two files do not depend on each other while loading.
 */
export function lowerCoroutine(make: (kind: FuncKind) => FuncLowerer, declIdx: number, kind: FuncKind, retType: number, defIdx: number, thisType = 0): MirFunc[] {
  const stepFl = make(FK_NORMAL);
  stepFl.selfType = thisType;
  const seg = stepFl.seg;
  const decl = seg.getDecl(declIdx);
  const ck = coroKindOf(decl.flags);
  // Methods, constructors and `function* (this: T)`: self is in the frame
  const hasSelf = kind !== FK_NORMAL || thisType !== 0;
  const nc = Math.max(captureCount(stepFl, decl.bodyNode), captureCount(stepFl, decl.parameterInit));
  const initBinds: number[] = [];
  const visitInit = (n: NodeId): void => {
    if (n === 0) return;
    if (seg.kindOf(n) === HK_LET) initBinds.push(seg.slotB(n));
    forEachChild(seg, n, visitInit);
  };
  if (ck !== CORO_ASYNC) visitInit(decl.parameterInit);
  const np = stepFl.scan.params.get(declIdx)?.length ?? 0;
  const paramBase = 1 + nc + (hasSelf ? 1 : 0);
  const layout: FrameLayout = { captures: nc, selfSlot: hasSelf ? 1 + nc : -1, paramBase, initBinds, stateSlot: 0, frameBase: paramBase + np + initBinds.length };
  const stepIdx = stepFl.mod.internDef(makeDefKey(seg.moduleKey, `${decl.declPath}${CORO_STEP_SUFFIX}`));
  const { func: step, frameSize } = lowerStep(stepFl, stepIdx, declIdx, hasSelf, ck === CORO_ASYNC && decl.parameterInit !== 0 ? [decl.parameterInit, decl.bodyNode] : [decl.bodyNode], ck, layout);
  const startFl = make(kind);
  startFl.selfType = thisType;
  const start = lowerStart(startFl, defIdx, declIdx, hasSelf, retType, ck, layout, frameSize, stepIdx);
  return [start, step];
}

/** Top-level await is permitted in the entry module. std keeps its promise: a program that ends before it is settled fails. */
export function lowerAsyncInit(make: (kind: FuncKind) => FuncLowerer, initIdx: number, path: string): MirFunc[] {
  const fl = make(FK_NORMAL);
  const roots = Array.from(fl.seg.roots, asNodeId);
  const stepIdx = fl.mod.internDef(makeDefKey(fl.seg.moduleKey, path + CORO_STEP_SUFFIX));
  const layout: FrameLayout = { captures: 0, selfSlot: -1, paramBase: 1, stateSlot: 0, frameBase: 1 };
  const { func, frameSize } = lowerStep(fl, stepIdx, -1, false, roots, CORO_ASYNC, layout);
  return [lowerStart(make(FK_INIT), initIdx, -1, false, MTY_VOID, CORO_ASYNC, layout, frameSize, stepIdx), func];
}

/** The step function: its entry block reads self and the parameters from the frame, the rest is lowered like any function; then m1-corosplit. */
function lowerStep(fl: FuncLowerer, defIdx: number, declIdx: number, hasSelf: boolean, roots: readonly NodeId[], kind: CoroKind, layout: FrameLayout): { func: MirFunc; frameSize: number } {
  const body = fl.body;
  fl.retType = MTY_UNKNOWN;
  fl.b.newEntryBlock();
  fl.allocEhSlots(roots);
  fl.env = body.newValue(VK_PARAM, MTY_UNKNOWN, -1);
  fl.envBase = 1;
  const co = body.newValue(VK_PARAM, MTY_UNKNOWN, 0);
  const mode = body.newValue(VK_PARAM, MTY_NUMBER, 1);
  const value = body.newValue(VK_PARAM, MTY_UNKNOWN, 2);
  fl.coro = { kind, co, mode, value, stateSlot: layout.stateSlot, awaits: [], suspends: [] };
  if (hasSelf) fl.self = fl.emit(OP_ENV_GET, fl.selfType, fl.env, layout.selfSlot);
  const sigParams = fl.makeParamTypes(declIdx);
  const given = [
    ...sigParams,
    ...(layout.initBinds ?? []).map(bind => ({ bind, type: fl.seg.getBind(asBindingId(bind)).typeId as number })),
  ].map((p, k) => ({ ...p, slot: layout.paramBase + k }));
  const take = (p: { bind: number; type: number; slot: number }): void => {
    const v = fl.emit(OP_ENV_GET, p.type, fl.env, p.slot);
    if (p.bind !== 0) { fl.writeLocal(p.bind, v); fl.initialized(p.bind); }
  };
  // The entry block runs again on every resume (m1-corosplit ends it with the dispatch on the state), so it only reads the
  // frame. A parameter in a frame slot of its own is copied there once: again, and a resume would undo its assignments.
  for (const p of given) if (!fl.ehSlots.has(p.bind)) take(p);
  const start = fl.newBlock();
  fl.b.jump(start);
  fl.b.sealBlock(start);
  fl.b.cur = start;
  for (const p of given) if (fl.ehSlots.has(p.bind)) take(p);
  for (const root of roots) fl.stmt(root);
  if (!fl.b.isDead) fl.b.ret(fl.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
  fl.finalizeReads();
  const fn: MirFunc = {
    defIdx, kind: FK_NORMAL, params: [co, mode, value], hasSelf: false, env: fl.env, localSlots: fl.localSlots,
    declType: 0, retType: MTY_VOID, body, coroStep: true, awaits: fl.coro.awaits,
  };
  return coroSplit(fl.mod, fn, fl.coro, layout);
}

/** The start function, with the original signature: makes the frame closure (state = 0, captures, self, parameters, the rest undefined) and calls the language item. */
function lowerStart(fl: FuncLowerer, defIdx: number, declIdx: number, hasSelf: boolean, retType: number, kind: CoroKind, layout: FrameLayout, frameSize: number, stepIdx: number): MirFunc {
  const body = fl.body;
  fl.retType = retType;
  fl.b.newEntryBlock();
  const params = fl.makeParams(declIdx, hasSelf, true);
  const slots: number[] = [fl.emit(OP_CONST_NUM, MTY_NUMBER, 0, 0)];
  if (layout.captures > 0) {
    fl.env = body.newValue(VK_PARAM, MTY_UNKNOWN, -1);
    for (let k = 0; k < layout.captures; k++) slots.push(fl.emit(OP_ENV_GET, MTY_UNKNOWN, fl.env, k));
  }
  const init = declIdx >= 0 ? fl.seg.getDecl(declIdx).parameterInit : asNodeId(0);
  if (init !== 0 && kind !== CORO_ASYNC) {
    fl.allocEhSlots([init]);
    fl.stmt(init);
  }
  if (hasSelf) slots.push(fl.self);
  for (const { bind, type } of fl.makeParamTypes(declIdx)) slots.push(fl.readLocal(bind, type));
  for (const bind of layout.initBinds ?? []) slots.push(fl.readLocal(bind, fl.seg.getBind(asBindingId(bind)).typeId as number));
  while (slots.length < frameSize) slots.push(fl.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0));
  const frame = fl.emit(OP_CLOSURE_MAKE, MTY_UNKNOWN, stepIdx, fl.list(slots, [fl.birth]));
  const result = fl.emit(OP_INTRINSIC, retType, fl.kind === FK_INIT ? IN_CORO_MODULE_START : START_INTRINSIC[kind], fl.list([frame]));
  fl.b.ret(fl.kind === FK_INIT ? -1 : result);
  const declType = declIdx < 0 ? 0 : fl.seg.getDecl(declIdx).typeId as number;
  return { defIdx, kind: fl.kind, params, hasSelf, env: fl.env, localSlots: fl.localSlots, declType, retType, body };
}

function coroOf(fl: FuncLowerer, n: NodeId, what: string): CoroCtx {
  if (fl.coro === undefined) throw fl.ice(n, `unsupported in dev: ${what} outside an async function / generator (top-level await)`);
  return fl.coro;
}

/** What `yield` gives stays a Value: `next()` may always be called without one. The check of its type happens where the type is needed (F_CHECK_AT_USE). */
function narrow(fl: FuncLowerer, r: number, ty: number): number {
  const cls = classOf(fl.types, ty);
  if (ty === 0 || ty === MTY_UNKNOWN || cls === CLS_OTHER || cls === CLS_VOID) return r;
  return fl.emit(OP_CONVERT_WIDEN, ty, r, ty, 0, F_CHECK_AT_USE);
}

/** genDelegate has already published its result, so it needs no runtime call. */
function emitSuspendSplit(fl: FuncLowerer, lang?: number, operand?: number): [number, number] {
  const c = fl.coro!;
  const stateId = c.suspends.length + 1;
  const from = fl.b.cur;
  const state = numberConst(fl, stateId);
  // `stack` lists no caller that is in the library, so an `await` there has no place
  if (lang === IN_CORO_ASYNC_AWAIT && !isLibraryModule(fl.seg.moduleKey as ModuleKey)) c.awaits.push({ state: stateId, site: fl.b.site });
  fl.body.appendInst(from, packWord0(OP_CORO_SAVE), -1, fl.env, fl.body.allocExtra([c.stateSlot, state]), fl.b.site);
  if (lang !== undefined) fl.emit(OP_INTRINSIC, MTY_UNKNOWN, lang, fl.list([c.co, operand!]));
  const resumeBlock = fl.newBlock();
  fl.b.resumeAfterReturn(resumeBlock);
  c.suspends.push({ stateId, resumeBlock, from });
  return [fl.emit(OP_CORO_LOAD_VALUE, MTY_UNKNOWN, c.value, 0), fl.emit(OP_CORO_LOAD_MODE, MTY_NUMBER, c.mode, 0)];
}

/** Resume modes: next, throw into the current region, or return through finally. */
function suspendPoint(fl: FuncLowerer, x: number, lang: number, onReturn?: (r: number) => void): number {
  const [r, m] = emitSuspendSplit(fl, lang, x);
  const mi = fl.emit(OP_NUM_TO_I32, MTY_I32, m, 0);
  const cont = fl.newBlock();
  const thr = fl.newBlock();
  const ret = onReturn !== undefined ? fl.newBlock() : -1;
  fl.b.switchTo(mi, cont, ret >= 0 ? [{ value: 1, target: thr }, { value: 2, target: ret }] : [{ value: 1, target: thr }]);
  fl.b.sealBlock(thr);
  fl.b.cur = thr;
  fl.b.throwValue(r);
  if (onReturn !== undefined) {
    fl.b.sealBlock(ret);
    fl.b.cur = ret;
    onReturn(r);
  }
  fl.b.sealBlock(cont);
  fl.b.cur = cont;
  return r;
}

/** Constants for states and modes of resumption. */
function numberConst(fl: FuncLowerer, m: number): number {
  const { lo, hi } = splitF64(m);
  return fl.emit(OP_CONST_NUM, MTY_NUMBER, lo, hi);
}

/** `await v` in async functions and async generators: the resumed value, of type unknown. */
export function awaitValue(fl: FuncLowerer, v: number): number {
  return suspendPoint(fl, v, IN_CORO_ASYNC_AWAIT);
}

export function lowerAwait(fl: FuncLowerer, n: NodeId, ty: number): number {
  const c = coroOf(fl, n, "await");
  if (c.kind === CORO_GEN) throw fl.ice(n, "await in a (sync) generator");
  const operand = fl.expr(asNodeId(fl.seg.slotA(n)));
  // the place of the `await` is the one Node gives for a suspended caller
  fl.b.site = fl.seg.posOf(n);
  const r = awaitValue(fl, operand);
  // Checked here once and as a whole, like a type that the source asserts: a value of a wrong type throws at the await, not at a later use.
  return fl.check(r, ty, true);
}

export function lowerYield(fl: FuncLowerer, n: NodeId, ty: number): number {
  const c = coroOf(fl, n, "yield");
  if (c.kind === CORO_ASYNC) throw fl.ice(n, "yield in an async function");
  const operand = asNodeId(fl.seg.slotA(n));
  if ((fl.seg.flagsOf(n) & FLAG_YIELD_DELEGATE) !== 0) {
    return narrow(fl, c.kind === CORO_AGEN ? asyncYieldStar(fl, operand) : yieldStar(fl, c, operand), ty);
  }
  let x = operand !== 0 ? fl.expr(operand) : fl.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0);
  // Async generator: `yield v` awaits v first, and so does a resumption by return(v) (AsyncGeneratorUnwrapYieldResumption)
  if (c.kind === CORO_AGEN) x = awaitValue(fl, x);
  const r = suspendPoint(fl, x, c.kind === CORO_GEN ? IN_CORO_GEN_YIELD : IN_CORO_AG_YIELD, (rv) => {
    lowerReturn(fl, c.kind === CORO_AGEN ? awaitValue(fl, rv) : rv);
  });
  return narrow(fl, r, ty);
}

/** The head of the loop of a `yield*`, with how it was resumed (`pm`) and with what (`pv`): at first (0, undefined). */
function delegateLoop(fl: FuncLowerer): { readonly head: number; readonly pm: number; readonly pv: number } {
  const head = fl.newBlock();
  const pm = fl.b.addExplicitParam(head, MTY_NUMBER);
  const pv = fl.b.addExplicitParam(head, MTY_UNKNOWN);
  fl.b.jump(head, [fl.emit(OP_CONST_NUM, MTY_NUMBER, 0, 0), fl.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0)]);
  fl.b.cur = head;
  fl.poll();
  return { head, pm, pv };
}

/**
 * `yield* x` of a synchronous generator (the protocol of genDelegate in std's iter.ts):
 *   it = iterOpen(x); (mode, v) = (0, undefined)
 *   loop: switch genDelegate(co, it, mode, v) { 0: done, the value is it.value; 1: suspend (genDelegate has set the state), after the
 *         resumption (mode, v) = how and with what, back to loop; 2: return it.value }
 */
function yieldStar(fl: FuncLowerer, c: CoroCtx, operand: NodeId): number {
  const it = fl.emit(OP_INTRINSIC, MTY_UNKNOWN, IN_CORO_ITER_OPEN, fl.list([fl.expr(operand)]));
  const { head, pm, pv } = delegateLoop(fl);
  const d = fl.emit(OP_INTRINSIC, MTY_NUMBER, IN_CORO_GEN_DELEGATE, fl.list([c.co, it, pm, pv]));
  const di = fl.emit(OP_NUM_TO_I32, MTY_I32, d, 0);
  const done = fl.newBlock();
  const yb = fl.newBlock();
  const rb = fl.newBlock();
  fl.b.switchTo(di, done, [{ value: 1, target: yb }, { value: 2, target: rb }]);
  fl.b.sealBlock(yb);
  fl.b.cur = yb;
  const [r, m] = emitSuspendSplit(fl);
  fl.b.jump(head, [m, r]);
  fl.b.sealBlock(head);
  const value = fl.mod.internString(INTERNAL_KEY_PREFIX + "value");
  fl.b.sealBlock(rb);
  fl.b.cur = rb;
  lowerReturn(fl, fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, value));
  fl.b.sealBlock(done);
  fl.b.cur = done;
  return fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, value);
}

/**
 * `yield* x` of an async generator (ECMAScript §15.5.5; the protocol of agDelegate* in std's async-iter.ts):
 *   it = asyncIterOpen(x); (mode, v) = (0, undefined)
 *   loop: k = agDelegateCall(it, mode, v)
 *         k = 2 (no return()): return await v
 *         r = await it.result; k = 3 (no throw()): agDelegateNoThrow(r) throws TypeError
 *         agDelegateStep(it, r) (checks the object, takes done / value) is true: for k = 1 return it.value (without another await), else the
 *         value of yield* is it.value
 *         otherwise hand out it.value without await (AsyncGeneratorYield) and go back to loop with (mode, value); a resumption by return(v)
 *         awaits v first (AsyncGeneratorUnwrapYieldResumption): fulfilled gives (2, value), rejected (1, reason), so that
 *         inner.return gets the unwrapped value
 */
function asyncYieldStar(fl: FuncLowerer, operand: NodeId): number {
  const it = fl.emit(OP_INTRINSIC, MTY_UNKNOWN, IN_CORO_ASYNC_ITER_OPEN, fl.list([fl.expr(operand)]));
  const value = fl.mod.internString(INTERNAL_KEY_PREFIX + "value");
  const { head, pm, pv } = delegateLoop(fl);
  const k = fl.emit(OP_NUM_TO_I32, MTY_I32, fl.emit(OP_INTRINSIC, MTY_NUMBER, IN_CORO_AG_DELEGATE_CALL, fl.list([it, pm, pv])), 0);
  const call = fl.newBlock();
  const noReturn = fl.newBlock();
  fl.b.switchTo(k, call, [{ value: 2, target: noReturn }]);
  fl.b.sealBlock(noReturn);
  fl.b.cur = noReturn;
  lowerReturn(fl, awaitValue(fl, pv));
  fl.b.sealBlock(call);
  fl.b.cur = call;
  const r = awaitValue(fl, fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, fl.mod.internString(INTERNAL_KEY_PREFIX + "result")));
  const step = fl.newBlock();
  const noThrow = fl.newBlock();
  fl.b.switchTo(k, step, [{ value: 3, target: noThrow }]);
  fl.b.sealBlock(noThrow);
  fl.b.cur = noThrow;
  fl.emit(OP_INTRINSIC, MTY_VOID, IN_CORO_AG_DELEGATE_NO_THROW, fl.list([r]));
  fl.b.unreachable();
  fl.b.sealBlock(step);
  fl.b.cur = step;
  const done = fl.emit(OP_INTRINSIC, MTY_BOOLEAN, IN_CORO_AG_DELEGATE_STEP, fl.list([it, r]));
  const fin = fl.newBlock();
  const more = fl.newBlock();
  fl.b.br(done, fin, more);
  fl.b.sealBlock(more);
  fl.b.cur = more;
  const [rv, rm] = emitSuspendSplit(fl, IN_CORO_AG_YIELD, fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, value));
  const resume = fl.newBlock();
  const unwrap = fl.newBlock();
  fl.b.switchTo(fl.emit(OP_NUM_TO_I32, MTY_I32, rm, 0), resume, [{ value: 2, target: unwrap }]);
  fl.b.sealBlock(resume);
  fl.b.cur = resume;
  fl.b.jump(head, [rm, rv]);
  fl.b.sealBlock(unwrap);
  fl.b.cur = unwrap;
  const [aw, mode] = emitSuspendSplit(fl, IN_CORO_ASYNC_AWAIT, rv);
  const am = fl.emit(OP_NUM_TO_I32, MTY_I32, mode, 0);
  const fulfilled = fl.newBlock();
  const rejected = fl.newBlock();
  fl.b.switchTo(am, fulfilled, [{ value: 1, target: rejected }]);
  fl.b.sealBlock(fulfilled);
  fl.b.cur = fulfilled;
  fl.b.jump(head, [numberConst(fl, 2), aw]);
  fl.b.sealBlock(rejected);
  fl.b.cur = rejected;
  fl.b.jump(head, [numberConst(fl, 1), aw]);
  fl.b.sealBlock(head);
  fl.b.sealBlock(fin);
  fl.b.cur = fin;
  const exit = fl.newBlock();
  const retDone = fl.newBlock();
  fl.b.switchTo(k, exit, [{ value: 1, target: retDone }]);
  fl.b.sealBlock(retDone);
  fl.b.cur = retDone;
  lowerReturn(fl, fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, value));
  fl.b.sealBlock(exit);
  fl.b.cur = exit;
  return fl.emit(OP_PROP_GET, MTY_UNKNOWN, it, value);
}

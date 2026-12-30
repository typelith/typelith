// Control flow in m1-lower-hir: switch, try / catch / finally, and break / continue / return that cross a finally.
// The join block finallyHeader(exitKind, payload) is built directly while SSA is constructed:
//   exitKind 0 = falls through, 1 = return (the value is in the local slot retSlot), 2 = exception (payload), 3.. = a break / continue that
//   leaves this try.
// The body of a finally is lowered once; the SWITCH(exitKind) at its end goes on after the try, to an outer finally, to return or throw, or to
// the target of the jump. A handler (catch, ehToFinally) has the exception as its only parameter; variables read in it have their definition
// before the try (sealHandler of build.ts), and those written in the try and possibly live at the handler are in local slots
// (findEhSharedLocals of m1-scan.ts).

import { asNodeId, type NodeId } from "../../hir/ids.ts";
import { readHeadSliceAt, readHeadSliceLen, readLetBinding } from "../../hir/tree/ops.ts";
import { BOP_EQ, HK_CATCH, HK_LET } from "../../hir/schema.ts";
import type { FuncLowerer } from "./m1-lower-hir.ts";
import {
  MTY_BOOLEAN, MTY_I32, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN, OP_CONST_I32, OP_CONST_STR, OP_CONST_UNDEF, OP_LOCAL_GET, OP_LOCAL_SET,
  OP_NUM_IS_I32, OP_NUM_TO_I32, OP_STRICT_EQ, OP_INTRINSIC, IN_STR_HASH,
} from "../ir/ops.ts";
import { stringDispatch, type DispatchDest, type DispatchSink } from "./switch-dispatch.ts";
import { CLS_NUMBER, CLS_STRING, classOf } from "../ir/type-class.ts";

/** The target of a break / continue: a loop, a labelled block or a switch. */
export interface JumpCtx {
  readonly label: number;
  readonly breakTo: number;
  /** Only loops have one, else -1. */
  readonly continueTo: number;
  readonly kind: "loop" | "block" | "switch";
  /** Depth of the stack of finally blocks when this target was made: a jump to it passes the deeper ones. */
  readonly finallyDepth: number;
}

export interface FinallyCtx {
  readonly header: number;
  /** The jumps of exitKind 3 + k. */
  readonly exits: { readonly target: JumpCtx; readonly isBreak: boolean }[];
  /** Each pending completion survives any cancelled return inside its own finally. */
  retSlot?: number;
}

const EXIT_NORMAL = 0;
const EXIT_RETURN = 1;
const EXIT_THROW = 2;
const EXIT_JUMP0 = 3;

function constI32(fl: FuncLowerer, v: number): number {
  return fl.emit(OP_CONST_I32, MTY_I32, v, 0);
}

function undef(fl: FuncLowerer): number {
  return fl.emit(OP_CONST_UNDEF, MTY_UNDEFINED, 0, 0);
}

/** Enters the join block of a finally with an exitKind. */
function enterFinally(fl: FuncLowerer, f: FinallyCtx, kind: number, payload = -1): void {
  if (fl.b.isDead) return;
  const k = constI32(fl, kind);
  fl.b.jump(f.header, [k, payload >= 0 ? payload : undef(fl)]);
}

/** Jumps to the target of a break / continue; with a finally in between, enters the innermost one first. */
export function jumpTo(fl: FuncLowerer, ctx: JumpCtx, isBreak: boolean): void {
  if (fl.b.isDead) return;
  if (fl.finallies.length > ctx.finallyDepth) {
    const f = fl.finallies[fl.finallies.length - 1]!;
    let idx = f.exits.findIndex((e) => e.target === ctx && e.isBreak === isBreak);
    if (idx < 0) {
      f.exits.push({ target: ctx, isBreak });
      idx = f.exits.length - 1;
    }
    enterFinally(fl, f, EXIT_JUMP0 + idx);
    return;
  }
  fl.b.jump(isBreak ? ctx.breakTo : ctx.continueTo);
}

export function lowerBreak(fl: FuncLowerer, n: NodeId, isBreak: boolean): void {
  const label = fl.seg.slotA(n);
  for (let i = fl.jumps.length - 1; i >= 0; i--) {
    const c = fl.jumps[i]!;
    if (label !== 0 && c.label !== label) continue;
    if (!isBreak && c.kind !== "loop") continue; // continue only goes to loops
    if (label === 0 && isBreak && c.kind === "block") continue; // a break without a label only leaves loops and switches
    jumpTo(fl, c, isBreak);
    return;
  }
  throw fl.ice(n, `${isBreak ? "break" : "continue"} without target`);
}

/** return: a plain RETURN when no finally is around it; else the value goes to retSlot and the innermost finally is entered with exitKind 1. */
export function lowerReturn(fl: FuncLowerer, v: number): void {
  if (fl.b.isDead) return;
  if (fl.finallies.length === 0) {
    fl.b.ret(v);
    return;
  }
  const f = fl.finallies[fl.finallies.length - 1]!;
  f.retSlot ??= fl.allocSlot(fl.retType);
  fl.emit(OP_LOCAL_SET, 0, f.retSlot, v >= 0 ? v : undef(fl));
  enterFinally(fl, f, EXIT_RETURN);
}

// ---- switch ----

export function lowerSwitch(fl: FuncLowerer, n: NodeId): void {
  const seg = fl.seg;
  const d = fl.expr(asNodeId(seg.slotA(n)));
  const count = readHeadSliceLen(seg, n);
  const cases: { readonly test: NodeId; readonly stmts: NodeId }[] = [];
  for (let i = 0; i < count; i++) {
    const c = readHeadSliceAt(seg, n, i);
    cases.push({ test: asNodeId(seg.slotA(c)), stmts: c });
  }
  fl.enterScope();
  if (fl.body.debugOrigins && fl.body.debugScopes) for (const c of cases) {
    for (let k = 0; k < readHeadSliceLen(seg, c.stmts); k++) {
      const stmt = readHeadSliceAt(seg, c.stmts, k);
      if (seg.kindOf(stmt) === HK_LET) fl.switchBinding(readLetBinding(seg, seg.at(stmt, HK_LET)), seg.posOf(stmt));
    }
  }
  const exit = fl.newBlock();
  const bodies = cases.map(() => fl.newBlock());
  const defaultIdx = cases.findIndex((c) => c.test === 0);
  const defaultTarget = defaultIdx >= 0 ? bodies[defaultIdx]! : exit;
  const tests = cases.map((c, i) => ({ test: c.test, body: bodies[i]! })).filter((c) => c.test !== 0);
  const keys = tests.map(({ test }) => fl.caseKey(test));
  if (tests.length > 0 && keys.every(v => typeof v === "number" && (v | 0) === v) && classOf(fl.types, fl.body.valueType(d)) === CLS_NUMBER) {
    // All cases are i32 constants: test that the value is an i32 integer (NaN, 1.5 and values out of range go to default, -0 becomes 0), then a native SWITCH
    const isInt = fl.emit(OP_NUM_IS_I32, MTY_BOOLEAN, d, 0);
    const sw = fl.newBlock();
    fl.b.br(isInt, sw, defaultTarget);
    fl.b.sealBlock(sw);
    fl.b.cur = sw;
    const di = fl.emit(OP_NUM_TO_I32, MTY_I32, d, 0);
    const seen = new Set<number>();
    const arms: { value: number; target: number }[] = [];
    tests.forEach((t, k) => {
      const v = keys[k] as number;
      if (seen.has(v)) return;
      seen.add(v);
      arms.push({ value: v, target: t.body });
    });
    fl.b.switchTo(di, defaultTarget, arms);
  } else if (tests.length && classOf(fl.types, fl.body.valueType(d)) === CLS_STRING &&
      keys.every(key => typeof key === "string")) {
    const targets = new Map<string, number>();
    keys.forEach((value, i) => {
      const key = value as string;
      if (!targets.has(key)) targets.set(key, tests[i]!.body);
    });
    const keyList = [...targets.keys()];
    stringDispatch(m1DispatchSink(fl, d, (dest) => dest === "miss" ? defaultTarget : "hit" in dest ? targets.get(keyList[dest.hit]!)! : dest.block),
      fl.b.cur, keyList);
  } else {
    // Unknown or potentially throwing case expressions are evaluated in source order.
    for (const t of tests) {
      const v = fl.expr(t.test);
      const c = fl.emit(OP_STRICT_EQ, MTY_BOOLEAN, d, v, BOP_EQ);
      const next = fl.newBlock();
      fl.b.br(c, t.body, next);
      fl.b.sealBlock(next);
      fl.b.cur = next;
    }
    fl.b.jump(defaultTarget);
  }
  fl.jumps.push({ label: seg.flagsOf(n), breakTo: exit, continueTo: -1, kind: "switch", finallyDepth: fl.finallies.length });
  cases.forEach((c, i) => {
    fl.b.sealBlock(bodies[i]!);
    if (fl.b.predsOf(bodies[i]!).length === 0) {
      fl.body.unlinkBlock(bodies[i]!);
      fl.b.cur = -1;
    } else {
      fl.b.cur = bodies[i]!;
    }
    const len = readHeadSliceLen(seg, c.stmts);
    for (let k = 0; k < len; k++) fl.stmt(readHeadSliceAt(seg, c.stmts, k));
    fl.b.jump(i + 1 < bodies.length ? bodies[i + 1]! : exit);
  });
  fl.jumps.pop();
  fl.leaveScope();
  fl.finishJoin(exit);
}

/** The M1 builder side of switch-dispatch.ts: each block it makes is sealed when the dispatcher starts filling it (its edges all exist).
 *  The block the dispatch starts in is not one of them: a loop header is still waiting for its backedges. */
function m1DispatchSink(fl: FuncLowerer, disc: number, target: (dest: DispatchDest) => number): DispatchSink {
  const open = new Set<number>();
  const at = (block: number): void => {
    if (open.delete(block)) fl.b.sealBlock(block);
    fl.b.cur = block;
  };
  return {
    block: () => {
      const block = fl.newBlock();
      open.add(block);
      return block;
    },
    param: (block, kind) => fl.b.addExplicitParam(block, kind === "string" ? MTY_STRING : MTY_I32),
    hash: (block) => { at(block); return fl.emit(OP_INTRINSIC, MTY_I32, IN_STR_HASH, fl.list([disc])); },
    str: (block, key) => { at(block); return fl.emit(OP_CONST_STR, MTY_STRING, fl.mod.internString(key), 0); },
    i32: (block, value) => { at(block); return fl.emit(OP_CONST_I32, MTY_I32, value, 0); },
    equals: (block, s) => { at(block); return fl.emit(OP_STRICT_EQ, MTY_BOOLEAN, disc, s, BOP_EQ); },
    br: (block, cond, yes, no) => { at(block); fl.b.br(cond, target(yes), target(no)); },
    jump: (block, to, args) => { at(block); fl.b.jump(target(to), args); },
    switchOn: (block, value, otherwise, cases) => {
      at(block);
      fl.b.switchTo(value, target(otherwise), cases.map((c) => ({ value: c.value, target: target(c.to) })));
    },
    unreachable: (block) => { at(block); fl.b.unreachable(); },
  };
}

// ---- try / catch / finally ----

export function lowerTry(fl: FuncLowerer, n: NodeId): void {
  const seg = fl.seg;
  const tryBlock = asNodeId(seg.slotA(n));
  const catchNode = asNodeId(seg.extra[seg.slotB(n)]!);
  const finNode = asNodeId(seg.extra[seg.slotB(n) + 1]!);
  const preTry = fl.b.cur;
  const outerUnwind = fl.curUnwind;
  const after = fl.newBlock();

  let fin: FinallyCtx | undefined;
  let kindParam = -1;
  let payloadParam = -1;
  let ehToFinally = -1;
  let ehExc = -1;
  if (finNode !== 0) {
    const header = fl.newBlock();
    kindParam = fl.b.addExplicitParam(header, MTY_I32);
    payloadParam = fl.b.addExplicitParam(header, MTY_UNKNOWN);
    ehToFinally = fl.newBlock();
    ehExc = fl.b.addExplicitParam(ehToFinally, MTY_UNKNOWN);
    fl.b.sealHandler(ehToFinally, preTry);
    fin = { header, exits: [] };
    fl.finallies.push(fin);
  }
  let catchEntry = -1;
  let catchExc = -1;
  if (catchNode !== 0) {
    if (seg.kindOf(catchNode) !== HK_CATCH) throw fl.ice(catchNode, "HK_TRY catch slot is not HK_CATCH");
    catchEntry = fl.b.newBlock(fin !== undefined ? ehToFinally : outerUnwind);
    catchExc = fl.b.addExplicitParam(catchEntry, MTY_UNKNOWN);
    fl.b.sealHandler(catchEntry, preTry);
  }

  // the try block
  fl.curUnwind = catchEntry >= 0 ? catchEntry : ehToFinally;
  const tryStart = fl.newBlock();
  fl.b.jump(tryStart);
  fl.b.sealBlock(tryStart);
  fl.b.cur = tryStart;
  if (catchEntry >= 0) fl.catchDepth++;
  fl.stmt(tryBlock);
  if (catchEntry >= 0) fl.catchDepth--;
  if (fin !== undefined) enterFinally(fl, fin, EXIT_NORMAL);
  else fl.b.jump(after);

  // the catch block
  if (catchEntry >= 0) {
    fl.curUnwind = fin !== undefined ? ehToFinally : outerUnwind;
    fl.b.cur = catchEntry;
    const bind = seg.slotA(catchNode);
    const pat = seg.extra[seg.slotB(catchNode)]!;
    if (pat !== 0) throw fl.ice(catchNode, "unsupported in dev: destructuring catch parameter");
    fl.enterScope();
    if (bind !== 0) { fl.writeLocal(bind, catchExc); fl.initialized(bind); }
    fl.stmt(asNodeId(seg.extra[seg.slotB(catchNode) + 1]!));
    fl.leaveScope();
    if (fin !== undefined) enterFinally(fl, fin, EXIT_NORMAL);
    else fl.b.jump(after);
  }
  fl.curUnwind = outerUnwind;

  if (fin !== undefined) {
    fl.b.cur = ehToFinally;
    enterFinally(fl, fin, EXIT_THROW, ehExc);
    fl.finallies.pop();
    fl.b.sealBlock(fin.header);
    fl.b.cur = fin.header;
    fl.stmt(finNode);
    if (!fl.b.isDead) {
      const arms: { value: number; target: number }[] = [];
      const slot = fin.retSlot;
      const retBlock = slot !== undefined ? fl.newBlock() : -1;
      const throwBlock = fl.newBlock();
      const exitBlocks = fin.exits.map(() => fl.newBlock());
      if (retBlock >= 0) arms.push({ value: EXIT_RETURN, target: retBlock });
      arms.push({ value: EXIT_THROW, target: throwBlock });
      exitBlocks.forEach((blk, k) => arms.push({ value: EXIT_JUMP0 + k, target: blk }));
      fl.b.switchTo(kindParam, after, arms);
      if (retBlock >= 0) {
        fl.b.sealBlock(retBlock);
        fl.b.cur = retBlock;
        lowerReturn(fl, fl.emit(OP_LOCAL_GET, fl.retType, slot!, 0));
      }
      fl.b.sealBlock(throwBlock);
      fl.b.cur = throwBlock;
      fl.b.throwValue(payloadParam);
      fin.exits.forEach((e, k) => {
        fl.b.sealBlock(exitBlocks[k]!);
        fl.b.cur = exitBlocks[k]!;
        jumpTo(fl, e.target, e.isBreak);
      });
    }
  }
  fl.finishJoin(after);
}

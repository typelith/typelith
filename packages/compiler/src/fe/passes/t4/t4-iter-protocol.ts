// @typelith/compiler/fe t4: iteration through std's protocol lang items (std/src/collections/iter.ts header), shared by for-of
// (t4-loops desugarForOfProtocol) and array destructuring from an iterable (t4-patterns lowerIterableArrayPattern).
//
// When the static type of the iterated value does not fix its `[Symbol.iterator]` — a lib interface (Iterable,
// IterableIterator, Map, Generator…), a structural type, a class, a type parameter, a union or intersection, unknown — the value may be
// an array or a string at run time, which have no row in the classes' method send tables. Those sites open the iterator with
// GetIterator (`@lang iterOpen`, which knows arrays, strings, Map / Set, generators and any object with `[Symbol.iterator]`),
// step it with `@lang iterStep` (the value in `it.value`) and close it on an early exit with `@lang iterClose` (the underlying
// iterator's return(), or a generator's return resumption). Only strings keep the direct method call.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { BIND_CATCH, BIND_TEMP } from "../../../hir/tree/segment.ts";
import { AOP_ASSIGN, FLAG_CALL_THIS, UOP_NOT, VAR_CONST, VAR_LET } from "../../../hir/schema.ts";
import { emitNullishTest, emitTempIdent, type SynthBindInfo, type SynthTempCounter } from "./t4-ops-chain.ts";
import type { T4HelperEmitCtx } from "./t4-patterns.ts";
import { INTERNAL_KEY_PREFIX, NO_NODE, NO_TYPE, type ExprId, type LocalTypeId, type StmtId } from "../../../hir/ids.ts";
import type { HirEditor } from "../../../hir/tree/ops.ts";
import type { WorkSeg } from "../../../hir/tree/segment.ts";
import { LIT_STRING, TY_FUNC, TY_LIT, TY_STRING, TY_TEMPLATE, TypeTable } from "../../../hir/types/types.ts";
import { ITER_CLOSE_LANG, ITER_CLOSE_QUIET_LANG, ITER_OPEN_LANG, ITER_STEP_LANG } from "../../assemble/stdlib.ts";
import type { LangItemLookup, LangItemRef } from "../t5/t5-lang.ts";

/** Strings have a fixed iterator; a class can expose an observable `next` getter. */
export function pinsIterator(table: TypeTable, iterTy: LocalTypeId): boolean {
  const e = iterTy === NO_TYPE ? undefined : table.getType(TypeTable.unwrapLocalType(table, iterTy));
  if (e === undefined) return false;
  if (e.tag === TY_STRING || e.tag === TY_TEMPLATE) return true;
  return e.tag === TY_LIT && e.lit.kind === LIT_STRING;
}

interface LangFn {
  readonly item: LangItemRef;
  readonly ret: LocalTypeId;
}

/**
 * The protocol for a site whose iterator the static type does not fix, or undefined when the session compiles without std
 * (no lang item lookup at all: front-end tests and probes without the std closure; dev programs always have std) — those keep the `[Symbol.iterator]()` method call, which needs no std. With std, a missing lang item
 * is an internal error.
 */
export function iterProtocolFor(
  work: WorkSeg, table: TypeTable, ed: HirEditor, lookup: LangItemLookup | undefined, what: string, iterTy: LocalTypeId,
): IterProtocol | undefined {
  if (lookup === undefined || pinsIterator(table, iterTy)) return undefined;
  return new IterProtocol(work, table, ed, lookup, what);
}

/** The three lang items, looked up once per site. */
export class IterProtocol {
  private readonly ed: HirEditor;
  private readonly work: WorkSeg;
  private readonly table: TypeTable;
  private readonly openFn: LangFn;
  private readonly stepFn: LangFn;
  private readonly closeFn: LangFn;
  private readonly closeQuietFn: LangFn;

  constructor(work: WorkSeg, table: TypeTable, ed: HirEditor, lookup: LangItemLookup | undefined, what: string) {
    this.work = work;
    this.table = table;
    this.ed = ed;
    const find = (name: string): LangFn => {
      const item = lookup?.(work, table, name);
      if (item === undefined) {
        throw new Error(`t4 (${work.moduleKey}): ${what} over a value whose iterator the static type does not fix needs std's @lang ${name}, which is not in the program`);
      }
      const fn = table.getType(TypeTable.unwrapLocalType(table, item.type));
      const ret = fn !== undefined && fn.tag === TY_FUNC && fn.signatures.length === 1 ? fn.signatures[0]!.returnType : NO_TYPE;
      return { item, ret };
    };
    this.openFn = find(ITER_OPEN_LANG);
    this.stepFn = find(ITER_STEP_LANG);
    this.closeFn = find(ITER_CLOSE_LANG);
    this.closeQuietFn = find(ITER_CLOSE_QUIET_LANG);
  }

  /** The type of the iterator record `open` returns (std's __Iter). */
  get iterType(): LocalTypeId {
    return this.openFn.ret !== NO_TYPE ? this.openFn.ret : this.table.internUnknown();
  }

  /** GetIterator(src). */
  open(src: ExprId): ExprId {
    return this.ed.callDirect(this.iterType, this.openFn.item.ref, [src]);
  }

  /** IteratorStep: true with the value in `value(it)`, false when exhausted. */
  step(it: ExprId, readValue: boolean = true): ExprId {
    const args = readValue ? [it] : [it, this.ed.litBool(this.table.internBoolean(), false)];
    return this.ed.callDirect(this.table.internBoolean(), this.stepFn.item.ref, args);
  }

  /** The value of the last successful step (an internal field of the record, read as `type`, unknown by default). */
  value(it: ExprId, type?: LocalTypeId): ExprId {
    return this.ed.prop(type ?? this.table.internUnknown(), it, this.work.internStr(INTERNAL_KEY_PREFIX + "value"));
  }

  /** IteratorClose on an early exit by break / return / continue to an outer label: an error from return() propagates. */
  close(it: ExprId): StmtId {
    const ret = this.closeFn.ret !== NO_TYPE ? this.closeFn.ret : this.table.internUnknown();
    return this.ed.exprStmt(this.ed.callDirect(ret, this.closeFn.item.ref, [it]));
  }

  /** IteratorClose after a throw: an error from return() is dropped, the original exception is rethrown by the caller. */
  closeQuiet(it: ExprId): StmtId {
    const ret = this.closeQuietFn.ret !== NO_TYPE ? this.closeQuietFn.ret : this.table.internUnknown();
    return this.ed.exprStmt(this.ed.callDirect(ret, this.closeQuietFn.item.ref, [it]));
  }
}

// A guarded body is left by a throw (close, suppressing even a failing return
// getter), by completing, or by break / return: also the return completion of a
// generator ended at a yield in the body. Loops and assignment patterns end
// with the body, so every exit closes. A pattern declaration guards single
// initializers and `resumes` after each: completing one leaves the iterator open.
export function iteratorCleanup(
  { work, ed, tb, typeTable: types }: T4HelperEmitCtx, counter: SynthTempCounter,
  iterator: SynthBindInfo, active: () => ExprId, proto?: IterProtocol, asyncClose?: () => StmtId,
) {
  const unknown = types.internUnknown();
  const temp = (name: string, kind: number = BIND_CATCH) => work.allocTemp(name, counter.next++, unknown, kind);
  const iter = () => emitTempIdent(tb, iterator);
  const close = (): StmtId => {
    if (proto) return proto.close(iter());
    if (asyncClose) return asyncClose();
    const fn = temp("retFn", BIND_TEMP);
    const lookup = ed.letStmt(fn.bind, ed.prop(unknown, iter(), work.internStr("return")), VAR_CONST);
    const present = ed.unary(types.internBoolean(), UOP_NOT, emitNullishTest(ed, tb, types, fn));
    const call = tb.call(unknown, emitTempIdent(tb, fn), [iter()]);
    work.setFlags(call, FLAG_CALL_THIS);
    return ed.block([lookup, ed.ifStmt(present, ed.block([ed.exprStmt(call)]))]);
  };
  const quiet = () => proto ? proto.closeQuiet(iter()) :
    ed.tryStmt(ed.block([close()]), ed.catchClause(temp("closeErr").bind, NO_NODE, ed.block([])), NO_NODE);
  const finish = () => ed.ifStmt(active(), ed.block([close()]));
  function guard(body: StmtId[], disarm: StmtId, resumes: boolean = false): StmtId {
    const err = temp("iterErr");
    const caught = ed.catchClause(err.bind, NO_NODE, ed.block([
      ed.ifStmt(active(), ed.block([disarm, quiet()])),
      ed.throwStmt(emitTempIdent(tb, err)),
    ]));
    if (!resumes) return ed.tryStmt(ed.block(body), caught, ed.block([finish()]));
    const bool = types.internBoolean();
    const left = work.allocTemp("left", counter.next++, bool, BIND_TEMP);
    const completed = ed.exprStmt(tb.assign(bool, AOP_ASSIGN, emitTempIdent(tb, left), ed.litBool(bool, false)));
    return ed.block([
      ed.letStmt(left.bind, ed.litBool(bool, true), VAR_LET),
      ed.tryStmt(ed.block([...body, completed]), caught, ed.block([ed.ifStmt(emitTempIdent(tb, left), ed.block([finish()]))])),
    ]);
  }
  return { guard, finish };
}

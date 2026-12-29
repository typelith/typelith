// t6 definite assignment analysis of constructors: on the final HIR of t6, for each class with a constructor compute
//   1. own instance fields: fields written, before `this` escapes, on every path from constructor entry (after super(...) in a derived class) to each normal exit or escape point, and not read before the write:
//      their SEC_DECLS field rows get DECL_FLAG_DEFINITELY_INIT;
//   2. the constructor itself: `this` escapes nowhere in it: the same bit on the DECL_CTOR row.
// "Escape" = HK_THIS anywhere but as the target of `this.f = v` or a data field read `this.f` (argument, method receiver, closure capture, assignment to a variable, return,
// accessor read/write): other code may then see unwritten fields. The consumer (mir/ir/program-view.ts) reads only this bit: field f is definitely initialized ⇔ f's row has it and every
// ancestor constructor row of the class has it (a `this` escaped in an ancestor constructor may read subclass fields through virtual methods); a class without its own DECL_CTOR runs the parent's.
// Calls that do not touch `this` (`xs.slice()`, `rng.next()`) do not break the proof; class field initializers were injected into the constructor by t6-classes and count naturally.
import { asNodeId, type NodeId } from "../../../hir/ids.ts";
import {
  forEachChild, readHeadSliceAt, readHeadSliceLen, readIfCond, readIfElse, readIfThen, readLoopLabel, readStatementLabel, readLoopBody, readLoopCond, readLoopUpdate,
  readPropNameId, readPropObject, readPropSetNameId, readPropSetObject, readPropSetValue, readSliceAt, readSliceLen, readStructSlot,
} from "../../../hir/tree/ops.ts";
import {
  HK_BLOCK, HK_BLOCK_EXPR, HK_BREAK, FLAG_LOOP_DO_WHILE, HK_COND, HK_CONTINUE, HK_IF, HK_LOGICAL, HK_LOOP, HK_PROP, HK_PROP_SET, HK_RETURN,
  HK_SUPER_CTOR, HK_SWITCH, HK_THIS, HK_THROW, HK_TRY,
} from "../../../hir/schema.ts";
import { DECL_CLASS, DECL_CTOR, DECL_FLAG_AMBIENT, DECL_FLAG_DEFINITELY_INIT, DECL_FLAG_STATIC, DECL_FLAG_STORES_NAME, makeLocalDefRef, type WorkSeg, DECL_FIELD } from "../../../hir/tree/segment.ts";
import type { ProgramIndex } from "../../assemble/program.ts";

/** State on one path: own fields written before escape; null = unreachable (after return / throw / break / continue). */
interface PathState {
  readonly written: Set<string>;
  escaped: boolean;
}

const copy = (s: PathState | null): PathState | null => (s === null ? null : { written: new Set(s.written), escaped: s.escaped });

/** Join: both paths can reach here; intersect written sets, OR escape. */
function join(a: PathState | null, b: PathState | null): PathState | null {
  if (a === null) return b;
  if (b === null) return a;
  return { written: new Set([...a.written].filter((f) => b.written.has(f))), escaped: a.escaped || b.escaped };
}

// A jump retains its HIR target label until the nearest matching construct consumes it.
// try isolates its completions so a finally can replace any one of them.
type Completion = NodeId | "return" | "throw";

class CtorAnalysis {
  private abrupt = new Map<Completion, PathState>(); // detour-ok: constructor-local pending completions, consumed at their control target

  private enterScope(): Map<Completion, PathState> {
    const outer = this.abrupt;
    this.abrupt = new Map(); // detour-ok: isolate sibling jumps until this construct rejoins its enclosing flow
    return outer;
  }

  private leaveScope(outer: Map<Completion, PathState>, normal: PathState | null, cleanup = asNodeId(0)): PathState | null {
    const pending = this.abrupt;
    this.abrupt = outer;
    for (const [key, state] of pending) this.complete(key, this.visit(cleanup, state));
    return this.visit(cleanup, normal);
  }

  private complete(key: Completion, state: PathState | null): null {
    if (state) this.abrupt.set(key, join(this.abrupt.get(key) ?? null, state)!);
    return null;
  }

  private consume(kind: number, label: number, unlabelled = true): PathState | null {
    let result: PathState | null = null;
    for (const [jump, state] of this.abrupt) {
      if (typeof jump === "string" || this.seg.kindOf(jump) !== kind) continue;
      const target = this.seg.slotA(jump);
      if (target === 0 ? !unlabelled : target !== label) continue;
      this.abrupt.delete(jump);
      result = join(result, state);
    }
    return result;
  }

  /** Intersection of written sets at normal exits and escape points; undefined (= all fields) when it always throws without escape */
  private exits: Set<string> | undefined;
  /** Fields read before being written (reads an uninitialized value) */
  private readonly readEarly = new Set<string>();
  /** An escape happened at some reachable place in the constructor */
  escapedAnywhere = false;
  /** `this.name = v` runs on some path (DECL_FLAG_STORES_NAME) */
  storesName = false;

  private readonly seg: WorkSeg;
  private readonly ownFields: ReadonlySet<string>;
  private readonly dataFields: ReadonlySet<string>;

  constructor(seg: WorkSeg, ownFields: ReadonlySet<string>, dataFields: ReadonlySet<string>) {
    this.seg = seg;
    this.ownFields = ownFields;
    this.dataFields = dataFields;
  }

  /** Walks the parameter initialization slice and then the constructor body; returns the definitely initialized own fields. */
  run(parameterInit: NodeId, body: NodeId): Set<string> {
    let st: PathState | null = { written: new Set(), escaped: false };
    if (parameterInit !== 0) st = this.visit(parameterInit, st);
    if (body !== 0) st = this.visit(body, st);
    this.exit(join(st, this.abrupt.get("return") ?? null));
    const out = new Set<string>();
    for (const f of this.ownFields) if ((this.exits === undefined || this.exits.has(f)) && !this.readEarly.has(f)) out.add(f);
    return out;
  }

  private exit(st: PathState | null): void {
    if (st === null) return;
    // Writes after escape do not enter the written set (written grows only before escape), so exits take it as is.
    this.exits = this.exits === undefined ? new Set(st.written) : new Set([...this.exits].filter((f) => st.written.has(f)));
  }

  private escape(st: PathState | null): void {
    if (st === null) return;
    this.exit(st); // even if it throws later, the outside has already observed this
    st.escaped = true;
    this.escapedAnywhere = true;
  }

  /** Shared by statements and expressions: walks in evaluation order, returns the state afterwards. */
  private visit(n: NodeId, st: PathState | null): PathState | null {
    if (n === 0 || st === null) return st;
    // A sibling branch may already have queued a jump for an outer loop.
    // Only consume jumps issued inside this construct.
    const kind = this.seg.kindOf(n);
    if (kind !== HK_LOOP && kind !== HK_SWITCH && !(kind === HK_BLOCK && readStatementLabel(this.seg, n))) return this.step(n, st);
    const outer = this.enterScope();
    return this.leaveScope(outer, this.step(n, st));
  }

  private step(n: NodeId, st: PathState): PathState | null {
    const seg = this.seg;
    switch (seg.kindOf(n)) {
      case HK_THIS:
        this.escape(st);
        return st;
      case HK_PROP_SET: {
        const store = seg.at(n, HK_PROP_SET);
        const obj = readPropSetObject(seg, store);
        if (seg.kindOf(obj) !== HK_THIS) {
          return this.visit(readPropSetValue(seg, store), this.visit(obj, st));
        }
        const after = this.visit(readPropSetValue(seg, store), st);
        if (after === null) return null;
        const name = seg.strings.get(readPropSetNameId(seg, store));
        if (name === "name") this.storesName = true;
        if (!this.dataFields.has(name)) this.escape(after); // a setter sees the receiver
        else if (!after.escaped && this.ownFields.has(name)) after.written.add(name);
        return after;
      }
      case HK_PROP: {
        const read = seg.at(n, HK_PROP);
        const obj = readPropObject(seg, read);
        if (seg.kindOf(obj) !== HK_THIS) return this.visit(obj, st);
        const name = seg.strings.get(readPropNameId(seg, read));
        if (!this.dataFields.has(name)) this.escape(st); // a getter, or a method value about to be called on `this`
        else if (!st.escaped && this.ownFields.has(name) && !st.written.has(name)) this.readEarly.add(name);
        return st;
      }
      case HK_SUPER_CTOR: {
        // the receiver operand of super(...) is the instance under construction, not an escape; its arguments are
        let cur: PathState | null = st;
        let first = true;
        forEachChild(seg, n, (c) => {
          if (first) { first = false; if (seg.kindOf(c) === HK_THIS) return; }
          cur = this.visit(c, cur);
        });
        return cur;
      }
      case HK_BLOCK: {
        const label = readStatementLabel(seg, n);
        let cur: PathState | null = st;
        for (let i = 0; i < readSliceLen(seg, n); i++) cur = this.visit(readSliceAt(seg, n, i), cur);
        return label ? join(cur, this.consume(HK_BREAK, label, false)) : cur;
      }
      case HK_BLOCK_EXPR: {
        let cur: PathState | null = st;
        for (let i = 0; i < readHeadSliceLen(seg, n); i++) cur = this.visit(readHeadSliceAt(seg, n, i), cur);
        return this.visit(asNodeId(seg.slotA(n)), cur);
      }
      case HK_IF: {
        const node = seg.at(n, HK_IF);
        const afterCond = this.visit(readIfCond(seg, node), st);
        const thenSt = this.visit(readIfThen(seg, node), copy(afterCond));
        const elseSt = this.visit(readIfElse(seg, node), copy(afterCond));
        return join(thenSt, elseSt);
      }
      case HK_COND: {
        const afterTest = this.visit(asNodeId(seg.slotA(n)), st);
        const a = this.visit(asNodeId(readStructSlot(seg, n, 0)), copy(afterTest));
        const b = this.visit(asNodeId(readStructSlot(seg, n, 1)), copy(afterTest));
        return join(a, b);
      }
      case HK_LOGICAL: {
        const afterLeft = this.visit(asNodeId(seg.slotA(n)), st);
        return join(copy(afterLeft), this.visit(asNodeId(seg.slotB(n)), copy(afterLeft)));
      }
      case HK_LOOP: {
        const node = seg.at(n, HK_LOOP);
        const label = readLoopLabel(seg, node);
        const cond = readLoopCond(seg, node);
        const post = seg.flagsOf(n) === FLAG_LOOP_DO_WHILE;
        // Writes only grow until escape (which immediately records an exit). The first
        // visit thus has the weakest write set of all iterations at each program point.
        const head = post ? st : this.visit(cond, st);
        const body = this.visit(readLoopBody(seg, node), copy(head));
        const back = this.visit(readLoopUpdate(seg, node), join(body, this.consume(HK_CONTINUE, label)));
        const done = post ? this.visit(cond, back) : cond ? join(head, back) : null;
        return join(done, this.consume(HK_BREAK, label));
      }
      case HK_SWITCH: {
        let pending = this.visit(asNodeId(seg.slotA(n)), st);
        const entries: (PathState | null)[] = [];
        let fallback = -1;
        for (let i = 0; i < readHeadSliceLen(seg, n); i++) {
          const test = asNodeId(seg.slotA(readHeadSliceAt(seg, n, i)));
          if (!test) fallback = i;
          else pending = this.visit(test, pending);
          entries.push(copy(pending));
        }
        if (fallback >= 0) entries[fallback] = pending;
        let fall: PathState | null = null;
        for (let i = 0; i < entries.length; i++) {
          const c = readHeadSliceAt(seg, n, i);
          fall = join(fall, entries[i]!);
          for (let k = 0; k < readHeadSliceLen(seg, c); k++) fall = this.visit(readHeadSliceAt(seg, c, k), fall);
        }
        return join(join(fall, fallback < 0 ? pending : null), this.consume(HK_BREAK, readStatementLabel(seg, n)));
      }
      case HK_TRY: {
        const outer = this.enterScope();
        let normal = this.visit(asNodeId(seg.slotA(n)), copy(st));
        const handler = asNodeId(readStructSlot(seg, n, 0));
        if (handler) {
          this.abrupt.delete("throw");
          normal = join(normal, this.visit(asNodeId(readStructSlot(seg, handler, 1)), copy(st)));
        }
        // Any expression in try (or catch) could throw before its first write.
        this.complete("throw", st);
        return this.leaveScope(outer, normal, asNodeId(readStructSlot(seg, n, 1)));
      }
      case HK_RETURN: case HK_THROW:
        return this.complete(seg.kindOf(n) === HK_RETURN ? "return" : "throw", this.visit(asNodeId(seg.slotA(n)), st));
      case HK_BREAK: case HK_CONTINUE:
        return this.complete(n, st);
      default: {
        let cur: PathState | null = st;
        forEachChild(seg, n, (c) => { cur = this.visit(c, cur); });
        return cur;
      }
    }
  }
}

/**
 * Sets DECL_FLAG_DEFINITELY_INIT on each class of this segment with a DECL_CTOR (see file header). Runs once on the final t6 HIR (end of runT6Closures);
 * `program` gives the inherited data field names (reading a parent field `this.x` is not an escape); without it only own fields count.
 */
export function markDefinitelyInitialized(work: WorkSeg, program: ProgramIndex | undefined): void {
  const ctorOf = new Map<number, number>();
  const ownFieldsOf = new Map<number, Map<string, number>>();
  for (let i = 0; i < work.declCount; i++) {
    const d = work.getDecl(i);
    if (d.ownerDecl < 0 || work.getDecl(d.ownerDecl).kind !== DECL_CLASS) continue;
    if (d.kind === DECL_CTOR) ctorOf.set(d.ownerDecl, i);
    else if (d.kind === DECL_FIELD && (d.flags & (DECL_FLAG_STATIC | DECL_FLAG_AMBIENT)) === 0) {
      let m = ownFieldsOf.get(d.ownerDecl);
      if (m === undefined) ownFieldsOf.set(d.ownerDecl, m = new Map());
      m.set(d.name, i);
    }
  }
  for (const [cls, ctor] of ctorOf) {
    const own = ownFieldsOf.get(cls) ?? new Map<string, number>();
    const data = new Set(own.keys());
    const clsDef = work.resolveDefKey(makeLocalDefRef(cls));
    const info = program?.classes.getClass(clsDef);
    for (const f of info?.fields ?? []) data.add(f.name);
    for (const slot of program?.classes.vtableSlotsOf(clsDef) ?? []) {
      if (slot.kind === "getter" || slot.kind === "setter") data.delete(slot.name);
    }
    const d = work.getDecl(ctor);
    const analysis = new CtorAnalysis(work, new Set(own.keys()), data);
    const definite = analysis.run(d.parameterInit, d.bodyNode);
    for (const name of definite) work.orDeclFlags(own.get(name)!, DECL_FLAG_DEFINITELY_INIT);
    if (!analysis.escapedAnywhere) work.orDeclFlags(ctor, DECL_FLAG_DEFINITELY_INIT);
    if (analysis.storesName) work.orDeclFlags(ctor, DECL_FLAG_STORES_NAME);
  }
}

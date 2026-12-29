// Dynamic property keys for reachability: which member names a key operand can select.
//
// A key use is a native property operation (an HK_CALL_DIRECT that t5 flags FLAG_CALL_OPEN_KEY: receiver argument 0, key argument 1;
// `nativeKeyOp` says which members it can run), or a direct call whose callee forwards a parameter into one. At a key use the
// receiver and the key are judged once, for every module alike:
//  - a receiver that cannot be a class instance or class value (an array, a primitive) selects nothing;
//  - a string literal, or a key whose type is a finite set of literals, selects exactly those names (a number names its ToString);
//  - any other number key converts to a canonical numeric name (ToString(ToNumber(s)) === s): it selects every member so named;
//  - a key that is a parameter of the enclosing function is bounded where that function is called: the function gets a summary
//    "parameter i is a key (on the receiver in parameter r)" and every direct call of it is a key use of its argument i;
//  - anything else may name any member: the operation determines which sides of every live class stay. An instance-only
//    lookup excludes class values. Own reads exclude prototype members (MEMBER_HIDDEN).
// A function referenced in any way other than as the callee of a direct call (a closure value, a method, an export, a runtime hook)
// has call sites nobody sees: a key summary on it opens.
// A key reaches the use through `const` locals and ToString (the `toString` lang item: a string key converts to itself, a number to its
// canonical name, which a number literal at the call site already stands for).
// Zero node:* dependencies, zero TS enums, zero constructor parameter properties, zero module-level mutable state.

import { NO_NODE, NO_TYPE, asBindingId, asDefRef, asNodeId, asStrId, type BindingId, type DefKey, type LocalTypeId, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { forEachChild, inferExprType, readCallArgAt, readCallArgCount, readLitNum, readLoopBody, readSliceAt, readSliceLen } from "../../hir/tree/ops.ts";
import {
  FLAG_CALL_THIS, HK_BLOCK, HK_BLOCK_EXPR, HK_CALL_DIRECT, HK_COND, HK_CONVERT, HK_ELEM, HK_LET, HK_LIT_NUM, HK_LIT_STR, HK_LOCAL_GET, HK_LOCAL_SET,
  HK_LOGICAL, HK_LOOP, HK_SEQ,
} from "../../hir/schema.ts";
import { BIND_CONST, BIND_FLAG_BOXED, BIND_FLAG_MUTATED, BIND_PARAM, BIND_TEMP, type TreeSeg } from "../../hir/tree/segment.ts";
import {
  LIT_NUMBER, TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_LIT, TY_NUMBER, TY_STRING, TY_TEMPLATE, TY_TUPLE, TY_UNION, TypeTable,
} from "../../hir/types/types.ts";
import { forEachDeclExecRoot, type DeclExecRoots } from "../shared/decl-roots.ts";
import { finiteLiteralKeys } from "../shared/typemodel.ts";

/** What an open key on a native property operation can run: static members, instance members, or both. */
export const OPEN_STATICS = 1;
export const OPEN_INSTANCES = 2;
export const OPEN_ALL = OPEN_STATICS | OPEN_INSTANCES;

/**
 * These bindings take (receiver, key, …) and always have Open
 * receiver demand, even when the key narrows to a single name. Only Get and
 * Set need executable selectors. Has includes prototype rows, HasOwn observes
 * descriptors, and own enumeration has no selector key at all.
 */
export function openReflectionAccess(declPath: string): "Get" | "Set" | "Has" | "HasOwn" | undefined {
  switch (declPath) {
    case "reflectGet": case "objectGetProperty": return "Get";
    case "reflectSet": case "objectSet": return "Set";
    case "reflectHas": case "objectHasProperty": return "Has";
    case "objectOwnKind": return "HasOwn";
    default: return undefined;
  }
}

/**
 * The `lith:internal:runtime` property operations (receiver, key, …) whose key can make the runtime run a member's code, and which members
 * (object/ext.rs): [[Get]] / [[Set]] run getters, setters and read method values; an own read runs a class value's own static
 * accessors (an instance's are hidden rows). Operations that only look at member rows (own kind, has, delete) run nothing.
 */
export function nativeKeyOp(declPath: string): number {
  const access = openReflectionAccess(declPath);
  if (access === "Get" || access === "Set") return OPEN_ALL;
  switch (declPath) {
    case "objectGetInstanceProperty":
      return OPEN_INSTANCES;
    case "objectGetOwn":
      return OPEN_STATICS;
    default:
      return 0;
  }
}

/** The function whose body a key use sits in. */
export interface KeyOwner {
  readonly def: DefKey;
  readonly seg: TreeSeg;
  readonly declIndex: number;
  readonly roots: DeclExecRoots;
}

interface CallSite {
  readonly owner: KeyOwner | undefined;
  readonly seg: TreeSeg;
  readonly call: NodeId;
}

/** Parameter positions: the key (-1: any key, on the receiver parameter), and the receiver (-1 when the receiver is not a parameter: it
 * was judged at the use); the open level. */
interface KeyParam {
  readonly key: number;
  readonly recv: number;
  readonly level: number;
}

interface Locals {
  readonly written: ReadonlySet<number>;
  readonly params: readonly BindingId[];
  readonly ownKeyReceiver: ReadonlyMap<BindingId, BindingId>;
  readonly constInit: ReadonlyMap<BindingId, NodeId>;
}

/** Whether a value of type `ty` can be a class instance (or a class value): a checked structural type admits instances regardless of its index signature. */
export function mayBeClassObject(table: TypeTable, ty: LocalTypeId): boolean {
  const e = ty === NO_TYPE ? undefined : table.getType(TypeTable.unwrapLocalType(table, ty));
  switch (e?.tag) {
    case TY_ARRAY: case TY_TUPLE: case TY_STRING: case TY_NUMBER: case TY_BOOLEAN: case TY_BIGINT: case TY_LIT: case TY_TEMPLATE:
      return false;
    case TY_UNION:
      return e.members.some((m) => mayBeClassObject(table, m));
    default:
      return true;
  }
}

/** Whether a value of type `ty` is always a number, so that ToString makes it a canonical numeric name. */
export function isNumberValue(table: TypeTable, ty: LocalTypeId): boolean {
  const e = ty === NO_TYPE ? undefined : table.getType(TypeTable.unwrapLocalType(table, ty));
  switch (e?.tag) {
    case TY_NUMBER: return true;
    case TY_LIT: return e.lit.kind === LIT_NUMBER;
    case TY_UNION: return e.members.length > 0 && e.members.every((m) => isNumberValue(table, m));
    default: return false;
  }
}

/** The names a number key can select: ToString of some number (`-0` converts to "0"). */
export function isNumericName(name: string): boolean {
  return String(Number(name)) === name;
}

export class OpenKeys {
  private readonly select: (name: string) => void;
  private readonly selectNumeric: () => void;
  private readonly openMembers: (mask: number) => void;
  private readonly facts: KeyFacts;
  /** Modules whose literals this trace read as keys (Reachability.literalModules). */
  readonly tracedModules = new Set<ModuleKey>();
  private opened = 0;
  private readonly summaries = new Map<DefKey, KeyParam[]>();
  private readonly callers = new Map<DefKey, CallSite[]>();
  private readonly escaped = new Set<DefKey>();
  /**
   * Whether the receiver `recv` of a key use can matter (default: it can be a class instance or class value). With
   * `receiverKeys`, an untraceable key on a receiver parameter becomes a summary of that parameter, judged at each call site's
   * argument, instead of opening at once (the shadow writes of reachability.ts: a spread copies any key, into a fresh literal).
   */
  private readonly receiverMatters: (owner: KeyOwner | undefined, seg: TreeSeg, recv: NodeId) => boolean;
  private readonly receiverKeys: boolean;

  constructor(select: (name: string) => void, selectNumeric: () => void, openMembers: (mask: number) => void,
    facts: KeyFacts, receiverMatters?: (owner: KeyOwner | undefined, seg: TreeSeg, recv: NodeId) => boolean) {
    this.facts = facts;
    this.receiverMatters = receiverMatters ?? ((_owner, seg, recv) => mayBeClassObject(seg.types, inferExprType(seg, recv)));
    this.receiverKeys = receiverMatters !== undefined;
    this.select = select;
    this.selectNumeric = selectNumeric;
    this.openMembers = openMembers;
  }

  /** `def` is referenced other than as a direct callee: its call sites are not all known. */
  escape(def: DefKey): void {
    if (this.opened === OPEN_ALL || this.escaped.has(def)) return;
    this.escaped.add(def);
    for (const p of this.summaries.get(def) ?? []) this.open(p.level);
  }

  /** A direct call of `callee` in `owner` (undefined: module top level): a key use for each key parameter of the callee. */
  call(owner: KeyOwner | undefined, seg: TreeSeg, call: NodeId, callee: DefKey): void {
    if (this.opened === OPEN_ALL) return;
    let sites = this.callers.get(callee);
    if (sites === undefined) this.callers.set(callee, sites = []);
    sites.push({ owner, seg, call });
    for (const p of this.summaries.get(callee) ?? []) this.argumentUse(owner, seg, call, callee, p);
  }

  /** A key use outside a native operation: `recv[key]` (NO_NODE receiver: any object). */
  keyUse(owner: KeyOwner | undefined, seg: TreeSeg, recv: NodeId, key: NodeId, level: number): void {
    this.use(owner, seg, recv, key, level);
  }

  /** A native property operation flagged by t5 (FLAG_CALL_OPEN_KEY): receiver argument 0, key argument 1; `level` from nativeKeyOp. */
  nativeUse(owner: KeyOwner | undefined, seg: TreeSeg, call: NodeId, level: number): void {
    if ((level & ~this.opened) === 0) return;
    const args = argsOf(seg, call);
    this.use(owner, seg, args[0] ?? NO_NODE, args[1] ?? NO_NODE, level);
  }

  private open(level: number): void {
    if ((level & ~this.opened) === 0) return;
    this.opened |= level;
    this.openMembers(this.opened);
    if (this.opened !== OPEN_ALL) return;
    this.summaries.clear(); this.callers.clear(); this.escaped.clear();
  }

  /**
   * The argument list of a direct call leads with the callee's `this` / `self` when the HIR passes one: the class value of a static
   * member that uses `this` (FLAG_CALL_THIS), or the receiver of an instance member called directly (a private / `#private` method or
   * accessor: HK_CALL_DIRECT [recv, ...args]); SEC_PARAMS lists the declared parameters only.
   */
  private argumentUse(owner: KeyOwner | undefined, seg: TreeSeg, call: NodeId, callee: DefKey, p: KeyParam): void {
    const args = argsOf(seg, call);
    const at = (seg.flagsOf(call) & FLAG_CALL_THIS) !== 0 || this.facts.implicitSelf(callee) ? 1 : 0;
    if (p.key < 0) {
      const recv = args[p.recv + at];
      if (recv === undefined || this.receiverMatters(owner, seg, recv)) this.anyKey(owner, seg, recv ?? NO_NODE, p.level);
      return;
    }
    const key = args[p.key + at];
    // an omitted key argument takes the parameter's default, which the call site does not show
    if (key === undefined) { this.open(p.level); return; }
    this.use(owner, seg, p.recv < 0 ? NO_NODE : args[p.recv + at] ?? NO_NODE, key, p.level);
  }

  private use(owner: KeyOwner | undefined, seg: TreeSeg, recv: NodeId, key: NodeId, level: number): void {
    if ((level & ~this.opened) === 0) return;
    if (recv !== 0 && !this.receiverMatters(owner, seg, recv)) return;
    if (key === 0) { this.anyKey(owner, seg, recv, level); return; }
    if (this.receiverKeys && this.facts.ownKeys !== undefined && owner !== undefined && recv !== 0 && seg.kindOf(recv) === HK_LOCAL_GET && seg.kindOf(key) === HK_LOCAL_GET) {
      const l = this.facts.localsOf(owner);
      const b = asBindingId(seg.slotA(key));
      if (l.constInit.has(b) && l.ownKeyReceiver.get(b) === seg.slotA(recv)) return;
    }
    const params = new Set<number>();
    if (!this.trace(owner, seg, key, params, 0)) { this.anyKey(owner, seg, recv, level); return; }
    if (params.size === 0) return;
    const r = recv === 0 || owner === undefined ? -1 : this.paramOf(owner, seg, recv);
    for (const k of params) this.summarize(owner!.def, { key: k, recv: r, level });
  }

  /** Any key on `recv`: opens, unless (receiverKeys) the receiver is a parameter, which its call sites then judge. */
  private anyKey(owner: KeyOwner | undefined, seg: TreeSeg, recv: NodeId, level: number): void {
    const r = !this.receiverKeys || recv === 0 || owner === undefined ? -1 : this.paramOf(owner, seg, recv);
    if (r < 0) { this.open(level); return; }
    this.summarize(owner!.def, { key: -1, recv: r, level });
  }

  private summarize(def: DefKey, p: KeyParam): void {
    if ((p.level & ~this.opened) === 0) return;
    let list = this.summaries.get(def);
    if (list === undefined) this.summaries.set(def, list = []);
    if (list.some((q) => q.key === p.key && q.recv === p.recv && q.level === p.level)) return;
    list.push(p);
    if (this.escaped.has(def)) { this.open(p.level); return; }
    for (const site of this.callers.get(def) ?? []) {
      if ((p.level & ~this.opened) === 0) return;
      this.argumentUse(site.owner, site.seg, site.call, def, p);
    }
  }

  /**
   * Collect what key `id` can be: selected names (selected now), parameters of `owner` (into `params`).
   * False when it can be anything else.
   */
  private trace(owner: KeyOwner | undefined, seg: TreeSeg, id: NodeId, params: Set<number>, depth: number): boolean {
    if (depth > 32) return false;
    this.tracedModules.add(seg.moduleKey);
    const k = seg.kindOf(id);
    if (k === HK_LIT_STR) { this.select(seg.strings.get(asStrId(seg.slotA(id)))); return true; }
    if (k === HK_LIT_NUM) { this.select(String(readLitNum(seg, seg.at(id, HK_LIT_NUM)))); return true; }
    const ty = inferExprType(seg, id);
    const finite = finiteLiteralKeys(seg.types, ty);
    if (finite !== undefined) { for (const name of finite) this.select(String(name)); return true; }
    // a number names a canonical numeric member wherever it comes from (no parameter summary: its callers can add nothing)
    if (isNumberValue(seg.types, ty)) { this.selectNumeric(); return true; }
    switch (k) {
      case HK_CONVERT: case HK_BLOCK_EXPR:
        return this.trace(owner, seg, asNodeId(seg.slotA(id)), params, depth + 1);
      case HK_SEQ:
        return this.trace(owner, seg, asNodeId(seg.slotB(id)), params, depth + 1);
      case HK_COND: {
        const off = seg.slotB(id);
        return this.trace(owner, seg, asNodeId(seg.extraAt(off)), params, depth + 1)
          && this.trace(owner, seg, asNodeId(seg.extraAt(off + 1)), params, depth + 1);
      }
      case HK_LOGICAL:
        return this.trace(owner, seg, asNodeId(seg.slotA(id)), params, depth + 1)
          && this.trace(owner, seg, asNodeId(seg.slotB(id)), params, depth + 1);
      case HK_LOCAL_GET: {
        if (owner === undefined) return false;
        const b = asBindingId(seg.slotA(id));
        const l = this.facts.localsOf(owner);
        const i = l.params.indexOf(b);
        if (i >= 0) { params.add(i); return true; }
        const init = l.constInit.get(b);
        return init !== undefined && this.trace(owner, seg, init, params, depth + 1);
      }
      case HK_CALL_DIRECT: {
        if (this.facts.toStringDef === undefined || this.facts.canonical(seg.resolveDefKey(asDefRef(seg.slotA(id)))) !== this.facts.toStringDef) return false;
        const args = argsOf(seg, id);
        return args.length === 1 && this.trace(owner, seg, args[0]!, params, depth + 1);
      }
      default:
        return false;
    }
  }

  /** The parameter position `id` reads (through conversions), or -1. */
  private paramOf(owner: KeyOwner, seg: TreeSeg, id: NodeId): number {
    let n = id;
    while (seg.kindOf(n) === HK_CONVERT) n = asNodeId(seg.slotA(n));
    return seg.kindOf(n) === HK_LOCAL_GET ? this.facts.localsOf(owner).params.indexOf(asBindingId(seg.slotA(n))) : -1;
  }

}

// Both key walks and overload specialization share one declaration scan.
// Their selector demands and escape summaries remain independent.
export class KeyFacts {
  private readonly locals = new Map<DefKey, Locals>(); // detour-ok: one scan per declaration during this reachability walk
  readonly canonical: (d: string) => DefKey;
  readonly toStringDef: DefKey | undefined;
  readonly implicitSelf: (callee: DefKey) => boolean;
  readonly ownKeys: DefKey | undefined;

  constructor(canonical: (d: string) => DefKey, toStringDef: DefKey | undefined, ownKeys: DefKey | undefined,
    implicitSelf: (callee: DefKey) => boolean) {
    this.canonical = canonical;
    this.toStringDef = toStringDef;
    this.ownKeys = ownKeys;
    this.implicitSelf = implicitSelf;
  }

  /**
   * T4 desugarForOfStaticArray owns both temporaries in this block. Only that lowering indexes a private array
   * with a private loop counter to bind the first item in the loop body. A user-visible array could be mutated
   * through an alias, and an arbitrary subscript could be out of bounds. Neither establishes an own key.
   */
  private ownKeyLoop(seg: TreeSeg, block: NodeId, out: Map<BindingId, BindingId>): void {
    if (readSliceLen(seg, block) !== 3) return;
    const array = readSliceAt(seg, block, 0), index = readSliceAt(seg, block, 1), loop = readSliceAt(seg, block, 2);
    if (seg.kindOf(array) !== HK_LET || seg.kindOf(index) !== HK_LET || seg.kindOf(loop) !== HK_LOOP) return;
    const a = asBindingId(seg.slotB(array)), i = asBindingId(seg.slotB(index));
    if ((seg.getBind(a).kindAndFlags & 0xff) !== BIND_TEMP || (seg.getBind(i).kindAndFlags & 0xff) !== BIND_TEMP) return;
    const call = asNodeId(seg.slotA(array));
    if (call === 0 || seg.kindOf(call) !== HK_CALL_DIRECT || readCallArgCount(seg, call) !== 1 ||
        this.canonical(seg.resolveDefKey(asDefRef(seg.slotA(call)))) !== this.ownKeys) return;
    const source = readCallArgAt(seg, call, 0);
    if (seg.kindOf(source) !== HK_LOCAL_GET) return;
    const receiver = asBindingId(seg.slotA(source)), flags = seg.getBind(receiver).kindAndFlags;
    if ((flags & (BIND_FLAG_MUTATED | BIND_FLAG_BOXED)) !== 0 || ((flags & 0xff) !== BIND_CONST && (flags & 0xff) !== BIND_PARAM)) return;
    const body = readLoopBody(seg, seg.at(loop, HK_LOOP));
    if (seg.kindOf(body) !== HK_BLOCK || readSliceLen(seg, body) === 0) return;
    const item = readSliceAt(seg, body, 0);
    if (seg.kindOf(item) !== HK_LET) return;
    const elem = asNodeId(seg.slotA(item));
    if (elem === 0 || seg.kindOf(elem) !== HK_ELEM) return;
    const obj = asNodeId(seg.slotA(elem)), idx = asNodeId(seg.slotB(elem));
    if (seg.kindOf(obj) === HK_LOCAL_GET && seg.slotA(obj) === a && seg.kindOf(idx) === HK_LOCAL_GET && seg.slotA(idx) === i) {
      out.set(asBindingId(seg.slotB(item)), receiver);
    }
  }

  /** The owner's parameters and its `const` locals that are never written after their declaration. */
  localsOf(owner: KeyOwner): Locals {
    const memo = this.locals.get(owner.def);
    if (memo !== undefined) return memo;
    const seg = owner.seg;
    const constInit = new Map<BindingId, NodeId>();
    const ownKeyReceiver = new Map<BindingId, BindingId>(); // detour-ok: per-function key provenance, consumed only by this OpenKeys walk
    const bindings = seg.declParamsOf(owner.declIndex) ?? [];
    // Another declaration can write through a captured parameter's box.
    const written = new Set<number>(); // detour-ok: declaration-local writes exclude mutable parameters from specialization
    for (const b of bindings) if (seg.getBind(b).kindAndFlags & (BIND_FLAG_BOXED | BIND_FLAG_MUTATED)) written.add(b);
    const stack: NodeId[] = [];
    forEachDeclExecRoot(owner.roots, root => {
      stack.push(root);
      while (stack.length) {
        const n = stack.pop()!;
        const k = seg.kindOf(n);
        if (k === HK_LOCAL_SET) written.add(seg.slotB(n));
        if (k === HK_LET && seg.slotA(n) !== 0 && (seg.getBind(asBindingId(seg.slotB(n))).kindAndFlags & 0xff) === BIND_CONST) {
          constInit.set(asBindingId(seg.slotB(n)), asNodeId(seg.slotA(n)));
        }
        if (k === HK_BLOCK && this.ownKeys !== undefined) this.ownKeyLoop(seg, n, ownKeyReceiver);
        forEachChild(seg, n, c => stack.push(c));
      }
    });
    for (const b of written) constInit.delete(asBindingId(b));
    // Only unchanged parameters forward the caller's key/receiver identity. Keep argument positions intact.
    const params = bindings.map(b => written.has(b) ? asBindingId(0) : b);
    const out: Locals = { written, params, constInit, ownKeyReceiver };
    this.locals.set(owner.def, out);
    return out;
  }
}

function argsOf(seg: TreeSeg, call: NodeId): NodeId[] {
  const args: NodeId[] = [];
  forEachChild(seg, call, (c) => args.push(c));
  return args;
}

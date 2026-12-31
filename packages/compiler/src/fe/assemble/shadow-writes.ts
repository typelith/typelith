// Shadow writes: the property names under which the program can create an own data
// property on a class instance or a class value. Only such a property can shadow a prototype method or an inherited static, so a
// shadow probe (`@lang shadowRead` / `@lang shadowed`, t5) whose literal key is not among these names reads its fallback, and
// m3-instantiate drops it (ProgramView.mayShadow).
//
// A write site is judged once, over the reachable code (reachability.ts walks it):
//  - `o.k = v` (HK_PROP_SET, not `#k`) names k;
//  - `o[k] = v` (HK_ELEM_SET) and the native writes (objectSet, reflectSet, objectSpreadSet: every std path that defines a
//    property) name what their key can be (open-keys.ts traces literals, finite key types, `const` locals and key parameters);
//  - the receiver must be able to be a class object: a fresh object literal (a never-assigned binding of the literal or of its literal class)
//    or a literal class instance is not one. Its own data is what the read already returns (a literal's member is own), so the
//    probe never selects anything else there. An untraceable key on a receiver parameter is judged at each call site's argument
//    (a spread copies any key, but into the fresh literal);
//  - `new C(…)` as the receiver is an instance of exactly C, if no constructor returns another object: whatever the key is, it can only
//    shadow a member of C or a base, so those names count;
//  - anything else (an untraceable key on a receiver that can be a class object, an escaping key-forwarding function) opens: every
//    name may be written, and every probe stays (`any`).
// The runtime keeps its own flag (object/ext.rs SHADOWS, lithrt_object_shadows_any) for the probes that stay.
// Zero node:* dependencies, zero TS enums, zero constructor parameter properties, zero module-level mutable state.

import { asBindingId, asNodeId, asStrId, NO_NODE, type BindingId, type GlobalDeclId, type LocalTypeId, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { forEachChild, inferExprType, readCaptureBinding, readElemSetIndex, readElemSetObject, readPropSetObject } from "../../hir/tree/ops.ts";
import {
  FLAG_PROP_SET_PRIVATE, FLAG_PROP_SET_STATIC_DATA, FLAG_PROP_SET_SUPER, HK_BLOCK_EXPR, HK_CAPTURE_GET, HK_CONVERT, HK_ELEM_SET, HK_LET, HK_LIT_UNDEF, HK_LOCAL_GET, HK_LOCAL_SET, HK_NEW_DIRECT, HK_OBJECT_LIT, HK_PROP_SET, HK_RETURN,
} from "../../hir/schema.ts";
import { BIND_FLAG_BOXED, type TreeSeg, DECL_FLAG_LITERAL, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import { TY_CLASS, TY_POLY_THIS, TypeTable } from "../../hir/types/types.ts";
import { OPEN_ALL, OpenKeys, isNumericName, mayBeClassObject, type KeyFacts, type KeyOwner } from "./open-keys.ts";
import type { AssembledProgram } from "./program.ts";

/** The native property operations that define a property on their receiver (argument 0) under their key (argument 1). */
const WRITE_OPS: ReadonlySet<string> = new Set(["objectSet", "reflectSet", "objectSpreadSet"]);

export function shadowWriteOp(declPath: string): boolean {
  return WRITE_OPS.has(declPath);
}

/** The names written as own data (sorted), or undefined when any name may be. */
export type ShadowWriteNames = readonly string[] | undefined;

/** Whether `key` may be shadowed under `names` (ShadowWriteNames; undefined: any name). */
export function mayShadowUnder(names: ShadowWriteNames, numeric: boolean, key: string): boolean {
  return names === undefined || (numeric && isNumericName(key)) || names.includes(key);
}

// T6 records the original binding on a by-value capture. Slot numbers are closure-local.
function readBinding(seg: TreeSeg, n: NodeId): BindingId | undefined {
  if (seg.kindOf(n) === HK_LOCAL_GET) return asBindingId(seg.slotA(n));
  if (seg.kindOf(n) !== HK_CAPTURE_GET) return undefined;
  const b = readCaptureBinding(seg, seg.at(n, HK_CAPTURE_GET));
  return b !== 0 && (seg.getBind(b).kindAndFlags & BIND_FLAG_BOXED) === 0 ? b : undefined;
}

export class ShadowWrites {
  private readonly names = new Set<string>();
  private readonly probes = new Set<string>();
  private any = false;
  private numeric = false;
  private readonly program: AssembledProgram;
  private readonly segments: ReadonlyMap<ModuleKey, TreeSeg>;
  private readonly fresh = new Map<TreeSeg, ReadonlySet<BindingId>>();
  readonly keys: OpenKeys;

  constructor(program: AssembledProgram, segments: ReadonlyMap<ModuleKey, TreeSeg>, facts: KeyFacts) {
    this.program = program;
    this.segments = segments;
    this.keys = new OpenKeys((name) => { this.names.add(name); }, () => { this.numeric = true; }, () => { this.any = true; },
      facts, (_owner, seg, recv) => this.classObject(seg, recv));
  }

  /** A reachable write node (HK_PROP_SET / HK_ELEM_SET); anything else is ignored. */
  node(owner: KeyOwner | undefined, seg: TreeSeg, n: NodeId): void {
    if (this.any) return;
    const k = seg.kindOf(n);
    if (k === HK_PROP_SET) {
      const flags = seg.flagsOf(n);
      if ((flags & FLAG_PROP_SET_PRIVATE) !== 0) return;
      const recv = asNodeId(readPropSetObject(seg, seg.at(n, HK_PROP_SET)));
      const name = seg.strings.get(asStrId(seg.slotA(n)));
      // Writing a class instance's own declared non-type-only field lowers to OP_FIELD_SET (static slot) and never writes ext.
      if ((flags & (FLAG_PROP_SET_SUPER | FLAG_PROP_SET_STATIC_DATA)) === 0 && this.declaredClassField(seg, recv, name)) return;
      if (this.classObject(seg, recv)) this.names.add(name);
    } else if (k === HK_ELEM_SET) {
      const set = seg.at(n, HK_ELEM_SET);
      this.keys.keyUse(owner, seg, asNodeId(readElemSetObject(seg, set)), asNodeId(readElemSetIndex(seg, set)), OPEN_ALL);
    }
  }

  /** A shadow probe of the reachable code (`@lang shadowRead` / `@lang shadowed`) with the literal key `name`. */
  probe(name: string): void {
    this.probes.add(name);
  }

  /**
   * Undefined: any name may be written. Only a probed name matters: every other name has no probe to fold or keep. So a
   * written field name such as `this.n` counts only when some probe reads `n`, and `lith dev` restarts only when the
   * written names among the probed ones change (a patch recompiles only the changed modules).
   */
  result(): { readonly names: ShadowWriteNames; readonly numeric: boolean } {
    const numeric = this.numeric && [...this.probes].some(isNumericName);
    if (this.any) return { names: undefined, numeric };
    return { names: [...this.names].filter(n => this.probes.has(n)).sort(), numeric };
  }

  /** `recv` can be a class instance or class value (not a fresh literal, not a literal class instance). */
  private classObject(seg: TreeSeg, recv: NodeId): boolean {
    let n = recv;
    while (n !== 0 && seg.kindOf(n) === HK_CONVERT) n = asNodeId(seg.slotA(n));
    if (n === 0) return true;
    const ty = inferExprType(seg, n);
    if (!mayBeClassObject(seg.types, ty)) return false;
    if (this.literalClass(seg.types.getType(TypeTable.unwrapLocalType(seg.types, ty)))) return false;
    if (seg.kindOf(n) === HK_NEW_DIRECT && this.memberNames(seg, ty)) return false;
    const b = readBinding(seg, n);
    return b === undefined || !this.freshBindings(seg).has(b);
  }

  /**
   * `new C(…)` of the class `ty` is an object of exactly C: then the names of the instance members of C and its bases count as written.
   * False if C is not known, or if its constructor or that of a base may return another object, which can be of a derived class.
   */
  private memberNames(seg: TreeSeg, ty: LocalTypeId): boolean {
    const { classes, decls } = this.program;
    const t = seg.types.getType(TypeTable.unwrapLocalType(seg.types, ty));
    const names: string[] = [];
    let def = t?.tag === TY_CLASS ? t.def : undefined;
    if (def === undefined) return false;
    while (def !== undefined) {
      const key = decls.canonicalDefKey(def), cls = classes.getClass(key), decl = decls.resolveAndGet(key);
      if (cls === undefined || decl === undefined || (cls.ctorDeclId !== undefined && this.returnsObject(cls.ctorDeclId))) return false;
      for (const id of decls.membersOf(decl.id)) {
        const d = decls.getDecl(id);
        if (d !== undefined && (d.flags & DECL_FLAG_STATIC) === 0) names.push(d.name);
      }
      def = cls.superDef;
    }
    for (const name of names) this.names.add(name);
    return true;
  }

  /** Whether the constructor has a `return` with a value. One without a body is native and makes the object itself. */
  private returnsObject(ctor: GlobalDeclId): boolean {
    const d = this.program.decls.getDecl(ctor);
    if (d === undefined) return true;
    if (d.bodyNode === NO_NODE) return false;
    const seg = this.segments.get(d.moduleKey);
    if (seg === undefined) return true;
    const returns = (n: NodeId): boolean => {
      if (seg.kindOf(n) === HK_RETURN) {
        const value = asNodeId(seg.slotA(n));
        if (value !== NO_NODE && seg.kindOf(value) !== HK_LIT_UNDEF) return true;
      }
      let found = false;
      forEachChild(seg, n, (c) => { found ||= c !== NO_NODE && returns(c); });
      return found;
    };
    return returns(d.bodyNode);
  }

  private declaredClassField(seg: TreeSeg, recv: NodeId, name: string): boolean {
    if (recv === 0) return false;
    const t = seg.types.getType(TypeTable.unwrapLocalType(seg.types, inferExprType(seg, recv)));
    const def = t?.tag === TY_CLASS ? t.def : t?.tag === TY_POLY_THIS ? t.owner : undefined;
    if (def === undefined) return false;
    const cls = this.program.classes.getClass(this.program.decls.canonicalDefKey(def));
    return cls !== undefined && cls.fields.some(f => f.name === name && !f.typeOnly);
  }

  private literalClass(t: ReturnType<TreeSeg["types"]["getType"]>): boolean {
    return t?.tag === TY_CLASS && ((this.program.classes.getClass(this.program.decls.canonicalDefKey(t.def))?.flags ?? 0) & DECL_FLAG_LITERAL) !== 0;
  }

  /**
   * Bindings of `seg` that only ever hold a fresh object literal: their initializer and every assignment is an object literal,
   * a literal class instance, or another such binding (through conversions and t5's block expressions, whose result is the
   * literal's temporary). A dictionary rebuilt with a spread (`map = { ...map, k: v }`) stays fresh.
   */
  private freshBindings(seg: TreeSeg): ReadonlySet<BindingId> {
    const memo = this.fresh.get(seg);
    if (memo !== undefined) return memo;
    const values = new Map<BindingId, NodeId[]>();
    const assign = (b: BindingId, v: NodeId): void => {
      let list = values.get(b);
      if (list === undefined) values.set(b, list = []);
      list.push(v);
    };
    // Assignments alone do not account for a parameter's incoming value.
    const out = new Set<BindingId>(); // detour-ok: the segment-local fixed point itself, seeded only by initialized locals
    for (let i = 1; i < seg.nodeCount; i++) {
      const n = asNodeId(i);
      const k = seg.kindOf(n);
      if (k === HK_LET) {
        const b = asBindingId(seg.slotB(n));
        if (seg.slotA(n) === 0) continue;
        out.add(b);
        assign(b, asNodeId(seg.slotA(n)));
      } else if (k === HK_LOCAL_SET) assign(asBindingId(seg.slotB(n)), asNodeId(seg.slotA(n)));
    }
    const freshExpr = (n: NodeId, depth: number): boolean => {
      if (depth > 16) return false;
      const k = seg.kindOf(n);
      if (k === HK_OBJECT_LIT) return true;
      if (k === HK_NEW_DIRECT) return this.literalClass(seg.types.getType(TypeTable.unwrapLocalType(seg.types, inferExprType(seg, n))));
      if (k === HK_CONVERT || k === HK_BLOCK_EXPR) return seg.slotA(n) !== 0 && freshExpr(asNodeId(seg.slotA(n)), depth + 1);
      const b = readBinding(seg, n);
      return b !== undefined && out.has(b);
    };
    for (let changed = true; changed;) {
      changed = false;
      for (const b of out) {
        if (values.get(b)!.every(v => freshExpr(v, 0))) continue;
        out.delete(b);
        changed = true;
      }
    }
    this.fresh.set(seg, out);
    return out;
  }
}

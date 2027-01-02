// Which top-level initializers run only if their binding is read. Reachability groups all writes of a
// binding in source order. The modules Typelith ships (std:, lith:) keep that promise themselves: any initializer that writes no
// other binding qualifies, so a program carries only the platform families it uses. A user package may promise too much: once
// its module runs, dropping an initializer takes a proof for the entire right-hand side.
import { NO_TYPE, asBindingId, asDefRef, asExprId, asNodeId, type DefKey, type LocalTypeId, type ModuleKey, type NodeId, splitDefKey } from "../../hir/ids.ts";
import { forEachChild, readBinaryOp, readUnaryOp, readCallArgCount, readHeadSliceLen, readPropNameId, readPropObject, readPropSetNameId, readPropSetObject, readPropSetValue, readSliceAt, readSliceLen } from "../../hir/tree/ops.ts";
import {
  BOP_IN, BOP_INSTANCEOF, CONV_COERCE, CONV_COERCE_DEFAULT, HK_CONVERT, FLAG_TDZ_CHECK, HK_ARRAY_LIT, HK_BINARY, HK_BLOCK, HK_BOX_SET, HK_CALL_DIRECT, HK_CLOSURE, HK_COND, HK_EXPR_STMT,
  HK_GLOBAL_GET, HK_GLOBAL_SET, HK_LET, HK_NEW_DIRECT, HK_LOCAL_GET, HK_LOCAL_SET, HK_OBJECT_LIT, HK_OBJ_PROP, HK_RETURN,
  HK_LOGICAL, HK_PROP, HK_PROP_SET, HK_STR_JOIN, HK_UNARY, UOP_IS_NULLISH, UOP_NOT, UOP_TYPEOF, UOP_VOID,
} from "../../hir/schema.ts";
import { DECL_FLAG_AMBIENT, DECL_FLAG_ASYNC, DECL_FLAG_GENERATOR, DECL_FLAG_HIDDEN, DECL_FUNC, DECL_GLOBAL, defRefIndex, isLocalDefRef, type TreeSeg } from "../../hir/tree/segment.ts";
import { LIT_BIGINT, TY_BOOLEAN, TY_FUNC, TY_LIT, TY_NUMBER, TY_STRING, TY_UNION, TypeTable } from "../../hir/types/types.ts";
import { isEffectFreeToDrop, skipWiden, trustedInvocation } from "../shared/eval-order.ts";
import type { ClassLayoutInfo } from "./classes.ts";
import type { AssembledProgram } from "./program.ts";

export type InitTarget = { readonly global: DefKey } | { readonly local: number };

export interface PureInit {
  readonly target: InitTarget;
  /** The statement declares the binding (`HK_LET`): a local's group starts with it. */
  readonly declares: boolean;
}

/** Whether every operand is a number, string or boolean: an operator on those runs no user code and cannot throw (a bigint can). */
function plainOperands(seg: TreeSeg, n: NodeId): boolean {
  const plain = (id: LocalTypeId): boolean => {
    const e = id === NO_TYPE ? undefined : seg.types.getType(TypeTable.unwrapLocalType(seg.types, id));
    switch (e?.tag) {
      case TY_NUMBER: case TY_STRING: case TY_BOOLEAN: return true;
      case TY_LIT: return e.lit.kind !== LIT_BIGINT;
      case TY_UNION: return e.members.every(plain);
      default: return false;
    }
  };
  let all = true;
  forEachChild(seg, n, c => { all &&= plain(seg.typeOf(c)); });
  return all;
}

/** Whether evaluating `value` assigns a module-level binding other than `own` (locals it declares itself do not count). */
function writesOtherBinding(seg: TreeSeg, value: NodeId, own: InitTarget, program: AssembledProgram): boolean {
  const declared: number[] = [], written: number[] = [];
  const stack = [value];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (!n) continue;
    switch (seg.kindOf(n)) {
      case HK_LET: declared.push(seg.slotB(n)); break;
      case HK_LOCAL_SET: written.push(seg.slotB(n)); break;
      case HK_BOX_SET: return true;
      case HK_GLOBAL_SET:
        if (!("global" in own) || program.decls.canonicalDefKey(seg.resolveDefKey(asDefRef(seg.slotB(n)))) !== own.global) return true;
        break;
    }
    forEachChild(seg, n, c => stack.push(c));
  }
  return written.some(b => !declared.includes(b) && !("local" in own && own.local === b));
}

/** Whether a class's constructor declares a parameter that a call must supply. */
function needsArgument(cls: ClassLayoutInfo | undefined, program: AssembledProgram, segments: ReadonlyMap<ModuleKey, TreeSeg>): boolean {
  const ctor = cls?.ctorDeclId === undefined ? undefined : program.decls.getDecl(cls.ctorDeclId);
  const types = ctor && segments.get(ctor.moduleKey)?.types;
  const type = types?.getType(TypeTable.unwrapLocalType(types, ctor!.localTypeId));
  return type?.tag === TY_FUNC && type.signatures.some(s => s.params.some(p => !p.optional && !p.rest));
}

// A declared function has fixed data slots for its expando properties (TSS1066). A read, escape or
// freeze of the function keeps the whole group. A value merely typed as a function can have accessors.
function functionSlot(seg: TreeSeg, obj: NodeId, name: string, program: AssembledProgram): DefKey | undefined {
  if (seg.kindOf(obj) !== HK_CLOSURE || readHeadSliceLen(seg, obj) !== 0) return undefined;
  if (name === "name" || name === "length" || name === "prototype" || name === "arguments" || name === "caller" || name === "__proto__") return undefined;
  const d = program.decls.resolveAndGet(seg.resolveDefKey(asDefRef(seg.slotA(obj))));
  return d?.kind === DECL_FUNC && !(d.flags & DECL_FLAG_AMBIENT) ? d.defKey : undefined;
}

export function pureInit(seg: TreeSeg, stmt: NodeId, program: AssembledProgram, segments: ReadonlyMap<ModuleKey, TreeSeg>,
  stdModules: ReadonlySet<ModuleKey>, shipped: ReadonlySet<ModuleKey>, pureModule: boolean): PureInit | undefined {
  const ours = shipped.has(seg.moduleKey);
  const decls = program.decls;
  const expr = (seg.kindOf(stmt) === HK_EXPR_STMT ? seg.slotA(stmt) : stmt) as NodeId;
  // Even in a module with side effects, only a generated read can observe a hidden global (t6 class readiness).
  if (!pureModule) {
    if (seg.kindOf(expr) !== HK_GLOBAL_SET) return undefined;
    const ref = asDefRef(seg.slotB(expr));
    if (!isLocalDefRef(ref)) return undefined;
    const decl = seg.getDecl(defRefIndex(ref));
    if (decl.kind !== DECL_GLOBAL || !(decl.flags & DECL_FLAG_HIDDEN)) return undefined;
  }
  let target: InitTarget;
  let declares = false;
  let rhs = asNodeId(seg.slotA(expr));
  switch (seg.kindOf(expr)) {
    case HK_PROP_SET: {
      const set = seg.at(expr, HK_PROP_SET);
      const def = functionSlot(seg, readPropSetObject(seg, set), seg.strings.get(readPropSetNameId(seg, set)), program);
      if (def === undefined || splitDefKey(def).moduleKey !== seg.moduleKey) return undefined;
      target = { global: def };
      rhs = readPropSetValue(seg, set);
      break;
    }
    case HK_GLOBAL_SET:
      if (!ours && seg.flagsOf(expr) & FLAG_TDZ_CHECK) return undefined;
      target = { global: decls.canonicalDefKey(seg.resolveDefKey(asDefRef(seg.slotB(expr)))) }; break;
    case HK_LOCAL_SET: target = { local: seg.slotB(expr) }; break;
    case HK_LET: target = { local: seg.slotB(expr) }; declares = true; break;
    default: return undefined;
  }
  if (ours) return writesOtherBinding(seg, rhs, target, program) ? undefined : { target, declares };
  const stack = [rhs];
  while (stack.length) {
    const value = stack.pop()!;
    if (!value) continue;
    const n = skipWiden(seg, asExprId(value));
    switch (seg.kindOf(n)) {
      case HK_PROP: {
        const get = seg.at(n, HK_PROP);
        if (functionSlot(seg, readPropObject(seg, get), seg.strings.get(readPropNameId(seg, get)), program) === undefined) return undefined;
        break;
      }
      case HK_GLOBAL_GET: {
        const d = decls.resolveAndGet(seg.resolveDefKey(asDefRef(seg.slotA(n))));
        if ((seg.flagsOf(n) & FLAG_TDZ_CHECK) || d?.moduleKey !== seg.moduleKey || d.localTypeId !== seg.typeOf(n)) return undefined;
        break;
      }
      case HK_LOCAL_GET:
        // M1 inserts a checked conversion for a flow-narrowed read.
        if (seg.getBind(asBindingId(seg.slotA(n))).typeId !== seg.typeOf(n)) return undefined;
        break;
      case HK_CLOSURE: case HK_ARRAY_LIT: case HK_OBJECT_LIT: case HK_OBJ_PROP: case HK_COND:
        break;
      case HK_LOGICAL: break;
      case HK_UNARY: {
        const op = readUnaryOp(seg, seg.at(n, HK_UNARY));
        if (op !== UOP_NOT && op !== UOP_TYPEOF && op !== UOP_VOID && op !== UOP_IS_NULLISH && !plainOperands(seg, n)) return undefined;
        break;
      }
      case HK_BINARY: {
        const op = readBinaryOp(seg, seg.at(n, HK_BINARY));
        if (op === BOP_IN || op === BOP_INSTANCEOF || !plainOperands(seg, n)) return undefined;
        break;
      }
      case HK_CONVERT: // a widening is skipped above; a check may throw
        if ((seg.slotB(n) !== CONV_COERCE && seg.slotB(n) !== CONV_COERCE_DEFAULT) || !plainOperands(seg, n)) return undefined;
        break;
      case HK_STR_JOIN:
        if (!plainOperands(seg, n)) return undefined;
        break;
      case HK_NEW_DIRECT: {
        // T6 synthesizes an empty constructor even for a fieldless base.
        // Require both execution roots to be inert and no argument evaluation.
        if (readCallArgCount(seg, n) !== 0) return undefined;
        const def = decls.canonicalDefKey(seg.resolveDefKey(asDefRef(seg.slotA(n))));
        const cls = program.classes.getClass(def);
        if (stdModules.has(splitDefKey(def).moduleKey)) {
          // `new Map()`: no user code runs and nothing else can see the object (fe-std-new-effects.test.mjs runs every such class).
          if (needsArgument(cls, program, segments)) return undefined; // `new DataView()` throws
          break;
        }
        if (!cls || cls.moduleKey !== seg.moduleKey || (cls.flags & DECL_FLAG_AMBIENT) ||
            cls.superDef !== undefined || cls.ctorDeclId === undefined || cls.fields.length) return undefined;
        const ctor = decls.getDecl(cls.ctorDeclId);
        if (!ctor || ctor.declIndex < 0 || (ctor.flags & DECL_FLAG_AMBIENT) ||
            seg.getDecl(ctor.declIndex).parameterInit || seg.declParamsOf(ctor.declIndex)?.length ||
            !ctor.bodyNode || seg.kindOf(ctor.bodyNode) !== HK_BLOCK || readSliceLen(seg, ctor.bodyNode) !== 0) return undefined;
        break;
      }
      case HK_CALL_DIRECT: {
        const d = decls.resolveAndGet(seg.resolveDefKey(asDefRef(seg.slotA(n))));
        if (trustedInvocation(seg.flagsOf(n), d?.flags)) break;
        // A constant-returning function needs no interprocedural effect analysis, in this module or another: a declaration is
        // initialized before any module runs, and a callee's module with side effects is evaluated for its import, not for this call.
        const home = d && segments.get(d.moduleKey);
        if (!d || !home || d.kind !== DECL_FUNC || d.declIndex < 0 ||
            (d.flags & (DECL_FLAG_ASYNC | DECL_FLAG_GENERATOR)) || home.getDecl(d.declIndex).parameterInit ||
            !d.bodyNode || home.kindOf(d.bodyNode) !== HK_BLOCK || readSliceLen(home, d.bodyNode) !== 1) return undefined;
        const ret = readSliceAt(home, d.bodyNode, 0);
        if (home.kindOf(ret) !== HK_RETURN || !home.slotA(ret) || !isEffectFreeToDrop(home, asExprId(home.slotA(ret)))) return undefined;
        break;
      }
      default: if (!isEffectFreeToDrop(seg, n)) return undefined;
    }
    forEachChild(seg, n, c => stack.push(c));
  }
  return { target, declares };
}

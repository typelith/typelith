import { macroKeys } from "../macro-keys.gen.js";
// TIR-native compositor function lowering for derive(...) and compositorFn(...).
// Pure Typelith static-subset TS: operates on TirReader + TirEditor using cfn/{ops,graph,encode}.ts.
// Zero the checker AST, zero SourceEdits, zero node:* dependencies.

import { OP, MATH_UNARY, MATH_BINARY, MATH_CONST, MATH_IMPURE, MAX_OUT, MAX_STOPS } from "./ops.js";
import { Graph, truthy } from "./graph.js";
import type { GraphNode } from "./graph.js";
import { encode, TooLarge } from "./encode.js";
import type { Program } from "./encode.js";
import {
  NO_NODE,
  NO_BIND,
  NO_TYPE,
  TK_IDENT,
  TK_TYPE_ASSERT,
  TK_CALL,
  TK_OPT_CALL,
  TK_OPT_PROP,
  TK_OPT_ELEM,
  TK_OPT_CHAIN,
  TK_NEW,
  TK_SPREAD,
  TK_ARROW_FN,
  TK_FN_EXPR,
  TK_CLASS_EXPR,
  TK_CLASS_DECL,
  TK_FUNC_DECL,
  TK_VAR_STMT,
  TK_UPDATE,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_DELETE,
  TK_REGEX,
  TK_NO_SUB_TEMPLATE,
  TK_TEMPLATE,
  TK_TAGGED_TEMPLATE,
  TK_WHILE,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_OF,
  TK_FOR_IN,
  HK_LIT_NUM,
  HK_LIT_BIGINT,
  HK_LIT_STR,
  HK_LIT_BOOL,
  HK_LIT_NULL,
  HK_LIT_UNDEF,
  HK_THIS,
  HK_UNARY,
  HK_BINARY,
  HK_LOGICAL,
  HK_COND,
  HK_SEQ,
  HK_PROP,
  HK_ELEM,
  HK_ARRAY_LIT,
  HK_OBJECT_LIT,
  HK_AWAIT,
  HK_YIELD,
  HK_BLOCK,
  HK_EXPR_STMT,
  HK_IF,
  HK_SWITCH,
  HK_TRY,
  HK_RETURN,
  HK_THROW,
  UOP_POS,
  UOP_NEG,
  UOP_NOT,
  UOP_BIT_NOT,
  UOP_TYPEOF,
  UOP_VOID,
  BOP_ADD,
  BOP_SUB,
  BOP_MUL,
  BOP_DIV,
  BOP_MOD,
  BOP_EXP,
  BOP_BIT_OR,
  BOP_BIT_XOR,
  BOP_BIT_AND,
  BOP_SHL,
  BOP_SHR,
  BOP_USHR,
  BOP_EQ,
  BOP_NE,
  BOP_LT,
  BOP_LE,
  BOP_GT,
  BOP_GE,
  BOP_IN,
  BOP_INSTANCEOF,
  LOP_AND,
  LOP_OR,
  LOP_NULLISH,
  ASSERT_AS,
  VAR_CONST,
  TY_NUMBER,
  TY_BOOLEAN,
  TY_STRING,
  TY_UNKNOWN,
  TY_LIT,
  TY_FUNC,
  MEM_NONE,
} from "@typelith/compiler/macro-sdk";
import type {
  TirMacroContext,
  TirReader,
  NodeId,
  ExprId,
  BindingId,
  LocalTypeId,
} from "@typelith/compiler/macro-sdk";

const PREFIX = "compositor function: ";
const MAX_PATHS = 4096;

const HELPER_DEF_MAP = new Map<string, string>([
  ["@lapisui/core:src/motion/values.ts#clamp", "clamp"],
  ["@lapisui/core:src/motion/values.ts#mix", "mix"],
  ["@lapisui/core:src/motion/values.ts#mixColor", "mixColor"],
  ["@lapisui/core:src/motion/values.ts#interpolate", "interpolate"],
]);

const LAPIS_OPS = new Map<string, readonly [number, number]>([
  ["clamp", [3, OP.Clamp]],
  ["mix", [3, OP.Mix]],
  ["mixColor", [3, OP.MixColor]],
]);

const BINARY_OP = new Map<number, number>([
  [BOP_ADD, OP.Add],
  [BOP_SUB, OP.Sub],
  [BOP_MUL, OP.Mul],
  [BOP_DIV, OP.Div],
  [BOP_MOD, OP.Mod],
  [BOP_EXP, OP.Pow],
  [BOP_LT, OP.Lt],
  [BOP_LE, OP.Le],
  [BOP_GT, OP.Gt],
  [BOP_GE, OP.Ge],
  [BOP_EQ, OP.Eq],
  [BOP_NE, OP.Ne],
  [BOP_BIT_AND, OP.Band],
  [BOP_BIT_OR, OP.Bor],
  [BOP_BIT_XOR, OP.Bxor],
  [BOP_SHL, OP.Shl],
  [BOP_SHR, OP.Shr],
  [BOP_USHR, OP.Ushr],
]);

const COMPARE_OPS = new Set<number>([OP.Lt, OP.Le, OP.Gt, OP.Ge, OP.Eq, OP.Ne]);

type Ty = "number" | "boolean" | "mixed";

class CfnTirError extends Error {
  readonly at: NodeId;
  constructor(at: NodeId, message: string) {
    super(message);
    this.at = at;
  }
}

function fail(at: NodeId, message: string): never {
  throw new CfnTirError(at, message);
}

class Scalar {
  readonly n: GraphNode;
  readonly t: Ty;
  constructor(n: GraphNode, t: Ty) {
    this.n = n;
    this.t = t;
  }
}

class Tuple {
  readonly items: Scalar[];
  constructor(items: Scalar[]) {
    this.items = items;
  }
}

class AnyValue {}
const ANY_VALUE = new AnyValue();
const ANY = (): Result => ANY_VALUE;

type Value = Scalar | Tuple;
type Result = Value | AnyValue;

class PlainScalar {
  readonly v: number;
  readonly t: Ty;
  constructor(v: number, t: Ty) {
    this.v = v;
    this.t = t;
  }
}

class PlainTuple {
  readonly items: PlainScalar[];
  constructor(items: PlainScalar[]) {
    this.items = items;
  }
}

type PlainConst = PlainScalar | PlainTuple;

interface TopCfn {
  readonly binding: BindingId;
  readonly name: string;
  readonly arrow: ExprId;
}

function joinTy(a: Ty, b: Ty): Ty {
  return a === b ? a : "mixed";
}

function shapeOf(v: Result): string {
  return v instanceof Tuple ? `a ${v.items.length}-tuple` : "a single value";
}

function unwrap(reader: TirReader, id: ExprId): ExprId {
  let cur = id;
  while (reader.is(cur, TK_TYPE_ASSERT)) {
    cur = reader.readTypeAssert(cur);
  }
  return cur;
}

function isAlreadyExpanded(reader: TirReader, id: ExprId): boolean {
  if (!reader.is(id, HK_OBJECT_LIT)) return false;
  const props = reader.readObjectProps(id);
  let hasIr = false;
  let hasFn = false;
  for (let i = 0; i < props.length; i++) {
    const p = reader.readObjProp(props[i]!);
    if (p.key === "ir") hasIr = true;
    else if (p.key === "fn") hasFn = true;
    else if (p.key !== "src") return false;
  }
  return hasIr && hasFn;
}

function extractExpandedCfnArrow(reader: TirReader, id: ExprId): ExprId | undefined {
  if (!isAlreadyExpanded(reader, id)) return undefined;
  const props = reader.readObjectProps(id);
  for (let i = 0; i < props.length; i++) {
    const p = reader.readObjProp(props[i]!);
    if (p.key === "fn") {
      const fn = unwrap(reader, p.value);
      if (reader.is(fn, TK_ARROW_FN)) return fn;
    }
  }
  return undefined;
}

function isAllowedParamType(ctx: TirMacroContext, typeId: LocalTypeId): boolean {
  if (typeId === NO_TYPE) return true;
  const te = ctx.types.getType(typeId);
  if (te === undefined) return true;
  if (te.tag === TY_NUMBER || te.tag === TY_BOOLEAN || te.tag === TY_UNKNOWN) return true;
  if (te.tag === TY_LIT) {
    const v = te.lit.value;
    if (typeof v === "number" || typeof v === "boolean") return true;
  }
  return false;
}

function paramTyOf(ctx: TirMacroContext, typeId: LocalTypeId): Ty {
  if (typeId !== NO_TYPE) {
    const te = ctx.types.getType(typeId);
    if (te !== undefined && te.tag === TY_BOOLEAN) return "boolean";
  }
  return "number";
}

class ModuleScope {
  readonly ctx: TirMacroContext;
  readonly reader: TirReader;
  /** Top-level const initializer by BindingId */
  readonly constInits = new Map<BindingId, ExprId>();
  /** Top-level compositorFn by BindingId */
  readonly cfnsByBind = new Map<BindingId, TopCfn>();
  /** Top-level compositorFn arrow NodeId -> name */
  readonly cfnNameByArrow = new Map<ExprId, string>();
  /** Memoized evaluated top-level constants; null = evaluating or non-const */
  readonly constCache = new Map<BindingId, PlainConst | null>();

  constructor(ctx: TirMacroContext) {
    this.ctx = ctx;
    this.reader = ctx.reader;
    const roots = ctx.reader.roots();
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]!;
      if (!ctx.reader.is(root, TK_VAR_STMT)) continue;
      const vs = ctx.reader.readVarStmt(root);
      if (vs.kind !== VAR_CONST) continue;
      for (let j = 0; j < vs.decls.length; j++) {
        const d = vs.decls[j]!;
        if (d.hasPattern || d.binding === NO_BIND || d.init === NO_NODE) continue;
        const init = unwrap(ctx.reader, d.init);
        if (ctx.reader.is(init, TK_CALL)) {
          const callee = unwrap(ctx.reader, ctx.reader.readCallee(init));
          const defKey = ctx.reader.resolveTargetDef(callee);
          const args = ctx.reader.readCallArgs(init);
          if (defKey !== undefined && defKey === macroKeys.compositorFn && args.length === 1) {
            const arg0 = unwrap(ctx.reader, args[0]!);
            const arrow = ctx.reader.is(arg0, TK_ARROW_FN) ? arg0 : extractExpandedCfnArrow(ctx.reader, arg0);
            if (arrow !== undefined) {
              const entry: TopCfn = { binding: d.binding, name: d.name, arrow };
              this.cfnsByBind.set(d.binding, entry);
              this.cfnNameByArrow.set(arrow, d.name);
              continue;
            }
          }
        } else {
          const expandedArrow = extractExpandedCfnArrow(ctx.reader, init);
          if (expandedArrow !== undefined) {
            const entry: TopCfn = { binding: d.binding, name: d.name, arrow: expandedArrow };
            this.cfnsByBind.set(d.binding, entry);
            this.cfnNameByArrow.set(expandedArrow, d.name);
            continue;
          }
        }
        this.constInits.set(d.binding, init);
      }
    }
  }

  constant(binding: BindingId, at: NodeId, name: string): PlainConst | undefined {
    if (binding !== NO_BIND) {
      if (this.reader.importIndexOf(binding) >= 0) {
        fail(at, `${PREFIX}imported constant '${name}' is not supported; copy the value or pass it in as a MotionValue`);
      }
    }
    const init = this.constInits.get(binding);
    if (init === undefined) return undefined;
    if (this.constCache.has(binding)) return this.constCache.get(binding) ?? undefined;
    this.constCache.set(binding, null);
    let value: PlainConst | undefined;
    try {
      const g = new Graph();
      const lower = new TirLowering(this, g, undefined);
      const v = lower.expr(init, new Map<BindingId, Value>());
      const plain = (s: Scalar): PlainScalar | undefined =>
        s.n.op === "k" && s.t !== "mixed" ? new PlainScalar(s.n.v, s.t) : undefined;
      if (v instanceof Tuple) {
        const items: PlainScalar[] = [];
        let ok = true;
        for (let i = 0; i < v.items.length; i++) {
          const p = plain(v.items[i]!);
          if (p === undefined) ok = false;
          else items.push(p);
        }
        if (ok) value = new PlainTuple(items);
      } else {
        value = plain(v);
      }
    } catch (err) {
      if (!(err instanceof CfnTirError)) throw err;
    }
    this.constCache.set(binding, value ?? null);
    return value;
  }
}

class TirLowering {
  readonly scope: ModuleScope;
  readonly reader: TirReader;
  readonly graph: Graph;
  readonly stack: string[] = [];
  /** Callee ident nodes inside the root arrow that invoke a sibling compositorFn -> need `.fn` rewrite */
  private cfnCallees: Map<ExprId, ExprId> | undefined;
  private paths = 0;

  constructor(scope: ModuleScope, graph: Graph, cfnCallees: Map<ExprId, ExprId> | undefined) {
    this.scope = scope;
    this.reader = scope.reader;
    this.graph = graph;
    this.cfnCallees = cfnCallees;
  }

  checkArrowParams(arrow: ExprId, who: string): readonly { binding: BindingId; name: string; ty: Ty }[] {
    const view = this.reader.readArrowFn(arrow);
    if (view.isAsync) fail(arrow, `${who}: async functions are not allowed`);
    if (view.params.length === 0) fail(arrow, `${who}: the function needs at least one parameter (an input)`);
    const out: { binding: BindingId; name: string; ty: Ty }[] = [];
    for (let i = 0; i < view.params.length; i++) {
      const p = view.params[i]!;
      if (!this.reader.is(p, TK_IDENT)) {
        fail(p, `${who}: parameters must be plain names (no destructuring, defaults, optional or rest parameters)`);
      }
      const iv = this.reader.readIdent(p);
      const pt = this.reader.typeOf(p);
      if (!isAllowedParamType(this.scope.ctx, pt)) {
        fail(p, `${who}: parameter '${iv.name}' must be number or boolean (inputs are MotionValues)`);
      }
      out.push({ binding: iv.binding, name: iv.name, ty: paramTyOf(this.scope.ctx, pt) });
    }
    return out;
  }

  fn(arrow: ExprId, args: readonly Value[], recordCallees: Map<ExprId, ExprId> | undefined): Result {
    const saved = this.cfnCallees;
    this.cfnCallees = recordCallees;
    try {
      const view = this.reader.readArrowFn(arrow);
      const env = new Map<BindingId, Value>();
      for (let i = 0; i < view.params.length; i++) {
        const p = view.params[i]!;
        if (this.reader.is(p, TK_IDENT)) {
          const iv = this.reader.readIdent(p);
          const a = args[i];
          if (a !== undefined) env.set(iv.binding, a);
        }
      }
      const body = view.body;
      if (!this.reader.is(body, HK_BLOCK)) {
        return this.checkResult(this.expr(body, env), body);
      }
      const stmts = this.reader.readBlockStmts(body);
      return this.seq(stmts, 0, env, () => fail(body, PREFIX + "not every path returns a value"));
    } finally {
      this.cfnCallees = saved;
    }
  }

  private checkResult(v: Value, at: NodeId): Value {
    if (v instanceof Tuple) {
      if (v.items.length === 0) fail(at, PREFIX + "an empty tuple has no outputs");
      if (v.items.length > MAX_OUT) fail(at, PREFIX + `a tuple has at most ${MAX_OUT} elements (got ${v.items.length})`);
    }
    return v;
  }

  private hasReturn(stmt: NodeId): boolean {
    if (stmt === NO_NODE) return false;
    if (this.reader.is(stmt, HK_RETURN)) return true;
    if (this.reader.is(stmt, TK_ARROW_FN) || this.reader.is(stmt, TK_FN_EXPR) || this.reader.is(stmt, TK_FUNC_DECL)) return false;
    let found = false;
    this.reader.forEachChild(stmt, (child) => {
      if (!found && this.hasReturn(child)) found = true;
    });
    return found;
  }

  private seq(stmts: readonly NodeId[], i: number, env: Map<BindingId, Value>, k: () => Result): Result {
    if (++this.paths > MAX_PATHS) {
      fail(stmts[0] ?? NO_NODE, `compositor function is too large: more than ${MAX_PATHS} paths through if statements`);
    }
    const s = stmts[i];
    if (s === undefined) return k();
    const rest = (): Result => this.seq(stmts, i + 1, env, k);
    const kind = this.reader.kindOf(s);
    if (kind === TK_VAR_STMT) {
      const vs = this.reader.readVarStmt(s);
      if (vs.kind !== VAR_CONST) fail(s, PREFIX + "only 'const' declarations are allowed");
      const inner = new Map<BindingId, Value>(env);
      for (let j = 0; j < vs.decls.length; j++) {
        const d = vs.decls[j]!;
        if (d.hasPattern) fail(s, PREFIX + "destructuring is not allowed; declare one const per value");
        if (d.init === NO_NODE) fail(s, PREFIX + "a const needs a value");
        inner.set(d.binding, this.expr(d.init, inner));
      }
      return this.seq(stmts, i + 1, inner, k);
    }
    if (kind === HK_RETURN) {
      const e = this.reader.readReturn(s);
      if (e === NO_NODE) fail(s, PREFIX + "return needs a value");
      const after = stmts[i + 1];
      if (after !== undefined) fail(after, PREFIX + "unreachable statement after return");
      return this.checkResult(this.expr(e, env), e);
    }
    if (kind === HK_BLOCK) {
      return this.seq(this.reader.readBlockStmts(s), 0, new Map<BindingId, Value>(env), rest);
    }
    if (kind === HK_IF) {
      const iv = this.reader.readIf(s);
      const c = this.cond(iv.test, env);
      const branch = (b: NodeId): Result => {
        if (b === NO_NODE) return rest();
        if (this.reader.is(b, HK_BLOCK)) return this.seq(this.reader.readBlockStmts(b), 0, new Map<BindingId, Value>(env), rest);
        return this.seq([b], 0, env, rest);
      };
      if (!this.hasReturn(s)) {
        const check = (b: NodeId): void => {
          if (b === NO_NODE) return;
          if (this.reader.is(b, HK_BLOCK)) this.seq(this.reader.readBlockStmts(b), 0, new Map<BindingId, Value>(env), ANY);
          else this.seq([b], 0, env, ANY);
        };
        check(iv.thenStmt);
        check(iv.elseStmt);
        return rest();
      }
      if (c.n.op === "k") {
        const yes = truthy(c.n.v);
        const taken = yes ? iv.thenStmt : iv.elseStmt;
        const other = yes ? iv.elseStmt : iv.thenStmt;
        if (other !== NO_NODE) {
          if (this.reader.is(other, HK_BLOCK)) this.seq(this.reader.readBlockStmts(other), 0, new Map<BindingId, Value>(env), ANY);
          else this.seq([other], 0, env, ANY);
        }
        return branch(taken);
      }
      return this.select(c, branch(iv.thenStmt), branch(iv.elseStmt), s);
    }
    if (kind === TK_FOR || kind === TK_FOR_OF || kind === TK_FOR_IN || kind === TK_WHILE || kind === TK_DO_WHILE) {
      fail(s, PREFIX + "loops are not allowed");
    }
    if (kind === TK_FUNC_DECL || kind === TK_CLASS_DECL) {
      fail(s, PREFIX + "nested functions and classes are not allowed");
    }
    if (kind === HK_EXPR_STMT) {
      fail(s, PREFIX + "expression statements are not allowed (compositor functions are pure); use const or return");
    }
    if (kind === HK_SWITCH) {
      fail(s, PREFIX + "'switch' is not allowed; use if or a conditional expression");
    }
    if (kind === HK_THROW || kind === HK_TRY) {
      fail(s, PREFIX + "'throw' / 'try' are not allowed (compositor functions cannot fail)");
    }
    return fail(s, PREFIX + "only const, if and return statements are allowed");
  }

  private select(c: Scalar, a: Result, b: Result, at: NodeId): Result {
    if (a === ANY_VALUE) return b;
    if (b === ANY_VALUE) return a;
    if (a instanceof Tuple && b instanceof Tuple) {
      if (a.items.length !== b.items.length) {
        fail(at, PREFIX + `every return must have the same tuple length (${a.items.length} vs ${b.items.length})`);
      }
      const items: Scalar[] = [];
      for (let i = 0; i < a.items.length; i++) {
        items.push(this.selectOne(c, a.items[i]!, b.items[i]!));
      }
      return new Tuple(items);
    }
    if (a instanceof Scalar && b instanceof Scalar) return this.selectOne(c, a, b);
    return fail(at, PREFIX + `every return must have the same shape (${shapeOf(a)} vs ${shapeOf(b)})`);
  }

  private selectOne(c: Scalar, x: Scalar, y: Scalar): Scalar {
    return new Scalar(this.graph.op(OP.Select, c.n, x.n, y.n), joinTy(x.t, y.t));
  }

  private cond(id: ExprId, env: Map<BindingId, Value>): Scalar {
    const v = this.expr(id, env);
    if (v instanceof Tuple) {
      fail(id, PREFIX + "a tuple can only be returned, stored in a const, or indexed with a literal");
    }
    return v;
  }

  expr(raw: ExprId, env: Map<BindingId, Value>): Value {
    const n = unwrap(this.reader, raw);
    const g = this.graph;
    const kind = this.reader.kindOf(n);

    if (kind === HK_LIT_NUM) return new Scalar(g.k(this.reader.readNum(n)), "number");
    if (kind === HK_LIT_BOOL) return new Scalar(g.k(this.reader.readBool(n) ? 1 : 0), "boolean");
    if (kind === TK_IDENT) return this.identifier(n, env);

    if (kind === HK_UNARY) {
      const uv = this.reader.readUnary(n);
      if (uv.op === UOP_TYPEOF) fail(n, PREFIX + "'typeof' is not allowed");
      if (uv.op === UOP_VOID) fail(n, PREFIX + "'void' is not allowed");
      const a = this.cond(uv.operand, env);
      if (uv.op === UOP_POS) return new Scalar(a.n, "number");
      if (uv.op === UOP_NEG) return new Scalar(g.op(OP.Neg, a.n), "number");
      if (uv.op === UOP_NOT) return new Scalar(g.op(OP.Not, a.n), "boolean");
      if (uv.op === UOP_BIT_NOT) return new Scalar(g.op(OP.Bnot, a.n), "number");
      fail(n, PREFIX + "this operator is not allowed");
    }
    if (kind === TK_UPDATE || kind === TK_ASSIGN || kind === TK_ASSIGN_LOGICAL) {
      fail(n, PREFIX + "assignment is not allowed (compositor functions are pure)");
    }
    if (kind === HK_SEQ) fail(n, PREFIX + "the comma operator is not allowed");
    if (kind === HK_BINARY) return this.binary(n, env);
    if (kind === HK_LOGICAL) return this.logical(n, env);
    if (kind === HK_COND) {
      const cv = this.reader.readCond(n);
      const c = this.cond(cv.test, env);
      const a = this.expr(cv.whenTrue, env);
      const b = this.expr(cv.whenFalse, env);
      if (c.n.op === "k") return truthy(c.n.v) ? a : b;
      return this.select(c, a, b, n) as Value;
    }
    if (kind === HK_ARRAY_LIT) {
      const elems = this.reader.readArrayElems(n);
      const items: Scalar[] = [];
      for (let i = 0; i < elems.length; i++) {
        const e = elems[i]!;
        if (this.reader.is(e, TK_SPREAD)) fail(e, PREFIX + "spread is not allowed");
        const v = this.expr(e, env);
        if (v instanceof Tuple) fail(e, PREFIX + "nested tuples are not allowed");
        items.push(v);
      }
      return new Tuple(items);
    }
    if (kind === HK_ELEM || kind === TK_OPT_ELEM) {
      if (kind === TK_OPT_ELEM) fail(n, PREFIX + "optional chaining is not allowed");
      const ev = this.reader.readElem(n);
      const idx = this.cond(ev.index, env);
      if (idx.n.op !== "k" || !Number.isInteger(idx.n.v) || idx.n.v < 0) {
        fail(ev.index, PREFIX + "array index must be a literal (use interpolate for lookups)");
      }
      const v = this.expr(ev.object, env);
      if (!(v instanceof Tuple)) fail(n, PREFIX + "only tuples and constant arrays can be indexed");
      const item = v.items[idx.n.v];
      if (item === undefined) fail(ev.index, PREFIX + `index ${idx.n.v} is out of range (length ${v.items.length})`);
      return item;
    }
    if (kind === HK_PROP || kind === TK_OPT_PROP) {
      if (kind === TK_OPT_PROP) fail(n, PREFIX + "optional chaining is not allowed");
      const pv = this.reader.readProp(n);
      const base = unwrap(this.reader, pv.object);
      if (this.reader.is(base, TK_IDENT)) {
        if (this.isGlobal(base, "Math")) {
          const k = MATH_CONST.get(pv.name);
          if (k !== undefined) return new Scalar(g.k(k), "number");
          fail(n, PREFIX + `'Math.${pv.name}' must be called`);
        }
      }
      if (pv.name === "length") {
        const v = this.expr(base, env);
        if (v instanceof Tuple) return new Scalar(g.k(v.items.length), "number");
      }
      fail(n, PREFIX + `property '${pv.name}' is not allowed`);
    }
    if (kind === TK_CALL || kind === TK_OPT_CALL) {
      if (kind === TK_OPT_CALL) fail(n, PREFIX + "optional chaining is not allowed");
      return this.call(n, env);
    }
    if (kind === TK_OPT_CHAIN) fail(n, PREFIX + "optional chaining is not allowed");
    if (kind === HK_LIT_STR || kind === TK_NO_SUB_TEMPLATE || kind === TK_TEMPLATE || kind === TK_TAGGED_TEMPLATE) {
      fail(n, PREFIX + "strings are not allowed (values are numbers or booleans)");
    }
    if (kind === HK_OBJECT_LIT) fail(n, PREFIX + "objects are not allowed (values are numbers or booleans)");
    if (kind === HK_LIT_BIGINT) fail(n, PREFIX + "bigint is not allowed (values are numbers or booleans)");
    if (kind === HK_LIT_NULL) fail(n, PREFIX + "'null' is not allowed (values are numbers or booleans)");
    if (kind === HK_LIT_UNDEF) fail(n, PREFIX + "'undefined' is not allowed (values are numbers or booleans)");
    if (kind === HK_THIS) fail(n, PREFIX + "'this' is not allowed");
    if (kind === TK_NEW) fail(n, PREFIX + "'new' is not allowed");
    if (kind === TK_DELETE) fail(n, PREFIX + "'delete' is not allowed");
    if (kind === HK_AWAIT || kind === HK_YIELD) fail(n, PREFIX + `'${kind === HK_AWAIT ? "await" : "yield"}' is not allowed`);
    if (kind === TK_ARROW_FN || kind === TK_FN_EXPR) fail(n, PREFIX + "nested functions are not allowed");
    if (kind === TK_SPREAD) fail(n, PREFIX + "spread is not allowed");
    if (kind === TK_REGEX) fail(n, PREFIX + "regular expressions are not allowed");
    if (kind === TK_CLASS_EXPR) fail(n, PREFIX + "classes are not allowed");
    return fail(n, PREFIX + "this expression is not allowed (only numbers, booleans, arithmetic, comparisons, logic, conditionals and allowed calls)");
  }

  private binary(n: ExprId, env: Map<BindingId, Value>): Scalar {
    const bv = this.reader.readBinary(n);
    if (bv.op === BOP_IN || bv.op === BOP_INSTANCEOF) {
      fail(n, PREFIX + `'${bv.op === BOP_IN ? "in" : "instanceof"}' is not allowed`);
    }
    const op = BINARY_OP.get(bv.op);
    if (op === undefined) fail(n, PREFIX + "this operator is not allowed");
    const a = this.cond(bv.left, env);
    const b = this.cond(bv.right, env);
    if ((bv.op === BOP_EQ || bv.op === BOP_NE) && (a.t !== b.t || a.t === "mixed")) {
      fail(n, PREFIX + "equality compares mismatched types; compare numbers with numbers and booleans with booleans");
    }
    const t: Ty = COMPARE_OPS.has(op) ? "boolean" : "number";
    return new Scalar(this.graph.op(op, a.n, b.n), t);
  }

  private logical(n: ExprId, env: Map<BindingId, Value>): Scalar {
    const lv = this.reader.readBinary(n);
    if (lv.op === LOP_NULLISH) fail(n, PREFIX + "'??' is not allowed (values are never null)");
    const op = lv.op === LOP_AND ? OP.And : lv.op === LOP_OR ? OP.Or : -1;
    if (op < 0) fail(n, PREFIX + "this operator is not allowed");
    const a = this.cond(lv.left, env);
    const b = this.cond(lv.right, env);
    return new Scalar(this.graph.op(op, a.n, b.n), joinTy(a.t, b.t));
  }

  /** `id` is the standard library's `name`, not something of the program that is called so. */
  private isGlobal(id: ExprId, name: string): boolean {
    const def = this.reader.resolveTargetDef(id);
    return def !== undefined && def.startsWith("std:") && def.endsWith("#" + name);
  }

  private identifier(id: ExprId, env: Map<BindingId, Value>): Value {
    const iv = this.reader.readIdent(id);
    const bound = env.get(iv.binding);
    if (bound !== undefined) return bound;
    if (this.scope.cfnsByBind.has(iv.binding)) {
      fail(id, `${PREFIX}'${iv.name}' is a compositor function; call it`);
    }
    if (this.isGlobal(id, "NaN")) return new Scalar(this.graph.k(NaN), "number");
    if (this.isGlobal(id, "Infinity")) return new Scalar(this.graph.k(Infinity), "number");
    const top = this.scope.constant(iv.binding, id, iv.name);
    if (top !== undefined) {
      const toScalar = (p: PlainScalar): Scalar => new Scalar(this.graph.k(p.v), p.t);
      return top instanceof PlainTuple ? new Tuple(top.items.map(toScalar)) : toScalar(top);
    }
    if (iv.name === "undefined") fail(id, PREFIX + "'undefined' is not allowed (values are numbers or booleans)");
    if (iv.name === "arguments") fail(id, PREFIX + "'arguments' is not allowed");
    fail(id, `${PREFIX}captures '${iv.name}', which is not a compile-time constant; pass it in as a MotionValue input`);
  }

  private call(n: ExprId, env: Map<BindingId, Value>): Value {
    const g = this.graph;
    const callee = unwrap(this.reader, this.reader.readCallee(n));
    const args = this.reader.readCallArgs(n);
    for (let i = 0; i < args.length; i++) {
      if (this.reader.is(args[i]!, TK_SPREAD)) fail(args[i]!, PREFIX + "spread is not allowed");
    }
    if (this.reader.is(callee, HK_PROP)) {
      const pv = this.reader.readProp(callee);
      const base = unwrap(this.reader, pv.object);
      if (this.reader.is(base, TK_IDENT)) {
        if (this.isGlobal(base, "Math")) {
          const name = pv.name;
          if (MATH_IMPURE.has(name)) fail(n, PREFIX + `Math.${name} is not allowed (must be pure)`);
          const unary = MATH_UNARY.get(name);
          if (unary !== undefined) {
            if (args.length !== 1) fail(n, PREFIX + `Math.${name} takes 1 argument`);
            return new Scalar(g.op(unary, this.cond(args[0]!, env).n), "number");
          }
          const binary = MATH_BINARY.get(name);
          if (binary !== undefined) {
            if (args.length !== 2) fail(n, PREFIX + `Math.${name} takes 2 arguments`);
            const a = this.cond(args[0]!, env);
            const b = this.cond(args[1]!, env);
            return new Scalar(g.op(binary, a.n, b.n), "number");
          }
          if (name === "min" || name === "max") {
            const op = name === "min" ? OP.Min : OP.Max;
            if (args.length === 0) return new Scalar(g.k(name === "min" ? Infinity : -Infinity), "number");
            let acc = this.cond(args[0]!, env).n;
            for (let i = 1; i < args.length; i++) acc = g.op(op, acc, this.cond(args[i]!, env).n);
            return new Scalar(acc, "number");
          }
        }
      }
      fail(n, PREFIX + `method call '.${pv.name}()' is not on the allowed list`);
    }
    if (!this.reader.is(callee, TK_IDENT)) {
      fail(n, PREFIX + "only Math.*, @lapisui/core/motion helpers and compositor functions can be called");
    }
    const iv = this.reader.readIdent(callee);
    if (env.has(iv.binding)) fail(callee, PREFIX + `'${iv.name}' is a value, not a function`);
    const defKey = this.reader.resolveTargetDef(callee);
    const helperName = defKey !== undefined ? HELPER_DEF_MAP.get(defKey) : undefined;
    if (helperName === "interpolate") return this.interpolate(n, args, env);
    if (helperName !== undefined) {
      const spec = LAPIS_OPS.get(helperName);
      if (spec !== undefined) {
        if (args.length !== spec[0]) fail(n, PREFIX + `${helperName} takes ${spec[0]} arguments`);
        const ns: GraphNode[] = [];
        for (let i = 0; i < args.length; i++) ns.push(this.cond(args[i]!, env).n);
        return new Scalar(g.op(spec[1], ...ns), "number");
      }
    }
    const cfn = this.scope.cfnsByBind.get(iv.binding);
    if (cfn !== undefined) {
      if (this.stack.includes(cfn.name)) {
        const cycle = this.stack.slice(this.stack.indexOf(cfn.name));
        cycle.push(cfn.name);
        fail(n, PREFIX + `recursion is not allowed ('${cycle.join("' -> '")}')`);
      }
      const cfnView = this.reader.readArrowFn(cfn.arrow);
      if (args.length !== cfnView.params.length) {
        fail(n, PREFIX + `'${iv.name}' takes ${cfnView.params.length} argument${cfnView.params.length === 1 ? "" : "s"}`);
      }
      const vs: Value[] = [];
      for (let i = 0; i < args.length; i++) vs.push(this.cond(args[i]!, env));
      if (this.cfnCallees !== undefined) this.cfnCallees.set(callee, cfn.arrow);
      this.stack.push(cfn.name);
      try {
        return this.fn(cfn.arrow, vs, undefined) as Value;
      } finally {
        this.stack.pop();
      }
    }
    fail(callee, PREFIX + `'${iv.name}' is not on the allowed list`);
  }

  private interpolate(n: ExprId, args: readonly ExprId[], env: Map<BindingId, Value>): Scalar {
    if (args.length < 3 || args.length > 4) {
      fail(n, PREFIX + "interpolate takes (x, input, output, { clamp }?)");
    }
    const x = this.cond(args[0]!, env);
    const stops = (a: ExprId, what: string): number[] => {
      const v = this.expr(a, env);
      if (!(v instanceof Tuple) || v.items.some((e) => e.n.op !== "k")) {
        fail(a, PREFIX + `interpolate: the ${what} range must be a constant array (literal numbers or a top-level const array)`);
      }
      return v.items.map((e) => e.n.v);
    };
    const xs = stops(args[1]!, "input");
    const ys = stops(args[2]!, "output");
    if (xs.length !== ys.length) fail(args[2]!, PREFIX + `interpolate: input and output must have the same length (${xs.length} vs ${ys.length})`);
    if (xs.length < 2 || xs.length > MAX_STOPS) fail(args[1]!, PREFIX + `interpolate: 2 to ${MAX_STOPS} stops (got ${xs.length})`);
    for (let i = 0; i < xs.length; i++) {
      const v = xs[i]!;
      if (v !== v || (i > 0 && !(xs[i - 1]! < v))) {
        fail(args[1]!, PREFIX + "interpolate: the input stops must be strictly increasing numbers");
      }
    }
    for (let i = 0; i < ys.length; i++) {
      if (ys[i]! !== ys[i]!) fail(args[2]!, PREFIX + "interpolate: the output stops cannot be NaN");
    }
    let clamped = true;
    const optArg = args[3];
    if (optArg !== undefined) {
      const o = unwrap(this.reader, optArg);
      if (!this.reader.is(o, HK_OBJECT_LIT)) {
        fail(optArg, PREFIX + "interpolate: options must be an object literal { clamp: true | false }");
      }
      const props = this.reader.readObjectProps(o);
      for (let i = 0; i < props.length; i++) {
        const pv = this.reader.readObjProp(props[i]!);
        if (pv.key !== "clamp") fail(props[i]!, PREFIX + "interpolate: the only option is 'clamp'");
        const c = this.cond(pv.value, env);
        if (c.n.op !== "k") fail(pv.value, PREFIX + "interpolate: clamp must be a constant");
        clamped = truthy(c.n.v);
      }
    }
    return new Scalar(this.graph.op(OP.Interp, x.n, this.graph.table(xs, ys, clamped ? 3 : 0)), "number");
  }
}

/** Expand a `derive(...)` or `compositorFn(...)` call site in-place on TIR. */
export function expandCompositorCall(ctx: TirMacroContext, kind: "derive" | "compositorFn"): void {
  const { reader, editor } = ctx;
  const args = reader.readCallArgs(ctx.site);
  const scope = new ModuleScope(ctx);

  const expandArrow = (arrow: ExprId, who: "derive" | "compositorFn", selfName: string | undefined): void => {
    const graph = new Graph();
    const cfnCallees = new Map<ExprId, ExprId>();
    const lowering = new TirLowering(scope, graph, cfnCallees);
    const params = lowering.checkArrowParams(arrow, who);
    if (selfName !== undefined) lowering.stack.push(selfName);
    const inputVals: Value[] = [];
    for (let i = 0; i < params.length; i++) {
      inputVals.push(new Scalar(graph.input(i), params[i]!.ty));
    }
    const res = lowering.fn(arrow, inputVals, cfnCallees);
    let program: Program;
    try {
      const roots = res instanceof Tuple ? res.items.map((x) => x.n) : res instanceof Scalar ? [res.n] : [];
      program = encode(roots, params.length);
    } catch (err) {
      if (err instanceof TooLarge) fail(arrow, err.message);
      throw err;
    }

    // Rewrite calls to sibling compositorFns inside the arrow: `g(...)` -> `g.fn(...)`
    const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
    const fnStr = editor.internStr("fn");
    for (const [calleeNode, cfnArrow] of cfnCallees) {
      const calleeTy = reader.typeOf(calleeNode);
      let fnPropTy: LocalTypeId = NO_TYPE;
      if (calleeTy !== NO_TYPE) {
        const props = ctx.types.getPropertiesOf(calleeTy);
        for (let i = 0; i < props.length; i++) {
          if (props[i]!.name === "fn") {
            fnPropTy = props[i]!.type;
            break;
          }
        }
      }
      if (fnPropTy === NO_TYPE) fnPropTy = reader.typeOf(cfnArrow);
      if (fnPropTy === NO_TYPE) fnPropTy = calleeTy;
      const movedCallee = editor.moveNode(calleeNode);
      editor.replaceNode(calleeNode, editor.prop(fnPropTy !== NO_TYPE ? fnPropTy : unknownTy, movedCallee, fnStr));
    }

    // Build `{ ir: [...], fn: (<origArrow> as (...args: number[]) => R), src: "<module>:<pos>" }`
    const numTy = editor.internPrimitiveType(TY_NUMBER);
    const strTy = editor.internPrimitiveType(TY_STRING);
    const numArrTy = editor.internArrayType(numTy, true);
    const rawFnTy = reader.typeOf(arrow) !== NO_TYPE ? reader.typeOf(arrow) : unknownTy;
    const rawFnEntry = ctx.types.getType(rawFnTy);
    const retTy =
      rawFnEntry !== undefined && rawFnEntry.tag === TY_FUNC && rawFnEntry.signatures !== undefined && rawFnEntry.signatures.length > 0
        ? rawFnEntry.signatures[0]!.returnType
        : unknownTy;
    const restFnTy = editor.internFuncType([
      { params: [{ name: "args", type: editor.internArrayType(numTy, false), rest: true }], returnType: retTy },
    ]);
    const cfnObjTy = editor.internObjectType({
      members: [
        { name: "ir", type: numArrTy, flags: MEM_NONE },
        { name: "fn", type: restFnTy, flags: MEM_NONE },
        { name: "src", type: strTy, flags: MEM_NONE },
      ],
    });
    const irElems: ExprId[] = [];
    for (let i = 0; i < program.ir.length; i++) {
      irElems.push(editor.litNum(numTy, program.ir[i]!));
    }
    const irArray = editor.arrayLit(numArrTy, irElems);
    const srcText = `${reader.moduleKey}:${reader.posOf(arrow)}`;
    const srcLit = editor.litStr(strTy, srcText);
    const origArrow = editor.moveNode(arrow);
    const fnVal = editor.typeAssert(restFnTy, ASSERT_AS, origArrow);
    const obj = editor.object(cfnObjTy, [
      { name: "ir", value: irArray },
      { name: "fn", value: fnVal },
      { name: "src", value: srcLit },
    ]);
    editor.replaceNode(arrow, obj);
  };

  try {
    if (kind === "compositorFn") {
      if (args.length !== 1 || args[0] === undefined) {
        fail(ctx.site, "compositorFn takes one arrow function");
      }
      const f = unwrap(reader, args[0]);
      if (isAlreadyExpanded(reader, f)) {
        editor.replaceNode(ctx.site, ctx.site);
        return;
      }
      if (!reader.is(f, TK_ARROW_FN)) {
        fail(args[0], "compositorFn: the function must be an arrow function written at the call");
      }
      expandArrow(f, "compositorFn", scope.cfnNameByArrow.get(f));
      editor.replaceNode(ctx.site, ctx.site);
      return;
    }

    if (args.length !== 2 || args[0] === undefined || args[1] === undefined) {
      fail(ctx.site, "derive takes (inputs, function)");
    }
    const inputs = unwrap(reader, args[0]);
    let count: number | undefined;
    if (reader.is(inputs, HK_ARRAY_LIT)) {
      const elems = reader.readArrayElems(inputs);
      if (!elems.some((e) => reader.is(e, TK_SPREAD))) count = elems.length;
    }
    if (count === 0) fail(args[0], "derive: needs at least one input");
    const f = unwrap(reader, args[1]);
    if (isAlreadyExpanded(reader, f)) {
      editor.replaceNode(ctx.site, ctx.site);
      return;
    }
    const checkArity = (params: number): void => {
      if (count !== undefined && count !== params) {
        fail(args[1]!, `derive: ${count} input${count === 1 ? "" : "s"} but the function takes ${params} parameter${params === 1 ? "" : "s"}`);
      }
    };
    if (reader.is(f, TK_ARROW_FN)) {
      checkArity(reader.readArrowFn(f).params.length);
      expandArrow(f, "derive", undefined);
      editor.replaceNode(ctx.site, ctx.site);
      return;
    }
    if (reader.is(f, TK_IDENT)) {
      const top = scope.cfnsByBind.get(reader.readIdent(f).binding);
      if (top !== undefined) {
        checkArity(reader.readArrowFn(top.arrow).params.length);
        editor.replaceNode(ctx.site, ctx.site);
        return;
      }
    }
    fail(args[1], "derive: the function must be an arrow function written at the call, or a top-level const defined with compositorFn(...)");
  } catch (err) {
    if (err instanceof CfnTirError) {
      ctx.reportError(err.at, err.message);
      return;
    }
    throw err;
  }
}

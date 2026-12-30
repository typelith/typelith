// Signal decorators (@tracked / @cached / @batched) and reactive DX diagnostics.
// Pure Typelith static-subset TS: zero node:* imports, zero module-level mutable state.
import { macroKeys } from "../macro-keys.gen.js";
import {
  makeDefKey,
  makeModuleKey,
  NO_NODE,
  NO_TYPE,
  NO_DEF,
  NO_BIND,
  TK_CALL,
  TK_OPT_CALL,
  TK_NEW,
  TK_SPREAD,
  TK_TYPE_ASSERT,
  TK_DECORATOR,
  TK_VAR_STMT,
  TK_PAT_OBJECT,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_UPDATE,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_WHILE,
  TK_JSX_ELEM,
  TK_JSX_ATTR,
  HK_IF,
  HK_COND,
  HK_UNARY,
  HK_LOGICAL,
  HK_AWAIT,
  HK_THROW,
  UOP_NOT,
  LOP_AND,
  LOP_OR,
  AOP_ASSIGN,
  ASSERT_AS,
  FLAG_FN_ASYNC,
  TY_VOID,
  TY_UNDEFINED,
  TY_NULL,
  TY_BOOLEAN,
  TY_UNKNOWN,
  TY_OBJECT,
  TY_IFACE,
  TY_CLASS,
  TY_POLY_THIS,
  TY_ARRAY,
  TY_TUPLE,
  TY_FUNC,
  TY_UNION,
  MEM_READONLY,
} from "@typelith/compiler/macro-sdk";
import type {
  TirMacroContext,
  TirReader,
  NodeId,
  ExprId,
  LocalTypeId,
  DefKey,
  DecoratorView,
  ObjectMember,
} from "@typelith/compiler/macro-sdk";

const SIGNALS = makeModuleKey("@lapisui/core", "src/signals/core.ts");
const CONTROL = makeModuleKey("@lapisui/core", "src/runtime/control.ts");

const DEF_SIGNAL = macroKeys.signal as DefKey;
const DEF_COMPUTED = makeDefKey(SIGNALS, "computed");
const DEF_BATCH = makeDefKey(SIGNALS, "batch");
const DEF_UNTRACKED = makeDefKey(SIGNALS, "untracked");
const DEF_SIGNAL_IFACE = makeDefKey(SIGNALS, "Signal");
const DEF_READONLY_SIGNAL_IFACE = makeDefKey(SIGNALS, "ReadonlySignal");
const DEF_SHOW = makeDefKey(CONTROL, "Show");
const DEF_MATCH = makeDefKey(CONTROL, "Match");

const WRITE_OR_EFFECT_KINDS = new Set<number>([
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_UPDATE,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_CALL,
  TK_OPT_CALL,
  TK_NEW,
  HK_AWAIT,
  HK_THROW,
]);

function unwrapTypeAssert(reader: TirReader, expr: ExprId): ExprId {
  let cur = expr;
  while (reader.is(cur, TK_TYPE_ASSERT)) {
    cur = reader.readTypeAssert(cur);
  }
  return cur;
}

function isNonNullSignalType(ctx: TirMacroContext, ty: LocalTypeId): boolean {
  if (ty === NO_TYPE) return false;
  const entry = ctx.types.getType(ty);
  if (entry === undefined || entry.tag !== TY_IFACE) return false;
  return entry.def === DEF_SIGNAL_IFACE || entry.def === DEF_READONLY_SIGNAL_IFACE;
}

function isCallableMember(ctx: TirMacroContext, ty: LocalTypeId): boolean {
  const entry = ctx.types.getType(ty);
  if (entry === undefined) return false;
  if (entry.tag === TY_FUNC) return true;
  if (entry.tag === TY_OBJECT && entry.callSignatures.length > 0) return true;
  return false;
}

function warnShallowTrackedType(ctx: TirMacroContext, valTy: LocalTypeId, memberName: string): void {
  if (valTy === NO_TYPE) return;
  const visited = new Set<LocalTypeId>();
  const stack: LocalTypeId[] = [valTy];
  let warned = false;
  while (stack.length > 0 && !warned) {
    const ty = stack.pop()!;
    if (ty === NO_TYPE || visited.has(ty)) continue;
    visited.add(ty);
    const entry = ctx.types.getType(ty);
    if (entry === undefined) continue;
    if (entry.tag === TY_NULL || entry.tag === TY_UNDEFINED) continue;
    if (entry.tag === TY_UNION) {
      for (const m of entry.members) stack.push(m);
      continue;
    }
    if ((entry.tag === TY_ARRAY || entry.tag === TY_TUPLE) && !entry.readonly) {
      ctx.reportWarning(
        ctx.site,
        `@tracked is shallow: in-place array mutations do not trigger updates; use 'readonly T[]' or 'readonly ${memberName} = tracked.Array<T>()'`,
      );
      warned = true;
      continue;
    }
    if (entry.tag === TY_IFACE) {
      const def = entry.def as string;
      if (def.endsWith("#Map") || def.endsWith("#Set")) {
        ctx.reportWarning(
          ctx.site,
          `@tracked is shallow: Map/Set mutations (.set/.add/.delete) do not trigger updates; use 'ReadonlyMap'/'ReadonlySet' or 'tracked.Map()'/'tracked.Set()'`,
        );
        warned = true;
        continue;
      }
      if (
        entry.admits !== 0 ||
        entry.def === DEF_SIGNAL_IFACE ||
        entry.def === DEF_READONLY_SIGNAL_IFACE ||
        def.endsWith("#ReadonlyMap") ||
        def.endsWith("#ReadonlySet") ||
        def.endsWith("#Promise") ||
        def.endsWith("#PromiseLike")
      ) {
        continue;
      }
      const props = ctx.types.getPropertiesOf(ty);
      if (isMutablePlainRecord(ctx, props)) {
        ctx.reportWarning(
          ctx.site,
          `@tracked is shallow: mutating properties of '${memberName}' in place does not trigger updates; use 'Readonly<...>' (replace on write) or a class with '@tracked accessor' fields`,
        );
        warned = true;
      }
      continue;
    }
    if (entry.tag === TY_OBJECT && entry.callSignatures.length === 0 && entry.constructSignatures.length === 0) {
      if (isMutablePlainRecord(ctx, entry.members)) {
        ctx.reportWarning(
          ctx.site,
          `@tracked is shallow: mutating properties of '${memberName}' in place does not trigger updates; use 'Readonly<...>' (replace on write) or a class with '@tracked accessor' fields`,
        );
        warned = true;
      }
    }
  }
}

function isMutablePlainRecord(ctx: TirMacroContext, props: readonly ObjectMember<LocalTypeId>[]): boolean {
  if (props.length === 0) return false;
  let hasDataProp = false;
  for (const m of props) {
    if (isCallableMember(ctx, m.type)) return false;
    hasDataProp = true;
    if ((m.flags & MEM_READONLY) !== 0) return false;
  }
  return hasDataProp;
}

function hasWriteOrEffect(reader: TirReader, root: NodeId): boolean {
  let found = false;
  const walk = (n: NodeId): void => {
    if (found || n === NO_NODE) return;
    if (WRITE_OR_EFFECT_KINDS.has(reader.kindOf(n))) {
      found = true;
      return;
    }
    reader.forEachChild(n, walk);
  };
  walk(root);
  return found;
}

function resolveDecoratorDef(reader: TirReader, expr: ExprId): {
  readonly defKey: DefKey | undefined;
  readonly isCall: boolean;
  readonly callArgs: readonly ExprId[];
} {
  const raw = unwrapTypeAssert(reader, expr);
  if (reader.is(raw, TK_CALL)) {
    const callee = unwrapTypeAssert(reader, reader.readCallee(raw));
    return {
      defKey: reader.resolveTargetDef(callee),
      isCall: true,
      callArgs: reader.readCallArgs(raw),
    };
  }
  return {
    defKey: reader.resolveTargetDef(raw),
    isCall: false,
    callArgs: [],
  };
}

function firstDecoratorInModule(reader: TirReader): NodeId {
  let first: NodeId = NO_NODE;
  const walk = (n: NodeId): void => {
    if (first !== NO_NODE || n === NO_NODE) return;
    if (reader.is(n, TK_DECORATOR)) {
      first = n;
      return;
    }
    reader.forEachChild(n, walk);
  };
  for (const r of reader.roots()) {
    walk(r);
    if (first !== NO_NODE) break;
  }
  return first;
}

/**
 * Stateless per-module DX checks:
 * - DX-3: destructuring `@tracked` / `@cached` class properties (`const { x } = store`)
 * - DX-4: non-nullable `Signal` / `ReadonlySignal` used directly in boolean conditions
 */
export function checkModuleReactiveDx(ctx: TirMacroContext, fromJsxImport: boolean): void {
  const { reader } = ctx;
  const firstDec = firstDecoratorInModule(reader);
  if (fromJsxImport && firstDec !== NO_NODE) return;

  // 1. Collect @tracked / @cached member names per declaring class in this module.
  const trackedByClass = new Map<DefKey, Set<string>>();
  if (firstDec !== NO_NODE) {
    const collectDec = (n: NodeId): void => {
      if (n === NO_NODE) return;
      if (reader.is(n, TK_DECORATOR)) {
        const dec = reader.readDecorator(n);
        const { defKey } = resolveDecoratorDef(reader, dec.expr);
        if ((defKey === macroKeys.tracked || defKey === macroKeys.cached) && dec.classRef !== NO_DEF) {
          const clsKey = reader.resolveDefKey(dec.classRef);
          let set = trackedByClass.get(clsKey);
          if (set === undefined) {
            set = new Set<string>();
            trackedByClass.set(clsKey, set);
          }
          set.add(dec.memberName);
        }
      }
      reader.forEachChild(n, collectDec);
    };
    for (const r of reader.roots()) collectDec(r);
  }

  // 2. Walk module roots once to flag tracked destructuring and Signal-as-boolean conditions.
  const warnSignalCond = (cond: ExprId): void => {
    if (cond !== NO_NODE && isNonNullSignalType(ctx, reader.typeOf(cond))) {
      ctx.reportWarning(cond, "Signal object is always truthy in boolean conditions; read '.value' instead");
    }
  };

  const walk = (n: NodeId): void => {
    if (n === NO_NODE) return;
    const k = reader.kindOf(n);

    if (k === TK_VAR_STMT && trackedByClass.size > 0) {
      const vs = reader.readVarStmt(n);
      if (reader.is(vs.target, TK_PAT_OBJECT) && vs.decls.length > 0) {
        const init = vs.decls[0]!.init;
        if (init !== NO_NODE) {
          const entry = ctx.types.getType(reader.typeOf(init));
          const clsKey: DefKey | undefined =
            entry?.tag === TY_CLASS ? entry.def : entry?.tag === TY_POLY_THIS ? entry.owner : undefined;
          const members = clsKey !== undefined ? trackedByClass.get(clsKey) : undefined;
          if (members !== undefined) {
            const pat = reader.readObjectPattern(vs.target);
            for (const p of pat.props) {
              if (p.computedKey === NO_NODE && members.has(p.key)) {
                ctx.reportWarning(
                  p.target !== NO_NODE ? p.target : vs.target,
                  `Destructuring '@tracked'/'@cached' property '${p.key}' snapshots its current value and loses reactivity; read 'obj.${p.key}' inside effect/computed/JSX instead`,
                );
              }
            }
          }
        }
      }
    } else if (k === HK_IF) {
      warnSignalCond(reader.readIf(n).test);
    } else if (k === TK_WHILE) {
      const children = reader.childrenOf(n);
      if (children.length > 0) warnSignalCond(children[0] as ExprId);
    } else if (k === HK_COND) {
      warnSignalCond(reader.readCond(n as ExprId).test);
    } else if (k === HK_UNARY) {
      const u = reader.readUnary(n as ExprId);
      if (u.op === UOP_NOT) warnSignalCond(u.operand);
    } else if (k === HK_LOGICAL) {
      const b = reader.readBinary(n as ExprId);
      if (b.op === LOP_AND || b.op === LOP_OR) {
        if (isNonNullSignalType(ctx, reader.typeOf(b.left)) && !isNonNullSignalType(ctx, reader.typeOf(n as ExprId))) {
          warnSignalCond(b.left);
        }
      }
    } else if (k === TK_JSX_ELEM) {
      const elem = reader.readJsxElement(n);
      const tagDef = reader.resolveTargetDef(unwrapTypeAssert(reader, elem.tag));
      if (tagDef === DEF_SHOW || tagDef === DEF_MATCH) {
        for (const attrNode of elem.attrs) {
          if (!reader.is(attrNode, TK_JSX_ATTR)) continue;
          const attr = reader.readJsxAttr(attrNode);
          if (attr.name === "when" && attr.value !== NO_NODE) {
            warnSignalCond(attr.value);
          }
        }
      }
    }

    reader.forEachChild(n, walk);
  };

  for (const r of reader.roots()) walk(r);
}

/** Expand a signal decorator (`@tracked`, `@cached`, `@batched`) on its declaring class. */
export function expandDecorator(ctx: TirMacroContext): void {
  const { reader, editor } = ctx;
  if (firstDecoratorInModule(reader) === ctx.site) {
    checkModuleReactiveDx(ctx, false);
  }

  const dec: DecoratorView = reader.readDecorator(ctx.site);
  const { defKey, isCall, callArgs } = resolveDecoratorDef(reader, dec.expr);
  if (defKey === undefined) {
    ctx.reportError(ctx.site, `Cannot resolve decorator target on member '${dec.memberName}'`);
    return;
  }

  if (dec.isStatic) {
    ctx.reportError(ctx.site, "Signal decorators do not support static members");
    return;
  }

  if (isCall) {
    if (defKey === macroKeys.batched) {
      ctx.reportError(ctx.site, "@batched does not accept options");
      return;
    }
    if (callArgs.length !== 1 || reader.is(callArgs[0]!, TK_SPREAD)) {
      ctx.reportError(ctx.site, "Signal decorator options take one object argument");
      return;
    }
  }

  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const valTy = dec.valueType !== NO_TYPE ? dec.valueType : unknownTy;
  const classTy = dec.classType !== NO_TYPE ? dec.classType : unknownTy;
  const storageName = dec.storageName;
  const storageStr = editor.internStr(storageName);
  const valueStr = editor.internStr("value");

  // The options row is one the target declares, member for member, because the TIR verifier checks structural rows (optional
  // and readonly flags included): signal() and computed() both take `{ readonly equals: (a: T, b: T) => boolean }`. The former
  // `{ readonly equals?: … }` row matched none of their option types (TSS0017 on `@tracked({ equals })` / `@cached({ equals })`).
  const buildOptsArg = (elemTy: LocalTypeId): ExprId | undefined => {
    if (!isCall) return undefined;
    const moved = editor.moveNode(callArgs[0]!);
    const boolTy = editor.internPrimitiveType(TY_BOOLEAN);
    const eqFnTy = editor.internFuncType([
      { params: [{ name: "a", type: elemTy }, { name: "b", type: elemTy }], returnType: boolTy },
    ]);
    const expectedOptsTy = editor.internObjectType({
      members: [{ name: "equals", type: eqFnTy, flags: MEM_READONLY }],
    });
    const ownTy = reader.typeOf(moved);
    if (ownTy !== NO_TYPE && ctx.types.isSubtypeOf(ownTy, expectedOptsTy)) return moved;
    return editor.typeAssert(expectedOptsTy, ASSERT_AS, moved);
  };

  if (defKey === macroKeys.tracked) {
    if (
      dec.memberKind !== "accessor" ||
      dec.storageInit === NO_NODE ||
      dec.getterBody === NO_NODE ||
      dec.setterBody === NO_NODE ||
      dec.setterParam === NO_BIND
    ) {
      ctx.reportError(ctx.site, "@tracked requires an accessor with an initializer");
      return;
    }
    warnShallowTrackedType(ctx, valTy, dec.memberName);

    // 1. m$storage init -> signal<C>(origInit[, opts]). A constructor-initialized `accessor m: T;` has HK_LIT_UNDEF as its
    // initializer: the cell is then Signal<T | undefined> (undefined is a real value of it until the constructor writes) and
    // the getter narrows to T. Asserting `undefined as unknown as T` instead is a checked conversion natively ("expected a
    // number, got undefined" at construction).
    const movedInit = editor.moveNode(dec.storageInit);
    const initTy = reader.typeOf(movedInit);
    const lateInit = !(initTy === valTy || (initTy !== NO_TYPE && ctx.types.isSubtypeOf(initTy, valTy)));
    const cellTy = lateInit ? editor.internUnionType([valTy, editor.internPrimitiveType(TY_UNDEFINED)]) : valTy;
    const signalTy = editor.internType({ tag: TY_IFACE, def: DEF_SIGNAL_IFACE, typeArgs: [cellTy], admits: 0 });
    const initArg = lateInit && !ctx.types.isSubtypeOf(initTy, cellTy)
      ? editor.typeAssert(cellTy, ASSERT_AS, editor.typeAssert(unknownTy, ASSERT_AS, movedInit))
      : movedInit;
    const optsArg = buildOptsArg(cellTy);
    const sigArgs: ExprId[] = optsArg !== undefined ? [initArg, optsArg] : [initArg];
    const sigCall = editor.callDef(DEF_SIGNAL, sigArgs, [cellTy], signalTy);
    editor.replaceNode(dec.storageInit, sigCall);

    // 2. get m() body -> return (this.m$storage as Signal<C>).value [as T]
    const getStorage = editor.prop(unknownTy, editor.thisExpr(classTy), storageStr);
    const getCast = editor.typeAssert(signalTy, ASSERT_AS, getStorage);
    const cellVal = editor.prop(cellTy, getCast, valueStr);
    const getVal = lateInit ? editor.typeAssert(valTy, ASSERT_AS, cellVal) : cellVal;
    editor.replaceNode(dec.getterBody, editor.block([editor.returnStmt(getVal)]));

    // 3. set m(v) body -> (this.m$storage as Signal<C>).value = v
    const setStorage = editor.prop(unknownTy, editor.thisExpr(classTy), storageStr);
    const setCast = editor.typeAssert(signalTy, ASSERT_AS, setStorage);
    const setLhs = editor.prop(cellTy, setCast, valueStr);
    const setRhs = editor.ident(valTy, dec.setterParam, editor.internStr("value"));
    editor.replaceNode(dec.setterBody, editor.block([editor.exprStmt(editor.assign(cellTy, AOP_ASSIGN, setLhs, setRhs))]));

    // Consume TK_DECORATOR statement
    editor.replaceSiteWith(editor.block([]));
    return;
  }

  if (defKey === macroKeys.cached) {
    if (dec.memberKind !== "getter" || dec.storageInit === NO_NODE || dec.getterBody === NO_NODE) {
      ctx.reportError(ctx.site, "@cached requires a getter with hidden storage slot");
      return;
    }
    const roSignalTy = editor.internType({ tag: TY_IFACE, def: DEF_READONLY_SIGNAL_IFACE, typeArgs: [valTy], admits: 0 });
    const thunkTy = editor.internFuncType([{ params: [], returnType: valTy }]);

    // 1. m$storage init -> computed<T>(() => { ...origGetterBody... }[, opts])
    const origBody = editor.moveNode(dec.getterBody);
    const arrow = editor.arrowFn(thunkTy, NO_DEF, origBody, []);
    const optsArg = buildOptsArg(valTy);
    const compArgs: ExprId[] = optsArg !== undefined ? [arrow, optsArg] : [arrow];
    const computedCall = editor.callDef(DEF_COMPUTED, compArgs, [valTy], roSignalTy);
    editor.replaceNode(dec.storageInit, computedCall);

    // 2. get m() body -> return (this.m$storage as ReadonlySignal<T>).value
    const getStorage = editor.prop(unknownTy, editor.thisExpr(classTy), storageStr);
    const getCast = editor.typeAssert(roSignalTy, ASSERT_AS, getStorage);
    const getVal = editor.prop(valTy, getCast, valueStr);
    editor.replaceNode(dec.getterBody, editor.block([editor.returnStmt(getVal)]));

    editor.replaceSiteWith(editor.block([]));
    return;
  }

  if (defKey === macroKeys.batched) {
    if (dec.memberKind !== "method" || dec.methodBody === NO_NODE) {
      ctx.reportError(ctx.site, "@batched requires a method");
      return;
    }
    if (dec.isGenerator) {
      ctx.reportError(ctx.site, "@batched does not support generators");
      return;
    }
    const retEntry = dec.methodReturnType !== NO_TYPE ? ctx.types.getType(dec.methodReturnType) : undefined;
    if (
      retEntry !== undefined &&
      retEntry.tag !== TY_VOID &&
      retEntry.tag !== TY_UNKNOWN &&
      !hasWriteOrEffect(reader, dec.methodBody)
    ) {
      ctx.reportWarning(
        ctx.site,
        "@batched runs untracked() and does not cache results; on pure read-only methods use '@cached get' or a plain method",
      );
    }

    const retTy = dec.methodReturnType !== NO_TYPE ? dec.methodReturnType : unknownTy;
    const thunkTy = editor.internFuncType([{ params: [], returnType: retTy }]);
    const origBody = editor.moveNode(dec.methodBody);
    const innerArrow = editor.arrowFn(thunkTy, NO_DEF, origBody, [], dec.isAsync ? FLAG_FN_ASYNC : 0);
    const untrackedCall = editor.callDef(DEF_UNTRACKED, [innerArrow], [retTy], retTy);
    const outerArrow = editor.arrowFn(thunkTy, NO_DEF, editor.block([editor.returnStmt(untrackedCall)]), []);
    const batchCall = editor.callDef(DEF_BATCH, [outerArrow], [retTy], retTy);
    editor.replaceNode(dec.methodBody, editor.block([editor.returnStmt(batchCall)]));

    editor.replaceSiteWith(editor.block([]));
    return;
  }

  ctx.reportError(ctx.site, `Unknown Lapis decorator '${defKey}'`);
}

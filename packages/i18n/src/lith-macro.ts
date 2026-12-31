// @typelith/i18n typed TIR macro for @typelith/compiler/macro-sdk t2-macro & MacroWorker.
// Pure Typelith static-subset TS: zero node:* imports, zero the checker AST, zero SourceEdits.
// Supports t`...`, msg`...`, t({ ... }), msg({ ... }), t(descriptor), plural, select, selectOrdinal, num, date, <Trans>,
// and finalize(ctx) synthesizing typed TIR message tables + register(...) + registerKeys(...).

import type * as declared from "./macro.d.ts";
import { missingPolicy, type Missing } from "./missing.ts";
import { parseIcu, printIcu, placeholders, missingCategories, slotsOf, IcuError } from "./icu.ts";
import type { IcuNode, MessageSlots } from "./icu.ts";
import { ARGUMENT_MACROS, MessageBuilder, textNodes, messageKey, vetTranslations, evaluationOrder } from "./message.ts";
import type { MacroSyntax, ValueSlot } from "./message.ts";
import { lowerMessage } from "./lower.ts";
import type { CatalogEmitter } from "./lower.ts";
import { PoIndexCache, entryKey, PoError, catalogPattern } from "./po.ts";
import {
  defineFinalize,
  defineMacro,
  makeDefKey,
  makeModuleKey,
  NO_NODE,
  NO_TYPE,
  TK_IDENT,
  TK_CALL,
  TK_TAGGED_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_SPREAD,
  TK_NO_SUB_TEMPLATE,
  TK_TEMPLATE,
  TK_OPT_PROP,
  TK_ARROW_FN,
  TK_FN_EXPR,
  TK_FUNC_DECL,
  TK_OBJ_METHOD,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  HK_OBJ_ACCESSOR,
  HK_THIS,
  DECL_FLAG_STATIC,
  TY_UNION,
  TY_OBJECT,
  TK_OBJ_SHORTHAND,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_JSX_ATTR,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_PROP,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  BOP_ADD,
  BOP_SUB,
  BOP_EQ,
  TY_VOID,
  TY_BOOLEAN,
  TY_NUMBER,
  TY_STRING,
  TY_UNKNOWN,
} from "@typelith/compiler/macro-sdk";
import type {
  TirMacroContext,
  TirFinalizeContext,
  MacroProject,
  TirReader,
  TirEditor,
  NodeId,
  ExprId,
  LocalTypeId,
} from "@typelith/compiler/macro-sdk";

// ---- Canonical DefKeys ----

const INTERNAL = makeModuleKey("@typelith/i18n", "src/internal.ts");

const DEF_MESSAGE_BY_KEY = makeDefKey(INTERNAL, "messageByKey");
const DEF_DESCRIPTOR_BY_KEY = makeDefKey(INTERNAL, "descriptorByKey");
const DEF_TRANSLATE = makeDefKey(INTERNAL, "translate");
const DEF_TIME = makeDefKey(INTERNAL, "time");
const DEF_PLAIN = makeDefKey(INTERNAL, "plain");
const DEF_RICH = makeDefKey(INTERNAL, "rich");
const DEF_REGISTER = makeDefKey(INTERNAL, "register");
const DEF_REGISTER_KEYS = makeDefKey(INTERNAL, "registerKeys");
const DEF_FORMAT_NUMBER = makeDefKey(INTERNAL, "formatNumber");
const DEF_FORMAT_DATE = makeDefKey(INTERNAL, "formatDate");
const DEF_PLURAL_CATEGORY = makeDefKey(INTERNAL, "pluralCategory");

// This file as a module of the program: its macros, by name.
const SELF = makeModuleKey("@typelith/i18n", "src/lith-macro.ts");
const MACRO_DEF_NAMES = new Map(["t", "msg", "plural", "selectOrdinal", "select", "num", "date", "Trans"].map((name) => [makeDefKey(SELF, name), name] as const));

// ---- Options & collection payload ----

export interface I18nMacroOptions {
  /** Default: the project's `"lith": { "locales" }` (TirMacroContext.project.locales). */
  readonly locales?: readonly string[];
  readonly sourceLocale?: string;
  readonly missing?: Missing | "warning";
  readonly catalog?: string;
  /** The PO catalog of each locale, a project path with `{locale}` (e.g. `locales/{locale}.po`); read by the macro. */
  readonly catalogs?: string;
}

interface I18nMessageRecord {
  readonly key: string;
  readonly catalog: string;
  readonly context: string | undefined;
  readonly comment: string | undefined;
  readonly id: string;
  readonly slots: MessageSlots;
  readonly translations: Record<string, string>;
}

class MacroError extends Error {
  readonly at: NodeId;
  readonly code: string;
  constructor(at: NodeId, code: string, message: string) {
    super(`${code}: ${message}`);
    this.at = at;
    this.code = code;
  }
}

function fail(at: NodeId, code: string, message: string): never {
  throw new MacroError(at, code, message);
}

/** The `"lith"` section of the project's package.json: `sourceLocale` and `i18n`, which the Web build reads there too. The driver has checked their types. */
function projectLith(project: MacroProject): { readonly sourceLocale?: string; readonly i18n?: { readonly catalogs?: string; readonly missing?: string } } {
  const text = project.readText("package.json");
  return text === undefined ? {} : (JSON.parse(text) as { lith?: ReturnType<typeof projectLith> }).lith ?? {};
}

function parseOptions(raw: unknown, project: MacroProject): {
  locales: readonly string[];
  sourceLocale: string;
  missing: Missing;
  catalog: string;
  catalogs: string | undefined;
} {
  const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as I18nMacroOptions) : undefined;
  const lith = projectLith(project);
  const sourceLocale = typeof obj?.sourceLocale === "string" && obj.sourceLocale !== "" ? obj.sourceLocale
    : lith.sourceLocale ?? project.locales[0] ?? "en";
  const locales =
    Array.isArray(obj?.locales) && obj.locales.length > 0
      ? (obj.locales.filter((x): x is string => typeof x === "string"))
      : project.locales.length > 0 ? project.locales : [sourceLocale];
  const missing = missingPolicy(obj?.missing ?? lith.i18n?.missing);
  if (!missing) throw new Error('i18n.missing must be one of "error", "warn", "source"');
  const catalog = typeof obj?.catalog === "string" ? obj.catalog : "default";
  const catalogs = typeof obj?.catalogs === "string" && obj.catalogs !== "" ? obj.catalogs : lith.i18n?.catalogs;
  return { locales, sourceLocale, missing, catalog, catalogs };
}

// Always read through MacroProject so each expansion records its own dependency.
const catalogsByPath = new PoIndexCache();


function unwrap(reader: TirReader, id: ExprId): ExprId {
  let cur = id;
  while (reader.is(cur, TK_TYPE_ASSERT)) cur = reader.readTypeAssert(cur);
  return cur;
}

function macroNameOf(reader: TirReader, expr: ExprId): string | undefined {
  const def = reader.resolveTargetDef(unwrap(reader, expr));
  return def !== undefined ? MACRO_DEF_NAMES.get(def) : undefined;
}

function readStrLit(reader: TirReader, id: ExprId): string | undefined {
  const n = unwrap(reader, id);
  if (reader.is(n, HK_LIT_STR)) return reader.readStr(n);
  if (reader.is(n, TK_NO_SUB_TEMPLATE)) return reader.readNoSubTemplate(n);
  return undefined;
}

/** Coerce any expression to string as `` `${e}` `` (or `plain(`${e}`)` inside <Trans>). */
function toTextExpr(editor: TirEditor, reader: TirReader, expr: ExprId, plainMode: boolean): ExprId {
  const strTy = editor.internPrimitiveType(TY_STRING);
  const strExpr = reader.is(expr, HK_LIT_STR)
    ? expr
    : editor.template(strTy, [editor.litStr(strTy, ""), expr, editor.litStr(strTy, "")]);
  return plainMode ? editor.callDef(DEF_PLAIN, [strExpr], [], strTy) : strExpr;
}

function checkPluralCategories(nodes: readonly IcuNode[], locale: string, at: NodeId): void {
  for (const { missing } of missingCategories(nodes, locale)) {
    fail(at, "I18N004", `the plural needs the ${locale} categories ${missing.join(", ")}`);
  }
}

// ---- MacroSyntax over TIR (the builder itself is src/message.ts) ----

/** A placeholder value in TIR, and whether it is a plain read (commutes with other reads). */
interface TirValue {
  readonly expr: ExprId;
  readonly readOnly: boolean;
}

function isLiteralExpr(reader: TirReader, id: ExprId): boolean {
  const n = unwrap(reader, id);
  return reader.is(n, HK_LIT_STR) || reader.is(n, HK_LIT_NUM) || reader.is(n, TK_NO_SUB_TEMPLATE);
}

function isIdentExpr(reader: TirReader, id: ExprId): boolean {
  return reader.is(unwrap(reader, id), TK_IDENT);
}

function exprSig(reader: TirReader, id: ExprId): string {
  const n = unwrap(reader, id);
  if (reader.is(n, TK_IDENT)) {
    const iv = reader.readIdent(n);
    return `id:${iv.binding}:${iv.name}`;
  }
  if (reader.is(n, HK_PROP) || reader.is(n, TK_OPT_PROP)) {
    const pv = reader.readProp(n);
    return `${exprSig(reader, pv.object)}.${pv.name}`;
  }
  // anything else (a call, an element access) is its own value, as on the Web (compiler/transform.mjs chain)
  return reader.is(n, HK_THIS) ? "this" : `#${n}`;
}

/** Whether `site` runs when the module is loaded: nothing around it is a function or an instance field. */
function atModuleTop(reader: TirReader, site: NodeId): boolean {
  const find = (id: NodeId, inClass: boolean): boolean => {
    if (id === site) return true;
    if (reader.is(id, TK_ARROW_FN) || reader.is(id, TK_FN_EXPR) || reader.is(id, TK_FUNC_DECL) || reader.is(id, TK_OBJ_METHOD) || reader.is(id, HK_OBJ_ACCESSOR)) return false;
    if (inClass && reader.is(id, HK_OBJ_PROP) && (reader.flagsOf(id) & DECL_FLAG_STATIC) === 0) return false;
    const isClass = reader.is(id, TK_CLASS_DECL) || reader.is(id, TK_CLASS_EXPR);
    return reader.childrenOf(id).some((child) => find(child, isClass));
  };
  return reader.roots().some((root) => find(root, false));
}

type TirBuilder = MessageBuilder<ExprId, TirValue>;

function tirBuilder(reader: TirReader, editor: TirEditor, plain: boolean): TirBuilder {
  const sx: MacroSyntax<ExprId, TirValue> = {
    fail: (at, code, message) => fail(at, code, message),
    unwrap: (e) => unwrap(reader, e),
    argumentMacro(e) {
      if (!reader.is(e, TK_CALL)) return undefined;
      const m = macroNameOf(reader, reader.readCallee(e));
      return m !== undefined && ARGUMENT_MACROS.includes(m) ? m : undefined;
    },
    callArgs: (call) => reader.readCallArgs(call),
    isSpread: (e) => reader.is(e, TK_SPREAD),
    nameOf(e) {
      const n = unwrap(reader, e);
      const name = reader.is(n, TK_IDENT) ? reader.readIdent(n).name : reader.is(n, HK_PROP) || reader.is(n, TK_OPT_PROP) ? reader.readProp(n).name : undefined;
      return name === undefined ? undefined : { name, sig: exprSig(reader, n) };
    },
    isLiteral: (e) => isLiteralExpr(reader, e),
    literalParts(e) {
      const s = readStrLit(reader, e);
      if (s !== undefined) return [{ text: s, expr: undefined }];
      if (!reader.is(e, TK_TEMPLATE)) return undefined;
      return reader.readTemplateParts(e).map((p) => (reader.is(p, HK_LIT_STR) ? { text: reader.readStr(p), expr: undefined } : { text: "", expr: p }));
    },
    forms(call, kind) {
      const obj = reader.readCallArgs(call)[1];
      if (obj === undefined || !reader.is(unwrap(reader, obj), HK_OBJECT_LIT)) {
        fail(call, "I18N005", `${kind}(value, { … }) needs an object literal of forms`);
      }
      return { obj, props: reader.readObjectProps(unwrap(reader, obj)) };
    },
    formEntry(p, kind) {
      if (!reader.is(p, HK_OBJ_PROP)) fail(p, "I18N005", `${kind} forms are written as key: "text"`);
      const pv = reader.readObjProp(p);
      return { key: pv.key, at: p, value: pv.value };
    },
    styleArg(call) {
      const a = reader.readCallArgs(call)[1];
      return a === undefined ? undefined : { at: a, value: readStrLit(reader, a) };
    },
    textValue: (e) => ({ expr: toTextExpr(editor, reader, e, plain), readOnly: !isLiteralExpr(reader, e) && isIdentExpr(reader, e) }),
    numberValue(e, isDate) {
      const numTy = editor.internPrimitiveType(TY_NUMBER);
      const expr = isDate ? editor.callDef(DEF_TIME, [e], [], numTy) : e;
      return { expr, readOnly: !isDate && !isLiteralExpr(reader, e) && isIdentExpr(reader, e) };
    },
    usedAsPlaceholder: () => {},
  };
  return new MessageBuilder<ExprId, TirValue>(sx);
}

// ---- Emit message call & collection entry ----

function emitMessage(
  ctx: TirMacroContext,
  site: NodeId,
  kind: "t" | "msg",
  nodes: readonly IcuNode[],
  values: ReadonlyMap<string, ValueSlot<ExprId, TirValue>>,
  meta: {
    readonly context: string | undefined;
    readonly comment: string | undefined;
    readonly deferred: boolean;
    readonly elements: readonly ExprId[] | undefined;
  },
): void {
  const { editor } = ctx;
  if (kind === "t" && atModuleTop(ctx.reader, site)) {
    fail(site, "I18N006", "this t runs once when the module is loaded, before a locale is chosen, and setLocale does not re-run it: use msg`…` here and translate(…) where the text is shown");
  }
  const cfg = parseOptions(ctx.options, ctx.project);
  // {dir}: the directory of this module below the project, as compiler/config.mjs catalogOf
  const catalogs = cfg.catalogs === undefined ? undefined : catalogPattern(cfg.catalogs, ctx.reader.moduleKey.slice(ctx.reader.moduleKey.indexOf(":") + 1));
  if (cfg.catalogs !== undefined && catalogs === undefined) fail(site, "I18N005", `this file is outside the catalogs ("${cfg.catalogs}")`);
  if (catalogs !== undefined && /\{(?!locale\})/.test(catalogs)) fail(site, "I18N005", `the catalogs pattern "${cfg.catalogs}" takes {locale} and {dir} only`);
  const id = printIcu(nodes);
  if (id === "") fail(site, "I18N005", "empty message");
  checkPluralCategories(nodes, cfg.sourceLocale, site);
  const slots = slotsOf(nodes);
  const key = messageKey(cfg.catalog, meta.context, id);

  // Translations from the project's PO catalogs
  const translations = vetTranslations(
    nodes,
    cfg.locales,
    cfg.sourceLocale,
    (locale) => {
      const path = catalogs?.split("{locale}").join(locale);
      if (path === undefined) return undefined;
      const rawPo = ctx.project.readText(ctx.project.rooted(path));
      try {
        return rawPo !== undefined ? catalogsByPath.read(path, rawPo).get(entryKey(meta.context, id)) : undefined;
      } catch (err) {
        if (err instanceof PoError) fail(site, "I18N001", `${locale}.po:${err.line}: ${err.message}`);
        throw err;
      }
    },
    (problem) => {
      const line = problem.entry !== undefined ? problem.entry.line : 0;
      if (problem.code === "I18N002") {
        const what = `no ${problem.locale} translation of ${JSON.stringify(id)}${problem.entry?.fuzzy === true ? " (the entry is fuzzy)" : ""}`;
        if (cfg.missing === "error") fail(site, "I18N002", what);
        if (cfg.missing === "warn") ctx.reportWarning(site, "I18N002: " + what);
      } else if (problem.code === "I18N001") {
        fail(site, "I18N001", `${problem.locale}.po:${line}: invalid ICU: ${problem.detail}`);
      } else if (problem.code === "I18N003") {
        fail(site, "I18N003", `${problem.locale}.po:${line}: placeholder mismatch: ${problem.detail}`);
      } else {
        fail(site, "I18N004", `the plural needs the ${problem.locale} categories ${problem.detail}`);
      }
    },
  );

  const record: I18nMessageRecord = {
    key,
    catalog: cfg.catalog,
    context: meta.context,
    comment: meta.comment,
    id,
    slots,
    translations,
  };
  ctx.emitCollection("i18n", key, JSON.stringify(record));

  const strTy = editor.internPrimitiveType(TY_STRING);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const strArrTy = editor.internArrayType(strTy, true);
  const numArrTy = editor.internArrayType(numTy, true);

  interface OrderedArg {
    /** The expression the value comes from, when it is not made here. */
    readonly node?: ExprId;
    readonly expr: ExprId;
    readonly order: number;
    readonly readOnly: boolean;
    readonly type: LocalTypeId;
    paramIdx: number;
  }

  const sArgs: OrderedArg[] = [];
  for (let i = 0; i < slots.s.length; i++) {
    const name = slots.s[i]!;
    const slot = values.get(name);
    if (slot?.text !== undefined) {
      sArgs.push({ node: slot.node, expr: slot.text.expr, order: slot.textOrder, readOnly: slot.text.readOnly, type: strTy, paramIdx: -1 });
    } else if (meta.deferred) {
      sArgs.push({ expr: editor.litStr(strTy, `{${name}}`), order: -1, readOnly: true, type: strTy, paramIdx: -1 });
    } else {
      fail(site, "I18N005", `no value for {${name}}`);
    }
  }
  const nArgs: OrderedArg[] = [];
  for (let i = 0; i < slots.n.length; i++) {
    const name = slots.n[i]!;
    const slot = values.get(name);
    if (slot?.number !== undefined) {
      nArgs.push({ node: slot.node, expr: slot.number.expr, order: slot.numberOrder, readOnly: slot.number.readOnly, type: numTy, paramIdx: -1 });
    } else if (meta.deferred) {
      nArgs.push({ expr: editor.litNum(numTy, NaN), order: -1, readOnly: true, type: numTy, paramIdx: -1 });
    } else {
      fail(site, "I18N005", `no value for {${name}}`);
    }
  }

  const coreRetTy = kind === "msg"
    ? (ctx.reader.typeOf(site) !== NO_TYPE ? ctx.reader.typeOf(site) : unknownTy)
    : strTy;
  const buildCoreCall = (sList: readonly ExprId[], nList: readonly ExprId[]): ExprId => {
    const keyLit = editor.litStr(strTy, key);
    const sArr = editor.arrayLit(strArrTy, sList);
    const nArr = editor.arrayLit(numArrTy, nList);
    if (kind === "msg") {
      const sNames = editor.arrayLit(strArrTy, slots.s.map((x) => editor.litStr(strTy, x)));
      const nNames = editor.arrayLit(strArrTy, slots.n.map((x) => editor.litStr(strTy, x)));
      return editor.callDef(DEF_DESCRIPTOR_BY_KEY, [keyLit, sArr, nArr, sNames, nNames], [], coreRetTy);
    }
    return editor.callDef(DEF_MESSAGE_BY_KEY, [keyLit, sArr, nArr], [], strTy);
  };

  // Preserve source evaluation order when string and number placeholders interleave (as compiler/transform.mjs):
  // evaluate non-literal expressions left-to-right as IIFE arguments before assembling [s...] and [n...].
  const all = [...sArgs, ...nArgs];
  const order = evaluationOrder(all.map((a) => a.order), all.map((a) => a.readOnly));

  let callExpr: ExprId;
  if (order === undefined) {
    callExpr = buildCoreCall(sArgs.map((a) => a.expr), nArgs.map((a) => a.expr));
  } else {
    const sorted = order.map((i) => all[i]!);
    const paramNames: string[] = [];
    const paramTypes: { readonly name: string; readonly type: LocalTypeId }[] = [];
    const inputs: ExprId[] = [];
    // an expression that is both text and number is evaluated once, and both are made from the parameter
    const shared = new Set<OrderedArg>();
    for (let i = 0; i < sorted.length; i++) {
      const arg = sorted[i]!;
      const uses = all.filter((a) => a.order === arg.order);
      const once = uses.length > 1 && arg.node !== undefined;
      for (const use of uses) {
        use.paramIdx = i;
        if (once) shared.add(use);
      }
      const pname = `__v${i}`;
      paramNames.push(pname);
      paramTypes.push({ name: pname, type: once ? ctx.reader.typeOf(arg.node!) : arg.type });
      inputs.push(once ? arg.node! : arg.expr);
    }
    const text = (value: ExprId): ExprId => editor.template(strTy, [editor.litStr(strTy, ""), value, editor.litStr(strTy, "")]);
    const iifeTy = editor.internFuncType([{ params: paramTypes, returnType: coreRetTy }]);
    const iife = editor.closure(iifeTy, paramNames, (param) =>
      buildCoreCall(
        sArgs.map((a) => (a.paramIdx < 0 ? a.expr : shared.has(a) ? text(param(a.paramIdx)) : param(a.paramIdx))),
        nArgs.map((a) => (a.paramIdx < 0 ? a.expr : shared.has(a) && a.expr !== a.node ? editor.callDef(DEF_TIME, [param(a.paramIdx)], [], numTy) : param(a.paramIdx))),
      ),
    );
    callExpr = editor.call(coreRetTy, iife, inputs);
  }

  if (meta.elements !== undefined) {
    const siteTy = ctx.reader.typeOf(site) !== NO_TYPE ? ctx.reader.typeOf(site) : unknownTy;
    const elemFnTy = editor.internFuncType([{ params: [{ name: "__c", type: siteTy }], returnType: siteTy }]);
    const elemArrTy = editor.internArrayType(elemFnTy, true);
    const elemArr = editor.arrayLit(elemArrTy, meta.elements);
    // JSX defines the child type. Check at the use site that it admits both text and lists.
    const partsTy = editor.internUnionType([strTy, editor.internArrayType(siteTy, true)]);
    const childFn = editor.internFuncType([{ params: [{ name: "value", type: partsTy }], returnType: siteTy }]);
    const child = editor.closure(childFn, ["value"], (param) => param(0));
    callExpr = editor.callDef(DEF_RICH, [callExpr, elemArr, child], [siteTy], siteTy);
  }

  editor.replaceSiteWith(callExpr);
}

// ---- Site handlers ----

function expandTaggedTemplate(ctx: TirMacroContext, kind: "t" | "msg"): void {
  const { reader, editor } = ctx;
  const args = reader.readCallArgs(ctx.site);
  // args = [cooked HK_ARRAY_LIT, raw HK_ARRAY_LIT, ...substitutions]
  if (args.length < 2) fail(ctx.site, "I18N005", `${kind} tagged template is malformed`);
  const cookedElems = reader.readArrayElems(args[0]!);
  const b = tirBuilder(reader, editor, false);
  const nodes: IcuNode[] = [];
  for (let i = 0; i < cookedElems.length; i++) {
    const str = readStrLit(reader, cookedElems[i]!) ?? "";
    for (const tn of textNodes(str, false)) nodes.push(tn);
    const sub = args[2 + i];
    if (sub !== undefined) {
      for (const pn of b.placeholder(sub, false)) nodes.push(pn);
    }
  }
  emitMessage(ctx, ctx.site, kind, nodes, b.values, {
    context: undefined,
    comment: undefined,
    deferred: kind === "msg",
    elements: undefined,
  });
}

function expandDescriptorCall(ctx: TirMacroContext, kind: "t" | "msg", objExpr: ExprId): void {
  const { reader, editor } = ctx;
  const props = reader.readObjectProps(objExpr);
  let msgNode: ExprId | undefined;
  let context: string | undefined;
  let comment: string | undefined;
  let valuesNode: ExprId | undefined;

  for (let i = 0; i < props.length; i++) {
    const p = props[i]!;
    if (!reader.is(p, HK_OBJ_PROP)) fail(p, "I18N005", `${kind}({ … }) takes message, context, comment and values written out`);
    const pv = reader.readObjProp(p);
    if (pv.key === "message") msgNode = pv.value;
    else if (pv.key === "context" || pv.key === "comment") {
      const s = readStrLit(reader, pv.value);
      if (s === undefined) fail(pv.value, "I18N005", `${pv.key} must be a string literal`);
      if (pv.key === "context") context = s;
      else comment = s;
    } else if (pv.key === "values") {
      const v = unwrap(reader, pv.value);
      if (!reader.is(v, HK_OBJECT_LIT)) fail(pv.value, "I18N005", "values must be an object literal");
      valuesNode = v;
    } else {
      fail(p, "I18N005", `${kind}({ … }) has no property '${pv.key}' (message, context, comment, values)`);
    }
  }
  if (msgNode === undefined) fail(objExpr, "I18N005", `${kind}({ … }) needs a message`);

  const b = tirBuilder(reader, editor, false);
  const litMsg = readStrLit(reader, msgNode);
  let nodes: IcuNode[];
  if (litMsg !== undefined) {
    try {
      nodes = parseIcu(litMsg);
    } catch (err) {
      if (err instanceof IcuError) fail(msgNode, "I18N001", `not a valid ICU message: ${err.message}`);
      throw err;
    }
    const uses = placeholders(nodes);
    if (valuesNode !== undefined) {
      editor.internPrimitiveType(TY_NUMBER); // interned before the values' text types, as the type table has always been
      const vProps = reader.readObjectProps(valuesNode);
      for (let i = 0; i < vProps.length; i++) {
        const vp = vProps[i]!;
        if (!reader.is(vp, HK_OBJ_PROP) && !reader.is(vp, TK_OBJ_SHORTHAND)) {
          fail(vp, "I18N005", "values are written as name: value");
        }
        const vpv = reader.readObjProp(vp);
        b.descriptorValue(vpv.key, vpv.value, vp, uses.get(vpv.key));
      }
    }
  } else {
    if (valuesNode !== undefined) {
      fail(valuesNode, "I18N005", "values go with an ICU string message; a template literal message takes its values from ${…}");
    }
    nodes = b.literal(msgNode, false);
  }
  emitMessage(ctx, ctx.site, kind, nodes, b.values, {
    context,
    comment,
    deferred: kind === "msg",
    elements: undefined,
  });
}

/** A value of this type can show as "[object Object]" or "false" in a text. */
function notText(types: TirMacroContext["types"], ty: LocalTypeId): boolean {
  const entry = types.getType(ty);
  if (entry === undefined) return false;
  if (entry.tag === TY_UNION) return entry.members.some((member) => notText(types, member));
  return entry.tag === TY_BOOLEAN || entry.tag === TY_OBJECT;
}

function expandTrans(ctx: TirMacroContext): void {
  const { reader, editor } = ctx;
  const view = reader.readJsxElement(ctx.site);
  let context: string | undefined;
  let comment: string | undefined;
  for (let i = 0; i < view.attrs.length; i++) {
    const a = view.attrs[i]!;
    if (!reader.is(a, TK_JSX_ATTR)) fail(a, "I18N005", "<Trans> takes only the attributes context and comment");
    const av = reader.readJsxAttr(a);
    if (av.name !== "context" && av.name !== "comment") {
      fail(a, "I18N005", "<Trans> takes only the attributes context and comment");
    }
    const s = av.value !== NO_NODE ? readStrLit(reader, av.value) : undefined;
    if (s === undefined) fail(a, "I18N005", `${av.name} must be a string literal`);
    if (av.name === "context") context = s;
    else comment = s;
  }

  const b = tirBuilder(reader, editor, true);
  const elements: ExprId[] = [];
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const childTy = reader.typeOf(ctx.site) !== NO_TYPE ? reader.typeOf(ctx.site) : unknownTy;
  const childFnTy = editor.internFuncType([{ params: [{ name: "__c", type: childTy }], returnType: childTy }]);

  const walkChildren = (list: readonly ExprId[]): IcuNode[] => {
    const out: IcuNode[] = [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (reader.is(c, HK_LIT_STR)) {
        for (const tn of textNodes(reader.readStr(c), false)) out.push(tn);
      } else if (reader.is(c, TK_JSX_FRAG)) {
        for (const fn of walkChildren(reader.readJsxChildren(c))) out.push(fn);
      } else if (reader.is(c, TK_JSX_ELEM)) {
        const inner = reader.readJsxElement(c);
        if (macroNameOf(reader, inner.tag) === "Trans") {
          fail(c, "I18N005", "<Trans> cannot be nested in another <Trans>");
        }
        const idx = elements.length;
        elements.push(NO_NODE);
        const innerChildren = inner.children;
        const elemTy = reader.typeOf(c) !== NO_TYPE ? reader.typeOf(c) : unknownTy;
        if (innerChildren.length === 0) {
          const moved = editor.moveNode(c);
          elements[idx] = editor.closure(childFnTy, ["__c"], () => moved);
          out.push({ type: "tag", index: idx, children: null });
        } else {
          const nestedNodes = walkChildren(innerChildren);
          elements[idx] = editor.closure(childFnTy, ["__c"], (param) => {
            if (editor.jsxElem !== undefined) {
              return editor.jsxElem(elemTy, inner.tag, inner.attrs, [param(0)], inner.typeArgs);
            }
            return param(0);
          });
          out.push({ type: "tag", index: idx, children: nestedNodes });
        }
      } else {
        const lit = readStrLit(reader, c);
        if (lit !== undefined) {
          for (const tn of textNodes(lit, false)) out.push(tn);
        } else {
          if (notText(ctx.types, reader.typeOf(c))) fail(c, "I18N005", "<Trans> puts {…} into the message as text, and this may be an element or a boolean: write an element as a child of <Trans> and a condition outside it");
          for (const pn of b.placeholder(c, false)) out.push(pn);
        }
      }
    }
    return out;
  };

  const nodes = walkChildren(view.children);
  emitMessage(ctx, ctx.site, "t", nodes, b.values, {
    context,
    comment,
    deferred: false,
    elements,
  });
}

// ---- The macros ----

function expand(ctx: TirMacroContext): void {
  const { reader, editor } = ctx;
  const kind = reader.kindOf(ctx.site);

  try {
    if (kind === TK_JSX_ELEM) {
      const view = reader.readJsxElement(ctx.site);
      if (macroNameOf(reader, view.tag) === "Trans") {
        expandTrans(ctx);
      }
      return;
    }

    if (kind === TK_TAGGED_TEMPLATE) {
      const m = macroNameOf(reader, reader.readCallee(ctx.site));
      if (m === "t" || m === "msg") {
        expandTaggedTemplate(ctx, m);
      }
      return;
    }

    if (kind === TK_CALL) {
      const m = macroNameOf(reader, reader.readCallee(ctx.site));
      if (m === undefined) return;
      if (m === "t" || m === "msg") {
        const args = reader.readCallArgs(ctx.site);
        if (args.length !== 1 || args[0] === undefined) {
          fail(ctx.site, "I18N005", `${m} takes a template (${m}\`…\`) or one descriptor`);
        }
        const a0 = unwrap(reader, args[0]);
        if (reader.is(a0, HK_OBJECT_LIT)) {
          expandDescriptorCall(ctx, m, a0);
          return;
        }
        if (m === "msg") fail(args[0], "I18N005", "msg takes a template (msg`…`) or a descriptor object literal");
        if (atModuleTop(reader, ctx.site)) {
          fail(ctx.site, "I18N006", "t(descriptor) at the top level runs once when the module is loaded: call it where the text is shown");
        }
        const strTy = editor.internPrimitiveType(TY_STRING);
        editor.replaceSiteWith(editor.callDef(DEF_TRANSLATE, [args[0]], [], strTy));
        return;
      }
      if (ARGUMENT_MACROS.includes(m)) {
        const b = tirBuilder(reader, editor, false);
        const nodes = b.placeholder(ctx.site, false);
        emitMessage(ctx, ctx.site, "t", nodes, b.values, {
          context: undefined,
          comment: undefined,
          deferred: false,
          elements: undefined,
        });
      }
    }
  } catch (err) {
    if (err instanceof MacroError) {
      ctx.reportError(err.at, err.message);
      return;
    }
    throw err;
  }
}

export const t = defineMacro<typeof declared.t>(expand);
export const msg = defineMacro<typeof declared.msg>(expand);
export const plural = defineMacro<typeof declared.plural>(expand);
export const selectOrdinal = defineMacro<typeof declared.selectOrdinal>(expand);
export const select = defineMacro<typeof declared.select>(expand);
export const num = defineMacro<typeof declared.num>(expand);
export const date = defineMacro<typeof declared.date>(expand);
export const Trans = defineMacro<typeof declared.Trans>(expand);

// ---- Public finalize(ctx): synthesize typed TIR message catalogs ----

/** src/lower.ts spelled in TIR: one node per call, in the order lowerMessage makes them. */
function tirCatalogEmitter(e: TirEditor, readS: () => ExprId, readN: () => ExprId): CatalogEmitter<ExprId> {
  const strTy = e.internPrimitiveType(TY_STRING);
  const numTy = e.internPrimitiveType(TY_NUMBER);
  const boolTy = e.internPrimitiveType(TY_BOOLEAN);
  const str = (value: string): ExprId => e.litStr(strTy, value);
  const textSlot = (index: number): ExprId => e.elem(strTy, readS(), e.litNum(numTy, index));
  const numberSlot = (index: number): ExprId => e.elem(numTy, readN(), e.litNum(numTy, index));
  const pluralValue = (index: number, offset: number): ExprId => {
    const val = numberSlot(index);
    return offset !== 0 ? e.binary(numTy, BOP_SUB, val, e.litNum(numTy, offset)) : val;
  };
  return {
    str,
    pound: (locale, index, offset) => e.callDef(DEF_FORMAT_NUMBER, [str(locale), pluralValue(index, offset), str("")], [], strTy),
    textSlot,
    format(kind, locale, index, style) {
      const val = numberSlot(index);
      return e.callDef(kind === "date" ? DEF_FORMAT_DATE : DEF_FORMAT_NUMBER, [str(locale), val, str(style)], [], strTy);
    },
    pluralCategory: () => {},
    textIs: (index, key) => e.binary(boolTy, BOP_EQ, textSlot(index), str(key)),
    numberIs: (index, value) => e.binary(boolTy, BOP_EQ, numberSlot(index), e.litNum(numTy, value)),
    categoryIs(site, key) {
      const args = [str(site.locale), pluralValue(site.index, site.offset), e.litBool(boolTy, site.ordinal)];
      return e.binary(boolTy, BOP_EQ, e.callDef(DEF_PLURAL_CATEGORY, args, [], strTy), str(key));
    },
    cond: (test, then, otherwise) => e.cond(strTy, test, then, otherwise),
    group: (x) => x,
    concat(parts) {
      if (parts.length === 0) return str("");
      let combined = parts[0]!;
      for (let i = 1; i < parts.length; i++) combined = e.binary(strTy, BOP_ADD, combined, parts[i]!);
      return combined;
    },
  };
}

function writeMessages(ctx: TirFinalizeContext): void {
  const { editor } = ctx;
  const cfg = parseOptions(ctx.options, ctx.project);
  const messages: I18nMessageRecord[] = [];
  const seen = new Map<string, I18nMessageRecord>();

  for (let i = 0; i < ctx.collections.length; i++) {
    const entry = ctx.collections[i]!;
    if (entry.namespace !== "i18n") continue;
    let parsed: I18nMessageRecord;
    try {
      parsed = JSON.parse(entry.payload) as I18nMessageRecord;
    } catch (err) {
      ctx.reportError(NO_NODE, `i18n finalize: invalid entry '${entry.key}': ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const prev = seen.get(entry.key);
    if (prev !== undefined) {
      const sameS = prev.slots.s.length === parsed.slots.s.length && prev.slots.s.every((x, j) => x === parsed.slots.s[j]);
      const sameN = prev.slots.n.length === parsed.slots.n.length && prev.slots.n.every((x, j) => x === parsed.slots.n[j]);
      if (!sameS || !sameN) {
        ctx.reportError(NO_NODE, `I18N006: message ${JSON.stringify(parsed.id)} has mismatched placeholder slot types across call sites`);
        return;
      }
      continue;
    }
    seen.set(entry.key, parsed);
    messages.push(parsed);
  }

  if (messages.length === 0 && ctx.types.lookupDecl(DEF_REGISTER) === undefined) return;

  const strTy = editor.internPrimitiveType(TY_STRING);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const voidTy = editor.internPrimitiveType(TY_VOID);
  const strArrTy = editor.internArrayType(strTy, true);
  const numArrTy = editor.internArrayType(numTy, true);
  const msgFnTy = editor.internFuncType([
    {
      params: [
        { name: "s", type: strArrTy },
        { name: "n", type: numArrTy },
      ],
      returnType: strTy,
    },
  ]);
  const catalogTy = editor.internArrayType(msgFnTy, true);
  const loaderTy = editor.internFuncType([{ params: [], returnType: catalogTy }]);
  const loadersArrTy = editor.internArrayType(loaderTy, true);

  const loaders: ExprId[] = [];
  for (let li = 0; li < cfg.locales.length; li++) {
    const locale = cfg.locales[li]!;
    const loader = editor.closure(loaderTy, [], () => {
      const fns: ExprId[] = [];
      for (let mi = 0; mi < messages.length; mi++) {
        const m = messages[mi]!;
        const sIndex = new Map<string, number>();
        for (let k = 0; k < m.slots.s.length; k++) sIndex.set(m.slots.s[k]!, k);
        const nIndex = new Map<string, number>();
        for (let k = 0; k < m.slots.n.length; k++) nIndex.set(m.slots.n[k]!, k);
        const tr = m.translations[locale];
        const useLocale = tr === undefined ? cfg.sourceLocale : locale;
        const parsed = parseIcu(tr ?? m.id);
        const fnExpr = editor.closure(msgFnTy, ["s", "n"], (param) =>
          lowerMessage(tirCatalogEmitter(editor, () => param(0), () => param(1)), parsed, useLocale, sIndex, nIndex),
        );
        fns.push(fnExpr);
      }
      return editor.arrayLit(catalogTy, fns);
    });
    loaders.push(loader);
  }

  const localesArr = editor.arrayLit(strArrTy, cfg.locales.map((l) => editor.litStr(strTy, l)));
  const sourceIdx = Math.max(0, cfg.locales.indexOf(cfg.sourceLocale));
  const loadersArr = editor.arrayLit(loadersArrTy, loaders);
  const keysArr = editor.arrayLit(strArrTy, messages.map((m) => editor.litStr(strTy, m.key)));

  editor.appendModuleStmt(
    editor.exprStmt(editor.callDef(DEF_REGISTER, [localesArr, editor.litNum(numTy, sourceIdx), loadersArr], [], voidTy)),
  );
  if (messages.length > 0) {
    editor.appendModuleStmt(editor.exprStmt(editor.callDef(DEF_REGISTER_KEYS, [keysArr], [], voidTy)));
  }
}

export const finalize = defineFinalize(writeMessages);

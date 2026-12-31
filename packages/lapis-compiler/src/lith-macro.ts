import { macroKeys } from "./macro-keys.js";
import type { ResourceReader } from "#resources";
import { compileRecipe, parseTransformFunctions, transformName } from "@lapisui/core/compiler-contracts";
import type { Recipe } from "@lapisui/core/compiler-contracts";
import { manifestRecipes, recipeContributions, recipeSpecifier, resolveLiteral } from "./recipes.js";
import { A11Y_KEYS, COMMON_ATTRS, ELEMENT_ATTRS, MOVED_ATTRS } from "@lapisui/core/compiler-contracts";
// Lapis typed TIR macro for @typelith/compiler/macro-sdk t2-macro & MacroWorker.
// Pure Typelith static-subset TS:
// - Zero node:* imports, zero src/macro/* (edits/scope) imports, zero compiler-frontend imports.
// - Decorators (@tracked / @cached / @batched): declaring-class lowering ONLY, zero call-site rewrites.
// - Collections emitted via ctx.emitCollection("lapis", key, payload) and synthesized once in finalize(ctx).

import { normalizeKeyframes } from "./motion.js";
import type { Literal, LiteralObject } from "./motion.js";
import { NAMES, PROPS, ENUMS, KIND, parseValue, flexValues, easingValues, ANIMATION_NAMES, ANIMATION_HINT, runtimeTable } from "./style-props.js";
import type { RuntimeTable } from "./style-props.js";
import { StyleRegistry, splitVariants, styleConfig } from "./style.js";
import { webDiagnostic } from "./css.js";
import { IconRegistry, lucideFile } from "./icons.js";
import { createContext, fontFamilies, lithMonoData } from "./context.js";
import type { Contribution, UseContribution } from "./context.js";
import { loadTheme } from "./theme.js";
import type { Theme } from "./theme.js";
import { expandCompositorCall } from "./cfn/tir-lower.js";
import { hashOf, lowerElement, DEF_HOST_ELEMENT, DEF_HOST_ELEMENT_AT } from "./macro/element-commands.js";
import type { StyleLiteralMember } from "./macro/element-commands.js";
import { DEF_COMPONENT, DEF_COMPONENT_KEYED, DEF_ELSE, checkLifecycleCall, componentParams, dynamicChild, expandA11yCall, hasRenderFunction, lowerComponent, memberType } from "./macro/component-call.js";
import type { PropSlot } from "./macro/component-call.js";
import { analyzeSpread, isBindingReassigned, lazyPropsDestructuring, propTypes } from "./macro/destructure-spread.js";
import type { SpreadSource } from "./macro/destructure-spread.js";
import { expandDecorator, checkModuleReactiveDx } from "./macro/decorators.js";
import { checkControlChildren, checkHandlerAttrs, checkStructuralChildren } from "./macro/dx-checks.js";
import { dynamicClassMessage } from "./dx-messages.js";
import {
  defineFinalize,
  defineMacro,
  makeDefKey,
  makeModuleKey,
  posixDirname,
  posixJoin,
  NO_NODE,
  NO_TYPE,
  NO_DEF,
  NO_BIND,
  MEM_OPTIONAL,
  TK_IDENT,
  TK_CALL,
  TK_OPT_CALL,
  TK_NEW,
  TK_TAGGED_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_SPREAD,
  TK_OBJ_SHORTHAND,
  TK_ARROW_FN,
  TK_FN_EXPR,
  TK_NO_SUB_TEMPLATE,
  TK_TEMPLATE,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_JSX_ATTR,
  TK_JSX_SPREAD,
  TK_DECORATOR,
  TK_OPT_PROP,
  TK_OPT_ELEM,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LIT_BOOL,
  HK_LIT_NULL,
  HK_UNARY,
  HK_BINARY,
  HK_LOGICAL,
  HK_COND,
  HK_PROP,
  HK_ELEM,
  HK_ARRAY_LIT,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  HK_BLOCK,
  HK_RETURN,
  UOP_NEG,
  BOP_ADD,
  BOP_IN,
  BOP_NE,
  TY_NULL,
  TY_UNDEFINED,
  LOP_AND,
  LOP_OR,
  LOP_NULLISH,
  AOP_ASSIGN,
  ASSERT_AS,
  FLAG_FN_ASYNC,
  TY_VOID,
  TY_BOOLEAN,
  TY_NUMBER,
  TY_STRING,
  TY_UNKNOWN,
  TY_LIT,
  TY_UNION,
  LIT_STRING,
  TY_IFACE,
  TUP_REQ,
  MEM_NONE,
  BIND_CONST,
  BIND_PARAM,
  BIND_IMPORT,
} from "@typelith/compiler/macro-sdk";
import type {
  MacroProject,
  TirMacroContext,
  TirFinalizeContext,
  TirReader,
  TirEditor,
  NodeId,
  ExprId,
  LocalTypeId,
  DefKey,
  ObjectMemberInput,
  MacroObjectMember,
  DecoratorView,
  TypeEntry,
} from "@typelith/compiler/macro-sdk";

// ---- Canonical Lapis DefKeys ----

const SIGNALS = makeModuleKey("@lapisui/core", "src/signals/core.ts");
const JSX_RUNTIME = makeModuleKey("@lapisui/core", "src/jsx-runtime.ts");
const DOM = makeModuleKey("@lapisui/core", "src/host/native/session.ts");
const ADAPTER = makeModuleKey("@lapisui/core", "src/host/native/adapter.ts");

const DEF_JSX = macroKeys.jsx as DefKey;
const DEF_FRAGMENT = makeDefKey(JSX_RUNTIME, "Fragment");
const DEF_SIGNAL_AT = makeDefKey(SIGNALS, "signalAt");
const DEF_SIGNAL = macroKeys.signal as DefKey;
const DEF_COMPUTED = makeDefKey(SIGNALS, "computed");
const DEF_BATCH = makeDefKey(SIGNALS, "batch");
const DEF_UNTRACKED = makeDefKey(SIGNALS, "untracked");
const DEF_SIGNAL_IFACE = makeDefKey(SIGNALS, "Signal");
const DEF_READONLY_SIGNAL_IFACE = makeDefKey(SIGNALS, "ReadonlySignal");

const DEF_CLASS_STYLE = makeDefKey(DOM, "classStyle");
const DEF_ICON_ID_OF = makeDefKey(ADAPTER, "iconIdOf");
const DEF_KEYFRAME_ID_OF = makeDefKey(ADAPTER, "keyframeIdOf");

const DEF_REGISTER_REFRESH = makeDefKey(ADAPTER, "registerRefresh");
const DEF_STYLE_SESSION = makeDefKey(DOM, "registerStyleSession");
const DEF_REG_STYLES = makeDefKey(DOM, "registerStyles");
const DEF_REG_CLASSES = makeDefKey(DOM, "registerClasses");
const DEF_REG_CLASS_MODE = makeDefKey(DOM, "registerClassMode");
const DEF_REG_CLASS_LITERALS = makeDefKey(DOM, "registerClassLiterals");
const DEF_REG_ATTR_VARIANTS = makeDefKey(DOM, "registerAttrVariants");
const DEF_REG_GROUP_VARIANTS = makeDefKey(DOM, "registerGroupVariants");
const DEF_REG_FOCUS_RING = makeDefKey(DOM, "registerFocusRing");
const DEF_REG_ICONS = makeDefKey(DOM, "registerIcons");
const DEF_ICON_NAMES = makeDefKey(ADAPTER, "iconNames");
const DEF_KEYFRAME_NAMES = makeDefKey(ADAPTER, "keyframeNames");
const DEF_REG_IMAGES = makeDefKey(makeModuleKey("@lapisui/core", "src/host/resources/image.ts"), "registerImages");
const DEF_REG_FONT = makeDefKey(DOM, "registerFont");
const DEF_STYLE_TABLE = makeDefKey(makeModuleKey("@lapisui/core", "src/styling/native-style.ts"), "styleTable");
const DEF_REG_FONT_FAMILIES = makeDefKey(DOM, "registerFontFamilies");

const BUILTIN_ELEMENT_DEFS = new Map<string, string>([
  ["@lapisui/core:src/dom/elements.ts#View", "view"],
  ["@lapisui/core:src/dom/elements.ts#Text", "text"],
  ["@lapisui/core:src/dom/elements.ts#Image", "image"],
  ["@lapisui/core:src/dom/elements.ts#Icon", "icon"],
  ["@lapisui/core:src/dom/elements.ts#Input", "input"],
  ["@lapisui/core:src/dom/elements.ts#TextArea", "textarea"],
  ["@lapisui/core:src/dom/elements.ts#Scroll", "scroll"],
  ["@lapisui/core:src/dom/elements.ts#Link", "link"],
]);



// ---- Pure helpers ----

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function objectOf(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function constName(prefix: string, key: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return prefix + a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

function isLiteralObject(v: Literal): v is LiteralObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

type ThemeAsset = { readonly uri: string; readonly bytes: Uint8Array };
/** Cache reads even on a miss. Only the dependencies of the new lookup belong to the next validator. */
function probes<T>(read: (file: string) => T | undefined) {
  const memo = new Map<string, T | undefined>(), inputs = new Map<string, T | undefined>();
  const once = (file: string): T | undefined => {
    if (!memo.has(file)) memo.set(file, read(file));
    return memo.get(file);
  };
  return {
    inputs,
    read(file: string): T | undefined { const value = once(file); inputs.set(file, value); return value; },
    valid(previous: Map<string, T | undefined>, equal: (a: T | undefined, b: T | undefined) => boolean): boolean {
      for (const [file, value] of previous) if (!equal(once(file), value)) return false;
      return true;
    },
  };
}

/** A package preset the theme resolved through the project (`ResourceReader.resolveText`). */
interface ThemeResolveProbe {
  readonly specifier: string;
  readonly from: string;
  readonly path: string | undefined;
  readonly text: string | undefined;
}

interface CachedProjectValidator {
  readonly texts: Map<string, string | undefined>;
  readonly assets: Map<string, ThemeAsset | undefined>;
  readonly resolved: readonly ThemeResolveProbe[];
  readonly validator: MacroValidator;
}

function sameAsset(a: ThemeAsset | undefined, b: ThemeAsset | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.uri !== b.uri || a.bytes.length !== b.bytes.length) return false;
  for (let i = 0; i < a.bytes.length; i++) if (a.bytes[i] !== b.bytes[i]) return false;
  return true;
}

let sharedIconRegistry: IconRegistry | undefined;

function globalIconRegistry(packageDir: string): IconRegistry {
  if (sharedIconRegistry === undefined) {
    sharedIconRegistry = new IconRegistry(lucideFile(packageDir));
  }
  return sharedIconRegistry;
}

/** The theme: the `theme` option (relative to the project), else lith.theme.ts looked up from the project root (`root` option or the project's directory). */
function resolveThemeWithReaders(
  themeOpt: unknown,
  root: string | undefined,
  targetOs: MacroProject["targetOs"],
  readText: (file: string) => string | undefined,
  readAsset: (file: string) => { readonly uri: string; readonly bytes: Uint8Array } | undefined,
  resolveText: ResourceReader["resolveText"],
): Theme | undefined {
  if (themeOpt === false) return undefined;
  if (typeof themeOpt === "string") {
    const base = root ?? posixDirname(themeOpt);
    return loadTheme({ platform: targetOs, entry: themeOpt, root: base, theme: themeOpt, base, resolveText, readText, readAsset }).theme;
  }
  // the entry is a file path under the root (`<root>/_`): a reader cannot tell directories
  if (root !== undefined) return loadTheme({ platform: targetOs, entry: posixJoin(root, "_"), root, base: root, resolveText, readText, readAsset }).theme;
  return undefined;
}

function themeOptions(options: unknown, project: MacroProject) {
  const opts = objectOf(options), root = opts?.["root"];
  const rooted = (path: unknown): unknown => typeof path === "string" ? project.rooted(path) : path;
  return { themeOpt: rooted(opts?.["theme"]), root: typeof root === "string" ? project.rooted(root) : project.dir || undefined };
}

class MacroValidator {
  readonly theme: Theme | undefined;
  reg: StyleRegistry;
  readonly icons: IconRegistry;
  fresh: boolean;
  constructor(theme: Theme | undefined, packageDir: string) {
    this.theme = theme;
    this.reg = new StyleRegistry(theme);
    this.icons = globalIconRegistry(packageDir);
    this.fresh = true;
  }
  /**
   * Every registration goes through here. The registry is shared by the modules of a project and fills up across them, so
   * an error on a used registry starts a fresh one and retries once; only an error on a fresh registry is the literal's own.
   */
  register<T>(fn: (reg: StyleRegistry) => T): T {
    try {
      const result = fn(this.reg);
      this.fresh = false;
      return result;
    } catch (err) {
      if (this.fresh) throw err;
      this.reg = new StyleRegistry(this.theme);
      this.fresh = true;
      return this.register(fn);
    }
  }
}

let noThemeValidator: MacroValidator | undefined;
const projectValidatorCache = new Map<string, CachedProjectValidator>();
const segmentValidators = new WeakMap<TypeEntry<LocalTypeId>, Map<string, MacroValidator>>();
const emittedCandidateSegments = new WeakMap<TypeEntry<LocalTypeId>, Set<string>>();

function segmentTokenOf(ctx: TirMacroContext): TypeEntry<LocalTypeId> {
  const first = ctx.types.getType(1 as LocalTypeId);
  if (first !== undefined) return first;
  const voidTy = ctx.editor.internPrimitiveType(TY_VOID);
  const voidEntry = ctx.types.getType(voidTy);
  if (voidEntry === undefined) throw new Error("missing primitive void type entry");
  return voidEntry;
}

function validatorFor(ctx: TirMacroContext): MacroValidator {
  const { themeOpt, root } = themeOptions(ctx.options, ctx.project);
  if (themeOpt === false || (typeof themeOpt !== "string" && root === undefined)) {
    if (noThemeValidator === undefined) noThemeValidator = new MacroValidator(undefined, ctx.packageDir);
    return noThemeValidator;
  }

  const targetOs = ctx.project.targetOs ?? "";
  const themeKey = typeof themeOpt === "string" ? "s:" + themeOpt : "auto";
  const cfgKey = targetOs + "\0" + (root ?? "") + "\0" + themeKey;

  const seg = segmentTokenOf(ctx);
  let segMap = segmentValidators.get(seg);
  if (segMap === undefined) {
    segMap = new Map<string, MacroValidator>();
    segmentValidators.set(seg, segMap);
  }
  const hit = segMap.get(cfgKey);
  if (hit !== undefined) return hit;

  const project: MacroProject & ResourceReader = ctx.project;
  const texts = probes(file => project.readText(file));
  const assets = probes(file => project.readAsset(file));
  const cached = projectValidatorCache.get(cfgKey);
  if (cached && texts.valid(cached.texts, (a,b) => a === b) && assets.valid(cached.assets, sameAsset)
      && cached.resolved.every(r => {
        const cur = project.resolveText?.(r.specifier, r.from);
        return cur?.path === r.path && cur?.text === r.text;
      })) {
    segMap.set(cfgKey, cached.validator);
    return cached.validator;
  }

  const resolved: ThemeResolveProbe[] = [];
  // package presets resolve like imports, through the project; each answer is a probe of the cached entry
  const resolveText = project.resolveText === undefined ? undefined : (specifier: string, from: string) => {
    const r = project.resolveText?.(specifier, from);
    resolved.push({ specifier, from, path: r?.path, text: r?.text });
    return r;
  };
  const theme = resolveThemeWithReaders(themeOpt, root, ctx.project.targetOs, texts.read, assets.read, resolveText);
  const validator = new MacroValidator(theme, ctx.packageDir);
  if (projectValidatorCache.size >= 64 && !projectValidatorCache.has(cfgKey)) {
    const oldest = projectValidatorCache.keys().next();
    if (!oldest.done) projectValidatorCache.delete(oldest.value);
  }
  projectValidatorCache.set(cfgKey, { texts: texts.inputs, assets: assets.inputs, resolved, validator });
  segMap.set(cfgKey, validator);
  return validator;
}

function unwrapExpr(reader: TirReader, id: ExprId): ExprId {
  let cur = id;
  while (reader.is(cur, TK_TYPE_ASSERT)) {
    cur = reader.readTypeAssert(cur);
  }
  return cur;
}

function readStringLiteral(reader: TirReader, id: ExprId): string | undefined {
  const n = unwrapExpr(reader, id);
  if (reader.is(n, HK_LIT_STR)) return reader.readStr(n);
  if (reader.is(n, TK_NO_SUB_TEMPLATE)) return reader.readNoSubTemplate(n);
  return undefined;
}

function readLiteralValue(reader: TirReader, id: ExprId): Literal {
  const n = unwrapExpr(reader, id);
  const k = reader.kindOf(n);
  if (k === HK_LIT_STR) return reader.readStr(n);
  if (k === TK_NO_SUB_TEMPLATE) return reader.readNoSubTemplate(n);
  if (k === HK_LIT_NUM) return reader.readNum(n);
  if (k === HK_UNARY) {
    const u = reader.readUnary(n);
    if (u.op === UOP_NEG && reader.is(u.operand, HK_LIT_NUM)) return -reader.readNum(u.operand);
    return undefined;
  }
  if (k === HK_LIT_NULL) return null;
  if (k === HK_LIT_BOOL) return reader.readBool(n);
  if (k === HK_ARRAY_LIT) {
    const elems = reader.readArrayElems(n);
    const out: Literal[] = [];
    for (let i = 0; i < elems.length; i++) {
      const v = readLiteralValue(reader, elems[i]!);
      if (v === undefined) return undefined;
      out.push(v);
    }
    return out;
  }
  if (k === HK_OBJECT_LIT) {
    const props = reader.readObjectProps(n);
    const out: Record<string, Literal> = {};
    for (let i = 0; i < props.length; i++) {
      const p = props[i]!;
      if (!reader.is(p, HK_OBJ_PROP)) return undefined;
      const pv = reader.readObjProp(p);
      const val = readLiteralValue(reader, pv.value);
      if (val === undefined) return undefined;
      out[pv.key] = val;
    }
    return out;
  }
  return undefined;
}

function isFunctionLiteral(reader: TirReader, id: ExprId): boolean {
  const n = unwrapExpr(reader, id);
  return reader.is(n, TK_ARROW_FN) || reader.is(n, TK_FN_EXPR);
}

/** True when `node` is an already-expanded `jsx(...)` call (or a JSX spread IIFE calling `jsx(...)`). */
function isExpandedJsxNode(reader: TirReader, id: ExprId): boolean {
  const n = unwrapExpr(reader, id);
  if (!reader.is(n, TK_CALL)) return false;
  const callee = unwrapExpr(reader, reader.readCallee(n));
  const target = reader.resolveTargetDef(callee);
  if (target === DEF_JSX || target === DEF_ELSE || target === DEF_HOST_ELEMENT || target === DEF_HOST_ELEMENT_AT || target === DEF_COMPONENT || target === DEF_COMPONENT_KEYED) return true;
  // Spread IIFE: `((__sp0, ...) => jsx(...))(spread0, ...)`
  if (reader.is(callee, TK_ARROW_FN)) {
    const fn = reader.readArrowFn(callee);
    if (fn.body !== NO_NODE) {
      if (isExpandedJsxNode(reader, fn.body)) return true;
      if (reader.is(fn.body, HK_BLOCK)) {
        const stmts = reader.readBlockStmts(fn.body);
        if (stmts.length === 1 && reader.is(stmts[0]!, HK_RETURN)) {
          const ret = reader.readReturn(stmts[0]!);
          if (ret !== NO_NODE && isExpandedJsxNode(reader, ret)) return true;
        }
      }
    }
  }
  return false;
}

/** Whether a TIR expression may read reactive state (stops at function literals and expanded JSX views). */
function isDynamicExpr(reader: TirReader, root: ExprId): boolean {
  let dyn = false;
  const walk = (n: NodeId): void => {
    if (dyn || n === NO_NODE) return;
    const k = reader.kindOf(n);
    if (k === TK_ARROW_FN || k === TK_FN_EXPR) return;
    if (k === TK_CALL && isExpandedJsxNode(reader, n)) return;
    if (
      k === TK_CALL ||
      k === TK_OPT_CALL ||
      k === HK_PROP ||
      k === TK_OPT_PROP ||
      k === HK_ELEM ||
      k === TK_OPT_ELEM ||
      k === TK_TAGGED_TEMPLATE ||
      k === TK_NEW ||
      k === TK_JSX_ELEM ||
      k === TK_JSX_FRAG
    ) {
      dyn = true;
      return;
    }
    reader.forEachChild(n, walk);
  };
  walk(root);
  return dyn;
}

/** Scan module string literals for dynamic class candidate tokens. */
function collectModuleCandidates(reader: TirReader): string[] {
  const words = new Set<string>();
  const addText = (t: string, openStart: boolean, openEnd: boolean): void => {
    const ws = t.split(/\s+/);
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i]!;
      if (w !== "" && !(i === 0 && openStart) && !(i === ws.length - 1 && openEnd)) words.add(w);
    }
  };
  const walk = (n: NodeId): void => {
    if (n === NO_NODE) return;
    const k = reader.kindOf(n);
    if (k === HK_LIT_STR) {
      addText(reader.readStr(n), false, false);
      return;
    }
    if (k === TK_NO_SUB_TEMPLATE) {
      addText(reader.readNoSubTemplate(n), false, false);
      return;
    }
    if (k === TK_TEMPLATE) {
      const parts = reader.readTemplateParts(n);
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!;
        if (reader.is(p, HK_LIT_STR)) {
          addText(reader.readStr(p), i > 0, i < parts.length - 1);
        } else {
          walk(p);
        }
      }
      return;
    }
    reader.forEachChild(n, walk);
  };
  const roots = reader.roots();
  for (let i = 0; i < roots.length; i++) walk(roots[i]!);
  return [...words];
}

function emitContribution(ctx: TirMacroContext, key: string, c: Contribution): void {
  ctx.emitCollection("lapis", key, JSON.stringify(c));
}

function emitUse(ctx: TirMacroContext, feature: UseContribution["feature"]): void {
  emitContribution(ctx, "use:" + feature, { kind: "use", feature });
}

function emitModuleCandidates(ctx: TirMacroContext): void {
  const seg = segmentTokenOf(ctx);
  const mod = ctx.reader.moduleKey as string;
  let seen = emittedCandidateSegments.get(seg);
  if (seen !== undefined && seen.has(mod)) return;
  if (seen === undefined) {
    seen = new Set<string>();
    emittedCandidateSegments.set(seg, seen);
  }
  seen.add(mod);
  const words = collectModuleCandidates(ctx.reader);
  if (words.length > 0) {
    emitContribution(ctx, "cands:" + mod, { kind: "candidates", words });
  }
}

// ---- Validation helpers ----

function validateStyleLiteral(ctx: TirMacroContext, validator: MacroValidator, literalText: string, at: NodeId): boolean {
  try {
    validator.register(reg => { reg.styleOf(literalText); reg.checkLiteral(literalText); });
  } catch (err) {
    ctx.reportError(at, messageOf(err));
    return false;
  }
  const file = ctx.reader.moduleKey, column = ctx.reader.posOf(at);
  const requireTarget = (target: "native" | "web", token: string, message: string): void => {
    emitContribution(ctx, `req:${target}:${file}:${column}:${token}`, { kind: "requires", target, file, line: 0, column, message });
  };
  for (const token of literalText.split(/\s+/)) {
    if (!token) continue;
    const msg = webDiagnostic(validator.reg, token);
    if (msg !== undefined) requireTarget("native", token, msg);
  }
  for (const w of validator.reg.webOnly(literalText))
    requireTarget("web", w.className, `class '${w.className}' (${w.property}) is Web-only: ${w.reason}`);
  return true;
}

function validateClassExpr(ctx: TirMacroContext, validator: MacroValidator, expr: ExprId): void {
  const { reader } = ctx;
  const n = unwrapExpr(reader, expr);
  const str = readStringLiteral(reader, n);
  if (str !== undefined) {
    if (validateStyleLiteral(ctx, validator, str, n)) {
      emitContribution(ctx, "class:" + str, { kind: "class", literal: str });
    }
    return;
  }
  const k = reader.kindOf(n);
  if (k === TK_TEMPLATE) {
    ctx.reportError(n, dynamicClassMessage);
    return;
  }
  if (ctx.project.dev && k === HK_BINARY && reader.readBinary(n).op === BOP_ADD) {
    ctx.reportWarning(n, "A dynamically assembled class can be missing in release. Enumerate complete tokens in string literals, e.g. active ? 'bg-blue-500' : 'bg-red-500'.");
    return;
  }
  if (k === HK_COND) {
    const cv = reader.readCond(n);
    validateClassExpr(ctx, validator, cv.whenTrue);
    validateClassExpr(ctx, validator, cv.whenFalse);
    return;
  }
  if (k === HK_LOGICAL) {
    const lv = reader.readBinary(n);
    if (lv.op === LOP_OR || lv.op === LOP_NULLISH) validateClassExpr(ctx, validator, lv.left);
    if (lv.op === LOP_AND || lv.op === LOP_OR || lv.op === LOP_NULLISH) validateClassExpr(ctx, validator, lv.right);
    return;
  }
  if (k === HK_ARRAY_LIT) {
    const elems = reader.readArrayElems(n);
    for (let i = 0; i < elems.length; i++) {
      const e = elems[i]!;
      validateClassExpr(ctx, validator, reader.is(e, TK_SPREAD) ? reader.readSpread(e) : e);
    }
    return;
  }
  if (k === HK_OBJECT_LIT) {
    ctx.reportError(n, "class takes a string or an array of strings (ClassValue); the object form is not supported");
  }
}

function validateIconLiteral(ctx: TirMacroContext, validator: MacroValidator, name: string, at: NodeId): boolean {
  try {
    validator.icons.idOf(name);
    return true;
  } catch (err) {
    ctx.reportError(at, messageOf(err));
    return false;
  }
}

// Utilities that only act on a flex container: on an element without `flex` they do nothing (the native layout, like CSS, lays the
// children out as a block), which used to be a silent vertical stack.
const FLEX_ONLY = /^(flex-row|flex-row-reverse|flex-col|flex-col-reverse|flex-wrap|flex-wrap-reverse|flex-nowrap|justify-[a-z-]+|items-[a-z-]+|content-[a-z-]+)$/;
// Elements that are flex containers without a `flex` class (a <Scroll> lays its content out along `horizontal`).
const IMPLICIT_FLEX = new Set<string>(["scroll"]);

/**
 * Shape checks of a static class literal on one element: flex-only utilities need `flex` (or `inline-flex`) on the same element,
 * and `placeholder:<utility>` belongs to <Input> / <TextArea> (the host applies it while the placeholder is shown); the utilities
 * behind it are registered as classes so the host can look them up at run time.
 */
function checkClassLiteralShape(ctx: TirMacroContext, literal: string, kind: string | undefined, at: NodeId): boolean {
  let flexy = kind !== undefined && IMPLICIT_FLEX.has(kind);
  let flexOnly: string | undefined;
  const placeholderUtils: string[] = [];
  for (const token of literal.split(/\s+/)) {
    if (token === "") continue;
    const parts = splitVariants(token);
    const util = parts[parts.length - 1]!;
    if (parts.includes("placeholder")) {
      if (kind !== "input" && kind !== "textarea") {
        ctx.reportError(at, `class '${token}': placeholder: styles an <Input> or <TextArea> placeholder, not a <${kind ?? "component"}>`);
        return false;
      }
      placeholderUtils.push(util);
      continue;
    }
    if (util === "flex" || util === "inline-flex") flexy = true;
    else if (flexOnly === undefined && FLEX_ONLY.test(util)) flexOnly = token;
  }
  if (!flexy && flexOnly !== undefined && kind !== undefined) {
    ctx.reportError(at, `class '${flexOnly}' only applies to a flex container: add 'flex' to the same class literal (without it the children are laid out as a block and stack vertically)`);
    return false;
  }
  if (placeholderUtils.length > 0) {
    const base = literal.split(/\s+/).filter((t) => t !== "" && !splitVariants(t).includes("placeholder")).join(" ");
    if (base !== "") emitContribution(ctx, "class:" + base, { kind: "class", literal: base });
    emitContribution(ctx, "class:" + placeholderUtils.join(" "), { kind: "class", literal: placeholderUtils.join(" ") });
    emitContribution(ctx, "cands:placeholder:" + ctx.reader.moduleKey + ":" + ctx.reader.posOf(at), {
      kind: "candidates",
      words: [...base.split(" "), ...placeholderUtils].filter((w) => w !== ""),
    });
  }
  return true;
}

/** The string literal members of a type (a literal or a union of literals), or undefined when any member is not one. */
function stringLiteralMembers(ctx: TirMacroContext, ty: LocalTypeId, out: Set<string>, depth = 0): boolean {
  const e = ctx.types.getType(ty);
  if (e === undefined || depth > 8) return false;
  if (e.tag === TY_LIT) {
    const lit = e.lit;
    if (lit === undefined || lit.kind !== LIT_STRING || typeof lit.value !== "string") return false;
    out.add(lit.value);
    return true;
  }
  if (e.tag === TY_UNION) {
    const members = (e.members ?? []) as readonly LocalTypeId[];
    for (let i = 0; i < members.length; i++) if (ctx.types.getType(members[i]!)?.tag !== TY_UNDEFINED && !stringLiteralMembers(ctx, members[i]!, out, depth + 1)) return false;
    return members.length > 0;
  }
  return false;
}

/** The types a source of `ty` has for `key`, through its unions. */
function typesOfKey(ctx: TirMacroContext, ty: LocalTypeId, key: string): LocalTypeId[] {
  const e = ctx.types.getType(ty);
  if (e === undefined || e.tag === TY_UNDEFINED || e.tag === TY_NULL) return [];
  if (e.tag === TY_UNION) return e.members.flatMap((m) => typesOfKey(ctx, m, key));
  const prop = propTypes(ctx, ty).get(key);
  return prop === undefined ? [] : [prop.type];
}

/**
 * A dynamic `<Icon name={expr}>` (or a `name` from a spread): the program-wide icon set comes from the static type of `expr` (a literal or a union of
 * string literals, wherever the value is computed, in this module or another), and each member is a collection entry that
 * finalize registers. A `string`-typed name cannot be resolved statically, so it is a compile-time error rather than a run
 * time "Unregistered Lucide icon".
 */
function registerDynamicIcons(ctx: TirMacroContext, validator: MacroValidator, types: readonly LocalTypeId[], at: NodeId): boolean {
  const names = new Set<string>();
  if (!types.every((ty) => stringLiteralMembers(ctx, ty, names))) {
    ctx.reportError(
      at,
      "dynamic <Icon name> must have a literal type (a union of Lucide icon names, e.g. 'star' | 'text') so every icon it can show is registered at build time; a string-typed name cannot be resolved. Give the expression such a type, or register the names with iconOf(\"name\")",
    );
    return false;
  }
  const sorted = [...names].sort();
  for (const name of sorted) if (!validateIconLiteral(ctx, validator, name, at)) return false;
  // finalize registers the members after every literal icon of the program (the program-wide set, whichever module computes the value).
  // The module's own words go first: that is the order IconIds had when this was the only source, and the trace goldens print them.
  emitUse(ctx, "dynIcons");
  emitModuleCandidates(ctx);
  emitContribution(ctx, "icons:" + ctx.reader.moduleKey + ":" + ctx.reader.posOf(at), { kind: "candidates", words: sorted });
  return true;
}

function checkKeyframesLiteral(ctx: TirMacroContext, validator: MacroValidator, value: Literal, at: NodeId): boolean {
  if (typeof value === "string") {
    if (value !== "none" && validator.reg.scales.keyframes.get(value) === undefined) {
      ctx.reportError(at, `animationName '${value}': no keyframes with this name in the theme`);
      return false;
    }
    return true;
  }
  if (typeof value === "number") {
    if (value === 0 || (Number.isInteger(value) && value >= 16)) return true;
    ctx.reportError(at, "animationName: expected keyframes");
    return false;
  }
  try {
    validator.register(reg => reg.keyframesIndex(normalizeKeyframes(value)));
    return true;
  } catch (err) {
    ctx.reportError(at, messageOf(err));
    return false;
  }
}

function registerKeyframesLiteral(ctx: TirMacroContext, validator: MacroValidator, value: Literal, at: NodeId): string | undefined {
  if (typeof value === "string") {
    if (value === "none") return undefined;
    if (validator.reg.scales.keyframes.get(value) === undefined) {
      ctx.reportError(at, `animationName '${value}': no keyframes with this name in the theme`);
      return undefined;
    }
    const name = constName("K_", "theme:" + value);
    emitContribution(ctx, "kf:" + name, { kind: "keyframes", name, value });
    return name;
  }
  if (typeof value === "number") {
    if (value === 0 || (Number.isInteger(value) && value >= 16)) return undefined;
    ctx.reportError(at, "animationName: expected keyframes");
    return undefined;
  }
  let frames;
  try {
    frames = normalizeKeyframes(value);
  } catch (err) {
    ctx.reportError(at, messageOf(err));
    return undefined;
  }
  const name = constName("K_", "frames:" + JSON.stringify(frames));
  emitContribution(ctx, "kf:" + name, { kind: "keyframes", name, value });
  return name;
}

/** Where a prop moved off the elements went (command-ids.ts MOVED_ATTRS; an aria-* name maps to its a11y() option). */
function movedAttr(key: string): string | undefined {
  const moved = MOVED_ATTRS[key];
  if (moved !== undefined) return moved;
  if (key === "aria-disabled") return "use={[a11y({ disabled: 'focusable' })]}";
  for (const option of Object.keys(A11Y_KEYS)) if ((A11Y_KEYS as Record<string, string>)[option] === key) return `use={[a11y({ ${option} })]}`;
  return undefined;
}

function validateStyleProperty(ctx: TirMacroContext, validator: MacroValidator, name: string, expr: ExprId, at: NodeId): void {
  const entry = NAMES.get(name);
  if (entry === undefined) return;
  const value = readLiteralValue(ctx.reader, expr);
  if (value === undefined) {
    if (name === "animationName" && ctx.reader.is(unwrapExpr(ctx.reader, expr), HK_OBJECT_LIT)) {
      ctx.reportError(at, "a keyframes object must be a literal");
    }
    return;
  }
  try {
    if (entry.kind === KIND["animName"] && value !== null) {
      checkKeyframesLiteral(ctx, validator, value, at);
    } else if (entry.kind === KIND["transform"] && typeof value === "string") {
      const list = parseTransformFunctions(value);
      if (typeof list === "string") {
        ctx.reportError(at, "style.transform: " + list);
        return;
      }
      for (const [key, argument] of list) {
        const item = NAMES.get(key)!;
        parseValue(item.kind, item.flags, undefined, argument);
      }
    } else if (entry.kind === KIND["transform"] && Array.isArray(value)) {
      for (const part of value as readonly Literal[]) {
        const keys = isLiteralObject(part) ? Object.keys(part) : [];
        const first = keys[0], key = first === undefined ? undefined : transformName(first);
        if (keys.length !== 1 || first === undefined || key === undefined) {
          ctx.reportError(at, `transform: '${String(first)}' is not supported`);
          return;
        }
        const item = NAMES.get(key)!;
        parseValue(item.kind, item.flags, undefined, isLiteralObject(part) ? part[first] : undefined);
      }
    } else if (entry.kind === KIND["clip"]) {
      if (name === "clipRule" && value !== "nonzero" && value !== "evenodd") ctx.reportError(at, "style.clipRule: expected 'nonzero' or 'evenodd'");
      else if (name === "clipPath" && typeof value !== "string") ctx.reportError(at, "style.clipPath: expected path data");
    } else if (entry.kind === KIND["flex"]) {
      flexValues(value);
    } else if (entry.kind === KIND["easing"]) {
      easingValues(entry.flags, value);
    } else if (entry.kind !== KIND["transform"] && entry.kind !== KIND["clip"]) {
      parseValue(
        entry.kind,
        entry.flags,
        ENUMS[PROPS[entry.props[0]!]![0]],
        value,
        (terms: number[]): number => validator.register(reg => reg.calcIndex(terms)),
        (v: Literal): number => {
          checkKeyframesLiteral(ctx, validator, v, at);
          return 0;
        },
      );
    }
  } catch (err) {
    ctx.reportError(at, "style." + name + ": " + messageOf(err));
  }
}

// ---- 1. Decorators (@tracked / @cached / @batched) live in ./macro/decorators.ts ----

// ---- 2. JSX Lowering (TK_JSX_ELEM / TK_JSX_FRAG) ----

// Materialize only when JSX needs an object (HTML props or a style literal shadowed by a spread).
function buildPropsObject(ctx: TirMacroContext, entries: Map<string, PropSlot>): ExprId {
  const { editor } = ctx;
  const members: MacroObjectMember[] = [], types: ObjectMemberInput<LocalTypeId>[] = [];
  for (const [name, slot] of entries) {
    const type = memberType(ctx, slot.expr, undefined);
    types.push({ name, type: type !== NO_TYPE ? type : editor.internPrimitiveType(TY_UNKNOWN), flags: MEM_NONE });
    members.push(slot.fn ? { name, value: slot.expr } : { name, get: slot.expr });
  }
  return editor.object(editor.internObjectType({ members: types }), members);
}

function lowerJsxChildren(ctx: TirMacroContext, rawChildren: readonly ExprId[], childTy: LocalTypeId, component = false): PropSlot | undefined {
  const { reader, editor } = ctx;
  const lowered: PropSlot[] = [];
  let hasRender = false;
  for (const child of rawChildren) {
    if (reader.is(child, HK_LIT_STR) && reader.readStr(child) === "") continue;
    const fn = isFunctionLiteral(reader, child);
    const dynamic = !fn && isDynamicExpr(reader, child);
    const render = component && (dynamic || rawChildren.length > 1) && (fn || hasRenderFunction(ctx, child));
    hasRender ||= render;
    const expr = dynamic && !render ? dynamicChild(ctx, child, childTy) : child;
    lowered.push({ expr, fn });
  }
  if (lowered.length === 0) return undefined;
  if (lowered.length === 1) return lowered[0]!;
  // A render function beside <Else> is a tuple member outside the Child union.
  const arrTy = hasRender
    ? editor.internTupleType(lowered.map(s => ({ kind: TUP_REQ, type: reader.typeOf(s.expr) })))
    : editor.internArrayType(childTy, false);
  const arrExpr = editor.arrayLit(arrTy, lowered.map((s) => s.expr));
  return { expr: arrExpr, fn: false };
}

// Keep the lexical site separate from the runtime instance key and the
// compatibility check. Only unkeyed tags use a local structural position.
function declarationKey(ctx: TirMacroContext): ExprId {
  const d = ctx.declaration!;
  return ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING),
    d.jsxKeyed === false ? JSON.stringify([d.moduleKey, d.parent, d.name, d.target, d.ordinal])
      : JSON.stringify([d.moduleKey, d.parent, d.name, d.target]));
}

/** Dev identity of a component site (undefined: none) and whether its written key joins it. */
function componentIdentity(ctx: TirMacroContext, hasKey: boolean): { declaration: ExprId | undefined; keyed: boolean } {
  const declaration = ctx.declaration;
  if (!ctx.project.dev || !declaration?.target) return { declaration: undefined, keyed: false };
  if (declaration.jsxKeyed === true) return hasKey ? { declaration: declarationKey(ctx), keyed: true } : { declaration: undefined, keyed: false };
  return { declaration: declaration.ambiguous ? undefined : declarationKey(ctx), keyed: false };
}

// (`lith dev --inspect` only): an intrinsic element carries a closure written at its JSX position. Lapis
// creates the element inside it, so the inspector reads that frame's function location as the exact creation site
// (debug info converts it to the 0-based UTF-16 line and column like every other function).
// Anchor literal classes at the quote and dynamic classes at the attribute name. This stays stable
// across multiline expressions and reactive updates without evaluating the expression a second time.
function elementSites(ctx: TirMacroContext, classAt: NodeId): { site: ExprId; classSite: ExprId } {
  const { editor } = ctx;
  const voidTy = editor.internPrimitiveType(TY_VOID);
  const makeTy = editor.internFuncType([{ params: [], returnType: voidTy }]);
  const siteFnTy = editor.internFuncType([{ params: [{ name: "make", type: makeTy }], returnType: voidTy }]);
  const closure = (): ExprId => editor.closure(siteFnTy, ["make"], (param) => editor.call(voidTy, param(0), []));
  const site = closure();
  const classSite = classAt === NO_NODE ? closure() : editor.withOrigin(classAt, closure);
  return { site, classSite };
}

// Evaluate the later getter once and keep the earlier source lazy, including when the result is null.
function coalesceDefined(ctx: TirMacroContext, value: ExprId, fallback: ExprId, result: LocalTypeId): ExprId {
  const { editor, reader } = ctx;
  const fn = editor.internFuncType([{ params: [{ name: "value", type: reader.typeOf(value) }], returnType: result }]);
  const choose = editor.closure(fn, ["value"], (param) => {
    const defined = editor.binary(editor.internPrimitiveType(TY_BOOLEAN), BOP_NE, param(0), editor.litUndef(editor.internPrimitiveType(TY_UNDEFINED)));
    return editor.cond(result, defined, param(0), fallback);
  });
  return editor.call(result, choose, [value]);
}

function expandJsxFragment(ctx: TirMacroContext): void {
  const { reader, editor } = ctx;
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const siteTy = reader.typeOf(ctx.site) !== NO_TYPE ? reader.typeOf(ctx.site) : unknownTy;
  const children = reader.readJsxChildren(ctx.site);
  checkStructuralChildren(ctx, children, (n) => isExpandedJsxNode(reader, n));
  checkControlChildren(ctx, undefined, [], children);
  const entries = new Map<string, PropSlot>();
  const childSlot = lowerJsxChildren(ctx, children, siteTy);
  if (childSlot !== undefined) entries.set("children", childSlot);

  const fragBind = editor.importValue(DEF_FRAGMENT);
  const fragTy = reader.getBind(fragBind).typeId;
  const fragIdent = editor.ident(fragTy !== NO_TYPE ? fragTy : unknownTy, fragBind, editor.internStr("Fragment"));
  const call = lowerComponent(ctx, { tag: fragIdent, typeArgs: [], props: entries, result: siteTy, declaration: undefined, keyed: false });
  if (call !== undefined) editor.replaceSiteWith(call);
}

function expandJsxElement(ctx: TirMacroContext, validator: MacroValidator): void {
  const { reader, editor } = ctx;
  const view = reader.readJsxElement(ctx.site);
  checkStructuralChildren(ctx, view.children, (n) => isExpandedJsxNode(reader, n));
  checkHandlerAttrs(ctx, view.attrs);
  checkControlChildren(ctx, reader.is(view.tag, HK_LIT_STR) ? undefined : reader.resolveTargetDef(view.tag), view.attrs, view.children);
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const strTy = editor.internPrimitiveType(TY_STRING);
  const boolTy = editor.internPrimitiveType(TY_BOOLEAN);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const undefTy = editor.internPrimitiveType(TY_UNDEFINED);
  const nullTy = editor.internPrimitiveType(TY_NULL);
  const siteTy = reader.typeOf(ctx.site) !== NO_TYPE ? reader.typeOf(ctx.site) : unknownTy;

  // Determine tag kind
  let intrinsicKind: string | undefined;
  let htmlTag: string | undefined;
  let themeProvider = false;
  if (reader.is(view.tag, HK_LIT_STR)) {
    htmlTag = reader.readStr(view.tag);
  } else {
    const tagDef = reader.resolveTargetDef(view.tag);
    if (tagDef !== undefined) {
      intrinsicKind = BUILTIN_ELEMENT_DEFS.get(tagDef);
    } else if (reader.is(view.tag, HK_PROP)) {
      const pv = reader.readProp(view.tag);
      if (pv.name === "Provider") {
        const objDef = reader.resolveTargetDef(pv.object);
        if (objDef === "@lapisui/core:src/styling/theme.ts#Theme") themeProvider = true;
      }
    }
  }

  const intrinsic = intrinsicKind !== undefined;
  const kindAttrs = intrinsicKind !== undefined ? (ELEMENT_ATTRS[intrinsicKind as keyof typeof ELEMENT_ATTRS] ?? []) : [];

  // Keep the same prelude when the first class is added or the last one removed.
  if (ctx.project.dev) emitUse(ctx, "dynClass");
  if (intrinsicKind === "image") emitUse(ctx, "images");

  // A spread forwards the closed key set of its source's type (destructure-spread.ts)
  const spreadExprs: ExprId[] = [];
  const spreadTypes: LocalTypeId[] = [];
  const spreadInfos: SpreadSource[] = [];
  for (let i = 0; i < view.attrs.length; i++) {
    const attr = view.attrs[i]!;
    if (reader.is(attr, TK_JSX_SPREAD)) {
      if (htmlTag !== undefined) {
        ctx.reportError(attr, "spreads are not supported on html elements");
        return;
      }
      const sp = reader.readJsxSpread(attr);
      spreadExprs.push(sp);
      const spTy = reader.typeOf(sp);
      spreadTypes.push(spTy !== NO_TYPE ? spTy : unknownTy);
      const info = analyzeSpread(ctx, spTy !== NO_TYPE ? spTy : unknownTy, attr);
      if (info === undefined) return;
      spreadInfos.push(info);
    }
  }
  const allowedKeys = new Set<string>([...COMMON_ATTRS, ...kindAttrs, "children", "partAttributes"]);
  // a component takes the keys its selected overload's props type declares
  let resolvedParams: readonly LocalTypeId[] | undefined;
  let targetKeys: ReadonlySet<string> | undefined;
  if (!intrinsic && htmlTag === undefined) {
    const members = new Map<string, { type: LocalTypeId; flags: number }>();
    const explicitKeys = new Set<string>();
    let spCursor = 0;
    for (const attr of view.attrs) {
      if (reader.is(attr, TK_JSX_SPREAD)) {
        const info = spreadInfos[spCursor++]!, opt = info.hasUndef || info.hasNull ? MEM_OPTIONAL : MEM_NONE;
        for (const [k, kt] of info.keys) {
          const prev = members.get(k);
          members.set(k, { type: prev ? editor.internUnionType([prev.type, kt]) : kt, flags: prev ? prev.flags & opt : opt });
        }
      } else if (reader.is(attr, TK_JSX_ATTR)) {
        const av = reader.readJsxAttr(attr), vt = av.value !== NO_NODE ? reader.typeOf(av.value) : boolTy;
        explicitKeys.add(av.name);
        members.set(av.name, { type: vt !== NO_TYPE ? vt : unknownTy, flags: MEM_NONE });
      }
    }
    if (view.children.some((c) => !(reader.is(c, HK_LIT_STR) && reader.readStr(c) === ""))) {
      explicitKeys.add("children");
      members.set("children", { type: siteTy, flags: MEM_NONE });
    }
    const suppliedTy = editor.internObjectType({ members: [...members].map(([name, m]) => ({ name, type: m.type, flags: m.flags })) });
    resolvedParams = componentParams(ctx, view.tag, view.typeArgs, { type: suppliedTy, explicitKeys });
    if (spreadExprs.length > 0) {
      const propsTy = resolvedParams?.[0];
      // a union of props types (Accordion's single | multiple) takes the keys of every member, not only the common ones
      const entry = propsTy === undefined ? undefined : ctx.types.getType(propsTy);
      if (entry !== undefined && entry.tag !== TY_UNKNOWN) {
        const keys = new Set<string>();
        for (const member of entry.tag === TY_UNION ? entry.members : [propsTy!]) for (const key of propTypes(ctx, member).keys()) keys.add(key);
        targetKeys = keys;
      }
    }
  }

  const buildJsxCall = (getSpreadParam: ((idx: number) => ExprId) | undefined): ExprId | undefined => {
    const entries = new Map<string, PropSlot>();
    const htmlEntries: ExprId[] = [];
    // A built-in element's explicit data-* / aria-* attributes (source order) and its pending style literal (lowered
    // per property unless a later spread overrides `style`, which needs the literal as an object)
    const html: { key: string; expr: ExprId; guard?: ExprId | undefined }[] = [];
    const setHtml = (key: string, expr: ExprId, guard?: ExprId): void => {
      const at = html.findIndex((h) => h.key === key);
      if (at < 0) html.push({ key, expr, guard });
      else html[at] = { key, expr, guard };
    };
    let pendingStyle: { members: StyleLiteralMember[]; materialize: () => ExprId } | undefined;
    let spreadCursor = 0;
    let classAt: NodeId = NO_NODE;

    for (let i = 0; i < view.attrs.length; i++) {
      const attr = view.attrs[i]!;
      if (reader.is(attr, TK_JSX_SPREAD)) {
        const spIdx = spreadCursor++;
        const info = spreadInfos[spIdx]!;
        const nullable = info.hasUndef || info.hasNull;
        const src = (): ExprId => getSpreadParam!(spIdx);
        const notNull = (): ExprId => {
          const neUndef = (): ExprId => editor.binary(boolTy, BOP_NE, src(), editor.litUndef(undefTy));
          const neNull = (): ExprId => editor.binary(boolTy, BOP_NE, src(), editor.litNull(nullTy));
          return info.hasUndef && info.hasNull ? editor.logical(boolTy, LOP_AND, neUndef(), neNull())
            : info.hasNull ? neNull() : neUndef();
        };
        const nonNullSrc = (): ExprId => nullable ? editor.typeAssert(info.nonNullType, ASSERT_AS, src()) : src();
        for (const [key, keyTy] of info.keys) {
          const htmlKey = intrinsic && key.startsWith("data-") && !COMMON_ATTRS.includes(key);
          if (intrinsic ? !allowedKeys.has(key) && !htmlKey : targetKeys !== undefined && !targetKeys.has(key)) continue;
          // What finalize registers for a written `class` / `name`, unless one written after the spread takes its place
          if ((key === "class" || key === "name" && intrinsicKind === "icon") && !view.attrs.slice(i + 1).some((a) => reader.is(a, TK_JSX_ATTR) && reader.readJsxAttr(a).name === key)) {
            if (key === "name") { if (!registerDynamicIcons(ctx, validator, typesOfKey(ctx, spreadTypes[spIdx]!, key), attr)) return undefined; }
            else {
              if (!ctx.project.dev) emitUse(ctx, "dynClass");
              emitModuleCandidates(ctx);
            }
          }
          const rawProp = (): ExprId => editor.prop(keyTy, nonNullSrc(), editor.internStr(key));
          const readTy = nullable ? editor.internUnionType([keyTy, undefTy]) : keyTy;
          const read = (): ExprId => nullable ? editor.cond(readTy, notNull(), rawProp(), editor.litUndef(undefTy)) : rawProp();
          const has = (): ExprId => {
            const inExpr = editor.binary(boolTy, BOP_IN, editor.litStr(strTy, key), nonNullSrc());
            return nullable ? editor.logical(boolTy, LOP_AND, notNull(), inExpr) : inExpr;
          };
          if (htmlKey) {
            const prev = html.find((h) => h.key === key);
            if (prev === undefined) setHtml(key, rawProp(), has());
            else setHtml(key, editor.cond(editor.internUnionType([keyTy, reader.typeOf(prev.expr)]), has(), rawProp(), prev.expr),
              prev.guard === undefined ? undefined : editor.logical(boolTy, LOP_OR, has(), prev.guard));
            continue;
          }
          const prev = entries.get(key);
          if (prev === undefined) {
            entries.set(key, { expr: intrinsic ? rawProp() : read(), fn: false, guard: intrinsic ? has() : undefined });
            continue;
          }
          let prevExpr = prev.expr;
          if (prevExpr === NO_NODE && pendingStyle !== undefined) { prevExpr = pendingStyle.materialize(); pendingStyle = undefined; }
          const ty = editor.internUnionType([keyTy, reader.typeOf(prevExpr)]);
          if (intrinsic) {
            // Built-in element: the later spread wins when it has the key ('k' in src).
            entries.set(key, {
              expr: editor.cond(ty, has(), rawProp(), prevExpr),
              fn: false,
              guard: prev.guard === undefined ? undefined : editor.logical(boolTy, LOP_OR, has(), prev.guard),
            });
          } else {
            // Component: static lowered props objects define getters for every declared optional prop, so a spread only overrides when defined.
            entries.set(key, { expr: coalesceDefined(ctx, read(), prevExpr, ty), fn: false });
          }
        }
        continue;
      }

      if (!reader.is(attr, TK_JSX_ATTR)) continue;
      const av = reader.readJsxAttr(attr);
      const key = av.name;

      // Theme.Provider check
      if (themeProvider && key === "value" && av.value !== NO_NODE && reader.is(unwrapExpr(reader, av.value), HK_OBJECT_LIT)) {
        const props = reader.readObjectProps(unwrapExpr(reader, av.value));
        for (let p = 0; p < props.length; p++) {
          const propNode = props[p]!;
          if (reader.is(propNode, HK_OBJ_PROP) || reader.is(propNode, TK_OBJ_SHORTHAND)) {
            if (reader.readObjProp(propNode).key === "colorScheme") {
              ctx.reportError(propNode, "Theme.Provider: colorScheme is app-wide; call Theme.setColorScheme('light' | 'dark' | 'system') at the app root");
              return undefined;
            }
          }
        }
      }

      // aria-* on a component: TS does not check hyphenated JSX names, so a moved accessibility prop would vanish silently.
      // The Layer-0 BaseProps keys (aria-label, aria-hidden) are in COMMON_ATTRS and pass through normally.
      if (!intrinsic && htmlTag === undefined && key.startsWith("aria-") && !COMMON_ATTRS.includes(key)) {
        ctx.reportError(attr, `${key} is not a prop: use ${movedAttr(key) ?? "use={[a11y({ … })]}"}`);
        return undefined;
      }
      // Validate intrinsic attribute allowlist; the props moved to attachments get a directed message
      if (intrinsic && !key.startsWith("data-") && !COMMON_ATTRS.includes(key) && !kindAttrs.includes(key)) {
        const moved = movedAttr(key);
        ctx.reportError(attr, moved === undefined ? `Unsupported attribute ${key} on <${intrinsicKind}>` : `${key} is not an element prop: use ${moved}`);
        return undefined;
      }

      let valExpr: ExprId = av.value !== NO_NODE ? av.value : editor.litBool(boolTy, true);
      let valFn = av.value !== NO_NODE && isFunctionLiteral(reader, av.value);
      const litStr = av.value !== NO_NODE ? readStringLiteral(reader, av.value) : undefined;

      if (key === "class") {
        if (!ctx.project.dev) emitUse(ctx, "dynClass");
        if (litStr !== undefined) {
          if (!validateStyleLiteral(ctx, validator, litStr, attr)) return undefined;
          if (!checkClassLiteralShape(ctx, litStr, intrinsicKind, attr)) return undefined;
          emitContribution(ctx, "class:" + litStr, { kind: "class", literal: litStr });
          // A component joins what it is given to classes of its own: the joined string is no literal of the program, so each word is needed.
          if (!intrinsic && htmlTag === undefined) emitContribution(ctx, "cands:class:" + litStr, { kind: "candidates", words: litStr.split(/\s+/).filter(w => w !== "") });
          classAt = av.value;
        } else if (av.value !== NO_NODE) {
          classAt = attr;
          validateClassExpr(ctx, validator, av.value);
          emitModuleCandidates(ctx);
        }
      }

      if (key === "src" && intrinsicKind === "image" && litStr !== undefined && /^https?:/i.test(litStr)) {
        ctx.reportError(
          attr,
          "<Image src> is a network URL (" + litStr + "): Image does not load network URLs. It takes a data: URL, a local asset, a Blob or an ImageLoader. Fetch the bytes yourself and pass the Blob",
        );
        return undefined;
      }

      if (key === "name" && intrinsicKind === "icon") {
        if (litStr === undefined) {
          if (av.value === NO_NODE || !registerDynamicIcons(ctx, validator, [reader.typeOf(av.value)], attr)) return undefined;
        } else {
          if (!validateIconLiteral(ctx, validator, litStr, attr)) return undefined;
          emitContribution(ctx, "icon:" + litStr, { kind: "icon", icon: litStr });
        }
      }

      if (key === "style" && intrinsic) {
        emitUse(ctx, "styleTable");
        if (litStr !== undefined) {
          ctx.reportError(attr, "style must be an object, not a string");
          return undefined;
        }
        const styleExpr = unwrapExpr(reader, valExpr);
        if (reader.is(styleExpr, HK_OBJECT_LIT)) {
          const props = reader.readObjectProps(styleExpr);
          const literal: StyleLiteralMember[] = [];
          for (let p = 0; p < props.length; p++) {
            const propNode = props[p]!;
            if (!reader.is(propNode, HK_OBJ_PROP) && !reader.is(propNode, TK_OBJ_SHORTHAND)) {
              ctx.reportError(attr, "style literals require named properties; spreads and computed keys are unsupported");
              return undefined;
            }
            const pv = reader.readObjProp(propNode);
            const propName = pv.key;
            if (ANIMATION_NAMES.includes(propName)) {
              ctx.reportError(attr, "style." + propName + ": " + String(ANIMATION_HINT[propName]));
              return undefined;
            }
            if (!NAMES.has(propName)) {
              ctx.reportError(attr, "unknown style property '" + propName + "'");
              return undefined;
            }
            validateStyleProperty(ctx, validator, propName, pv.value, attr);
            let fieldVal = pv.value;
            if (propName === "animationName") {
              const lit = readLiteralValue(reader, pv.value);
              if (lit !== undefined && lit !== null && lit !== "none") {
                const kfName = registerKeyframesLiteral(ctx, validator, lit, attr);
                if (kfName !== undefined) {
                  fieldVal = editor.callDef(DEF_KEYFRAME_ID_OF, [editor.litStr(strTy, kfName)], [], numTy);
                }
              }
            }
            literal.push({ name: propName, value: fieldVal, dynamic: isDynamicExpr(reader, fieldVal) });
          }
          pendingStyle = { members: literal, materialize: () => {
            const slots = new Map<string, PropSlot>();
            for (const m of literal) slots.set(m.name, { expr: m.value, fn: false });
            return buildPropsObject(ctx, slots);
          }};
          entries.set(key, { expr: NO_NODE as ExprId, fn: false });
          continue;
        }
      }

      if (intrinsic && key.startsWith("data-") && !COMMON_ATTRS.includes(key)) {
        setHtml(key, valExpr);
        continue;
      }
      if (htmlTag !== undefined && !COMMON_ATTRS.includes(key)) {
        const getterFnTy = editor.internFuncType([{ params: [], returnType: unknownTy }]);
        const getter = editor.closure(getterFnTy, [], () => valExpr);
        const tupleTy = editor.internTupleType([
          { kind: TUP_REQ, type: strTy },
          { kind: TUP_REQ, type: getterFnTy },
        ], true);
        htmlEntries.push(editor.arrayLit(tupleTy, [editor.litStr(strTy, key), getter]));
      } else {
        entries.set(key, { expr: valExpr, fn: valFn });
      }
    }

    if (htmlEntries.length > 0) {
      const htmlArrTy = editor.internArrayType(unknownTy, true);
      entries.set("htmlAttributes", { expr: editor.arrayLit(htmlArrTy, htmlEntries), fn: false });
    }

    // Children validation & lowering
    if ((intrinsicKind === "icon" || intrinsicKind === "image") && view.children.length > 0) {
      for (let i = 0; i < view.children.length; i++) {
        const c = view.children[i]!;
        if (!reader.is(c, HK_LIT_STR) || reader.readStr(c).trim() !== "") {
          ctx.reportError(ctx.site, `<${intrinsicKind}> has no children`);
          return undefined;
        }
      }
    }
    const childSlot = lowerJsxChildren(ctx, view.children, siteTy, !intrinsic && htmlTag === undefined);
    if (childSlot !== undefined) entries.set("children", childSlot);
    if (intrinsicKind !== undefined) {
      const inspect = ctx.project.dev && ctx.project.inspect === true;
      const style = entries.get("style")?.expr === NO_NODE ? pendingStyle?.members : undefined;
      return lowerElement(ctx, {
        kind: intrinsicKind, entries, html, style, children: entries.get("children")?.expr, result: siteTy,
        dynamic: (e) => isDynamicExpr(reader, e), literal: (e) => readStringLiteral(reader, e),
        sites: inspect ? elementSites(ctx, classAt) : undefined,
      });
    }

    // A component (may be generic like Show<T> / For<T>, or Context.Provider) is called directly
    if (htmlTag === undefined) {
      return lowerComponent(ctx, { tag: view.tag, typeArgs: view.typeArgs, props: entries, result: siteTy, params: resolvedParams, ...componentIdentity(ctx, entries.has("key")) });
    }
    const propsObj = buildPropsObject(ctx, entries);
    return editor.callDef(DEF_JSX, [editor.litStr(strTy, "html:" + htmlTag), propsObj], [], siteTy);
  };

  // a spread of a binding that is not reassigned reads it where needed; any other source is evaluated once, in source order (IIFE)
  const stable = (e: ExprId): boolean => {
    if (!reader.is(e, TK_IDENT)) return false;
    const binding = reader.readIdent(e).binding;
    const kind = reader.getBind(binding).kindAndFlags & 0xff;
    if (kind === BIND_CONST || kind === BIND_IMPORT) return true;
    return kind === BIND_PARAM && !isBindingReassigned(ctx, binding);
  };
  if (spreadExprs.every(stable)) {
    const idents = spreadExprs.map((e) => reader.readIdent(e));
    const call = buildJsxCall((i) => editor.ident(spreadTypes[i]!, idents[i]!.binding, idents[i]!.nameId));
    if (call !== undefined) editor.replaceSiteWith(call);
    return;
  }
  const params = spreadTypes.map((type,i) => ({ name: `__sp${i}`, type }));
  const iifeTy = editor.internFuncType([{ params, returnType: siteTy }]);
  let failed = false;
  const iife = editor.closure(iifeTy, params.map(p => p.name), (param) => {
    const call = buildJsxCall(param);
    if (call === undefined) {
      failed = true;
      return editor.litUndef(siteTy);
    }
    return call;
  });
  if (!failed) {
    editor.replaceSiteWith(editor.call(siteTy, iife, spreadExprs));
  }
}

// ---- 3. Call triggers: cls / styleOf / iconOf / keyframes / derive / compositorFn ----

function expandCall(ctx: TirMacroContext, validator: MacroValidator): void {
  const { reader, editor } = ctx;
  const callee = unwrapExpr(reader, reader.readCallee(ctx.site));
  const defKey = reader.resolveTargetDef(callee);
  if (defKey === undefined) return;

  const args = reader.readCallArgs(ctx.site);
  const strTy = editor.internPrimitiveType(TY_STRING);
  const numTy = editor.internPrimitiveType(TY_NUMBER);

  if (defKey === macroKeys.variants) {
    try {
      const literal = args.length === 1 ? readLiteralValue(reader, args[0]!) : undefined;
      // Extends names a recipe of the installed @lapisui/kit manifest (read, and so a build input, only then)
      const input = resolveLiteral(literal as Recipe, () => manifestRecipes((ctx.project as MacroProject & ResourceReader).resolveText?.(recipeSpecifier, posixJoin(ctx.project.dir, "_"))?.text));
      const recipe = compileRecipe(input);
      for (const literal of recipe.fragments) {
        if (!validateStyleLiteral(ctx, validator, literal, ctx.site)) return;
        emitContribution(ctx, "class:" + literal, {kind:"class", literal});
      }
      emitUse(ctx, "dynClass");
      emitModuleCandidates(ctx);
      const factory = macroKeys.recipeFromJSON as DefKey;
      const encoded = JSON.stringify({recipe, multi:input.slots !== undefined, strict:ctx.project.dev});
      editor.replaceSiteWith(editor.callDef(factory, [editor.litStr(strTy, encoded)], [reader.typeOf(ctx.site)], reader.typeOf(ctx.site)));
    } catch (err) { ctx.reportError(ctx.site, messageOf(err)); }
    return;
  }
  if (defKey === macroKeys.cls) {
    emitUse(ctx, "dynClass");
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      validateClassExpr(ctx, validator, reader.is(a, TK_SPREAD) ? reader.readSpread(a) : a);
    }
    emitModuleCandidates(ctx);
    editor.replaceNode(ctx.site, ctx.site);
    return;
  }

  if (defKey === macroKeys.styleOf) {
    const lit = args.length === 1 && args[0] !== undefined ? readStringLiteral(reader, args[0]) : undefined;
    if (lit === undefined) {
      ctx.reportError(ctx.site, "styleOf takes one string literal");
      return;
    }
    if (!validateStyleLiteral(ctx, validator, lit, ctx.site)) return;
    const name = constName("S_", lit);
    emitUse(ctx, "dynClass");
    emitContribution(ctx, "style:" + name, { kind: "style", name, literal: lit });
    editor.replaceSiteWith(editor.callDef(DEF_CLASS_STYLE, [editor.litStr(strTy, lit)], [], numTy));
    return;
  }

  if (defKey === macroKeys.iconOf) {
    const lit = args.length === 1 && args[0] !== undefined ? readStringLiteral(reader, args[0]) : undefined;
    if (lit === undefined) {
      ctx.reportError(ctx.site, "iconOf takes one string literal");
      return;
    }
    if (!validateIconLiteral(ctx, validator, lit, ctx.site)) return;
    const name = constName("I_", lit.replace(/^lucide:/, ""));
    emitContribution(ctx, "icon:" + name, { kind: "icon", name, icon: lit });
    editor.replaceSiteWith(editor.callDef(DEF_ICON_ID_OF, [editor.litStr(strTy, lit)], [], numTy));
    return;
  }

  if (defKey === macroKeys.keyframes) {
    const value = args.length === 1 && args[0] !== undefined ? readLiteralValue(reader, args[0]) : undefined;
    if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) {
      ctx.reportError(ctx.site, "keyframes takes one object literal");
      return;
    }
    const name = registerKeyframesLiteral(ctx, validator, value, ctx.site);
    if (name === undefined) return;
    editor.replaceSiteWith(editor.callDef(DEF_KEYFRAME_ID_OF, [editor.litStr(strTy, name)], [], numTy));
    return;
  }

  if (defKey === macroKeys.derive) {
    expandCompositorCall(ctx, "derive");
    return;
  }

  if (defKey === macroKeys.compositorFn) {
    expandCompositorCall(ctx, "compositorFn");
    return;
  }
}

const PREPARED = {};
/** What a module with JSX gets once, before the first element of it expands. */
function prepareModule(ctx: TirMacroContext): void {
  ctx.shared(PREPARED, () => {
    lazyPropsDestructuring(ctx);
    checkModuleReactiveDx(ctx, true);
    return true;
  });
}

// ---- The macros ----

function expand(ctx: TirMacroContext): void {
  const kind = ctx.reader.kindOf(ctx.site);
  if (kind === TK_JSX_ELEM || kind === TK_JSX_FRAG) {
    prepareModule(ctx);
    if (ctx.reader.kindOf(ctx.site) !== kind) return; // it stands elsewhere now, and is found there
  }
  if (kind === TK_DECORATOR) {
    expandDecorator(ctx);
    return;
  }
  if (kind === TK_JSX_FRAG) {
    expandJsxFragment(ctx);
    return;
  }
  if (kind === TK_CALL) {
    const target = ctx.declaration?.target ?? ctx.reader.resolveTargetDef(unwrapExpr(ctx.reader, ctx.reader.readCallee(ctx.site)));
    if (target === DEF_SIGNAL) {
      const { reader, editor, site, declaration } = ctx;
      const args = reader.readCallArgs(site);
      if (ctx.project.dev && declaration?.inFunction && !declaration.ambiguous && args.length <= 2 && !args.some(arg => reader.is(arg, TK_SPREAD))) {
        const callee = reader.readCallee(site);
        // Replacing the callee makes the verifier recheck signal<T>(value). A fresh literal's writable fields can be
        // narrower than T, or omit optional keys. Record the conversion the checker accepted only where subtyping needs it.
        const value = args[0], valueTy = reader.readCallTypeArgs(site)[0];
        if (value !== undefined && valueTy !== undefined && !ctx.types.isSubtypeOf(reader.typeOf(value), valueTy)) {
          editor.replaceNode(value, editor.typeAssert(valueTy, ASSERT_AS, editor.moveNode(value)));
        }
        const typeKey = editor.litStr(editor.internPrimitiveType(TY_STRING), declaration.typeKey);
        editor.replaceNode(callee, editor.callDef(DEF_SIGNAL_AT, [declarationKey(ctx), typeKey]));
      }
      return;
    }
    if (target === macroKeys.a11y) {
      expandA11yCall(ctx);
      return;
    }
    if (target === macroKeys.effect) {
      checkLifecycleCall(ctx, "effect");
      return;
    }
    if (target === macroKeys.onMount) {
      checkLifecycleCall(ctx, "onMount");
      return;
    }
  }
  const validator = validatorFor(ctx);
  if (kind === TK_JSX_ELEM) {
    expandJsxElement(ctx, validator);
    return;
  }
  if (kind === TK_CALL) {
    expandCall(ctx, validator);
  }
}

type Macro = (...args: readonly unknown[]) => unknown;
// Each stands behind the function of @lapisui/core with its name (packages/lapis/src/macros-native.ts), which has the types.
export const a11y = defineMacro<Macro>(expand);
export const batched = defineMacro<Macro>(expand);
export const cached = defineMacro<Macro>(expand);
export const cls = defineMacro<Macro>(expand);
export const compositorFn = defineMacro<Macro>(expand);
export const derive = defineMacro<Macro>(expand);
export const effect = defineMacro<Macro>(expand);
export const iconOf = defineMacro<Macro>(expand);
export const jsx = defineMacro<Macro>(expand);
export const keyframes = defineMacro<Macro>(expand);
export const onMount = defineMacro<Macro>(expand);
export const signal = defineMacro<Macro>(expand);
export const styleOf = defineMacro<Macro>(expand);
export const tracked = defineMacro<Macro>(expand);
export const variants = defineMacro<Macro>(expand);

// ---- Public finalize(ctx) entry: synthetic prelude TIR module ----

function emitNumArray(editor: TirEditor, values: readonly number[]): ExprId {
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const arrTy = editor.internArrayType(numTy, false);
  return editor.arrayLit(arrTy, values.map(value => editor.litNum(numTy, value)));
}

function emitStrArray(editor: TirEditor, values: readonly string[]): ExprId {
  const strTy = editor.internPrimitiveType(TY_STRING);
  const arrTy = editor.internArrayType(strTy, false);
  return editor.arrayLit(arrTy, values.map(value => editor.litStr(strTy, value)));
}

function emitCallStmt(editor: TirEditor, defKey: DefKey, args: readonly ExprId[]): void {
  const voidTy = editor.internPrimitiveType(TY_VOID);
  editor.appendModuleStmt(editor.exprStmt(editor.callDef(defKey, args, [], voidTy)));
}

function writeSetup(ctx: TirFinalizeContext): void {
  const { editor } = ctx;
  const opts = objectOf(ctx.options);
  const unknownClass = opts?.["unknownClass"];
  const devOpt = opts?.["dev"];
  const jit = ctx.project.dev && devOpt !== false;
  const dev = unknownClass === "warn" ? true : unknownClass === "throw" ? false : devOpt !== undefined ? Boolean(devOpt) : ctx.project.dev;
  const project: MacroProject & ResourceReader = ctx.project;
  const { themeOpt, root } = themeOptions(ctx.options, project);
  const theme = resolveThemeWithReaders(themeOpt, root, project.targetOs, file => project.readText(file),
    file => project.readAsset(file),
    // a method value keeps its receiver: compare, never test the method itself for truthiness
    project.resolveText === undefined ? undefined : (specifier, from) => project.resolveText?.(specifier, from));
  const tc = createContext(theme, ctx.packageDir);

  const contributions: Contribution[] = [];
  for (let i = 0; i < ctx.collections.length; i++) {
    const entry = ctx.collections[i]!;
    if (entry.namespace !== "lapis") continue;
    try {
      contributions.push(JSON.parse(entry.payload) as Contribution);
    } catch (err) {
      ctx.reportError(NO_NODE, `lapis finalize: invalid collection entry '${entry.key}': ${messageOf(err)}`);
      return;
    }
  }
  // A theme belongs to a package; a program of it without any interface (a test of its logic, its server) has no host to register with.
  if (contributions.length === 0 && ctx.types.lookupDecl(DEF_REGISTER_REFRESH) === undefined) return;
  if (ctx.project.dir) {
    try {
      const linked = recipeContributions(project.resolveText?.(recipeSpecifier, posixJoin(project.dir, "_"))?.text);
      for (const c of linked) if (c.kind === "class") tc.reg.checkLiteral(c.literal);
      contributions.push(...linked);
    } catch (err) { ctx.reportError(NO_NODE, messageOf(err)); return; }
  }
  if (contributions.length === 0 && theme === undefined) return;

  try {
    // Classes can reference theme keyframes before an explicit animationName.
    // Allocate IDs in collection order in both modes. Only emission is lazy in dev.
    tc.add(contributions);
  } catch (err) {
    ctx.reportError(NO_NODE, messageOf(err));
    return;
  }

  for (const req of tc.requirements) {
    if (req.target !== "native") {
      ctx.reportError(NO_NODE, `${req.file}:${req.line}:${req.column}: ${req.message}`);
      return;
    }
  }

  const reg = tc.reg;
  const iconReg = tc.iconReg;
  const strTy = editor.internPrimitiveType(TY_STRING);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const boolTy = editor.internPrimitiveType(TY_BOOLEAN);

  if (tc.used.dynIcons) {
    for (const candidate of tc.cands) {
      const name = candidate.replace(/^lucide:/, "");
      if (iconReg.load().has(name)) iconReg.idOf(name);
    }
  }

  // Compute class table and style table BEFORE reg.table() because both append to StyleRegistry.
  let classes: { names: string; ids: number[] } | undefined;
  const valid: string[] = [];
  if (tc.used.dynClass) {
    for (const c of tc.cands) {
      if (reg.isClass(c) && !reg.isWebOnly(c)) valid.push(c);
    }
    if (!jit) classes = reg.classTable(valid);
  }

  let rt: RuntimeTable | undefined;
  if (tc.used.styleTable) {
    const animNames = new Map<string, number>([["none", 0]]);
    for (const [name, kf] of reg.scales.keyframes) animNames.set(name, reg.keyframesIndex(kf));
    rt = runtimeTable(animNames);
  }

  // A single isolate can mount several scenes. Each compositor needs a fresh
  // registration of the same program, including a distinct dev StyleLookup.
  const setup: NodeId[] = [];
  const unit = editor.internPrimitiveType(TY_VOID);
  const register = (key: DefKey, args: readonly ExprId[]): void => {
    setup.push(editor.exprStmt(editor.callDef(key, args, [], unit)));
  };
  // 1. registerStyles([...])
  if (jit) {
    const factory = macroKeys.createStyleSession as DefKey;
    // Keep coverage in a patchable function, outside the initialization data.
    // Release accepts exact literals first, then individual candidate words.
    const words = new Set(valid);
    const exact = new Set<string>();
    for (const c of contributions) {
      if ((c.kind === "class" || c.kind === "style") &&
          c.literal.split(/\s+/).some(t => t !== "" && !words.has(t))) exact.add(c.literal);
    }
    const names = JSON.stringify({
      words: valid.sort(), exact: [...exact].sort(), icons: iconReg.size ? iconReg.data() : "",
      names: [...iconReg.ids.keys()], ids: [...iconReg.ids.values()],
    });
    const lookup = editor.internFuncType([{ params: [], returnType: strTy }]);
    register(DEF_STYLE_SESSION, [editor.callDef(factory, [
      editor.litStr(strTy, styleConfig(theme, reg)), editor.litStr(strTy, lithMonoData(ctx.packageDir)),
    ]), editor.closure(lookup, [], () => editor.litStr(strTy, names))]);
    register(DEF_REG_CLASS_MODE, [editor.litBool(boolTy, dev)]);
  } else {
    register(DEF_REG_STYLES, [emitNumArray(editor, reg.table())]);
  }

  // 2. registerClasses + registerClassMode + registerClassLiterals
  if (classes !== undefined) {
    register(DEF_REG_CLASSES, [editor.litStr(strTy, classes.names), emitNumArray(editor, classes.ids)]);
    register(DEF_REG_CLASS_MODE, [editor.litBool(boolTy, dev)]);
  }
  if (!jit && tc.literals.size > 0) {
    register(DEF_REG_CLASS_LITERALS, [
      emitStrArray(editor, [...tc.literals.keys()]),
      emitNumArray(editor, [...tc.literals.values()]),
    ]);
  }

  // 3. Variants & focusRing
  if (!jit && (reg.attrVariants.length > 0 || reg.stateValues.length > 0)) {
    register(DEF_REG_ATTR_VARIANTS, [emitStrArray(editor, reg.attrVariants), emitStrArray(editor, reg.stateValues)]);
  }
  if (!jit && reg.groupVariants.length > 0) {
    register(DEF_REG_GROUP_VARIANTS, [emitNumArray(editor, reg.groupTable())]);
  }
  const ring = reg.scales.colors.get("focusRing");
  if (ring !== undefined) {
    register(DEF_REG_FOCUS_RING, [
      editor.litNum(numTy, ring.light >>> 0),
      editor.litNum(numTy, (ring.dark ?? ring.light) >>> 0),
    ]);
  }

  // 4. Icons
  if (!jit && iconReg.size > 0) {
    register(DEF_REG_ICONS, [editor.litStr(strTy, iconReg.data())]);
    register(DEF_ICON_NAMES, [
      editor.litStr(strTy, [...iconReg.ids.keys()].join(" ")),
      emitNumArray(editor, [...iconReg.ids.values()]),
    ]);
  }

  // 5. Keyframes name -> id map (for keyframeIdOf("K_..."))
  const kfNames: string[] = [];
  const kfIds: number[] = [];
  for (const [name, id] of tc.constants) {
    if (name.startsWith("K_")) {
      kfNames.push(name);
      kfIds.push(id);
    }
  }
  if (kfNames.length > 0) {
    register(DEF_KEYFRAME_NAMES, [
      editor.litStr(strTy, kfNames.join(" ")),
      emitNumArray(editor, kfIds),
    ]);
  }

  // 6. Images, mono font, runtime style table, theme font families
  if (tc.used.images) {
    register(DEF_REG_IMAGES, []);
  }
  if (!jit && reg.usesMono()) {
    register(DEF_REG_FONT, [editor.litStr(strTy, lithMonoData(ctx.packageDir))]);
  }
  if (rt !== undefined) {
    register(DEF_STYLE_TABLE, [
      editor.litStr(strTy, rt.names),
      emitNumArray(editor, rt.spec),
      editor.litStr(strTy, rt.enumNames),
      emitNumArray(editor, rt.enumCodes),
    ]);
  }
  const families = fontFamilies(reg.scales);
  if (families.length > 0) {
    register(DEF_REG_FONT_FAMILIES, [editor.litStr(strTy, JSON.stringify(families))]);
  }
  if (ctx.project.dev) {
    // The setup below runs at startup only, and a hot refresh republishes nothing but the names closure (publishTables). A digest
    // of the rest in the initialization code makes an edit of it (a theme, a first image) restart the program. Keyframes that
    // classes use are not in it: the style session of the program allocates those itself.
    const boot = JSON.stringify({ config: styleConfig(theme, reg, []), ring, kfNames, kfIds, images: tc.used.images, rt, families });
    emitCallStmt(editor, DEF_REGISTER_REFRESH, [editor.litStr(strTy, hashOf(boot))]);
  }
  const init = editor.internFuncType([{ params: [], returnType: unit }]);
  emitCallStmt(editor, makeDefKey(DOM, "registerSurfaceProgram"), [
    editor.arrowFn(init, NO_DEF, editor.block(setup), []),
  ]);
}

export const finalize = defineFinalize(writeSetup);

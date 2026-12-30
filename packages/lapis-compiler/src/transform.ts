import { compileRecipe, ELEMENT_KINDS, ELEMENT_NAMES } from "@lapisui/core/compiler-contracts";
import type { Recipe } from "@lapisui/core/compiler-contracts";
import { resolveLiteral } from "./recipes.js";
export { recipeManifest, manifestRecipes } from "./recipes.js";
// Web only: parse, edit the source text by position, then erase the types. The edits record gives the source map.
// No Program or type checker, and nothing here knows the bundler (vite.ts is the plugin).
import { ast, eraseTypes, parse, shadowed, syntaxError } from "../../i18n/compiler/syntax.ts";
import { decodeEntities, jsxText } from "../../i18n/src/jsx-text.ts";
export { jsxText };
import { SourceEdits, Span } from "../../i18n/compiler/edits.ts";
import type { Piece, SourceMap } from "../../i18n/compiler/edits.ts";
import { dirname } from "#sys/path";
import { assetKind, assetConstName, describeAsset, resolveAssetSpecifier, packageDirOf } from "./assets.js";
import { createContext, type Contribution } from "./context.js";
import { TransformError } from "./errors.js";
import { LazyProps } from "./lazy-props.js";
import { controlMessages, dxMessages, dynamicClassMessage, type DxWarning } from "./dx-messages.js";
import type { Theme } from "./theme.js";
export { TransformError, CollectionError } from "./errors.js";
export { createContext, TransformContext } from "./context.js";
export type { Contribution } from "./context.js";
export { decodeMappings } from "../../i18n/compiler/edits.ts";
export type { SourceMap } from "../../i18n/compiler/edits.ts";
export const COLLECTIONS = "virtual:lapisui/styles";
export interface MacroOptions {
  runtime?: string;
  /** The module of the generated code's helpers (default @lapisui/core/compiler-runtime: recipes, the spread merges). */
  compilerRuntime?: string;
  collections?: string;
  root?: string;
  theme?: Theme;
  themeFile?: string;
  /** The installed @lapisui/kit manifest's recipes: what a recipe's `extends` names, asked for only when one extends. */
  recipes?: () => readonly Recipe[];
  /** A release build: a recipe override naming an unknown variant or slot is ignored instead of an error. */
  release?: boolean;
}
interface Input {
  file: string;
  text: string;
  resolve?: (spec: string, from: string) => string | undefined;
  options?: MacroOptions;
}
export interface TransformOutput {
  code: string;
  map: SourceMap;
  collections: Contribution[];
  deps: string[];
  warnings: { code: string; message: string; line: number; column: number }[];
}

// Bare references include control-flow render callbacks. A nested JSX
// subtree will install its own observers when mounted. `lazy`: the positions of
// the identifiers that read a destructured prop (lazy-props.ts).
export function isDynamic(n: ast.Node, lazy?: ReadonlyMap<number, unknown>): boolean {
  if (ast.isSignatureDeclaration(n) || ast.isJsxElement(n) || ast.isJsxSelfClosingElement(n) || ast.isJsxFragment(n)) return false;
  if (ast.isCallExpression(n) || ast.isPropertyAccessExpression(n) || ast.isElementAccessExpression(n) ||
      ast.isTaggedTemplateExpression(n) || ast.isNewExpression(n) || (ast.isIdentifier(n) && lazy?.has(n.pos) === true)) return true;
  return n.forEachChild(child => isDynamic(child, lazy) || undefined) === true;
}

// Moving these expressions into an accessor would give them the accessor's
// receiver, home object, arguments or new.target. Arrows inherit all four.
function needsLexicalScope(n: ast.Node): boolean {
  if (n.kind === ast.SyntaxKind.ThisKeyword || n.kind === ast.SyntaxKind.SuperKeyword ||
      (ast.isIdentifier(n) && n.text === "arguments") ||
      (ast.isMetaProperty(n) && n.keywordToken === ast.SyntaxKind.NewKeyword)) return true;
  if (ast.isFunctionExpression(n) || ast.isFunctionDeclaration(n)) return false;
  return n.forEachChild(child => needsLexicalScope(child) || undefined) === true;
}

/** Whether `n` contains an `await` or `yield` belonging to the current enclosing async/generator function. */
function hasSuspension(n: ast.Node): boolean {
  if (ast.isFunctionLikeDeclaration(n)) {
    return !ast.isArrowFunction(n) && !ast.isConstructorDeclaration(n) && n.name !== undefined && ast.isComputedPropertyName(n.name)
      ? hasSuspension(n.name.expression)
      : false;
  }
  if (ast.isTypeNode(n)) return false;
  return ast.isAwaitExpression(n) || ast.isYieldExpression(n) ||
    n.forEachChild(child => hasSuspension(child) || undefined) === true;
}

const isJsxNode = (n: ast.Node | undefined): boolean => {
  while (n && (ast.isParenthesizedExpression(n) || ast.isAsExpression(n))) n = n.expression;
  return !!n && (ast.isJsxElement(n) || ast.isJsxSelfClosingElement(n) || ast.isJsxFragment(n));
};
/** TSS0019 (same rule and message as the native macro/dx-checks.ts): a structural branch written as a child expression. */
function structuralBranch(e: ast.Expression): DxWarning | undefined {
  while (ast.isParenthesizedExpression(e) || ast.isAsExpression(e)) e = e.expression;
  if (ast.isBinaryExpression(e) && e.operatorToken.kind === ast.SyntaxKind.AmpersandAmpersandToken && isJsxNode(e.right)) return dxMessages.and;
  if (ast.isConditionalExpression(e) && (isJsxNode(e.whenTrue) || isJsxNode(e.whenFalse))) return dxMessages.cond;
  if (ast.isCallExpression(e) && ast.isPropertyAccessExpression(e.expression) && e.expression.name.text === "map") {
    const fn = e.arguments[0];
    if (fn && (ast.isArrowFunction(fn) || ast.isFunctionExpression(fn))) {
      const body = fn.body, single = ast.isBlock(body) && body.statements.length === 1 ? body.statements[0] : undefined;
      if (isJsxNode(ast.isBlock(body) ? single && ast.isReturnStatement(single) ? single.expression : undefined : body)) return dxMessages.map;
    }
  }
  return undefined;
}
/** A template literal with substitutions in a class value, through the same forms the native macro walks
 *  (conditionals, &&, ||, ??, arrays and their spreads). */
function dynamicClassTemplate(e: ast.Expression): ast.Node | undefined {
  while (ast.isParenthesizedExpression(e) || ast.isAsExpression(e) || ast.isSatisfiesExpression(e)) e = e.expression;
  if (ast.isTemplateExpression(e)) return e;
  if (ast.isConditionalExpression(e)) return dynamicClassTemplate(e.whenTrue) ?? dynamicClassTemplate(e.whenFalse);
  if (ast.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ast.SyntaxKind.AmpersandAmpersandToken) return dynamicClassTemplate(e.right);
    if (op === ast.SyntaxKind.BarBarToken || op === ast.SyntaxKind.QuestionQuestionToken) return dynamicClassTemplate(e.left) ?? dynamicClassTemplate(e.right);
  }
  if (ast.isArrayLiteralExpression(e)) for (const el of e.elements) {
    const hit = dynamicClassTemplate(ast.isSpreadElement(el) ? el.expression : el);
    if (hit) return hit;
  }
  return undefined;
}
/** TSS0020: the handler's `event.currentTarget` read in a nested function or after an `await`. */
function lateCurrentTargets(fn: ast.ArrowFunction | ast.FunctionExpression): ast.Node[] {
  const param = fn.parameters[0]?.name;
  if (!param || !ast.isIdentifier(param)) return [];
  // Evaluation order, as natively: reads after the handler's own `await`, or in a nested function, are late.
  const out: ast.Node[] = [];
  let awaited = false;
  const walk = (n: ast.Node, late: boolean): void => {
    if (ast.isSignatureDeclaration(n)) { const outer = awaited; n.forEachChild(c => walk(c, true)); awaited = outer; return; }
    if (ast.isAwaitExpression(n)) { n.forEachChild(c => walk(c, late)); awaited = true; return; }
    if (ast.isPropertyAccessExpression(n) && n.name.text === "currentTarget" && ast.isIdentifier(n.expression) && n.expression.text === param.text
        && (late || awaited)) { out.push(n); return; }
    n.forEachChild(c => walk(c, late));
  };
  walk(fn.body, false);
  return out;
}

/** One walk of a source: the class candidates, every identifier (what a generated name must avoid) and whether it parsed. */
function scan(sf: ast.SourceFile): { candidates: Contribution[]; names: Set<string>; broken: boolean } {
  const words = new Set<string>(), names = new Set<string>();
  let broken = false;
  const walk = (n: ast.Node, literals: boolean): void => {
    if (n.flags & ast.NodeFlags.ThisNodeHasError) broken = true;
    if (ast.isIdentifier(n)) names.add(n.text);
    literals &&= !ast.isImportDeclaration(n) && !ast.isExportDeclaration(n);
    if (literals && (ast.isStringLiteral(n) || ast.isTemplateLiteralToken(n))) {
      const parts = n.text.split(/\s+/);
      if (ast.isTemplateMiddle(n) || ast.isTemplateTail(n)) parts.shift();
      if (ast.isTemplateMiddle(n) || ast.isTemplateHead(n)) parts.pop();
      for (const word of parts) if (word) words.add(word);
    }
    n.forEachChild(c => walk(c, literals));
  };
  walk(sf, true);
  return { candidates: words.size ? [{kind: "candidates", words: [...words]}] : [], names, broken };
}
function parsed<T>(file: string, text: string, use: (sf: ast.SourceFile) => T): T {
  const lease = parse(file, text);
  try { return use(lease.sourceFile); } finally { lease.dispose(); }
}
export function candidateContributions({file, text}: Input): Contribution[] {
  return parsed(file, text, sf => scan(sf).candidates);
}

/** A property of a lowered element, in source order; no key: a spread. */
interface Prop { key?: Piece; get?: boolean; value: Piece; objectLiteral?: boolean }
const span = (n: ast.Node): Span => new Span(n.getStart(), n.end);
const list = (items: readonly Piece[]): Piece[] => items.flatMap((item, i) => i ? [", ", item] : [item]);
const object = (props: readonly Prop[]): Piece => props.length === 0 ? "{}" : ["{ ", list(props.map(({key, get, value}) =>
  key === undefined ? ["...", value] : get ? ["get ", key, "() { return ", value, "; }"] : [key, ": ", value])), " }"];
/** An expression where a comma would end it. */
const operand = (e: ast.Expression): Piece =>
  ast.isBinaryExpression(e) && e.operatorToken.kind === ast.SyntaxKind.CommaToken ? ["(", span(e), ")"] : span(e);
/** An arrow function's body: a leading brace would open a block. */
const arrowBody = (e: ast.Expression): Piece => e.getText().startsWith("{") ? ["(", span(e), ")"] : operand(e);

export function transform(input: Input): TransformOutput {
  return parsed(input.file, input.text, sf => lower(sf, input));
}
function lower(sf: ast.SourceFile, {file, text, resolve, options = {}}: Input): TransformOutput {
  const { candidates, names, broken } = scan(sf);
  if (broken) {
    const problem = syntaxError(file, text);
    if (problem) throw new TransformError(problem.message);
  }
  const collections: Contribution[] = [...candidates];
  const warnings: TransformOutput["warnings"] = [];
  const deps = options.themeFile ? [file, options.themeFile] : [file];
  const edits = new SourceEdits(text);
  const unique = (base: string): string => {
    for (let i = 1; ; i++) if (!names.has(`${base}_${i}`)) { names.add(`${base}_${i}`); return `${base}_${i}`; }
  };
  const rt = unique("_lapis"), factory = unique("_recipe");
  // A JSX spread stays live: mergeProps for a component, hostProps for a built-in element
  const merge = unique("_mergeProps"), hostMerge = unique("_hostProps"), restProps = unique("_restProps");
  const lazy = new LazyProps(sf, edits, unique, restProps);
  const componentChild = unique("_componentChild");
  let jsx = false, recipes = false, merges = false, hostMerges = false, componentChildren = false;
  let styles: ReturnType<typeof createContext> | undefined;
  function fail(n: ast.Node, message: string): never {
    const p = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    throw new TransformError(`${file}:${p.line + 1}:${p.character + 1}: ${message}`);
  }
  const variantNames = new Set<string>();
  const a11yNames = new Set<string>();
  const lifecycleNames = new Map<string, "effect" | "onMount">();
  // the local names of lapis's built-in elements (View → "view"): their spreads take only the element's own props
  const builtins = new Map<string, string>();
  // The local names of lapis's Show / Switch / Match / Else
  const controlNames = new Map<string, "Show" | "Switch" | "Match" | "Else">();
  for (const stmt of sf.statements) {
    if (!ast.isImportDeclaration(stmt) || !ast.isStringLiteral(stmt.moduleSpecifier)) continue;
    const mod = stmt.moduleSpecifier.text;
    if (mod !== "@lapisui/core" && mod !== "@lapisui/core/signals") continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ast.isNamedImports(bindings)) for (const spec of bindings.elements) {
      if (spec.isTypeOnly) continue;
      const imported = (spec.propertyName ?? spec.name).text;
      if (mod === "@lapisui/core") {
        if (imported === "variants") variantNames.add(spec.name.text);
        if (imported === "a11y") a11yNames.add(spec.name.text);
        if (imported === "onMount") lifecycleNames.set(spec.name.text, "onMount");
        if (imported === "Show" || imported === "Switch" || imported === "Match" || imported === "Else") controlNames.set(spec.name.text, imported);
        const k = (ELEMENT_NAMES as readonly string[]).indexOf(imported);
        if (k >= 0) builtins.set(spec.name.text, ELEMENT_KINDS[k]!);
      } else if (mod === "@lapisui/core/signals" && imported === "effect") {
        lifecycleNames.set(spec.name.text, "effect");
      }
    }
  }
  // Same code and message as the native macro (macro/dx-checks.ts).
  function dxWarn(node: ast.Node, w: DxWarning): void {
    const p = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    warnings.push({ code: w.code, message: w.message, line: p.line + 1, column: p.character + 1 });
  }
  /** As in the native macro/dx-checks.ts checkControlChildren (same messages). */
  function checkControlChildren(parent: string | undefined, attrs: ast.JsxAttributes | undefined, children: readonly ast.JsxChild[]): void {
    const control = parent === "Show" || parent === "Switch";
    if (control) for (const attr of attrs?.properties ?? []) {
      if (ast.isJsxAttribute(attr) && attr.name.getText(sf) === "fallback") fail(attr, controlMessages.retiredFallback);
    }
    const kept = children.filter(c => !(ast.isJsxText(c) && c.text.trim() === ""));
    let elses = 0;
    kept.forEach((child, i) => {
      const tagOf = ast.isJsxElement(child) ? child.openingElement.tagName : ast.isJsxSelfClosingElement(child) ? child.tagName : undefined;
      const kind = tagOf && ast.isIdentifier(tagOf) ? (!shadowed(tagOf, tagOf.text) ? controlNames.get(tagOf.text) : undefined) ?? "element" : tagOf || ast.isJsxFragment(child) ? "element" : ast.isJsxText(child) ? "text" : undefined;
      if (kind === "Else") {
        elses++;
        if (!control) fail(child, controlMessages.elseOutside);
        if (elses > 1) fail(child, controlMessages.elseRepeated);
        if (i !== kept.length - 1) fail(child, controlMessages.elseNotLast);
      } else if (parent === "Switch" && kind !== undefined && kind !== "Match") fail(child, controlMessages.switchChild);
    });
  }
  function checkLifecycleCleanup(call: ast.CallExpression, label: "effect" | "onMount"): void {
    const cb = call.arguments[0];
    if (!cb || (!ast.isArrowFunction(cb) && !ast.isFunctionExpression(cb))) return;
    const warn = (node: ast.Node, message: string): void => {
      const p = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      warnings.push({ code: "TSS0018", message, line: p.line + 1, column: p.character + 1 });
    };
    if (cb.modifiers?.some(m => m.kind === ast.SyntaxKind.AsyncKeyword)) {
      warn(cb, `'${label}(...)' ignores returned Promises; spawn async work explicitly and use 'defer(...)' for cleanup`);
      return;
    }
    const msg = `'${label}(...)' ignores its callback's return value; call 'defer(() => ...)' inside '${label}' to register cleanup`;
    if (ast.isBlock(cb.body)) {
      const scan = (node: ast.Node): void => {
        if (ast.isSignatureDeclaration(node) || ast.isClassDeclaration(node) || ast.isClassExpression(node)) return;
        if (ast.isReturnStatement(node) && node.expression) {
          const ret = node.expression;
          if (!(ast.isIdentifier(ret) && ret.text === "undefined") && !ast.isVoidExpression(ret)) {
            warn(node, msg);
          }
          return;
        }
        node.forEachChild(scan);
      };
      cb.body.forEachChild(scan);
    } else if (ast.isArrowFunction(cb.body) || ast.isFunctionExpression(cb.body)) {
      warn(cb.body, msg);
    }
  }
  function literal(n: ast.Expression): unknown {
    if (ast.isStringLiteralLikeNode(n)) return n.text;
    if (n.kind === ast.SyntaxKind.TrueKeyword || n.kind === ast.SyntaxKind.FalseKeyword) return n.kind === ast.SyntaxKind.TrueKeyword;
    if (ast.isAsExpression(n) || ast.isSatisfiesExpression(n) || ast.isParenthesizedExpression(n)) return literal(n.expression);
    if (ast.isArrayLiteralExpression(n)) return n.elements.map(literal);
    if (ast.isObjectLiteralExpression(n)) {
      const value: Record<string,unknown> = {};
      for (const prop of n.properties) {
        if (!ast.isPropertyAssignment(prop) || !(ast.isIdentifier(prop.name) || ast.isStringLiteral(prop.name)))
          return fail(prop, "variants requires literal properties");
        value[prop.name.text] = literal(prop.initializer);
      }
      return value;
    }
    return fail(n, "variants requires static literals");
  }
  function replace(n: ast.Node, pieces: Piece): void {
    edits.replace(n.getStart(sf), n.end, pieces);
  }
  const visitChildren = (n: ast.Node): void => { n.forEachChild(visit); };
  function visit(n: ast.Node): void {
    if (ast.isCallExpression(n) && ast.isIdentifier(n.expression) && !shadowed(n.expression, n.expression.text)) {
      const lifecycle = lifecycleNames.get(n.expression.text);
      if (lifecycle !== undefined) checkLifecycleCleanup(n, lifecycle);
      const only = n.arguments.length === 1 ? n.arguments[0]! : undefined;
      if (a11yNames.has(n.expression.text) && only && ast.isObjectLiteralExpression(only)) for (const prop of only.properties) {
        if (ast.isShorthandPropertyAssignment(prop)) {
          const read = lazy.reads.get(prop.name.pos), name = prop.name.getText(sf);
          if (read !== undefined && name !== "autofocus") replace(prop, ["get ", name, "() { return ", read, "; }"]);
        }
        if (!ast.isPropertyAssignment(prop)) continue;
        const name = ast.isIdentifier(prop.name) || ast.isStringLiteral(prop.name) ? prop.name.text : "";
        if (name !== "autofocus" && isDynamic(prop.initializer, lazy.reads) && !needsLexicalScope(prop.initializer) && !hasSuspension(prop.initializer))
          replace(prop, ["get ", span(prop.name), "() { return ", span(prop.initializer), "; }"]);
      }
      if (variantNames.has(n.expression.text)) {
        if (!only) fail(n, "variants takes one recipe");
        const raw = literal(only) as Recipe;
        try {
          const input = resolveLiteral(raw, options.recipes ?? (() => []));
          const recipe = compileRecipe(input);
          for (const fragment of recipe.fragments) {
            (styles ??= createContext(options.theme)).styleOf(fragment);
            collections.push({kind:"class", literal:fragment});
          }
          collections.push({kind:"use", feature:"dynClass"});
          recipes = true;
          const plan = JSON.stringify({recipe, multi:input.slots !== undefined, strict:options.release !== true});
          replace(n, [factory, "(", JSON.stringify(plan), ")"]);
          return;
        } catch (e) { fail(n, e instanceof Error ? e.message : String(e)); }
      }
    }
    const source = ast.isImportDeclaration(n) || ast.isExportDeclaration(n) ? n.moduleSpecifier
      : ast.isCallExpression(n) && n.expression.kind === ast.SyntaxKind.ImportKeyword ? n.arguments[0]
      : ast.isImportTypeNode(n) && ast.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined;
    if (source && ast.isStringLiteralLikeNode(source) && source.text === "@lapisui/core/compiler-runtime") {
      fail(source, "@lapisui/core/compiler-runtime is reserved for compiler-generated collections");
    }
    if (ast.isImportDeclaration(n)) { if (ast.isStringLiteral(n.moduleSpecifier)) assetImport(n, n.moduleSpecifier); }
    else if (ast.isJsxElement(n) || ast.isJsxSelfClosingElement(n) || ast.isJsxFragment(n)) element(n);
    else visitChildren(n);
  }
  function assetImport(n: ast.ImportDeclaration, spec: ast.StringLiteral): void {
    const type = n.attributes?.attributes.find(a => a.name.text === "type")?.value;
    // ?raw, ?url, ?init, ?worker … are Vite's own imports
    if (/[?&](raw|url|init|inline|no-inline|worker|sharedworker)\b/.test(spec.text)) return;
    const kind = assetKind(spec.text, type && ast.isStringLiteral(type) ? type.text : undefined);
    if (!kind) return;
    const clause = n.importClause;
    if (clause && (!clause.name || clause.namedBindings || clause.phaseModifier !== undefined)) fail(n, "an asset import takes one default import");
    const target = resolveAssetSpecifier(spec.text, file, resolve);
    if (!target) fail(spec, "cannot resolve the asset " + JSON.stringify(spec.text));
    const notes: string[] = [];
    try {
      const asset = describeAsset(target, kind, options.root ?? packageDirOf(dirname(file)), notes);
      const name = assetConstName(asset.path);
      collections.push({kind: "asset", name, asset});
      const pos = sf.getLineAndCharacterOfPosition(spec.getStart(sf));
      for (const message of notes) warnings.push({code: "asset-variant-size", message, line: pos.line + 1, column: pos.character + 1});
      replace(n, ["import ", clause?.name && ["{ ", name, " as ", span(clause.name), " } from "], JSON.stringify(options.collections ?? COLLECTIONS), ";"]);
    } catch (e) { fail(spec, e instanceof Error ? e.message : String(e)); }
  }
  function element(n: ast.JsxElement | ast.JsxSelfClosingElement | ast.JsxFragment): void {
    jsx = true;
    const open = ast.isJsxElement(n) ? n.openingElement : ast.isJsxFragment(n) ? undefined : n;
    const jsxChildren = ast.isJsxSelfClosingElement(n) ? [] : n.children;
    const tag = open?.tagName;
    if (tag && ast.isJsxNamespacedName(tag)) fail(tag, "unsupported JSX namespace");
    const host = tag && ast.isIdentifier(tag) && !shadowed(tag, tag.text) ? builtins.get(tag.text) : undefined;
    const html = tag && ast.isIdentifier(tag) && /^[a-z]/.test(tag.text) ? JSON.stringify(tag.text) : undefined;
    const type = !tag ? rt + ".Fragment" : html ?? span(tag);
    const props: Prop[] = [];
    const aliases: string[] = [];
    const args: Piece[] = [];
    function capture(value: Piece): string {
      const alias = unique("_prop");
      aliases.push(alias);
      args.push(value);
      return alias;
    }
    for (const attr of open?.attributes.properties ?? []) {
      if (ast.isJsxSpreadAttribute(attr)) {
        // Object spread evaluates the operand once, in source order.
        visit(attr.expression);
        let unwrapped = attr.expression;
        while (ast.isParenthesizedExpression(unwrapped) || ast.isAsExpression(unwrapped) || ast.isSatisfiesExpression(unwrapped)) {
          unwrapped = unwrapped.expression;
        }
        props.push({value: operand(attr.expression), objectLiteral: ast.isObjectLiteralExpression(unwrapped)});
        continue;
      }
      const name = attr.name.getText(sf);
      const init = attr.initializer;
      const value = init && ast.isJsxExpression(init) ? init.expression : init;
      if (/^on[A-Z]/.test(name) && value && (ast.isArrowFunction(value) || ast.isFunctionExpression(value)))
        for (const late of lateCurrentTargets(value)) dxWarn(late, dxMessages.currentTarget);
      const key: Piece = ['"', span(attr.name), '"'];
      if (name === "class") {
        if (value && ast.isStringLiteralLikeNode(value)) {
          try { (styles ??= createContext(options.theme)).styleOf(value.text); }
          catch (e) { fail(attr, e instanceof Error ? e.message : String(e)); }
          collections.push({kind: "class", literal: value.text});
        } else {
          const template = value && dynamicClassTemplate(value);
          if (template) fail(template, dynamicClassMessage);
          collections.push({kind: "use", feature: "dynClass"});
        }
      }
      if (!value) props.push({key, value: "true"});
      // A JSX attribute string has entities instead of escapes and may span lines: only a plain one is also a JS literal.
      else if (value === init && ast.isStringLiteral(value)) props.push({key, value: /[\\\r\n&]/.test(value.text) ? JSON.stringify(decodeEntities(value.text)) : span(value)});
      else {
        visit(value);
        if (!isDynamic(value, lazy.reads) || name === "key" || hasSuspension(value)) props.push({key, value: operand(value)});
        // Capture a lazy read per JSX evaluation, including in loops and
        // parameter initializers. Never snapshot a reactive field.
        else props.push({key, get: true, value: needsLexicalScope(value) ? capture(["() => ", arrowBody(value)]) + "()" : span(value)});
      }
    }
    checkControlChildren(tag && ast.isIdentifier(tag) && !shadowed(tag, tag.text) ? controlNames.get(tag.text) : undefined, open?.attributes, jsxChildren);
    const children: Prop[] = [];
    for (const child of jsxChildren) {
      if (ast.isJsxText(child)) {
        const value = jsxText(child.text);
        if (value) children.push({value: JSON.stringify(value)});
      } else if (ast.isJsxExpression(child)) {
        const e = child.expression;
        if (!e) continue;
        const branch = structuralBranch(e);
        if (branch !== undefined) dxWarn(e, branch);
        visit(e);
        if (!isDynamic(e, lazy.reads) || hasSuspension(e)) children.push({value: operand(e)});
        else if (!tag || html || host !== undefined) children.push({value: [rt, ".expression(() => ", arrowBody(e), ")"]});
        else {
          componentChildren = true;
          const read = ["() => ", arrowBody(e)];
          children.push({get: true, value: [componentChild, "(", needsLexicalScope(e) ? capture(read) : read, ")"]});
        }
      } else {
        visit(child);
        children.push({value: span(child)});
      }
    }
    // Eager siblings of a child getter, like a suspending key or spread, must run once in the enclosing scope
    // in source order, including spread reads.
    const get = children.some(c => c.get);
    const needsIife = aliases.length > 0 || (get && children.some(c => !c.get));
    const suspending = needsIife &&
      (open?.attributes.properties.some(hasSuspension) === true || jsxChildren.some(hasSuspension));
    const eager = (get && children.some(c => !c.get)) || suspending;
    if (eager) {
      // a spread is copied only when an await follows (its getters run where it is written); otherwise it stays live
      for (const prop of props) if (!prop.get) prop.value = capture(suspending && prop.key === undefined ? object([prop]) : prop.value);
    }
    if (children.length) {
      const values = children.map(c => eager && !c.get ? capture(c.value) : c.value);
      props.push({key: "children", get, value: values.length === 1 ? values[0]! : ["[", list(values), "]"]});
    }
    // A spread stays live (object spread would snapshot getters such as aria-expanded at the first render): the sources merge
    // at read time, a built-in element taking only its own props (as natively).
    let merged: Piece;
    if (props.every(prop => prop.key !== undefined)) merged = aliases.length ? ["(", object(props), ")"] : object(props);
    else if (props.length === 1 && host === undefined && props[0]!.objectLiteral) merged = props[0]!.value;
    else {
      const sources: Piece[] = [];
      let run: Prop[] = [];
      for (const prop of props) {
        if (prop.key !== undefined) { run.push(prop); continue; }
        if (run.length) sources.push(object(run));
        run = [];
        sources.push(prop.value);
      }
      if (run.length) sources.push(object(run));
      if (host !== undefined) { hostMerges = true; merged = [hostMerge, "(", list([JSON.stringify(host), ...sources]), ")"]; }
      else { merges = true; merged = [merge, "(", list(sources), ")"]; }
    }
    const propsExpr = aliases.length === 0 ? merged : ["((", list(aliases), ") => ", merged, ")(", list(args), ")"];
    replace(n, [rt, ".jsx(", type, ", ", propsExpr, ")"]);
  }
  visitChildren(sf);
  lazy.finish();
  // Nothing lowered: the source stays as written, types included.
  if (edits.edits.length === 0) return {code: text, map: edits.render({source: file}).map, collections, deps, warnings};
  const helpers = [recipes && `recipeFromJSON as ${factory}`, merges && `mergeProps as ${merge}`, hostMerges && `hostProps as ${hostMerge}`,
    lazy.rest && `restProps as ${restProps}`, componentChildren && `componentChild as ${componentChild}`].filter(Boolean);
  const from = (module: string): string => ` from ${JSON.stringify(module)};\n`;
  edits.insert(ast.getShebang(text)?.length ?? 0, [
    ast.getShebang(text) !== undefined && "\n",
    jsx && `import * as ${rt}` + from(options.runtime ?? "@lapisui/core/jsx-runtime"),
    helpers.length > 0 && `import { ${helpers.join(", ")} }` + from(options.compilerRuntime ?? "@lapisui/core/compiler-runtime"),
  ], null);
  const lowered = edits.render({source: file});
  const {code, mappings, problem} = eraseTypes(file, lowered.code);
  if (problem) throw new TransformError(`${file}: the lowered source does not parse: ${problem.message}`);
  return {code, map: lowered.through(mappings), collections, deps, warnings};
}

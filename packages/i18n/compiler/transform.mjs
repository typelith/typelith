// Syntax macro of @typelith/i18n: rewrites the call sites of @typelith/i18n/macro file by file.
//
//   t`Hello ${name}`                → __i18n.message(__i18nc.M_…, [`${name}`], [])
//   t({ message: "…", context })    → same as above (values come from `values` when message is an ICU string)
//   msg`…` / msg({ … })             → __i18n.descriptor(__i18nc.M_…, s, n, sNames, nNames)
//   t(descriptorValue)              → __i18n.translate(descriptorValue)
//   plural / select / selectOrdinal / num / date inside a placeholder of t are ICU arguments; on their own they form a message (like t).
//   <Trans>Read <Link to="/x">the docs</Link>, {name}</Trans>
//                                   → __i18n.rich(__i18n.message(__i18nc.M_…, [__i18n.plain(`${name}`)], []), [(c) => <Link to="/x">{c}</Link>])
//     msgid "Read <0>the docs</0>, {name}": elements are numbered as tags by order of appearance, translations may move the tags; the element stays at the call site and its content is replaced by the part inside the tag in the translation.
//
// M_… are constants of the collection module (__lith_macro_i18n.ts) with dense integer ids; the module has one message function table per locale (compiled from .po into TS at build time).
// The msgid is the source-language ICU sentence. Translations are checked here per call site (exact locations): missing I18N002, placeholder mismatch I18N003, incomplete plural categories I18N004,
// ICU syntax error I18N001; wrong use I18N005; t at module top level I18N006 (the locale is not chosen yet at top-level evaluation and setLocale would not refresh it; use msg).
import { ast, parse, parseProblem, each, shadowed } from './syntax.ts';
import { SourceEdits, Span, flat } from './edits.ts';
import { parseIcu, printIcu, placeholders, missingCategories, slotsOf, IcuError } from '../src/icu.ts';
import { ARGUMENT_MACROS, MessageBuilder, textNodes, messageKey, vetTranslations, evaluationOrder } from '../src/message.ts';
import { jsxText } from '../src/jsx-text.ts';
import { catalogOf, loadCatalog, ConfigError } from './config.mjs';
import { entryKey } from '../src/po.ts';

export const MACRO_MODULE = '@typelith/i18n/macro';
const MACROS = ['t', 'msg', 'plural', 'select', 'selectOrdinal', 'num', 'date', 'Trans'];

export class I18nError extends Error {}

/** Name of a collection constant: 64-bit content hash in two FNV-1a-style lanes (the same as constName of @lapisui/compiler). */
export function constName(key) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return 'M_' + a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

export { messageKey };
export { requiredCategories, missingCategories, slotsOf, placeholderProblems } from '../src/icu.ts';

/**
 * Macro expansion of one file. input: { file, text, resolve?, collections }; config: result of readConfig; options.runtime: runtime package (default @typelith/i18n).
 * Returns { code, map, collections, deps, warnings }, or undefined (the file does not use @typelith/i18n/macro).
 */
export function transformI18n(input, config, options = {}) {
  const { file, text } = input;
  if (!text.includes(MACRO_MODULE) && !(input.resolve && /from\s+["']\.[^"']*macro/.test(text))) return undefined;
  const lease = parse(file, text);
  try {
    return transformSource(input, config, options, lease.sourceFile);
  } finally {
    lease.dispose();
  }
}

function transformSource(input, config, options, sf) {
  const { file, text } = input;
  const where = (pos) => { const p = sf.getLineAndCharacterOfPosition(pos); return { line: p.line + 1, column: p.character + 1 }; };
  const posOf = (n) => (typeof n === 'number' ? n : n.getStart(sf));
  const fail = (n, code, message) => { const p = where(posOf(n)); throw new I18nError(`${file}:${p.line}:${p.column}: ${code}: ${message}`); };
  const warnings = [];
  const warn = (n, code, message) => warnings.push({ code, message, ...where(posOf(n)) });
  // Catalog problems (translation I18N001, I18N002–004): error / warning at build; with options.collect (--i18n-check) all are collected and that translation is not used.
  const collected = options.collect;
  const report = (n, code, message, severity = 'error') => {
    if (collected !== undefined) collected.push({ code, severity, message, file, ...where(posOf(n)) });
    else if (severity === 'error') fail(n, code, message);
    else warn(n, code, message);
  };

  const broken = parseProblem(sf, file, text);
  if (broken) {
    const p = where(broken.start);
    throw new I18nError(`${file}:${p.line}:${p.column}: ${broken.message}`);
  }

  // ---- Import bindings: value imports from @typelith/i18n/macro ----
  const isMacroModule = (spec) => {
    if (spec === MACRO_MODULE) return true;
    if (!input.resolve || !(spec.startsWith('.') || spec.startsWith('/'))) return false;
    const target = input.resolve(spec, file);
    return target !== undefined && target === input.resolve(MACRO_MODULE, file);
  };
  const bindings = new Map(); // local name → exported name
  const macroImports = [];
  for (const stmt of sf.statements) {
    if (!ast.isImportDeclaration(stmt) || !ast.isStringLiteral(stmt.moduleSpecifier) || !isMacroModule(stmt.moduleSpecifier.text)) continue;
    const clause = stmt.importClause;
    // import type { … }: types only, left to tsc (the macro module's .d.ts)
    if (clause && clause.phaseModifier === ast.SyntaxKind.TypeKeyword) continue;
    macroImports.push(stmt);
    if (clause?.name) fail(clause.name, 'I18N005', `${MACRO_MODULE} has no default export`);
    const nb = clause?.namedBindings;
    if (nb && !ast.isNamedImports(nb)) fail(nb, 'I18N005', `import the macros by name (import { t } from "${MACRO_MODULE}")`);
    for (const el of nb?.elements ?? []) {
      if (el.isTypeOnly) fail(el, 'I18N005', `import types from ${MACRO_MODULE} with a separate import type { … }`);
      const name = (el.propertyName ?? el.name).text;
      if (!MACROS.includes(name)) fail(el, 'I18N005', `${MACRO_MODULE} has no macro '${name}' (${MACROS.join(', ')})`);
      bindings.set(el.name.text, name);
    }
  }
  if (macroImports.length === 0) return undefined;

  const catalog = catalogOf(config, file);
  const deps = options.deps ?? new Set(); // the caller's, so that it knows them when this throws
  deps.add(file);
  const catalogs = new Map(); // locale → result of loadCatalog
  const catalogFor = (locale, site) => {
    if (catalog === undefined) fail(site, 'I18N005', `this file is outside the catalogs of lith.i18n.catalogs ("${config.catalogs}")`);
    if (!catalogs.has(locale)) {
      const f = catalog.file(locale);
      deps.add(f);
      try {
        catalogs.set(locale, loadCatalog(f));
      } catch (e) {
        if (e instanceof ConfigError) fail(site, 'I18N001', e.message);
        throw e;
      }
    }
    return catalogs.get(locale);
  };

  // New names: avoid every identifier in the file.
  const names = new Set();
  const collect = (n) => { if (ast.isIdentifier(n)) names.add(n.text); each(n, collect); };
  collect(sf);
  let serial = 0;
  const fresh = (base) => { let name; do name = base + serial++; while (names.has(name)); names.add(name); return name; };
  const rt = fresh('__i18n'), coll = fresh('__i18nc');
  const runtime = (options.runtime ?? '@typelith/i18n') + '/internal';

  const macroOf = (id) => {
    if (!ast.isIdentifier(id)) return undefined;
    const name = bindings.get(id.text);
    if (name === undefined || shadowed(id, id.text)) return undefined;
    return name;
  };
  /** A node that calls plural / select / … → macro name (undefined otherwise). */
  const argumentMacro = (e) => {
    if (!ast.isCallExpression(e)) return undefined;
    const m = macroOf(e.expression);
    return m !== undefined && ARGUMENT_MACROS.includes(m) ? m : undefined;
  };

  const edits = new SourceEdits(text);
  const newlines = (from, to) => { let n = 0; for (let i = from; i < to; i++) if (text.charCodeAt(i) === 10) n++; return n; };
  const linesOf = (pieces) => flat(pieces).reduce((n, p) => n + (p instanceof Span ? newlines(p.start, p.end) : (p.match(/\n/g) ?? []).length), 0);
  const span = (n) => new Span(n.getStart(sf), n.end);
  const contributions = [];
  const consumed = new Set(); // plural / select / … calls already handled as placeholders

  // ---- Template → ICU nodes + placeholder values (MessageBuilder of src/message.ts; here we only read the checker AST and cut value source spans) ----
  /**
   * values: name → { node, text?: expression piece, number?: expression piece, isDate? }.
   * Names: identifier x and member a.b.x are {x} (the same source text is the same value); other expressions are numbered {0}, {1} … by appearance (like lingui).
   */
  const isLiteral = (e) => ast.isStringLiteral(e) || ast.isNumericLiteral(e) || ast.isNoSubstitutionTemplateLiteral(e);
  // Two placeholders are one value only when they are the same chain of names (as lith-macro.ts exprSig): `it.next().value`
  // twice runs twice.
  const chain = (e) => {
    while (ast.isParenthesizedExpression(e) || ast.isAsExpression(e) || ast.isNonNullExpression(e) || ast.isSatisfiesExpression(e)) e = e.expression;
    if (ast.isIdentifier(e)) return e.text;
    if (e.kind === ast.SyntaxKind.ThisKeyword) return 'this';
    const object = ast.isPropertyAccessExpression(e) ? chain(e.expression) : undefined;
    return object === undefined ? undefined : `${object}.${e.name.text}`;
  };
  const builder = ({ plain = false } = {}) => new MessageBuilder({
    fail,
    unwrap: (e) => e,
    argumentMacro,
    callArgs: (call) => call.arguments,
    isSpread: (e) => ast.isSpreadElement(e),
    nameOf: (e) => {
      const name = ast.isIdentifier(e) ? e.text : ast.isPropertyAccessExpression(e) && ast.isIdentifier(e.name) ? e.name.text : undefined;
      return name === undefined ? undefined : { name, sig: chain(e) ?? `#${e.pos}` };
    },
    isLiteral,
    literalParts: (n) => {
      if (ast.isStringLiteral(n) || ast.isNoSubstitutionTemplateLiteral(n)) return [{ text: n.text }];
      if (!ast.isTemplateExpression(n)) return undefined;
      return [{ text: n.head.text }, ...n.templateSpans.flatMap((p) => [{ text: '', expr: p.expression }, { text: p.literal.text }])];
    },
    forms: (call, kind) => {
      const obj = call.arguments[1];
      if (!obj || !ast.isObjectLiteralExpression(obj)) fail(call, 'I18N005', `${kind}(value, { … }) needs an object literal of forms`);
      return { obj, props: obj.properties };
    },
    formEntry: (p, kind) => {
      if (!ast.isPropertyAssignment(p)) fail(p, 'I18N005', `${kind} forms are written as key: "text"`);
      let key;
      if (ast.isIdentifier(p.name) || ast.isStringLiteral(p.name)) key = p.name.text;
      else if (ast.isNumericLiteral(p.name)) key = '=' + p.name.text;
      else fail(p.name, 'I18N005', `${kind} form keys are names, numbers or "=N"`);
      return { key, at: p.name, value: p.initializer };
    },
    styleArg: (call) => {
      const a = call.arguments[1];
      return a === undefined ? undefined : { at: a, value: ast.isStringLiteral(a) ? a.text : undefined };
    },
    // Text values inside <Trans> must not carry the tag mark characters (plain replaces them).
    textValue: (e) => (plain ? [rt, '.plain(`${', span(e), '}`)'] : ['`${', span(e), '}`']),
    numberValue: (e, isDate) => (isDate ? [rt, '.time(', span(e), ')'] : [span(e)]),
    usedAsPlaceholder: (e) => consumed.add(e),
  });

  // ---- Call sites ----
  const insideFunction = (n) => {
    for (let p = n.parent; p && !ast.isSourceFile(p); p = p.parent) {
      if (ast.isFunctionDeclaration(p) || ast.isFunctionExpression(p) || ast.isArrowFunction(p) || ast.isMethodDeclaration(p) || ast.isConstructorDeclaration(p) || ast.isGetAccessorDeclaration(p) || ast.isSetAccessorDeclaration(p)) return true;
      // Initializers of instance fields are evaluated at construction.
      if (ast.isPropertyDeclaration(p) && !(ast.getCombinedModifierFlags(p) & ast.ModifierFlags.Static)) return true;
    }
    return false;
  };

  /** One message: check, register the collection entry, generate the call. */
  const emit = (site, kind, nodes, values, { context, comment, deferred = false, icuNode, elements, braces = false } = {}) => {
    if (kind === 't' && !insideFunction(site)) fail(site, 'I18N006', 'this t runs once when the module is loaded, before a locale is chosen, and setLocale does not re-run it: use msg`…` here and translate(…) where the text is shown');
    const id = printIcu(nodes);
    if (id === '') fail(site, 'I18N005', 'empty message');
    // The source message itself: plural categories (source language).
    for (const { missing } of missingCategories(nodes, config.sourceLocale)) fail(icuNode ?? site, 'I18N004', `the plural needs the ${config.sourceLocale} categories ${missing.join(', ')}`);
    const slots = slotsOf(nodes);
    if (catalog === undefined) fail(site, 'I18N005', `this file is outside the catalogs of lith.i18n.catalogs ("${config.catalogs}")`);
    const key = messageKey(catalog.name, context, id);
    const poName = (locale) => catalog.name.replace('{locale}', locale);
    const translations = vetTranslations(nodes, config.locales, config.sourceLocale, (locale) => catalogFor(locale, site).entries.get(entryKey(context, id)), (pr) => {
      const at = `${poName(pr.locale)}:${pr.entry?.line}`;
      if (pr.code === 'I18N002') {
        const what = `no ${pr.locale} translation of ${JSON.stringify(id)}${context !== undefined ? ` (context ${JSON.stringify(context)})` : ''} in ${poName(pr.locale)}${pr.entry?.fuzzy ? ' (the entry is fuzzy)' : ''}`;
        if (config.missing !== 'source') report(site, 'I18N002', what, config.missing === 'error' ? 'error' : 'warning');
      } else if (pr.code === 'I18N001') report(site, 'I18N001', `${at}: the ${pr.locale} translation is not a valid ICU message: ${pr.detail} (at offset ${pr.offset} of ${JSON.stringify(pr.entry.str)})`);
      else if (pr.code === 'I18N003') report(site, 'I18N003', `${at}: the ${pr.locale} translation does not match the placeholders: ${pr.detail}`);
      else report(site, 'I18N004', `${at}: a plural in the ${pr.locale} translation lacks the categories ${pr.detail}`);
    });
    const p = where(posOf(site));
    contributions.push({ kind: 'message', key, catalog: catalog.name, context, comment, id, slots, translations, file, line: p.line });
    // Arguments: { pieces, pos (order of the placeholder expression in the source; -1 for constants), type }
    const arg = (name, which) => {
      const v = values.get(name);
      const pieces = which === 's' ? v?.text : v?.number;
      if (pieces !== undefined) {
        // Literals take no part in ordering; a bare identifier (not date) is only a read and takes part only if another argument has side effects (see below).
        const e = v.node;
        const literal = isLiteral(e);
        const read = !literal && !v.isDate && ast.isIdentifier(e);
        const order = which === 's' ? v.textOrder : v.numberOrder;
        return { pieces, pos: literal ? -1 : order, read, type: which === 's' ? 'string' : 'number', node: e };
      }
      if (deferred) return { pieces: [which === 's' ? JSON.stringify(`{${name}}`) : 'NaN'], pos: -1, type: '' };
      return fail(site, 'I18N005', `no value for {${name}}`);
    };
    const sArgs = slots.s.map((name) => arg(name, 's'));
    const nArgs = slots.n.map((name) => arg(name, 'n'));
    const list = (items) => ['[', items.flatMap((x, i) => (i ? [', ', x] : [x])), ']'];
    const head = kind === 'msg' ? `${rt}.descriptor(` : `${rt}.message(`;
    // Evaluation order as in the source: when "s first, n second" would break source order (text and number placeholders interleaved), evaluate every value into a parameter in source order
    // (an immediately invoked arrow function evaluates arguments left to right), then build the two arrays.
    // Pure reads (identifiers) commute, so no wrapper; once an argument may write (call, assignment …), identifier reads must follow source order too.
    const all = [...sArgs, ...nArgs];
    const order = evaluationOrder(all.map((a) => a.pos), all.map((a) => a.read === true));
    let pieces;
    if (order === undefined) {
      pieces = [head, coll, '.', constName(key), ', ', list(sArgs.map((a) => a.pieces)), ', ', list(nArgs.map((a) => a.pieces))];
    } else {
      const sorted = order.map((i) => all[i]);
      const ref = (a) => (a.param ?? a.pieces);
      for (const a of sorted) {
        const param = fresh('__v');
        const uses = all.filter((b) => b.pos === a.pos);
        if (uses.length === 1) { a.param = param; continue; }
        // The same expression used both as text and as number (or date): evaluate once; both spellings come from the parameter.
        const [text, number] = uses;
        const from = (pieces) => pieces.map((p) => (p instanceof Span ? param : p));
        const bound = { type: number.pieces.length > 1 ? 'number | Date' : 'number', pieces: [span(a.node)], param };
        text.pieces = from(text.pieces);
        number.pieces = from(number.pieces);
        sorted[sorted.indexOf(a)] = bound;
      }
      pieces = [
        '((', sorted.map((a) => `${a.param}: ${a.type}`).join(', '), ') => ', head, coll, '.', constName(key), ', ',
        list(sArgs.map(ref)), ', ', list(nArgs.map(ref)),
      ];
      if (kind === 'msg') pieces.push(', ', JSON.stringify(slots.s), ', ', JSON.stringify(slots.n));
      pieces.push('))(', sorted.flatMap((a, i) => (i ? [', ', a.pieces] : [a.pieces])));
    }
    if (kind === 'msg' && order === undefined) pieces.push(', ', JSON.stringify(slots.s), ', ', JSON.stringify(slots.n));
    // <Trans>: rich splits into children by tags (braces are added at a JSX child position); tail holds the closing parentheses.
    let tail = [')'];
    if (elements !== undefined) {
      pieces.unshift(braces ? '{' : '', `${rt}.rich(`);
      pieces.push('), [', elements.flatMap((x, i) => (i ? [', ', x] : [x])));
      tail = ['], (value: string | readonly import("@lapisui/core").Child[]) => value)', braces ? '}' : ''];
    }
    // Same line count: add as many newlines as the replaced text had (before the last closing parenthesis).
    const pad = newlines(site.getStart(sf), site.end) - linesOf(pieces);
    pieces.push(pad > 0 ? '\n'.repeat(pad) : '', tail);
    edits.replace(site.getStart(sf), site.end, pieces);
  };

  const descriptorSite = (call, kind) => {
    const obj = call.arguments[0];
    let message, context, comment, valuesObj;
    for (const p of obj.properties) {
      if (!ast.isPropertyAssignment(p) || !(ast.isIdentifier(p.name) || ast.isStringLiteral(p.name))) fail(p, 'I18N005', `${kind}({ … }) takes message, context, comment and values written out`);
      const k = p.name.text;
      if (k === 'message') message = p.initializer;
      else if (k === 'context' || k === 'comment') {
        if (!ast.isStringLiteral(p.initializer) && !ast.isNoSubstitutionTemplateLiteral(p.initializer)) fail(p.initializer, 'I18N005', `${k} must be a string literal`);
        if (k === 'context') context = p.initializer.text; else comment = p.initializer.text;
      } else if (k === 'values') {
        if (!ast.isObjectLiteralExpression(p.initializer)) fail(p.initializer, 'I18N005', 'values must be an object literal');
        valuesObj = p.initializer;
      } else fail(p.name, 'I18N005', `${kind}({ … }) has no property '${k}' (message, context, comment, values)`);
    }
    if (message === undefined) fail(obj, 'I18N005', `${kind}({ … }) needs a message`);
    const b = builder();
    let nodes;
    if (ast.isStringLiteral(message)) {
      // ICU string: placeholder values come from values (msg may leave them to the values of translate)
      try {
        nodes = parseIcu(message.text);
      } catch (e) {
        if (!(e instanceof IcuError)) throw e;
        fail(message.getStart(sf) + 1 + e.offset, 'I18N001', `not a valid ICU message: ${e.message}`);
      }
      const uses = placeholders(nodes);
      for (const p of valuesObj?.properties ?? []) {
        let name, e;
        if (ast.isShorthandPropertyAssignment(p)) { name = p.name.text; e = p.name; }
        else if (ast.isPropertyAssignment(p) && (ast.isIdentifier(p.name) || ast.isStringLiteral(p.name) || ast.isNumericLiteral(p.name))) { name = p.name.text; e = p.initializer; }
        else fail(p, 'I18N005', 'values are written as name: value');
        b.descriptorValue(name, e, p, uses.get(name));
      }
    } else {
      if (valuesObj !== undefined) fail(valuesObj, 'I18N005', 'values go with an ICU string message; a template literal message takes its values from ${…}');
      nodes = b.literal(message, false);
    }
    emit(call, kind, nodes, b.values, { context, comment, deferred: kind === 'msg', icuNode: message });
  };

  // ---- <Trans> ----
  const stringAttr = (a, what) => {
    const init = a.initializer;
    const e = init && ast.isJsxExpression(init) ? init.expression : init;
    if (!e || !(ast.isStringLiteral(e) || ast.isNoSubstitutionTemplateLiteral(e))) fail(a, 'I18N005', `${what} must be a string literal`);
    return e.text;
  };
  /** What a <Trans> value can be seen, from the source alone, to show as "[object Object]" or "false". */
  const notText = (e) => {
    if (ast.isJsxElement(e) || ast.isJsxSelfClosingElement(e) || ast.isJsxFragment(e)) return 'an element';
    if (e.kind === ast.SyntaxKind.TrueKeyword || e.kind === ast.SyntaxKind.FalseKeyword) return 'a boolean';
    if (ast.isPrefixUnaryExpression(e) && e.operator === ast.SyntaxKind.ExclamationToken) return 'a boolean';
    if (ast.isParenthesizedExpression(e)) return notText(e.expression);
    if (ast.isConditionalExpression(e)) return notText(e.whenTrue) ?? notText(e.whenFalse);
    if (!ast.isBinaryExpression(e)) return undefined;
    const op = e.operatorToken.kind, K = ast.SyntaxKind;
    if ([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.InKeyword, K.InstanceOfKeyword].includes(op)) return 'a boolean';
    // `show && x` is `show` itself when it is false
    if (op === K.AmpersandAmpersandToken) return 'a boolean or its right side';
    if (op === K.BarBarToken || op === K.QuestionQuestionToken) return notText(e.left) ?? notText(e.right);
    return undefined;
  };
  const transSite = (el) => {
    if (!ast.isJsxElement(el)) fail(el, 'I18N005', '<Trans> needs content: <Trans>text</Trans>');
    if (!insideFunction(el)) fail(el, 'I18N006', '<Trans> at the top level runs once when the module is loaded: use it inside a component');
    let context, comment;
    for (const a of el.openingElement.attributes.properties) {
      if (!ast.isJsxAttribute(a) || !ast.isIdentifier(a.name) || (a.name.text !== 'context' && a.name.text !== 'comment')) fail(a, 'I18N005', '<Trans> takes only the attributes context and comment');
      if (a.name.text === 'context') context = stringAttr(a, 'context');
      else comment = stringAttr(a, 'comment');
    }
    const b = builder({ plain: true });
    const elements = [];
    const children = (list) => {
      const out = [];
      for (const c of list) {
        if (ast.isJsxText(c)) out.push(...textNodes(jsxText(c.text), false));
        else if (ast.isJsxExpression(c)) {
          const e = c.expression;
          if (!e) continue;
          if (ast.isStringLiteral(e) || ast.isNoSubstitutionTemplateLiteral(e)) { out.push(...textNodes(e.text, false)); continue; }
          const what = notText(e);
          if (what !== undefined) fail(e, 'I18N005', `<Trans> puts {…} into the message as text, and this is ${what}: write an element as a child of <Trans> and a condition outside it`);
          out.push(...b.placeholder(e, false));
          visit(e);
        } else if (ast.isJsxFragment(c)) out.push(...children(c.children));
        else if (ast.isJsxElement(c) || ast.isJsxSelfClosingElement(c)) {
          const open = ast.isJsxElement(c) ? c.openingElement : c;
          if (macroOf(open.tagName) === 'Trans') fail(c, 'I18N005', '<Trans> cannot be nested in another <Trans>');
          const index = elements.length;
          const param = fresh('__c');
          elements.push(undefined);
          // Element attributes may contain call sites (t`…`).
          each(open.attributes, visit);
          if (ast.isJsxSelfClosingElement(c)) {
            elements[index] = ['(', param, `: import("@lapisui/core").Child) => `, span(c)];
            out.push({ type: 'tag', index, children: null });
          } else {
            elements[index] = ['(', param, `: import("@lapisui/core").Child) => `, span(c.openingElement), '{', param, '}', span(c.closingElement)];
            out.push({ type: 'tag', index, children: children(c.children) });
          }
        } else fail(c, 'I18N005', 'unexpected content in <Trans>');
      }
      return out;
    };
    const nodes = children(el.children);
    const parent = el.parent;
    const braces = ast.isJsxElement(parent) || ast.isJsxFragment(parent);
    emit(el, 't', nodes, b.values, { context, comment, elements, braces });
  };

  // Inner call sites are registered first (t`… ${t`…`} …`: the outer placeholder refers to the rewritten inner text).
  const visit = (n) => {
    if (ast.isImportDeclaration(n)) return;
    if ((ast.isJsxElement(n) || ast.isJsxSelfClosingElement(n)) && macroOf((ast.isJsxElement(n) ? n.openingElement : n).tagName) === 'Trans') {
      transSite(n);
      return;
    }
    if (ast.isTaggedTemplateExpression(n)) {
      const m = macroOf(n.tag);
      if (m === 't' || m === 'msg') {
        const b = builder();
        const nodes = b.literal(n.template, false);
        each(n.template, visit);
        emit(n, m, nodes, b.values);
        return;
      }
    }
    if (ast.isCallExpression(n)) {
      const m = macroOf(n.expression);
      if (m !== undefined) {
        if (consumed.has(n)) {
          // plural etc. already handled as placeholders: their arguments (values and ${…} in branches) may still hold call sites
          for (const a of n.arguments) visit(a);
          return;
        }
        if (m === 't' || m === 'msg') {
          if (n.arguments.length !== 1) fail(n, 'I18N005', `${m} takes a template (${m}\`…\`) or one descriptor`);
          const a = n.arguments[0];
          if (ast.isObjectLiteralExpression(a)) {
            each(a, visit);
            descriptorSite(n, m);
            return;
          }
          if (m === 'msg') fail(a, 'I18N005', 'msg takes a template (msg`…`) or a descriptor object literal');
          if (!insideFunction(n)) fail(n, 'I18N006', 't(descriptor) at the top level runs once when the module is loaded: call it where the text is shown');
          // t(descriptor value): translated at run time
          visit(a);
          edits.replace(n.getStart(sf), a.getStart(sf), [rt, '.translate(']);
          return;
        }
        // A plural / select / … on its own forms a message.
        const b = builder();
        const nodes = b.placeholder(n, false);
        for (const a of n.arguments) visit(a);
        emit(n, 't', nodes, b.values);
        return;
      }
    }
    if (ast.isIdentifier(n)) {
      // Not a reference to this binding: member names, property / method names, JSX attribute names, destructured property names, names in types.
      const p = n.parent;
      if ((ast.isPropertyAccessExpression(p) && p.name === n) || (ast.isPropertyAssignment(p) && p.name === n) || ((ast.isMethodDeclaration(p) || ast.isPropertyDeclaration(p) || ast.isGetAccessorDeclaration(p) || ast.isSetAccessorDeclaration(p) || p.kind === ast.SyntaxKind.PropertySignature || p.kind === ast.SyntaxKind.MethodSignature) && p.name === n) || ast.isJsxAttribute(p) || (ast.isBindingElement(p) && p.propertyName === n) || ast.isQualifiedName(p) || ast.isTypeReferenceNode(p)) return;
      const m = macroOf(n);
      if (m !== undefined) fail(n, 'I18N005', `${m} from ${MACRO_MODULE} is a macro: ${m === 't' || m === 'msg' ? `use it as a tag (${m}\`…\`) or call it with a descriptor` : `call it (${m}(…)) inside t\`…\` or on its own`}`);
      return;
    }
    each(n, visit);
  };
  for (const stmt of sf.statements) visit(stmt);

  // ---- Imports: remove the macro imports (keeping line count), add the runtime and collection module imports (on the line of the first statement) ----
  for (const stmt of macroImports) edits.replace(stmt.getStart(sf), stmt.end, '\n'.repeat(newlines(stmt.getStart(sf), stmt.end)));
  // The collection module is always imported: it registers the catalogs at startup (files that only use translate need it too).
  const first = sf.statements[0];
  edits.insert(first ? first.getStart(sf) : 0, `import * as ${rt} from ${JSON.stringify(runtime)}; import * as ${coll} from ${JSON.stringify(input.collections)}; `, null);
  const { code, map } = edits.render({ source: file, file });
  return { code, map, collections: contributions, deps: [...deps], warnings };
}

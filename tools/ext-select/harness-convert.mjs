import { arrayEdits, matchEdits } from './annotations.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from '../lib/typescript.mjs';
import { expandTypedArrayHarness, typedArrayAssertHarness } from './typedarray.mjs';

const HARNESS_DIR = join(import.meta.dirname, 'harness');
const BUILTIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'Test262Error']);
const INCLUDE_FILES = {
  'compareArray.js': null, // part of assert.ts
  'assert.js': null,
  'sta.js': null,
  'doneprintHandle.js': 'done-print-handle.ts',
  'asyncHelpers.js': 'async-helpers.ts',
  'promiseHelper.js': 'promise-helper.ts',
  'nans.js': 'nans.ts',
  'decimalToHexString.js': 'decimal-to-hex-string.ts',
  'tcoHelper.js': 'tco-helper.ts',
  'testTypedArray.js': null, // statically specialized before the ordinary rewrites
};

// ---- source rewrites ----------------------------------------------------------------------------
const isFunctionScope = (n) =>
  ts.isSourceFile(n) || ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);

function enclosingFunctionScope(n) {
  for (let p = n.parent; p; p = p.parent) if (isFunctionScope(p)) return p;
  return null;
}

/** Node whose extent a `let` in place of this var declaration list would be scoped to. */
function letScopeOf(list) {
  const p = list.parent;
  if (ts.isForStatement(p) || ts.isForOfStatement(p) || ts.isForInStatement(p)) return p;
  for (let q = p.parent; q; q = q.parent) {
    if (ts.isBlock(q) || ts.isSourceFile(q) || ts.isCaseBlock(q) || ts.isModuleBlock(q)) return q;
    if (isFunctionScope(q)) return q;
  }
  return p.getSourceFile();
}

function bindingNames(name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else for (const el of name.elements) if (el.name) /* not a hole */ bindingNames(el.name, out);
  return out;
}

function paramNames(fn) {
  const out = new Set();
  if (!ts.isSourceFile(fn)) for (const p of fn.parameters ?? []) for (const n of bindingNames(p.name)) out.add(n);
  return out;
}

function isReference(id) {
  const p = id.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === id) return false;
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  if (ts.isVariableDeclaration(p) && p.name === id) return false;
  if (ts.isBindingElement(p) && p.name === id) return false;
  if ((ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isFunctionExpression(p) || ts.isParameterDeclaration(p)) && p.name === id) return false;
  return true;
}

function isInside(node, container) {
  return node.pos >= container.pos && node.end <= container.end;
}

function crossesFunction(node, scope) {
  for (let p = node.parent; p && p !== scope; p = p.parent) if (isFunctionScope(p)) return true;
  return false;
}

let last = {};
/** The tree of a case. The passes over one case follow each other, so the last tree is kept: a parse is a trip to the child. */
export function parseCase(text) {
  if (last.text !== text) last = { text, tree: ts.parse('t.js', text, ts.ScriptKind.JS) };
  return last.tree;
}

function rewriteSource(body, notes, includes) {
  // pass 1: harness call sites and `new Object()`
  const sf = parseCase(body);
  const edits = [];
  const matchers = new Set();
  const visit = (n) => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee) && callee.text === 'assert') {
        edits.push({ start: callee.getStart(sf), end: callee.end, text: 'assert.isTrue' });
        notes.add('assert(...) -> assert.isTrue(...)');
      } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'assert' &&
        (callee.name.text === 'throws' || callee.name.text === 'throwsAsync')) {
        if (callee.name.text === 'throwsAsync') {
          edits.push({ start: callee.getStart(sf), end: callee.end, text: 'assertThrowsAsync' });
          notes.add('assert.throwsAsync(E, ...) -> assertThrowsAsync($E, ...)');
        } else {
          notes.add('assert.throws(E, ...) -> assert.throws($E, ...)');
        }
        const a0 = n.arguments[0];
        if (a0 && ts.isIdentifier(a0)) {
          matchers.add(a0.text);
          edits.push({ start: a0.getStart(sf), end: a0.end, text: '$' + a0.text });
        }
      }
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Object' && (n.arguments?.length ?? 0) === 0) {
      edits.push({ start: n.getStart(sf), end: n.end, text: '{}' });
      notes.add('new Object() -> {}');
    }
    // new Array() / Array() is `any[]` in the TS 7 lib; [] gets a checked (evolving) type
    if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === 'Array' && (n.arguments?.length ?? 0) === 0 && !n.typeArguments) {
      edits.push({ start: n.getStart(sf), end: n.end, text: '[]' });
      notes.add('new Array() -> []');
    }
    n.forEachChild(visit);
  };
  visit(sf);
  if (body.includes('__expected')) matchEdits(sf, edits);
  arrayEdits(sf, edits, includes.includes('promiseHelper.js'));
  let text = applyEdits(body, edits);
  // var passes: repeat until no var is left (initializers copied by a hoisting rewrite are
  // rewritten in the next pass)
  for (let pass = 0; pass < 12; pass++) {
    const r = varPass(text, notes);
    if (r === null) break;
    text = r;
  }
  return { text, matchers };
}

function varPass(body, notes) {
  if (!/\bvar\b/.test(body)) return null;
  const sf = parseCase(body);
  const varLists = [];
  const idents = [];
  const visit = (n) => {
    if (ts.isVariableDeclarationList(n) && (n.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0 && !(n.flags & ts.NodeFlags.Using)) {
      varLists.push(n);
    }
    if (ts.isIdentifier(n) && isReference(n)) idents.push(n);
    n.forEachChild(visit);
  };
  visit(sf);
  if (!varLists.length) return null;
  const edits = [];
  // per function scope: name -> declarations
  const scopes = new Map();
  for (const list of varLists) {
    const scope = enclosingFunctionScope(list.parent) ?? sf;
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    const m = scopes.get(scope);
    for (const d of list.declarations) for (const name of bindingNames(d.name)) {
      if (!m.has(name)) m.set(name, []);
      m.get(name).push({ list, decl: d, letScope: letScopeOf(list) });
    }
  }
  const hoistLists = new Set();
  for (const [scope, names] of scopes) {
    const params = paramNames(scope);
    for (const [name, decls] of names) {
      let need = decls.length > 1 || params.has(name);
      if (!need) {
        const { letScope, list } = decls[0];
        for (const id of idents) {
          if (id.text !== name || !isInside(id, scope)) continue;
          // outside the let scope, or used before the declaration in straight-line code
          // (shadowing is ignored: hoisting more than needed is still correct)
          if (!isInside(id, letScope)) { need = true; break; }
          if (id.pos < list.pos && !crossesFunction(id, scope)) { need = true; break; }
        }
      }
      if (need) for (const d of decls) hoistLists.add(d.list);
    }
  }
  // ranges replaced wholesale by hoisting rewrites; anything inside waits for the next pass
  const hoistRanges = [...hoistLists].map((l) => (ts.isVariableStatement(l.parent) ? l.parent : l)).map((n) => [n.getStart(sf), n.end]);
  const deferred = (pos) => hoistRanges.some(([s, e]) => pos > s && pos < e);
  const hoistNamesByScope = new Map();
  for (const list of varLists) {
    const varKw = list.getFirstToken(sf);
    if (deferred(varKw.getStart(sf))) continue;
    if (!hoistLists.has(list)) {
      edits.push({ start: varKw.getStart(sf), end: varKw.end, text: 'let' });
      notes.add('var -> let');
      continue;
    }
    notes.add('var hoisted to a function-level let (declarations become assignments)');
    const scope = enclosingFunctionScope(list.parent) ?? sf;
    if (!hoistNamesByScope.has(scope)) hoistNamesByScope.set(scope, new Set());
    for (const d of list.declarations) for (const n of bindingNames(d.name)) hoistNamesByScope.get(scope).add(n);
    const parts = [];
    for (const d of list.declarations) if (d.initializer) parts.push(`${d.name.getText(sf)} = ${d.initializer.getText(sf)}`);
    const p = list.parent;
    if (ts.isVariableStatement(p)) {
      const needsParens = list.declarations.some((d) => !ts.isIdentifier(d.name) && d.initializer);
      const text = parts.length === 0 ? ';' : needsParens ? `(${parts.join(', ')});` : `${parts.join(', ')};`;
      edits.push({ start: p.getStart(sf), end: p.end, text });
    } else if (ts.isForStatement(p)) {
      edits.push({ start: list.getStart(sf), end: list.end, text: parts.join(', ') });
    } else if (ts.isForOfStatement(p) || ts.isForInStatement(p)) {
      edits.push({ start: list.getStart(sf), end: list.end, text: list.declarations[0].name.getText(sf) });
    }
  }
  for (const [scope, names] of hoistNamesByScope) {
    const params = paramNames(scope);
    const decl = [...names].filter((n) => !params.has(n));
    if (!decl.length) continue;
    const text = `let ${decl.join(', ')};\n`;
    if (ts.isSourceFile(scope)) edits.push({ start: 0, end: 0, text });
    else if (scope.body && ts.isBlock(scope.body)) edits.push({ start: scope.body.getStart(sf) + 1, end: scope.body.getStart(sf) + 1, text: '\n' + text });
  }
  if (!edits.length) return null;
  return applyEdits(body, edits);
}

function applyEdits(text, edits) {
  let out = text;
  for (const e of edits.slice().sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

// ---- assembly -----------------------------------------------------------------------------------
const harnessCache = new Map();
function harness(file) {
  if (!harnessCache.has(file)) harnessCache.set(file, readFileSync(join(HARNESS_DIR, file), 'utf8').trimEnd() + '\n');
  return harnessCache.get(file);
}

function matcherDecl(name) {
  const exact = BUILTIN_ERRORS.has(name) ? JSON.stringify(name) : 'null';
  return `const $${name}: ErrorMatcher = { name: ${exact}, is: (e: unknown): boolean => e instanceof ${name} };\n`;
}

export function assemble(meta, source) {
  let body = source;
  const notes = new Set();
  if (meta.includes.includes('testTypedArray.js')) body = expandTypedArrayHarness(body, notes, meta.includes.includes('nans.js') ? harness('nans.ts') : '');
  const { text: rewritten, matchers } = rewriteSource(body, notes, meta.includes);
  const isAsync = meta.flags.includes('async');
  const parts = ['// ---- harness (tools/ext-select/harness; generated, do not edit here) ----\n',
    meta.includes.includes('testTypedArray.js') ? typedArrayAssertHarness(harness('assert.ts')) : harness('assert.ts')];
  const incs = [...meta.includes];
  if (isAsync && !incs.includes('doneprintHandle.js')) incs.unshift('doneprintHandle.js');
  if (incs.includes('asyncHelpers.js') && !incs.includes('doneprintHandle.js')) incs.unshift('doneprintHandle.js');
  const order = ['doneprintHandle.js', 'asyncHelpers.js', 'promiseHelper.js', 'nans.js', 'decimalToHexString.js', 'tcoHelper.js'];
  for (const inc of order) if (incs.includes(inc) && INCLUDE_FILES[inc]) parts.push(harness(INCLUDE_FILES[inc]));
  for (const m of [...matchers].sort()) parts.push(matcherDecl(m));
  return { harness: parts.join('') + '\n', body: '\n' + rewritten.trimEnd() + '\n' + (isAsync ? '' : '\nconsole.log("PASS");\n') };
}

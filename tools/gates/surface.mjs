import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLATFORM_MODULE_TABLE } from '../../packages/compiler/src/fe/spec/module-keys.ts';
import * as ts from '../lib/typescript.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// One gates.mjs process strips the same file for several gates (cleanup, ratchet, declPath, emit-abi, repo-boundary).
const stripped = new Map();
export function stripComments(text) {
  if (!text.includes('//') && !text.includes('/*')) return text;
  if (!stripped.has(text)) stripped.set(text, strip(text));
  return stripped.get(text);
}

function strip(text) {
  const K = ts.SyntaxKind;
  const scanner = ts.createScanner(false, ts.LanguageVariant.Standard, text);
  // Only the parser knows whether / starts a regexp or } resumes a template.
  // Parse lazily and tolerate diagnostics: gates also scan fragments and Go sources.
  let spans;
  function contextualEnd(start) {
    if (!spans) {
      spans = new Map();
      const source = ts.parse('input.ts', text);
      function visit(node) {
        if (node.kind === K.RegularExpressionLiteral || node.kind === K.TemplateMiddle || node.kind === K.TemplateTail) {
          spans.set(node.getStart(source), node.end);
        } else {
          node.forEachChild(visit);
        }
      }
      visit(source);
    }
    return spans.get(start);
  }

  let result = '', cursor = 0;
  let sawTemplateHead = false;
  for (let kind = ts.nextToken(scanner); kind !== K.EndOfFile; kind = ts.nextToken(scanner)) {
    if (kind === K.TemplateHead) sawTemplateHead = true;
    if (kind === K.SlashToken || kind === K.SlashEqualsToken || (sawTemplateHead && kind === K.CloseBraceToken)) {
      const end = contextualEnd(scanner.getTokenStart());
      if (end !== undefined) scanner.resetTokenState(end);
    } else if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) {
      result += text.slice(cursor, scanner.getTokenStart()) + scanner.getTokenText().replace(/[^\r\n\u2028\u2029]/g, ' ');
      cursor = scanner.getTokenEnd();
    }
  }
  return result + text.slice(cursor);
}

// Review baseline changes alongside the source diff.
// Refresh explicitly: import snapshotSurface(), then write tools/gates/privileged-surface.json.
function tsSource(text, file = 'input.ts') {
  const source = ts.parse(file, text);
  if (ts.syntaxErrors(file, text).length) throw new Error(`${file}: invalid TypeScript`);
  return { ts, source };
}

// The checker handles aliases, destructuring, namespaces and default exports, without loading dependencies.
function moduleExports(text) {
  tsSource(text);
  const { program, checker } = ts.createProgram(['/input.ts'], { noLib: true, types: [] }, { virtual: { '/input.ts': text }, isolated: true });
  const source = program.getSourceFile('/input.ts');
  // An unresolved star export must not silently disappear from the locked surface.
  for (const stmt of source.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.exportClause) throw new Error('star export requires an explicit name list');
    if (ts.isModuleDeclaration(stmt) && stmt.name.kind === ts.SyntaxKind.StringLiteral) throw new Error('ambient module requires an ES module declaration');
  }
  const symbol = checker.getSymbolAtLocation(source);
  return { source, checker, symbols: new Map(symbol ? checker.getExportsOfModule(symbol).map(s => [s.name, s]) : []) };
}

export function exportedNames(text) {
  return [...moduleExports(text).symbols.keys()].sort();
}

export function exportedSignatures(text) {
  const { source, checker, symbols } = moduleExports(text);
  return [...symbols].flatMap(([name, symbol]) => {
    return symbol.declarations.map(decl => {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const node = (target === symbol ? decl : target.declarations[0] ?? decl).resolve();
      const rendered = node.getText(source).replace(/\s+/g, ' ').trim();
      return `${name}: ${rendered}`;
    });
  }).sort();
}

// A top-level mutable binding is any `let` / `var` and any `const` whose value is a mutable object: an array or object
// literal, `new <any class>` (typed arrays, Map / Set, custom scratch classes), `Array(...)` / `Array.from|of` / `Object.create`,
// seen through `as`, `satisfies`, `!`, `<T>x` and parentheses. A deliberately immutable singleton is listed next to the baseline
// (tools/gates/std-mutable-allow.json) rather than hidden by syntax shape.
export function topLevelLets(text) {
  const { ts, source } = tsSource(text);
  const bindings = name => ts.isIdentifier(name) ? 1 : name.elements.reduce((n, e) => n + (e.name ? bindings(e.name) : 0), 0);
  const NotMutable = ts.NodeFlags.Const | ts.NodeFlags.Using; // let = 1, var = 0; const = 2, using = 4, await using = 6
  return source.statements.reduce((n, stmt) => n + (ts.isVariableStatement(stmt) && !(stmt.declarationList.flags & NotMutable)
    ? stmt.declarationList.declarations.reduce((m, d) => m + bindings(d.name), 0) : 0), 0);
}

function unwrapValue(ts, n) {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertion(n))) n = n.expression;
  return n;
}

export function topLevelMutableSlots(text, allow = []) {
  const { ts, source } = tsSource(text);
  const allowed = new Set(allow);
  const mutableInit = (init) => {
    const n = unwrapValue(ts, init);
    if (!n) return false;
    if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n) || ts.isNewExpression(n)) return true;
    const callee = ts.isCallExpression(n) ? n.expression.getText(source) : '';
    return /^(?:Array(?:\.(?:from|of))?|Object\.create)$/.test(callee);
  };
  let count = 0;
  for (const stmt of source.statements) {
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & ts.NodeFlags.Const) && !(stmt.declarationList.flags & ts.NodeFlags.Using)) {
      count += stmt.declarationList.declarations.filter(d => mutableInit(d.initializer) && !(ts.isIdentifier(d.name) && allowed.has(d.name.text))).length;
    }
    if (ts.isClassDeclaration(stmt)) {
      count += stmt.members.filter(m => ts.isPropertyDeclaration(m) && m.modifiers?.some(x => x.kind === ts.SyntaxKind.StaticKeyword)
        && !m.modifiers?.some(x => x.kind === ts.SyntaxKind.ReadonlyKeyword)).length;
    }
  }
  return count;
}

export function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? sourceFiles(join(dir, e.name))
    : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []).sort();
}

export function snapshotSurface(base = root, modules = PLATFORM_MODULE_TABLE) {
  const dir = join(base, 'packages/std/src/lith');
  const surfaces = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.d.ts')).sort()
    .map(f => [`lith/${f}`, exportedSignatures(readFileSync(join(dir, f), 'utf8'))]));
  const names = exportedNames(readFileSync(join(base, 'packages/compiler/src/hir/schema.ts'), 'utf8'));
  surfaces['hir/node-kinds'] = names.filter(n => /^(?:NK|TK|HK)_/.test(n));
  surfaces['hir/flags'] = names.filter(n => /(?:^|_)FLAG(?:_|$)/.test(n));
  const segmentText = readFileSync(join(base, 'packages/compiler/src/hir/tree/segment.ts'), 'utf8');
  const segment = exportedNames(segmentText);
  const { ts, source } = tsSource(segmentText);
  const table = source.statements.flatMap(stmt => ts.isVariableStatement(stmt) ? [...stmt.declarationList.declarations] : [])
    .find(d => d.name.getText(source) === 'DECL_FLAGS');
  const initializer = table && ts.isAsExpression(table.initializer) ? table.initializer.expression : table?.initializer;
  if (!initializer || !ts.isObjectLiteralExpression(initializer)) throw new Error('missing DECL_FLAGS table');
  surfaces['hir/decl-flags'] = initializer.properties.map(p => p.name.getText(source)).sort();
  surfaces['hir/bind-flags'] = segment.filter(n => n.startsWith('BIND_FLAG_'));
  surfaces['modules/all'] = [...modules.values()].map(m => `${m.specifier}: ${m.visibility}/${m.requiredCapability ?? ''}/${m.ownerPackage ?? ''}`).sort();
  return surfaces;
}

export function surfaceDiff(expected, actual) {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort().flatMap(key => {
    const before = expected[key] ?? [], after = actual[key] ?? [];
    const changes = [...after.filter(n => !before.includes(n)).map(n => `${key}: added ${n}`),
      ...before.filter(n => !after.includes(n)).map(n => `${key}: removed ${n}`)];
    if (!(key in expected)) changes.push(`${key}: added surface`);
    if (!(key in actual)) changes.push(`${key}: removed surface`);
    return changes;
  });
}

export function letRatchet(count, baseline, file = 'std-let-baseline.json') {
  if (!Number.isSafeInteger(baseline) || baseline < 0) throw new Error(`invalid ${file}`);
  const hint = count < baseline ? `lower the baseline file tools/gates/${file} to ${count}` : '';
  if (count !== baseline) return { name: 'std-top-level-let', ok: false, why: `${count} bindings; baseline ${baseline}`, hint };
  return { name: 'std-top-level-let', ok: true, why: `${count} bindings; baseline ${baseline}`, hint };
}

// Core compiler and driver (including driver/watch/watch.ts) never use JSON.stringify / JSON.parse.
// Only explicit text printers and external config / archive-manifest / cache-metadata boundaries are whitelisted; watch.ts is never exempt.
export const CORE_JSON_SCOPES = ['hir', 'mir', 'emit', 'fe/assemble', 'fe/passes', 'driver'];
export const CORE_JSON_EXEMPT = new Set([
  // Documented text printer (CLAUDE.md): never carries data between layers.
  'packages/compiler/src/mir/ir/print.ts',
  // External config / archive-manifest / cache-metadata boundaries in driver/:
  'packages/compiler/src/driver/project/lith-config.ts',
  'packages/compiler/src/driver/toolchain/archive.ts',
  'packages/compiler/src/driver/project/app-modules.ts',
  'packages/compiler/src/driver/project/entry-project.ts',
]);

/**
 * Two-way ratchet on the exemption list: an entry for a missing file, or for a file with no JSON use left, is a silent hole for the
 * next JSON.stringify, so it must be deleted. No entry is exempt from the check.
 */
export function checkCoreJsonExemptList(base = root) {
  const problems = [];
  for (const rel of CORE_JSON_EXEMPT) {
    const file = join(base, rel);
    if (!existsSync(file)) { problems.push(`${rel}: the file in CORE_JSON_EXEMPT does not exist (the allowlist may only shrink: delete the entry)`); continue; }
    if (!/\bJSON\s*\.\s*(?:stringify|parse)\b/.test(readFileSync(file, 'utf8'))) problems.push(`${rel}: the file in CORE_JSON_EXEMPT no longer has JSON.stringify / JSON.parse (the allowlist may only shrink: delete the entry)`);
  }
  return problems;
}

export function checkNoCoreJson(base = root) {
  const problems = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) {
        const rel = relative(base, p).replace(/\\/g, '/');
        if (CORE_JSON_EXEMPT.has(rel)) continue;
        const n = (readFileSync(p, 'utf8').match(/\bJSON\s*\.\s*(?:stringify|parse)\b/g) ?? []).length;
        if (n > 0) problems.push(`${rel}: ${n} uses of JSON.stringify / JSON.parse (banned in the core and driver layers: use structured data or deterministic canonical keys)`);
      }
    }
  };
  for (const scope of CORE_JSON_SCOPES) walk(join(base, 'packages/compiler/src', scope));
  return problems;
}

// The hosts own LLVM and FFI bindings. Include tests and type-only
// dependencies, but ignore comments and quoted source in compiler fixtures.
export function checkNoCompilerFfiImports(base = root) {
  const problems = [];
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true };
  const real = p => { try { return realpathSync(p); } catch { return p; } };
  // Resolved targets are realpath'd (symlinked workspaces, macOS /var -> /private/var tmpdirs),
  // so the forbidden roots must be anchored on the real base too.
  const realBase = realpathSync(base);
  const llvm = resolve(realBase, 'packages/llvm');
  // std's FFI / JIT modules: `ffi`, `ffi.<ext>`, `ffi/…` (directory form) and `ffi-…` siblings; the same for internal-jit.
  const stdLith = resolve(realBase, 'packages/std/src/lith');
  const stdForbidden = (target) => {
    if (!target.startsWith(`${stdLith}/`)) return false;
    return /^(?:ffi|internal-jit)(?:$|[./-])/.test(target.slice(stdLith.length + 1));
  };
  // A string literal, or a constant-foldable expression of literals ("lith:" + "ffi", parentheses, no-substitution templates).
  const foldString = (n) => {
    if (!n) return undefined;
    if (ts.isStringLiteralLikeNode(n)) return n.text;
    if (ts.isParenthesizedExpression(n)) return foldString(n.expression);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = foldString(n.left);
      const r = l === undefined ? undefined : foldString(n.right);
      return r === undefined ? undefined : l + r;
    }
    return undefined;
  };
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/\.[cm]?[jt]sx?$/.test(e.name)) continue;
      // Parse imports even in unfinished test helpers. Syntax checks belong to tsc.
      const source = ts.parse(p, readFileSync(p, 'utf8'));
      const realDir = real(dirname(p));
      const flag = (s) => problems.push(`${relative(base, p).replace(/\\/g, '/')}: import "${s}" (compiler / std must not import llvm or FFI)`);
      const checkSpec = (s) => {
        // A query / fragment never changes which module is loaded (`#ffi` itself starts with the hash).
        const bare = s.replace(/(?<=.)[?#].*$/, '');
        const resolved = ts.resolveImport(bare, p, options);
        const target = resolved ? real(resolved.resolvedFileName)
          : bare.startsWith('file:') ? fileURLToPath(bare) : resolve(realDir, bare);
        if (/^(?:@typelith\/llvm|lith:ffi|lith:internal:jit|node:ffi|#ffi)(?:\/|$)/.test(bare)
          || /(?:^|\/)ffi-(?:native|node)(?:\.[cm]?[jt]s)?$/.test(bare)
          || /(?:^|\/)packages\/llvm(?:\/|$)/.test(bare)
          || target === llvm || target.startsWith(`${llvm}/`)
          || stdForbidden(target)) flag(s);
      };
      const check = (node) => {
        const s = foldString(node);
        if (s !== undefined) checkSpec(s);
      };
      // `/// <reference path|types>` are comments to the scanner but module loads to tsc / the checker.
      for (const r of source.referencedFiles) checkSpec(r.fileName.startsWith('.') || r.fileName.startsWith('/') ? r.fileName : `./${r.fileName}`);
      for (const r of source.typeReferenceDirectives) checkSpec(r.fileName);
      const visit = (n) => {
        if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) check(n.moduleSpecifier);
        else if (ts.isExternalModuleReference(n)) check(n.expression);
        else if (ts.isImportTypeNode(n)) check(n.argument.literal);
        else if (ts.isCallExpression(n)) {
          const f = n.expression;
          const isRequire = ts.isIdentifier(f) && f.text === 'require';
          // createRequire(…)("x"), require.resolve("x"), import.meta.resolve("x")
          const viaCreateRequire = ts.isCallExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'createRequire';
          const isResolve = ts.isPropertyAccessExpression(f) && f.name.text === 'resolve'
            && ((ts.isIdentifier(f.expression) && f.expression.text === 'require')
              || (ts.isMetaProperty(f.expression) && f.expression.keywordToken === ts.SyntaxKind.ImportKeyword));
          if (f.kind === ts.SyntaxKind.ImportKeyword || isRequire || viaCreateRequire || isResolve) check(n.arguments[0]);
        }
        n.forEachChild(visit);
      };
      visit(source);
    }
  };
  walk(join(base, 'packages/compiler'));
  walk(join(base, 'packages/std'));
  return problems;
}

// F12: module top-level declarations only (function / class / const / let / var, including destructuring),
// so local variables inside functions never collide with formal .gen.ts exports.
export function topLevelDeclaredNames(text, file = 'input.ts') {
  const { ts, source } = tsSource(text, file);
  const names = [];
  const collectBinding = (name) => {
    if (ts.isIdentifier(name)) names.push(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const el of name.elements) if (el.name) collectBinding(el.name);
    }
  };
  for (const stmt of source.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) names.push(stmt.name.text);
    else if (ts.isClassDeclaration(stmt) && stmt.name) names.push(stmt.name.text);
    else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) collectBinding(d.name);
    }
  }
  return names;
}

export function checkFormalOwned(base = root) {
  const files = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(join(base, 'packages/compiler/src'));
  const generated = new Set(files.filter(p => p.endsWith('.gen.ts') && readFileSync(p, 'utf8').startsWith('// lith-formal sha256')));
  const owned = new Map();
  for (const p of generated) {
    for (const m of readFileSync(p, 'utf8').matchAll(/^export (?:function|const) (\w+)/gm)) owned.set(m[1], relative(base, p).replace(/\\/g, '/'));
  }
  const problems = [];
  for (const p of files) {
    if (generated.has(p)) continue;
    const rel = relative(base, p).replace(/\\/g, '/');
    const seen = new Set();
    for (const name of topLevelDeclaredNames(readFileSync(p, 'utf8'), rel)) {
      if (owned.has(name) && !seen.has(name)) {
        seen.add(name);
        problems.push(`${rel}: redefines at top level ${name} which ${owned.get(name)} generates`);
      }
    }
  }
  if (owned.size === 0) problems.push('no .gen.ts generated by lith-formal found');
  return problems;
}

// F10: automatic parity check between TS hir/types/types.ts `Id`-carrying fields and Lean Engine1/TypeEntry.lean `TypeId` fields
// across TypeEntry, DelayedSpec, and every helper struct carrying Id/TypeId.
function mentionsTypeParam(ts, node, paramName) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && n.typeName.text === paramName) { found = true; return; }
    n.forEachChild(visit);
  };
  visit(node);
  return found;
}

function collectReferencedHelperTypes(ts, node, paramName, out) {
  const visit = (n) => {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && n.typeArguments?.some(a => mentionsTypeParam(ts, a, paramName))) {
      out.add(n.typeName.text);
    }
    n.forEachChild(visit);
  };
  visit(node);
}

export function extractTsTypeEntryIdFields(tsText) {
  const { ts, source } = tsSource(tsText, 'hir/types/types.ts');
  const aliases = new Map();
  const interfaces = new Map();
  for (const stmt of source.statements) {
    if (ts.isTypeAliasDeclaration(stmt)) aliases.set(stmt.name.text, stmt);
    else if (ts.isInterfaceDeclaration(stmt)) interfaces.set(stmt.name.text, stmt);
  }
  const extractTagsFromNode = (node, expandedAliases = new Set()) => {
    if (ts.isTypeQueryNode(node)) return [node.exprName.getText(source)];
    if (ts.isUnionTypeNode(node)) return node.types.flatMap(t => extractTagsFromNode(t, expandedAliases));
    if (ts.isParenthesizedTypeNode(node)) return extractTagsFromNode(node.type, expandedAliases);
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      const target = aliases.get(name);
      if (target && !expandedAliases.has(name)) {
        const next = new Set(expandedAliases);
        next.add(name);
        return extractTagsFromNode(target.type, next);
      }
    }
    return [];
  };
  const helperQueue = [];
  const helperSeen = new Set();
  const enqueueHelpers = (node, paramName) => {
    const refs = new Set();
    collectReferencedHelperTypes(ts, node, paramName, refs);
    for (const r of refs) if (interfaces.has(r) && !helperSeen.has(r)) { helperSeen.add(r); helperQueue.push(r); }
  };
  const parseTaggedUnion = (aliasName, tagProp) => {
    const decl = aliases.get(aliasName), idOut = new Map(), allOut = new Map();
    if (!decl) return { idOut, allOut };
    const paramName = decl.typeParameters?.[0]?.name.text;
    for (const arm of ts.isUnionTypeNode(decl.type) ? decl.type.types : [decl.type]) {
      if (!ts.isTypeLiteralNode(arm)) continue;
      let tags = [];
      const idFields = new Set(), allFields = new Set();
      for (const m of arm.members) {
        if (!ts.isPropertySignatureDeclaration(m) || !m.type) continue;
        const propName = m.name.getText(source).replace(/^["']|["']$/g, '');
        if (propName === tagProp) tags = extractTagsFromNode(m.type);
        else {
          allFields.add(propName);
          if (paramName && mentionsTypeParam(ts, m.type, paramName)) { idFields.add(propName); enqueueHelpers(m.type, paramName); }
        }
      }
      for (const t of tags) { idOut.set(t, new Set(idFields)); allOut.set(t, new Set(allFields)); }
    }
    return { idOut, allOut };
  };
  const { idOut: typeEntry, allOut: typeEntryAll } = parseTaggedUnion('TypeEntry', 'tag');
  const { idOut: delayedSpec, allOut: delayedSpecAll } = parseTaggedUnion('DelayedSpec', 'op');
  const { allOut: litValueAll } = parseTaggedUnion('LitValue', 'kind');
  const { allOut: enumMemberValueAll } = parseTaggedUnion('EnumMemberValue', 'kind');
  const structs = new Map(), structAllFields = new Map();
  for (const [name, iface] of interfaces) {
    structAllFields.set(name, new Set(iface.members.filter(m => ts.isPropertySignatureDeclaration(m) && m.type)
      .map(m => m.name.getText(source).replace(/^["']|["']$/g, ''))));
  }
  while (helperQueue.length > 0) {
    const name = helperQueue.shift(), iface = interfaces.get(name);
    if (!iface) continue;
    const paramName = iface.typeParameters?.[0]?.name.text ?? 'Id', fields = new Set();
    for (const m of iface.members) {
      if (!ts.isPropertySignatureDeclaration(m) || !m.type || !mentionsTypeParam(ts, m.type, paramName)) continue;
      fields.add(m.name.getText(source).replace(/^["']|["']$/g, ''));
      enqueueHelpers(m.type, paramName);
    }
    structs.set(name, fields);
  }
  return { typeEntry, delayedSpec, structs, typeEntryAll, delayedSpecAll, litValueAll, enumMemberValueAll, structAllFields };
}

function stripLeanComments(text) {
  let out = '', depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (ch === '/' && next === '-') { depth++; i++; continue; }
    if (depth > 0) { if (ch === '-' && next === '/') { depth--; i++; } else if (ch === '\n') out += '\n'; continue; }
    if (ch === '-' && next === '-') { while (i < text.length && text[i] !== '\n') i++; if (i < text.length) out += '\n'; continue; }
    out += ch;
  }
  return out;
}

const leanIdent = (s) => s.replace(/^«|»$/g, '');
const ctorToTag = (prefix, name) => prefix + leanIdent(name).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const mentionsAnyType = (expr, set) => (expr.match(/\b[A-Za-z_]\w*\b/g) ?? []).some(tok => set.has(tok));

export function extractLeanTypeEntryIdFields(leanText) {
  const lines = stripLeanComments(leanText).split('\n');
  const rawStructs = new Map(), rawInductives = new Map();
  for (let i = 0; i < lines.length; i++) {
    const sm = /^structure\s+(\S+)\s+where\b/.exec(lines[i]);
    if (sm) {
      const fields = [];
      for (i++; i < lines.length; i++) {
        if (lines[i].trim() === '') continue;
        if (!/^\s/.test(lines[i])) { i--; break; }
        const fm = /^\s+([^\s:]+)\s*:\s*(.+)$/.exec(lines[i]);
        if (fm) fields.push({ name: leanIdent(fm[1]), type: fm[2].trim() });
      }
      rawStructs.set(leanIdent(sm[1]), fields);
      continue;
    }
    const im = /^inductive\s+(\S+)\s+where\b/.exec(lines[i]);
    if (im) {
      const armLines = [];
      for (i++; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === '') continue;
        if (!/^\s/.test(line)) { i--; break; }
        if (/^\s*deriving\b/.test(line)) continue;
        if (/^\s*\|/.test(line)) armLines.push(line.trim());
        else if (armLines.length > 0) armLines[armLines.length - 1] += ' ' + line.trim();
      }
      const ctors = [];
      for (const arm of armLines) {
        for (const piece of arm.split('|').map(s => s.trim()).filter(Boolean)) {
          const cm = /^(\S+)([\s\S]*)$/.exec(piece);
          if (!cm) continue;
          const binders = [];
          for (const bm of cm[2].matchAll(/\(([^()]+)\)/g)) {
            const colon = bm[1].indexOf(':');
            if (colon < 0) continue;
            const type = bm[1].slice(colon + 1).trim();
            for (const n of bm[1].slice(0, colon).trim().split(/\s+/).filter(Boolean).map(leanIdent)) binders.push({ name: n, type });
          }
          ctors.push({ ctor: leanIdent(cm[1]), binders });
        }
      }
      rawInductives.set(leanIdent(im[1]), ctors);
    }
  }
  const idTypes = new Set(['TypeId']);
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, fields] of rawStructs) if (!idTypes.has(name) && fields.some(f => mentionsAnyType(f.type, idTypes))) { idTypes.add(name); changed = true; }
    for (const [name, ctors] of rawInductives) if (name !== 'TypeEntry' && !idTypes.has(name) && ctors.some(c => c.binders.some(b => mentionsAnyType(b.type, idTypes)))) { idTypes.add(name); changed = true; }
  }
  const collect = (indName, prefix, onlyIds) => new Map((rawInductives.get(indName) ?? []).map(({ ctor, binders }) => [
    ctorToTag(prefix, ctor),
    new Set((onlyIds ? binders.filter(b => mentionsAnyType(b.type, idTypes)) : binders).map(b => b.name)),
  ]));
  const structs = new Map(), structAllFields = new Map();
  for (const [name, fields] of rawStructs) {
    structAllFields.set(name, new Set(fields.map(f => f.name)));
    if (idTypes.has(name)) structs.set(name, new Set(fields.filter(f => mentionsAnyType(f.type, idTypes)).map(f => f.name)));
  }
  return {
    typeEntry: collect('TypeEntry', 'TY_', true), delayedSpec: collect('DelayedSpec', 'DELAYED_', true), structs,
    typeEntryAll: collect('TypeEntry', 'TY_', false), delayedSpecAll: collect('DelayedSpec', 'DELAYED_', false),
    litValueAll: collect('LitValue', 'LIT_', false), enumMemberValueAll: collect('EnumMemberValue', 'LIT_', false), structAllFields,
  };
}

export function checkTypeEntryParity(tsText, leanText) {
  const tsModel = extractTsTypeEntryIdFields(tsText), leanModel = extractLeanTypeEntryIdFields(leanText), problems = [];
  if (tsModel.typeEntry.size === 0) problems.push('TypeEntry parity: no TypeEntry tags parsed from hir/types/types.ts');
  if (leanModel.typeEntry.size === 0) problems.push('TypeEntry parity: no TypeEntry constructors parsed from TypeEntry.lean');
  const compare = (label, tsMap, leanMap, { exactTags = true, tsInLean = true, fieldKind = '' } = {}) => {
    const keys = exactTags ? [...new Set([...tsMap.keys(), ...leanMap.keys()])].sort() : [...leanMap.keys()].sort();
    for (const k of keys) {
      const tf = tsMap.get(k), lf = leanMap.get(k);
      if (!tf) { problems.push(`${label} ${k}: only in Lean TypeEntry.lean, missing from hir/types/types.ts`); continue; }
      if (!lf) { if (exactTags) problems.push(`${label} ${k}: only in hir/types/types.ts, missing from Lean TypeEntry.lean`); continue; }
      if (tsInLean) for (const f of [...tf].sort()) if (!lf.has(f)) problems.push(`${label} ${k}: the Id field "${f}" of hir/types/types.ts is not mirrored in Lean TypeEntry.lean`);
      for (const f of [...lf].sort()) if (!tf.has(f)) problems.push(`${label} ${k}: the ${fieldKind} field "${f}" of Lean TypeEntry.lean does not exist in hir/types/types.ts`);
    }
  };
  compare('TypeEntry', tsModel.typeEntry, leanModel.typeEntry, { fieldKind: ' TypeId ' });
  compare('DelayedSpec', tsModel.delayedSpec, leanModel.delayedSpec, { fieldKind: ' TypeId ' });
  compare('TypeEntry helper struct', tsModel.structs, leanModel.structs, { fieldKind: ' TypeId ' });
  compare('TypeEntry', tsModel.typeEntryAll, leanModel.typeEntryAll, { exactTags: false, tsInLean: false, fieldKind: ' ' });
  compare('DelayedSpec', tsModel.delayedSpecAll, leanModel.delayedSpecAll, { exactTags: false, tsInLean: false, fieldKind: ' ' });
  compare('LitValue', tsModel.litValueAll, leanModel.litValueAll, { tsInLean: false, fieldKind: ' ' });
  compare('EnumMemberValue', tsModel.enumMemberValueAll, leanModel.enumMemberValueAll, { tsInLean: false, fieldKind: ' ' });
  compare('TypeEntry helper struct', tsModel.structAllFields, leanModel.structAllFields, { exactTags: false, tsInLean: false, fieldKind: ' ' });
  return problems;
}


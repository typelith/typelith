import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from '../lib/typescript.mjs';
import { tracked } from './tracked.mjs';

// TLS is rustls on every platform. A dependency must not bring a second TLS library in (openssl-probe only finds certificates).
export const BANNED_CRATES = /^(?:native-tls|openssl-sys)$/;
/** Banned package names in a Cargo.lock (`name = "x"`) or a Cargo.toml (dependency keys and `[dependencies.x]` tables). */
export function bannedCrates(path, text) {
  const names = path.endsWith('Cargo.lock') ? /^name\s*=\s*"([^"]+)"/gm
    : /^\s*(?:\[(?:[\w-]+\.)*(?:dependencies|dev-dependencies|build-dependencies)\.|)([A-Za-z0-9_-]+)\]?\s*(?:=|$)/gm;
  return [...text.matchAll(names)].map(m => m[1]).filter(name => BANNED_CRATES.test(name.replaceAll('_', '-')));
}

// Only generated views own the wire layout. Match syntax, not comments or strings.
function handWrittenWire(path, source) {
  if (!/^(?:packages\/lapis\/src\/host|packages\/db\/src)\/.*\.tsx?$/.test(path) || path.endsWith('.gen.ts')) return null;
  const file = ts.parse(path, source);
  function literalOffset(node) {
    return ts.isNumericLiteral(node) || ((ts.isBinaryExpression(node) || ts.isParenthesizedExpression(node) ||
      ts.isPrefixUnaryExpression(node)) && node.forEachChild(literalOffset));
  }
  // DB encodes individual scalars in fresh, private byte arrays before publishing them.
  function privateBuffer(arg) {
    if (!arg || !ts.isPropertyAccessExpression(arg) || arg.name.text !== 'buffer' || !ts.isIdentifier(arg.expression)) return false;
    let scope = arg;
    while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    return scope.statements.some(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const) &&
      s.declarationList.declarations.some(d => d.name.text === arg.expression.text && d.initializer &&
        ts.isNewExpression(d.initializer) && d.initializer.expression.getText() === 'Uint8Array' &&
        d.initializer.arguments?.length === 1 && ts.isNumericLiteral(d.initializer.arguments[0])));
  }
  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) {
      const hit = node.name?.text.match(/\w*(?:Cmd|Seg|Sab)(?=[A-Z0-9_]|$)\w*/);
      if (hit) return hit;
    }
    if (ts.isNewExpression(node) && node.expression.getText() === 'DataView' && !privateBuffer(node.arguments?.[0])) return [node.getText()];
    if (path !== 'packages/lapis/src/host/protocol/segments.ts' && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText() === 'Atomics' && node.arguments.length >= 2 && literalOffset(node.arguments[1])) return [node.getText()];
    return node.forEachChild(visit);
  }
  return visit(file) ?? null;
}

const INTERNAL = 'native|native-test|host|compositor|text-input|input|components|ecosystem';
const privateExport = new RegExp(String.raw`^\./(?:${INTERNAL})(?:/|$)|^\./\*`);
const internalImport = new RegExp(String.raw`['"]@lapisui/core/(?:${INTERNAL})(?:/|['"])|['"](?:\.\./)+(?:packages/)?lapis/src/`);

/** What crosses a boundary of Lapis in one source file, or null. */
export function lapisBoundary(path, source) {
  path = path.replaceAll('\\', '/');
  // The internals stay private even when an export points at a new file.
  if (path === 'packages/lapis/package.json')
    return Object.keys(JSON.parse(source).exports ?? {}).find(key => privateExport.test(key)) ?? null;
  if (/(?:^|\/)tsconfig[^/]*\.json$/.test(path)) return null;
  if (/^packages\/lapis-(?:primitives|kit)\/src\//.test(path)) {
    const hit = source.match(internalImport);
    if (hit) return hit[0];
  }
  return handWrittenWire(path, source)?.[0] ?? null;
}

export function checkBoundaries(root, files = tracked(root)) {
  const problems = [];
  for (const file of files) {
    const read = () => readFileSync(join(root, file), 'utf8');
    if (/(?:^|\/)Cargo\.(?:toml|lock)$/.test(file)) {
      for (const name of new Set(bannedCrates(file, read()))) problems.push(`${file}: ${name} (TLS is rustls)`);
    } else if (/^packages\/(?:db|lapis|lapis-primitives|lapis-kit)\/.*(?:\.(?:tsx?|mts|m?js)|\.json)$/.test(file)) {
      const hit = lapisBoundary(file, read());
      if (hit) problems.push(`${file}: ${hit}`);
    }
  }
  return problems;
}

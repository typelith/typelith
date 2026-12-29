import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ast, closeParser, each, parse, shadowed } from "@typelith/i18n/compiler/syntax";
import { SourceEdits } from "@typelith/i18n/compiler/edits";
import * as crypto from "./modules/crypto.ts";
import * as encoding from "./modules/encoding.ts";
import * as path from "./modules/path.ts";
import { supports } from "./sha256.ts";

// The format modules use std's .js imports, resolved by Vite (Node alone cannot load them).
const operations = new Set(["codec", "decode", "safeDecode", "encode"]);
const serde = Object.fromEntries([...operations, "json", "json5", "toml", "yaml", "dotenv", "cbor", "FieldTable",
  "SerdeError", "TAG_ARRAY", "TAG_BOOL", "TAG_BYTES", "TAG_INT", "TAG_MAP", "TAG_NULL", "TAG_NUMBER", "TAG_STRING"].map(k => [k, k]));
const modules = new Map([["lith:crypto", crypto], ["lith:encoding", encoding], ["lith:path", path], ["lith:serde", serde]]);
const typeOnly = n => n?.isTypeOnly || n?.phaseModifier === ast.SyntaxKind.TypeKeyword;
const wrapper = n => ast.isParenthesizedExpression(n) || ast.isAsExpression(n) ||
  ast.isSatisfiesExpression(n) || ast.isNonNullExpression(n) || n.kind === ast.SyntaxKind.TypeAssertionExpression;
function literal(n) {
  while (n && wrapper(n)) n = n.expression;
  return n && ast.isStringLiteralLikeNode(n) ? n.text : undefined;
}

function check(sf, code, file, hook, transform) {
  const errors = [], bindings = new Map(), missing = new Set();
  let edits;
  const imports = [], direct = new Map();
  function fail(node, what) {
    const start = node.getStart(sf);
    const { line, character } = sf.getLineAndCharacterOfPosition(start);
    errors.push({ start, message: file + ":" + (line + 1) + ":" + (character + 1) + ": " + what + " does not work in a browser" });
  }
  function namespace(spec, at) {
    const ref = { label: spec, value: modules.get(spec), at };
    if (!ref.value) missing.add(ref);
    return ref;
  }
  function member(ref, at, name) {
    missing.delete(ref);
    const label = ref.label + (ref.at ? " " : ".") + name;
    if (!ref.value || !Object.hasOwn(ref.value, name)) {
      fail(at, label);
      return;
    }
    return { label, value: ref.value[name] };
  }
  function escape(ref, node) {
    missing.delete(ref);
    fail(node, ref.label + " namespace passed as a value");
  }
  function bind(scope, name, ref) {
    if (!ref) return;
    if (ast.isObjectBindingPattern(name)) {
      for (const entry of name.elements) {
        const key = entry.propertyName ?? entry.name;
        const text = ast.isComputedPropertyName(key) ? literal(key.expression) : key.text;
        if (entry.dotDotDotToken || text === undefined) escape(ref, entry);
        else bind(scope, entry.name, member(ref, key, text));
      }
    } else if (ast.isIdentifier(name)) {
      if (!bindings.has(scope)) bindings.set(scope, new Map());
      bindings.get(scope).set(name.text, ref);
    } else escape(ref, name);
  }
  // Collect static bindings before walking expressions. Imports can follow their uses.
  for (const stmt of sf.statements) {
    const importing = ast.isImportDeclaration(stmt);
    if (!importing && !ast.isExportDeclaration(stmt)) continue;
    const spec = literal(stmt.moduleSpecifier);
    if (!spec) continue;
    const clause = importing ? stmt.importClause : stmt;
    if (typeOnly(clause)) continue;
    const group = importing ? clause?.namedBindings : stmt.exportClause;
    const items = group?.elements;
    // With verbatimModuleSyntax, inline type specifiers alone can leave an empty runtime import.
    if ((spec.startsWith("lith:") || spec.startsWith("#")) && !clause?.name && items?.length && items.every(typeOnly)) {
      edits ??= new SourceEdits(code);
      edits.remove(stmt.getStart(sf), stmt.end);
      continue;
    }
    if (!spec.startsWith("lith:")) {
      if (importing && group) imports.push(valueImport(stmt));
      continue;
    }
    const ref = namespace(spec, stmt.moduleSpecifier);
    if (clause?.name) bind(sf, clause.name, member(ref, clause.name, "default"));
    if (items) {
      for (const item of items) {
        if (typeOnly(item)) continue;
        const key = item.propertyName ?? item.name;
        const selected = member(ref, key, key.text);
        if (importing) bind(sf, item.name, selected);
      }
    } else if (group) {
      if (importing) bind(sf, group.name, ref);
      else escape(ref, group.name);
    }
  }

  function use(node, ref) {
    if (!ref) return;
    if (operations.has(ref.value)) {
      while (wrapper(node.parent)) node = node.parent;
      if (node.parent.kind === ast.SyntaxKind.ExportSpecifier) return;
      const start = node.getStart(sf);
      if (!ast.isCallExpression(node.parent) || node.parent.expression !== node) {
        const { line, character } = sf.getLineAndCharacterOfPosition(start);
        errors.push({ start, message: file + ":" + (line + 1) + ":" + (character + 1) + ": " + ref.value + " requires a static type" });
      } else direct.set(start, ref.value);
      return;
    }
    const digest = ref.value === crypto.hash || ref.value === crypto.createHash;
    const group = ref.at || ref.value === path.posix || ref.value === path.win32;
    if (!digest && !group) return;
    const awaited = ast.isAwaitExpression(node);
    while (wrapper(node.parent)) node = node.parent;
    const p = node.parent;
    if (digest && ast.isCallExpression(p) && p.expression === node) {
      const algorithm = literal(p.arguments[0]);
      if (algorithm !== undefined && !supports(algorithm)) fail(p.arguments[0], ref.label + " " + JSON.stringify(algorithm));
      return;
    }
    if (ast.isVariableDeclaration(p) && p.initializer === node &&
        (awaited || (group && ast.isObjectBindingPattern(p.name)) || (digest && ast.isIdentifier(p.name) && (p.parent.flags & ast.NodeFlags.Const)))) {
      if (awaited && ast.isIdentifier(p.name) && p.parent.parent.modifiers?.some(m => m.kind === ast.SyntaxKind.ExportKeyword)) {
        return escape(ref, p.name);
      }
      let scope = p.parent;
      while (!ast.isBlock(scope) && !ast.isSourceFile(scope)) scope = scope.parent;
      return bind(scope, p.name, ref);
    }
    if (!group) return;
    if (ast.isPropertyAccessExpression(p) && p.expression === node) {
      use(p, member(ref, p.name, p.name.text));
    } else if (ast.isElementAccessExpression(p) && p.expression === node && literal(p.argumentExpression) !== undefined) {
      use(p, member(ref, p.argumentExpression, literal(p.argumentExpression)));
    } else if (!ast.isExpressionStatement(p)) escape(ref, node);
  }

  function visit(n) {
    if (ast.isImportDeclaration(n) || (ast.isTypeNode(n) && !ast.isExpressionWithTypeArguments(n)) ||
        (ast.isExportDeclaration(n) && (n.moduleSpecifier || typeOnly(n)))) return;
    if (ast.isCallExpression(n) && n.expression.kind === ast.SyntaxKind.ImportKeyword) {
      const spec = literal(n.arguments[0]);
      if (spec?.startsWith("lith:")) {
        const ref = namespace(spec, n.arguments[0]);
        let expr = n;
        while (wrapper(expr.parent)) expr = expr.parent;
        const p = expr.parent;
        if (ast.isAwaitExpression(p)) use(p, ref);
        else if (ast.isPropertyAccessExpression(p) && p.name.text === "then" && ast.isCallExpression(p.parent)) {
          const fn = p.parent.arguments[0];
          if (fn && (ast.isArrowFunction(fn) || ast.isFunctionExpression(fn))) {
            if (fn.parameters[0]) bind(fn, fn.parameters[0].name, ref);
          } else escape(ref, n);
        } else if (!ast.isExpressionStatement(p)) escape(ref, n);
      }
    }
    if (ast.isIdentifier(n)) {
      const p = n.parent;
      if ((ast.isJsxOpeningElement(p) || ast.isJsxSelfClosingElement(p) || ast.isJsxClosingElement(p)) && /^[a-z]/.test(n.text)) return;
      if (p.kind === ast.SyntaxKind.ExportSpecifier) {
        if (typeOnly(p) || (p.propertyName ?? p.name) !== n) return;
      } else if (!ast.isShorthandPropertyAssignment(p) && (p.name === n || p.propertyName === n || p.label === n)) return;
      for (let scope = p; scope; scope = scope.parent) {
        const ref = bindings.get(scope)?.get(n.text);
        if (ref) {
          if (!shadowed(n, n.text, scope)) use(n, ref);
          break;
        }
      }
    }
    each(n, visit);
  }
  visit(sf);
  for (const ref of missing) fail(ref.at, ref.label);
  if (errors.length) {
    const message = errors.sort((a, b) => a.start - b.start).map(e => e.message).join("\n");
    if (hook?.error) hook.error(message);
    else throw new Error(message);
    return null;
  }
  if (direct.size || (imports.length && existsSync(file))) return transform(edits, direct, imports);
  return render(edits, file);
}

function render(edits, file) {
  if (!edits) return null;
  const { code: output, map } = edits.render({ source: file });
  return { code: output, map };
}

function valueImport(stmt, locals) {
  const group = stmt.importClause.namedBindings;
  const names = group.elements?.filter(i => !typeOnly(i) && (!locals || locals.has(i.name.text)))
    .map(i => (i.propertyName ?? i.name).text);
  return [literal(stmt.moduleSpecifier), !names && locals && !locals.has(group.name.text) ? [] : names];
}

export function mayImportSerde(file, code) {
  const lease = parse(file, code);
  try {
    const imports = lease.sourceFile.statements.filter(stmt => ast.isImportDeclaration(stmt) &&
      stmt.importClause?.namedBindings && !typeOnly(stmt.importClause)).map(stmt => valueImport(stmt));
    return viaBarrel(undefined, file, imports);
  } finally { lease.dispose(); }
}

// A barrel need not mention serde at the use site. Follow value re-exports only to
// select roots. The compiler resolves the binding, including shadowing and aliases.
async function viaBarrel(hook, file, imports, seen = new Set()) {
  for (const [spec, names] of imports) {
    if (names?.length === 0) continue;
    if (spec === "lith:serde") {
      if (!names || names.some(n => operations.has(n))) return true;
      continue;
    }
    if (spec.startsWith("lith:")) continue;
    let target = (await hook?.resolve?.(spec, file, { skipSelf: true }))?.id;
    if (!target && spec.startsWith(".")) {
      const local = resolve(dirname(file), spec);
      target = [local, local.replace(/\.js$/, ".ts"), local + ".ts", resolve(local, "index.ts")]
        .find(f => /\.[cm]?[jt]sx?$/.test(f) && existsSync(f));
    }
    if (!target || !/\.[cm]?[jt]sx?$/.test(target) || !existsSync(target)) continue;
    const key = JSON.stringify([target, names]);
    if (seen.has(key)) continue;
    seen.add(key);
    const text = readFileSync(target, "utf8"), next = [];
    if (!text.includes("export")) continue;
    const lease = parse(target, text);
    try {
      const locals = new Set();
      for (const stmt of lease.sourceFile.statements) {
        if (!ast.isExportDeclaration(stmt) || typeOnly(stmt)) continue;
        const items = stmt.exportClause?.elements;
        const keys = items?.filter(i => !typeOnly(i) && (!names || names.includes(i.name.text)))
          .map(i => (i.propertyName ?? i.name).text);
        if (stmt.moduleSpecifier) next.push([literal(stmt.moduleSpecifier), keys ?? names]);
        else for (const key of keys ?? []) locals.add(key);
      }
      if (locals.size) for (const stmt of lease.sourceFile.statements) {
        if (ast.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && !typeOnly(stmt.importClause))
          next.push(valueImport(stmt, locals));
      }
    } finally { lease.dispose(); }
    if (await viaBarrel(hook, target, next, seen)) return true;
  }
  return false;
}

export function lith({ tsconfig } = {}) {
  let plans, server;
  const watch = paths => server?.watcher.add(paths);
  async function transform(hook, file, code, edits, direct, imports) {
    if (!direct.size && !await viaBarrel(hook, file, imports)) return render(edits, file);
    plans ??= import("./plans.mjs").then(m => m.createPlans(tsconfig));
    const { sites, table } = await (await plans).get(file, code, watch);
    const bom = +code.startsWith("\uFEFF");
    for (const site of sites) direct.delete(site.start + bom);
    for (const [pos, op] of direct) {
      const [line, col] = new SourceEdits(code).lineCol(pos);
      throw new Error(file + ":" + (line + 1) + ":" + (col + 1) + ": " + op + " requires a static type");
    }
    if (!sites.length) return render(edits, file);
    edits ??= new SourceEdits(code);
    let prefix = "__lith";
    while (code.includes(prefix)) prefix += "_";
    const helpers = [...new Set(sites.map(s => s.op))].map(op => "__" + op + " as " + prefix + op);
    const at = code.startsWith("#!") ? code.indexOf("\n") + 1 : bom;
    edits.insert(at, 'import {' + helpers.join(",") + '} from "lith:serde";const ' + prefix + '=' + JSON.stringify(table) + ';\n', null);
    for (const { start, args, op, read, write, methods } of sites) {
      edits.replace(start + bom, args + bom, prefix + op + "([" + [prefix, read, write, methods].join(",") + "],");
    }
    return render(edits, file);
  }
  return {
    name: "lith",
    enforce: "pre",
    // Auto-prebundling would bypass transform for dependencies and hide their source locations.
    config() { return { optimizeDeps: { noDiscovery: true } }; },
    resolveId(id) {
      return modules.has(id) ? fileURLToPath(new URL("./modules/" + id.slice(5) + ".ts", import.meta.url)) : null;
    },
    transform(code, id) {
      const file = id.split("?")[0];
      if (!/\.[cm]?[jt]sx?$/.test(file) || !/lith:|\bimport\b|\\[ux]/.test(code)) return null;
      const lease = parse(file, code);
      try { return check(lease.sourceFile, code, file, this, (...args) => transform(this, file, code, ...args)); }
      finally { lease.dispose(); }
    },
    configureServer(dev) { server = dev; },
    async handleHotUpdate(ctx) {
      if (!plans) return;
      const modules = new Set(ctx.modules);
      const graph = ctx.server.moduleGraph;
      for (const file of await (await plans).change(ctx.file, watch)) {
        for (const mod of graph.getModulesByFile(file) ?? []) {
          if (modules.has(mod)) continue;
          graph.invalidateModule(mod);
          modules.add(mod);
        }
      }
      if (modules.size !== ctx.modules.length) return [...modules];
    },
    async closeBundle() {
      try { if (plans) await (await plans).close(); }
      finally { plans = undefined; closeParser(); }
    },
  };
}

export default lith;

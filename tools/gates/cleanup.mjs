// One tracked-tree scan for the four light checks, no Cargo invocation.
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "../lib/typescript.mjs";
import { parseLithConfig } from "../../packages/compiler/src/driver/project/lith-config.ts";
import { missingPolicy } from "../../packages/i18n/src/missing.ts";
import { readConfig } from "../../packages/i18n/compiler/config.mjs";
import { LITH_NODE_MODULES } from "../corpus/shims.mjs";
import { stripRustComments } from "./lex-strip.mjs";
import { productionBodies } from "./rt-entries.mjs";
import { tracked } from "./tracked.mjs";
import { environmentIssues, isProduct, PAGE } from "./environment.mjs";

const infrastructure = new Set([
  "compiler", "std", "host-node", "host-native", "llvm", "i18n", "bindgen-runtime", "tsconfig",
  "lapis", "lapis-compiler", "lapis-capability-types", "lapis-editor", "lapis-primitives", "lapis-kit",
]);

const queues = new Set([
  // Keep these three distinct delivery/close contracts.
  "packages/window/src/host/lifecycle.ts", // multiple pending next() readers
  "packages/tray/src/host/windows.ts", // Events fans out to independent subscriber queues
  "packages/app/src/host/windows-extra.ts", // ActivationFeed drains after end and closes the single-instance server
]);

const locks = new Map(); // no std::sync locks left in production crates

// Expand nested use groups without treating siblings of sync as sync imports.
function lockCount(code) {
  let count = code.match(/\bPoisonError\b/g)?.length ?? 0;
  for (const [, body] of code.matchAll(/\buse\s+([^;]+);/g)) {
    const stack = [];
    let path = "";
    for (const token of body.match(/[a-zA-Z_]\w*|[{},*]/g) ?? []) {
      if (token === "{") stack.push(path);
      else if (token === "}") { stack.pop(); path = stack.at(-1) ?? ""; }
      else if (token === ",") path = stack.at(-1) ?? "";
      else {
        path += "/" + token;
        if (/^\/std\/sync\/(?:Mutex|RwLock|Condvar|\*)$/.test(path)) count++;
      }
    }
  }
  return count;
}

// The imports from the front end that MIR still has. Each counts once. A second import or another binding in the same file is new.
const mirImports = new Map([
  ["packages/compiler/src/mir/analysis/escape-report.ts", ['import { OBJECT_REST_LANG } from "../../fe/assemble/stdlib.ts";']],
  ["packages/compiler/src/mir/lowering/m1-lower-hir.ts", ['import { arrayLengthLiteral } from "../../fe/assemble/stdlib.ts";']],
  ["packages/compiler/src/mir/ir/program-view.ts", [
    'import { mayShadowUnder } from "../../fe/assemble/shadow-writes.ts";',
    'import type { AssembledProgram } from "../../fe/assemble/program.ts";',
    'import { DECL_SHADOW } from "../../fe/assemble/decls.ts";',
    'import { libMemberName, stdLibKey } from "../../fe/assemble/stdlib.ts";',
  ]],
]);

function checkSource(file, code, issues) {
  const layer = /^packages\/compiler\/src\/(hir|mir|emit)\//.exec(file)?.[1];
  const pkg = /^packages\/([^/]+)\/src\//.exec(file)?.[1];
  const capability = pkg && !infrastructure.has(pkg);
  if (!layer && !code.includes("startsWith") && !(capability && /AsyncIterableIterator|asyncIterator/.test(code))) return;
  const existing = new Set(mirImports.get(file));
  const src = ts.parse(file, code);
  let errno = false, iterator = false, shift = false, implementsIterator = false, forbidden = false;
  function visit(node) {
    const spec = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0]
      : ts.isImportTypeNode(node) ? node.argument.literal : undefined;
    if (layer && spec && ts.isStringLiteralLikeNode(spec) && spec.text.startsWith(".")) {
      if (existing.delete(node.getText(src))) return;
      const target = posix.join(posix.dirname(file), spec.text);
      if (layer === "hir" ? /^packages\/compiler\/src\/fe(?:\/|$)/.test(target)
        : /^packages\/compiler\/src\/fe\/assemble(?:\/|\.[jt]s$|$)/.test(target)) forbidden = true;
    }
    if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword
      && node.types.some(t => (t.expression ?? t.typeName).text === "AsyncIterableIterator")) implementsIterator = true;
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === "Symbol" && node.name.text === "asyncIterator") iterator = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: obj, name } = node.expression;
      const arg = node.arguments[0];
      if (name.text === "startsWith" && arg && ts.isStringLiteralLikeNode(arg) && arg.text.startsWith("E")
        && (ts.isIdentifier(obj) ? obj.text === "message" : ts.isPropertyAccessExpression(obj) && obj.name.text === "message")) errno = true;
      if (name.text === "shift") shift = true;
    }
    node.forEachChild(visit);
  }
  visit(src);
  if (forbidden) issues["layer-deps"].push(file);
  const queue = capability && !queues.has(file) && (implementsIterator || (iterator && shift));
  if (errno || queue) issues["no-string-errno"].push(file);
}

export const cleanupNames = ["layer-deps", "no-string-errno", "rust-sync", "config-and-env-sync"];
export function checkCleanup(root, files = tracked(root), modules = LITH_NODE_MODULES) {
  const issues = Object.fromEntries(cleanupNames.map(name => [name, []]));
  const config = issues["config-and-env-sync"];
  const shims = [];
  const sources = [];
  const rust = files.filter(f => /^crates\/.*\.rs$/.test(f) && !/\/(?:tests|benches|examples)\//.test(f));
  const bodies = productionBodies(rust.map(file => join(root, file)));
  for (const file of files) {
    const path = join(root, file);
    const read = () => readFileSync(path, "utf8");
    if (isProduct(file) && (bodies.has(path) || !file.endsWith(".rs"))) sources.push([file, bodies.get(path) ?? read()]);
    if (bodies.has(path)) {
      const code = stripRustComments(bodies.get(path), { blankStrings: true });
      if (lockCount(code) > (locks.get(file) ?? 0)) issues["rust-sync"].push(file);
      if (/^crates\/lith-core\/src\/winrt[/.]/.test(file) && /\bjni\s*::|::\s*jni\b|\buse\s+[^;]*\bjni\b/.test(code))
        issues["layer-deps"].push(file);
    } else if (file === "crates/lapis-gpu/Cargo.toml") {
      if (/^\s*(?:["']?lapis-host["']?\s*=|\[.*dependencies\.["']?lapis-host["']?\]|[^#\n]*\bpackage\s*=\s*["']lapis-host["'])/m.test(read()))
        issues["layer-deps"].push(file);
    } else if (/^packages\/.*\.[cm]?[jt]sx?$/.test(file)) {
      const shim = /^packages\/host-node\/src\/lith\/([^/]+)\.mjs$/.exec(file)?.[1];
      if (shim && shim !== "als" && shim !== "unmapped") shims.push(shim);
      checkSource(file, read(), issues);
    } else if (posix.basename(file) === "package.json") {
      try {
        const { lith, exports } = JSON.parse(read());
        if (lith === undefined) continue;
        if (!lith || typeof lith !== "object" || Array.isArray(lith)) throw Error("expected lith object");
        if (lith.i18n !== undefined && (!lith.i18n || typeof lith.i18n !== "object" || Array.isArray(lith.i18n)))
          throw Error("expected lith.i18n object");
        // Legacy gettext owns sourceLocale/i18n. The driver owns the remaining fields.
        if ("i18n" in lith || "sourceLocale" in lith) readConfig(path);
        const driver = { ...lith };
        delete driver.i18n;
        delete driver.sourceLocale;
        // These three trace inputs still use the old ordered transform pipeline.
        if (/^tests\/lapis\/traces\/[^/]+\/package\.json$/.test(file) && Array.isArray(driver.macros)) {
          for (const entry of driver.macros)
            if (typeof (entry?.module ?? entry) !== "string") throw Error("invalid transform entry");
          delete driver.macros;
        }
        parseLithConfig(file, { lith: driver, exports });
        if (!missingPolicy(driver.macros?.["@typelith/i18n"]?.missing)) throw Error("invalid @typelith/i18n missing policy");
      } catch (err) { config.push(file + ": " + err.message); }
    }
  }
  if (files.includes(PAGE)) config.push(...environmentIssues(readFileSync(join(root, PAGE), "utf8"), sources));
  if (JSON.stringify(shims.sort()) !== JSON.stringify(modules))
    config.push("LITH_NODE_MODULES expected " + shims.join(", ") + ", got " + modules.join(", "));
  return issues;
}

// Compare the standard library's public declarations with its privileged binding names.
import * as ts from "../lib/typescript.mjs";
import { stdBindingName, stdLibKey } from "../../packages/compiler/src/fe/assemble/stdlib.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../packages/std/", import.meta.url));
const libFiles = readdirSync(join(root, "lib")).filter(f => f.endsWith(".d.ts")).map(f => join(root, "lib", f));
const config = ts.api().parseConfigFile(join(root, "tsconfig.json"));
const { program, checker } = ts.createProgram(config.fileNames, config.options);
const declarations = new Set();
const required = new Set();
const properties = new Set(); // the declared members that are no methods
const bound = new Set();
const errors = new Set();
const receiverInterfaces = new Set(["Array", "String", "Number", "Boolean", "BigInt", "Function", "TemplateStringsArray"]);

const declarationOf = symbol => (symbol.valueDeclaration ?? symbol.declarations[0])?.resolve();

function memberName(name) {
  if (ts.isComputedPropertyName(name)) {
    const expr = name.expression;
    if (ts.isPropertyAccessExpression(expr) && expr.expression.getText() === "Symbol") return "@@" + expr.name.text;
    return undefined;
  }
  return name.text;
}

function add(key, needsBinding, member) {
  declarations.add(key);
  if (member !== undefined && member.kind !== ts.SyntaxKind.MethodSignature && !ts.isMethodDeclaration(member) && !ts.isFunctionDeclaration(member)) properties.add(key);
  if (needsBinding) required.add(key);
}

function members(type, prefix, needsBinding) {
  for (const member of type.getProperties()) {
    const decl = declarationOf(member);
    if (!decl?.name || !libFiles.includes(decl.getSourceFile().fileName)) continue;
    const name = memberName(decl.name);
    const uniqueSymbol = (checker.getTypeOfSymbolAtLocation(member, decl).flags & ts.TypeFlags.UniqueESSymbol) !== 0;
    const typeOnlyPrototype = name === "prototype" && type.getConstructSignatures().length > 0;
    if (name === undefined) continue;
    add(prefix + "." + name, needsBinding && !uniqueSymbol && !typeOnlyPrototype, decl);
    // A namespace object's member whose type is a lib class instance (`crypto.subtle: SubtleCrypto`) also declares the static
    // paths of that instance's methods (`crypto.subtle.digest`); binding one is optional (the class implementation covers it).
    if (!needsBinding) continue;
    const memberType = checker.getTypeOfSymbolAtLocation(member, decl);
    // The methods that a prototype value declares (`Object.prototype`): binding one is optional.
    if (name === "prototype") for (const method of memberType.getProperties()) {
      const m = declarationOf(method);
      if (m?.name && checker.getTypeOfSymbolAtLocation(method, m).getCallSignatures().length && libFiles.includes(m.getSourceFile().fileName)) add(prefix + ".prototype." + memberName(m.name), false);
    }
    if (!memberType.getSymbol()?.declarations.some(d => ts.isClassDeclaration(d) && libFiles.includes(d.resolve().getSourceFile().fileName))) continue;
    for (const method of memberType.getProperties()) {
      const m = declarationOf(method);
      if (m?.name && ts.isMethodDeclaration(m) && libFiles.includes(m.getSourceFile().fileName)) {
        const methodName = memberName(m.name);
        if (methodName !== undefined) add(prefix + "." + name + "." + methodName, false);
      }
    }
  }
}

function collect(node, prefix = "") {
  if (ts.isModuleDeclaration(node)) {
    // The namespace itself (`Temporal`, `Intl`) is a value path (`const T = Temporal`): a namespace with values must bind it
    // (`__lib_Temporal`), or a read of it as a value has no declaration; a type-only one has no value.
    const ns = ts.isIdentifier(node.name) ? checker.getSymbolAtLocation(node.name) : undefined;
    add(prefix + node.name.text, ns !== undefined && (ns.flags & ts.SymbolFlags.ValueModule) !== 0);
    for (const stmt of node.body?.statements ?? []) collect(stmt, prefix + node.name.text + ".");
    return;
  }
  if (ts.isVariableStatement(node)) {
    for (const decl of node.declarationList.declarations) collect(decl, prefix);
    return;
  }
  if (ts.isInterfaceDeclaration(node)) {
    for (const m of node.members) {
      if (!m.name || ts.isNumericLiteral(m.name)) continue;
      const name = memberName(m.name);
      if (name !== undefined) add(prefix + node.name.text + ".prototype." + name, receiverInterfaces.has(node.name.text), m);
    }
    return;
  }
  if (!ts.isVariableDeclaration(node) && !ts.isClassDeclaration(node) && !ts.isFunctionDeclaration(node)) return;
  const path = prefix + node.name.text;
  const sym = checker.getSymbolAtLocation(node.name);
  const type = checker.getTypeOfSymbolAtLocation(sym, node);
  const cls = sym.declarations.some(ts.isClassDeclaration);
  const namespace = ts.isVariableDeclaration(node) && type.getProperties().length > 0 &&
    type.getSymbol()?.declarations.some(ts.isInterfaceDeclaration);
  // The subset permits Symbol solely as the qualifier of a well-known property key (TSS1015).
  add(path, path !== "Symbol");
  if (type.getCallSignatures().length) add(path + " call", ts.isVariableDeclaration(node));
  if (type.getConstructSignatures().length) add(path + " new", !cls);
  members(type, path, namespace && !cls);
}

for (const file of libFiles) for (const stmt of program.getSourceFile(file).statements) collect(stmt);

const abiFile = program.getSourceFile(join(root, "../compiler/check/required-rt-items.ts"));
const abi = abiFile.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === "REQUIRED_RT_ITEMS");
const runtimeNames = new Set(abi.members.map(m => m.name.text));
const targets = new Map();
const retired = new Set(["lib", "lang", "prim", "inline", "noinline", "reified", "jsLength"]);
for (const name of program.getSourceFileNames()) {
  if (!name.startsWith(join(root, "src") + "/")) continue;
  const file = program.getSourceFile(name);
  const visit = node => {
    for (const tag of ts.getJSDocTags(node)) {
      if (retired.has(tag.tagName.text)) errors.add(`${file.fileName} contains retired @${tag.tagName.text}`);
    }
    node.forEachChild(visit);
  };
  visit(file);
  const module = checker.getSymbolAtLocation(file);
  if (!module) continue;
  for (const exp of checker.getExportsOfModule(module)) {
    const binding = stdBindingName(exp.name);
    if (!binding) continue;
    const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
    if (targets.has(exp.name) && targets.get(exp.name) !== target) errors.add("conflicting std exports " + exp.name);
    targets.set(exp.name, target);
    if (binding.tag === "lang") {
      if (!runtimeNames.has(exp.name)) errors.add("unknown runtime item " + exp.name);
    } else {
      const decl = target.valueDeclaration?.resolve();
      if (decl && ts.isFunctionDeclaration(decl) && (binding.accessor === true) !== properties.has(binding.value)) {
        errors.add(`${exp.name}: a function for a property is exported as __lib_get_, one for a method is not`);
      }
      if (binding.value.includes(".prototype.")) {
        if (!decl || !ts.isFunctionDeclaration(decl) || decl.parameters[0]?.name.getText() !== "self") {
          errors.add(`${exp.name} must take self as its first parameter`);
        }
      }
      bound.add(stdLibKey(binding.value, binding.role));
    }
  }
}
for (const key of bound) if (!declarations.has(key)) errors.add("unknown lib binding " + key);
for (const key of required) if (!bound.has(key)) errors.add("missing lib binding " + key);
for (const msg of [...errors].sort()) console.error(msg);
console.log(`${bound.size} bindings, ${errors.size} errors`);
process.exitCode = errors.size ? 1 : 0;

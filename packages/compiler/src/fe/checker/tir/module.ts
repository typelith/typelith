// A module: the declarations of its top level come first, then its exports, then its statements, so that each may refer to any.
import * as q from "lith:native:checker";
import {
  aliased, body, declarationList, declarationsOf, declaredType, elements, end, exportClause, exportLocalTarget, exportModule, exportSpecifierTypeOnly, exportTypeOnly, exportExpressionType, expression, hasModifier,
  importClause, importModule, indexInfosOf, initializer, isAssignable, isDeclarationFile, isExportEquals, isTypeOnlyImport, kind, members, modifierFlags, namedBindings, nodeFlags, nodeName, objectFlags, pos, signatureOf,
  specifierKey, statements, symbolAt, symbolFlags, symbolName, symbolOfDeclaration, text, typeOfSymbol, undefinedType, valueDeclaration, type Checker, type Node, type Sym,
} from "../checker.gen.ts";
import {
  K_ClassDeclaration, K_Constructor, K_EmptyStatement, K_EnumDeclaration, K_ExportAssignment, K_ExportDeclaration, K_FunctionDeclaration, K_Identifier, K_ImportDeclaration, K_InterfaceDeclaration, K_MethodDeclaration, K_ModuleBlock,
  K_ModuleDeclaration, K_NamedExports, K_NamespaceImport, K_PrivateIdentifier, K_PropertyDeclaration, K_SourceFile, K_TypeAliasDeclaration, K_VariableStatement, MF_Default, MF_Export, MF_Private, MF_Static, NF_BlockScoped, NF_JsonFile,
  OF_Interface, SF_Value, SF_ValueModule,
} from "../flags.gen.ts";
import { BIND_CONST, BIND_FLAG_TDZ, BIND_IMPORT, BIND_LET } from "../../../hir/shared/bind-kinds.ts";
import {
  DECL_CLASS, DECL_CTOR, DECL_FIELD, DECL_FLAG_AMBIENT, DECL_FLAG_STATIC, DECL_FLAG_TOPLEVEL, DECL_FUNC, DECL_GLOBAL, DECL_IFACE, DECL_METHOD, EXP_STAR, IMP_NAMESPACE, IMP_TYPE,
} from "../../../hir/tree/segment.ts";
import { aliasedClass, isAmbientModule, isStdKey, type ModuleParams, type RawDiag } from "../nodes.ts";
import { ambientMemberType, declareAlias, declareClass, declareVariance } from "./classes.ts";
import { declareFunction } from "./functions.ts";
import { jsonModule } from "./json.ts";
import { nativeBinding } from "./native.ts";
import { memberPath } from "./names.ts";
import { declarePattern } from "./patterns.ts";
import { declareEnum, statement } from "./statements.ts";
import type { Signature } from "./type-words.ts";
import { TypeRejected } from "./types.ts";
import { Unit, kindText } from "./unit.ts";
import { Writer, isBrandKeys, isOverload } from "./writer.ts";

/** Writes a module that the subset rules let pass. `found` is what the writer does not support; without any, the segment is complete. */
export function writeModule(c: Checker, file: Node, params: ModuleParams): Writer {
  const w = new Writer(new Unit(c, file, params)), { seg } = w.u;
  if (nodeFlags(file) & NF_JsonFile) {
    jsonModule(w, file);
    return w;
  }
  if (params.role === "macro") {
    macroModule(w);
    return w;
  }
  if (isDeclarationFile(file)) {
    ambientModule(w);
    if (!isStdKey(params.moduleKey)) declareInterfaces(w); // a check at run time needs the body of an ambient interface like any other
    return w;
  }
  const all = nativeBinding(w, statements(file));
  for (const st of all) w.u.within(st, () => declare(w, st));
  for (const st of all) w.u.within(st, () => declareExports(w, st));
  for (const st of all) for (const id of statement(w, st)) seg.roots.push(id);
  seg.roots.push(...w.classDeclarations, ...w.decorators);
  declareInterfaces(w);
  return w;
}

// ---- the top level

function declare(w: Writer, st: Node): void {
  const { u } = w;
  switch (kind(st)) {
    case K_ImportDeclaration: return declareImport(w, st);
    case K_ExportDeclaration: {
      // `export … from` requests the module at its place, before the export pass names what it takes from it.
      const module = exportModule(st) && !exportTypeOnly(st) ? w.moduleOf(exportModule(st)) : "";
      if (module !== "") w.importRef(module, "", IMP_NAMESPACE, 0);
      return;
    }
    case K_FunctionDeclaration:
      if (!body(st)) {
        if (!isOverload(u, st)) u.unsupported(st, "an ambient function declaration");
      } else if (!nodeName(st)) u.unsupported(st, "an anonymous default-exported function");
      else declareFunction(w, st, text(nodeName(st)), DECL_FLAG_TOPLEVEL);
      return;
    case K_ClassDeclaration:
      if (nodeName(st)) declareClass(w, st, text(nodeName(st)));
      else u.unsupported(st, "an anonymous class declaration");
      return;
    case K_EnumDeclaration: return declareEnum(w, st);
    case K_VariableStatement: {
      const list = declarationList(st);
      if (!(nodeFlags(list) & NF_BlockScoped) || isBrandKeys(w, st)) return;
      for (const d of declarationsOf(list)) declareVariable(w, d, hasModifier(st, MF_Export));
    }
  }
}
function declareVariable(w: Writer, d: Node, isExported: boolean): void {
  const { c, seg } = w.u, name = nodeName(d), [, as] = w.variableKinds(d), cls = aliasedClass(d);
  if (kind(name) !== K_Identifier) return declarePattern(w, name, as, isExported);
  if (cls) return declareAlias(w, d, cls, text(name));
  const sym = w.u.symbolOf(d), type = w.variableType(sym), ref = seg.addDecl(text(name), text(name), DECL_GLOBAL, type, 0);
  w.refs.set(d, ref);
  const mayBeEarly = as === BIND_LET && !initializer(d) && !isAssignable(c, undefinedType(c), typeOfSymbol(c, sym));
  w.bind(sym, text(name), type, mayBeEarly ? as | BIND_FLAG_TDZ : as, ref);
}

function declareImport(w: Writer, st: Node): void {
  const { u } = w, { c } = u, clause = importClause(st), uri = u.params.assets.get(text(importModule(st)));
  if (uri !== undefined) {
    if (!clause || isTypeOnlyImport(clause)) return;
    if (!nodeName(clause) || namedBindings(clause)) u.unsupported(st, "static assets require a default import");
    else w.assets.set(symbolOfDeclaration(c, clause), uri);
    return;
  }
  const module = w.moduleOf(importModule(st));
  if (module === "" || clause && isTypeOnlyImport(clause)) return;
  // An import that is not type-only requests the module whatever it binds: when no binding does, the edge is recorded for its order of evaluation.
  let requested = false;
  const bind = (local: Node, d: Node, path: string): void => {
    const alias = symbolOfDeclaration(c, d), to = aliased(c, alias), file = to && symbolFlags(to) & SF_ValueModule ? valueDeclaration(to) : 0 as Node;
    if (file && kind(file) === K_SourceFile && !(nodeFlags(file) & NF_JsonFile)) {
      // The module exports a namespace import (`import * as X …; export { X }`): the binding is a namespace import of that module.
      const of = w.moduleOfSymbol(to, importModule(st));
      if (of === "") return;
      if (!requested && of !== module) w.importRef(module, "", IMP_NAMESPACE, 0); // the module that is named here comes first
      requested = true;
      w.bind(alias, text(local), 0, BIND_IMPORT, w.importRef(of, "", IMP_NAMESPACE, 0));
      return;
    }
    const [as, type] = w.importedAs(to);
    if (as === IMP_TYPE) return;
    requested = true;
    w.bind(alias, text(local), type, BIND_IMPORT, w.importRef(module, path, as, type));
  };
  if (clause && nodeName(clause)) bind(nodeName(clause), clause, "default");
  const named = clause ? namedBindings(clause) : clause;
  if (named && kind(named) === K_NamespaceImport) {
    w.bind(symbolOfDeclaration(c, named), text(nodeName(named)), 0, BIND_IMPORT, w.importRef(module, "", IMP_NAMESPACE, 0));
    return;
  }
  for (const s of named ? elements(named) : []) if (!isTypeOnlyImport(s)) bind(nodeName(s), s, text(specifierKey(s)));
  if (!requested) w.importRef(module, "", IMP_NAMESPACE, 0);
}

// ---- exports

/** The declaration that `export default name` exports: a class or function above it. Any other expression is a value taken when the statement runs. */
export function defaultDeclaration(w: Writer, st: Node): number {
  const sym = kind(expression(st)) === K_Identifier ? symbolAt(w.u.c, expression(st)) : 0 as Sym, d = sym ? valueDeclaration(sym) : 0 as Node;
  return d && (kind(d) === K_ClassDeclaration || kind(d) === K_FunctionDeclaration) && end(d) <= pos(st) ? w.refs.get(d) ?? 0 : 0;
}

function declareExports(w: Writer, st: Node): void {
  const { u } = w, { c, seg } = u;
  switch (kind(st)) {
    case K_FunctionDeclaration: case K_ClassDeclaration: case K_EnumDeclaration: {
      const ref = w.refs.get(st);
      if (ref !== undefined && hasModifier(st, MF_Export)) seg.addExport(hasModifier(st, MF_Default) ? "default" : text(nodeName(st)), ref, "", 0);
      return;
    }
    case K_VariableStatement:
      if (hasModifier(st, MF_Export)) for (const d of declarationsOf(declarationList(st))) if (w.refs.has(d)) seg.addExport(text(nodeName(d)), w.refs.get(d)!, "", 0);
      return;
    case K_ExportDeclaration: return exportList(w, st);
    case K_ExportAssignment: {
      if (isExportEquals(st)) return u.unsupported(st, "`export =`");
      const declared = defaultDeclaration(w, st);
      if (declared !== 0) return seg.addExport("default", declared, "", 0);
      const type = w.types.of(exportExpressionType(c, st));
      w.override.set(expression(st), type);
      const ref = seg.addDecl("default", "default", DECL_GLOBAL, type, 0);
      w.bind(u.symbolOf(st), "default", type, BIND_CONST, ref);
      seg.addExport("default", ref, "", 0);
    }
  }
}
function exportList(w: Writer, st: Node): void {
  const { u } = w, { c, seg } = u, clause = exportClause(st);
  if (exportTypeOnly(st)) return;
  if (!exportModule(st)) {
    if (!clause || kind(clause) !== K_NamedExports) return u.unsupported(st, "this export form");
    for (const s of elements(clause)) {
      if (exportSpecifierTypeOnly(s)) continue;
      const sym = exportLocalTarget(c, s), ref = w.refOf(sym) || (w.enums.get(sym) ?? 0);
      if (ref !== 0) seg.addExport(text(nodeName(s)), ref, "", 0);
      else if (!sym || symbolFlags(sym) & SF_Value) u.unsupported(specifierKey(s), "exporting this binding");
    }
    return;
  }
  const module = w.moduleOf(exportModule(st));
  if (module === "") return;
  if (!clause) return seg.addExport("*", 0, module, EXP_STAR);
  if (kind(clause) !== K_NamedExports) return u.unsupported(st, "`export * as ns from`");
  for (const s of elements(clause)) {
    if (exportSpecifierTypeOnly(s)) continue;
    const [as, type] = w.importedAs(aliased(c, symbolOfDeclaration(c, s)));
    seg.addExport(text(nodeName(s)), w.importRef(module, text(specifierKey(s)), as, type), "", 0);
  }
}

// ---- interfaces: DECL_IFACE with the structural body, merged declarations and `extends` included. An interface with an index signature is
// written as a dictionary and never named; one whose body is outside the model has none, and its uses report that.

function declareInterfaces(w: Writer): void {
  const { u } = w, { c } = u, seen = new Set<Sym>();
  const one = (n: Node): void => {
    const sym = symbolAt(c, nodeName(n)), own = u.params.moduleKey + "#";
    if (!sym || seen.has(sym)) return;
    seen.add(sym);
    const key = w.names.defKey(n), t = declaredType(c, sym);
    if (key === undefined || !key.startsWith(own) || !t || !(objectFlags(t) & OF_Interface) || indexInfosOf(c, t).length > 0) return;
    const type = u.within(n, () => w.types.attemptMembers(t));
    if (!(type instanceof TypeRejected)) declareVariance(w, u.seg.addDecl(key.slice(own.length), symbolName(sym), DECL_IFACE, type, 0), t);
  };
  const all = u.tree(u.file);
  for (let i = 0; i < all.count; i++) if (all.kind(i) === K_InterfaceDeclaration) one(all.node(i));
}

// ---- macros: each exported constant is a declaration of its signature, and nothing else of the file belongs to the program

function macroModule(w: Writer): void {
  const { u } = w, { seg } = u;
  for (const st of statements(u.file)) u.within(st, () => {
    if (kind(st) !== K_VariableStatement || !hasModifier(st, MF_Export)) return;
    for (const d of declarationsOf(declarationList(st))) {
      if (kind(nodeName(d)) !== K_Identifier) return u.unsupported(d, "a macro with a destructuring name");
      const name = text(nodeName(d));
      seg.addExport(name, seg.addDecl(name, name, DECL_GLOBAL, w.typeOfSymbol(u.symbolOf(d)), DECL_FLAG_AMBIENT), "", 0);
    }
  });
}

// ---- declaration files: no code, only declarations flagged as ambient

/** The statements of a declaration file, with the body of the one ambient module that it may declare in place of it */
function ambientStatements(w: Writer): Node[] {
  let count = 0;
  return statements(w.u.file).flatMap((st) => {
    if (!isAmbientModule(st)) return [st];
    if (++count > 1) {
      w.u.unsupported(st, "a declaration file declaring more than one ambient module");
      return [];
    }
    return body(st) && kind(body(st)) === K_ModuleBlock ? statements(body(st)) : [];
  });
}

function ambientModule(w: Writer): void {
  const { u } = w, { c, seg } = u, lists: Node[] = [];
  let fallback = 0 as Node;
  const add = (st: Node, sym: Sym, name: string, as: number, type: number): number => {
    const known = w.ambient.get(sym);
    if (known !== undefined) return known;
    const ref = seg.addDecl(name, name, as, type, DECL_FLAG_AMBIENT);
    w.ambient.set(sym, ref);
    if (hasModifier(st, MF_Export)) seg.addExport(name, ref, "", 0);
    return ref;
  };
  const one = (st: Node): void => {
    switch (kind(st)) {
      case K_ImportDeclaration: return declareImport(w, st);
      case K_FunctionDeclaration: {
        if (!nodeName(st)) return u.unsupported(st, "an anonymous ambient function");
        const sym = u.symbolOf(st);
        add(st, sym, text(nodeName(st)), DECL_FUNC, w.typeOfSymbol(sym));
        return;
      }
      case K_VariableStatement:
        for (const d of declarationsOf(declarationList(st))) {
          if (kind(nodeName(d)) !== K_Identifier) u.unsupported(d, "an ambient destructuring declaration");
          else add(st, u.symbolOf(d), text(nodeName(d)), DECL_GLOBAL, w.typeOfSymbol(u.symbolOf(d)));
        }
        return;
      case K_ClassDeclaration: {
        if (!nodeName(st)) return u.unsupported(st, "an anonymous ambient class");
        const sym = u.symbolOf(st), ref = add(st, sym, text(nodeName(st)), DECL_CLASS, w.declaredType(sym));
        declareVariance(w, ref, declaredType(c, sym));
        return ambientMembers(w, st, sym, ref);
      }
      case K_EnumDeclaration: return declareEnum(w, st);
      case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EmptyStatement: case K_ModuleDeclaration: return;
      case K_ExportDeclaration:
        if (exportModule(st)) declareExports(w, st);
        else lists.push(st); // it may name what is declared below
        return;
      case K_ExportAssignment:
        if (isExportEquals(st) || kind(expression(st)) !== K_Identifier) u.unsupported(st, "ambient export assignment other than a default identifier");
        else fallback = expression(st);
        return;
      default: u.unsupported(st, "declaration-file statement of the form " + kindText(st));
    }
  };
  for (const st of ambientStatements(w)) u.within(st, () => one(st));
  for (const st of lists) u.within(st, () => declareExports(w, st));
  if (!fallback) return;
  const ref = w.ambient.get(symbolAt(c, fallback));
  if (ref !== undefined) seg.addExport("default", ref, "", 0);
  else u.unsupported(fallback, "ambient default export without a local value declaration");
}
/** `new C(…)` of a native class calls its Rust entry: overloads are one DECL_CTOR with every signature, and a private constructor has none. */
function ambientMembers(w: Writer, cls: Node, sym: Sym, owner: number): void {
  const { u } = w, { c, seg } = u, path = text(nodeName(cls)), all = members(cls), signatures: Signature[] = [];
  let isPublic = true;
  for (const m of all) {
    if (kind(m) !== K_Constructor) continue;
    const s = modifierFlags(m) & MF_Private ? undefined : w.types.attemptSignature(signatureOf(c, m), w.declaredType(sym));
    if (s instanceof TypeRejected) w.types.reject(s);
    if (s === undefined || s instanceof TypeRejected) isPublic = false;
    else signatures.push(s);
  }
  if (isPublic && signatures.length > 0) seg.addDecl(path + ".constructor", "constructor", DECL_CTOR, u.types.func(signatures), DECL_FLAG_AMBIENT, owner);
  for (const m of all) {
    const name = nodeName(m), k = kind(m);
    if (k === K_Constructor || !name || kind(name) !== K_Identifier && kind(name) !== K_PrivateIdentifier) continue;
    if (k !== K_MethodDeclaration && k !== K_PropertyDeclaration) {
      u.unsupported(m, "ambient class member of the form " + kindText(m));
      continue;
    }
    const of = u.symbolOf(m), isStatic = (modifierFlags(m) & MF_Static) !== 0;
    if (w.ambient.has(of)) continue;
    const type = ambientMemberType(w, m, of);
    w.ambient.set(of, seg.addDecl(memberPath(path, text(name), isStatic), text(name), k === K_MethodDeclaration ? DECL_METHOD : DECL_FIELD, type, DECL_FLAG_AMBIENT | (isStatic ? DECL_FLAG_STATIC : 0), owner));
  }
}

/** The byte offsets of the lines */
export const lineStarts = (file: Node): Uint32Array => { const bytes = new Uint8Array(q.lineStarts(file)); return new Uint32Array(bytes.buffer, 0, bytes.byteLength >> 2); };
export type { RawDiag };

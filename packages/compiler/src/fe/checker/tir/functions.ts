// Functions: the node of a function-like declaration, its parameters, and the functions, classes and enums that a scope declares ahead of its
// statements.
import {
  body, declarationList, declarationsOf, functionFlags, hasModifier, initializer, kind, localSymbol, nodeName, parameters, parent, restToken, symbolName, symbolOfDeclaration, text, typeOfSymbol, withUndefined, type Node,
} from "../checker.gen.ts";
import {
  K_ArrowFunction, K_Block, K_ClassDeclaration, K_Constructor, K_EnumDeclaration, K_FunctionDeclaration, K_FunctionExpression, K_Identifier, K_VariableStatement, MF_ParameterPropertyModifier, UF_Async, UF_Generator,
} from "../flags.gen.ts";
import { FLAG_FN_ASYNC, FLAG_FN_GENERATOR, FLAG_FN_PROTOTYPE, HK_BLOCK, HK_RETURN, TK_ARROW_FN, TK_FN_EXPR, TK_IDENT, TK_PAT_ASSIGN, TK_VAR_STMT, VAR_LET } from "../../../hir/schema.ts";
import { BIND_CONST, BIND_FLAG_HAS_DEFAULT, BIND_FLAG_PARAM_PATTERN, BIND_FUNC, BIND_LET, BIND_PARAM } from "../../../hir/shared/bind-kinds.ts";
import { DECL_FLAG_ASYNC, DECL_FLAG_FN_PROTOTYPE, DECL_FLAG_GENERATOR, DECL_FLAG_MACRO_NAME, DECL_FLAG_NO_SIDE_EFFECTS, DECL_FUNC } from "../../../hir/tree/segment.ts";
import { TY_UNDEFINED } from "../../../hir/types/type-tags.ts";
import { isMacroName } from "../macros.ts";
import { aliasedClass } from "../nodes.ts";
import { constructorBody, declareAlias, declareClass } from "./classes.ts";
import { expr } from "./expressions.ts";
import { bindingPattern } from "./patterns.ts";
import { block, declareEnum } from "./statements.ts";
import type { Writer } from "./writer.ts";

/** An arrow function, a function expression or a method of an object literal: a function value. One with a name gets a declaration of its own. */
export function functionValue(w: Writer, n: Node, type: number): number {
  const name = w.names.evaluationName(n), ref = name === "" ? 0 : w.u.seg.addDecl(w.names.localPath(n), name, DECL_FUNC, type, 0);
  if (ref !== 0 && kind(n) === K_FunctionExpression && nodeName(n)) w.bind(symbolOfDeclaration(w.u.c, n), name, type, BIND_CONST, ref);
  return functionNode(w, n, kind(n) === K_ArrowFunction ? TK_ARROW_FN : TK_FN_EXPR, ref, type);
}

export function functionNode(w: Writer, n: Node, as: number, ref: number, type: number): number {
  const { u } = w, flags = functionKind(w, n, ref), around = w.prologue;
  w.prologue = [];
  // `this: T` is part of the type and no parameter.
  const params = parameters(n).filter((p) => kind(nodeName(p)) !== K_Identifier || text(nodeName(p)) !== "this").map((p) => parameter(w, p, ref));
  const prologue = w.prologue, of = body(n);
  w.prologue = around;
  let code: number;
  if (!of) {
    u.unsupported(n, "a function without a body");
    code = u.seg.slice(HK_BLOCK, 0, 0, [], u.pos(n));
  } else if (kind(n) === K_Constructor) code = constructorBody(w, n);
  else code = kind(of) === K_Block ? block(w, of) : expr(w, of);
  if (prologue.length > 0) {
    const rest = u.seg.kindOf(code) === HK_BLOCK ? code : u.seg.node(HK_RETURN, 0, 0, code, 0, u.pos(of));
    code = u.seg.slice(HK_BLOCK, 0, 0, [...prologue, rest], u.pos(n));
  }
  return u.seg.headSlice(as, flags, type, ref, [code, ...params], u.pos(n));
}
/** The flags of the node, which its declaration has too. t6-closures gives a value without a declaration one with the flags of the node. */
function functionKind(w: Writer, n: Node, ref: number): number {
  const of = functionFlags(n), isAsync = (of & UF_Async) !== 0, isGenerator = (of & UF_Generator) !== 0;
  // A `function` has a `prototype`; an arrow function, a method, an accessor and a plain async function have none.
  const hasPrototype = (kind(n) === K_FunctionDeclaration || kind(n) === K_FunctionExpression) && (!isAsync || isGenerator);
  const declared = (isAsync ? DECL_FLAG_ASYNC : 0) | (isGenerator ? DECL_FLAG_GENERATOR : 0) | (hasPrototype ? DECL_FLAG_FN_PROTOTYPE : 0);
  if (ref !== 0 && declared !== 0) w.u.seg.addDeclFlags(ref, declared);
  return (isAsync ? FLAG_FN_ASYNC : 0) | (isGenerator ? FLAG_FN_GENERATOR : 0) | (hasPrototype ? FLAG_FN_PROTOTYPE : 0);
}

/**
 * A parameter is TK_IDENT, or TK_PAT_ASSIGN(TK_IDENT, default). With a default, the binding has the type that callers see, undefined included;
 * the identifier and the reads in the body have the declared type.
 */
function parameter(w: Writer, p: Node, owner: number): number {
  const { u } = w, { c, seg } = u, name = nodeName(p), sym = u.symbolOf(p), t = typeOfSymbol(c, sym), value = initializer(p), isProperty = hasModifier(p, MF_ParameterPropertyModifier);
  if (kind(name) !== K_Identifier) {
    // The slot is a parameter with the checker's name for it; the pattern is a declaration at the start of the body.
    let type = w.types.of(t);
    if (value) type = u.types.union([type, u.types.prim(TY_UNDEFINED)]);
    const bind = w.bind(sym, symbolName(sym), type, BIND_PARAM | BIND_FLAG_PARAM_PATTERN | (value ? BIND_FLAG_HAS_DEFAULT : 0), owner), pattern = bindingPattern(w, name, BIND_LET);
    return declared(w, p, bind, type, pattern, value ? expr(w, value) : 0);
  }
  if (isProperty && kind(parent(p)) !== K_Constructor) u.unsupported(p, "a parameter property outside a constructor");
  const type = w.types.of(t);
  if (value && restToken(p)) u.unsupported(p, "a rest parameter with a default value");
  const outer = value ? w.types.of(withUndefined(c, t)) : type;
  // The slot is reserved in the order of the signature. A closure in a default may bind the variable itself before it is published here.
  const bind = w.bind(0 as typeof sym, text(name), outer, BIND_PARAM, owner), init = value ? expr(w, value) : 0;
  const local = isProperty ? localSymbol(parent(p), text(name)) || sym : sym, captured = w.binds.get(local);
  if (captured !== undefined) {
    w.binds.set(sym, captured);
    seg.addBindFlags(bind, BIND_FLAG_PARAM_PATTERN | (init !== 0 ? BIND_FLAG_HAS_DEFAULT : 0));
    return declared(w, p, bind, outer, seg.node(TK_IDENT, 0, type, captured, w.str(text(name)), u.pos(name)), init);
  }
  w.binds.set(sym, bind);
  w.binds.set(local, bind);
  const id = seg.node(TK_IDENT, 0, type, bind, w.str(text(name)), u.pos(name));
  return init === 0 ? id : seg.node(TK_PAT_ASSIGN, 0, outer, id, init, u.pos(p));
}
/** `let <target> = <parameter>` at the start of the body; gives the identifier of the slot */
function declared(w: Writer, p: Node, bind: number, type: number, target: number, init: number): number {
  const { seg } = w.u, at = w.u.pos(p), name = symbolName(w.u.symbolOf(p)), slot = (): number => seg.node(TK_IDENT, 0, type, bind, w.str(name), at);
  const to = init === 0 ? target : seg.node(TK_PAT_ASSIGN, 0, type, target, init, at);
  w.prologue.push(seg.node(TK_VAR_STMT, VAR_LET, 0, to, slot(), at));
  return slot();
}

/**
 * Declares what the statements of a scope may refer to before it is written: its functions, which are hoisted, its classes and const class
 * aliases, which closures above them name, and its enums.
 */
export function predeclare(w: Writer, statements: readonly Node[]): void {
  for (const st of statements) {
    if (w.refs.has(st)) continue;
    switch (kind(st)) {
      case K_FunctionDeclaration:
        if (nodeName(st) && body(st)) declareFunction(w, st, w.names.localPath(st), 0);
        break;
      case K_ClassDeclaration:
        if (nodeName(st) && w.names.localPath(st) !== "") declareClass(w, st, w.names.localPath(st));
        break;
      case K_EnumDeclaration: declareEnum(w, st); break;
      case K_VariableStatement:
        for (const d of declarationsOf(declarationList(st))) {
          const cls = aliasedClass(d), path = cls ? w.names.localPath(cls) : "";
          if (path !== "" && !w.refs.has(d)) declareAlias(w, d, cls, path);
        }
    }
  }
}
export function declareFunction(w: Writer, d: Node, path: string, flags: number): number {
  const sym = w.u.symbolOf(d), type = w.functionType(d, sym), name = text(nodeName(d));
  const ref = w.u.seg.addDecl(path, name, DECL_FUNC, type, flags | w.hint(d, "__NO_SIDE_EFFECTS__", DECL_FLAG_NO_SIDE_EFFECTS)
    | (isMacroName(w.u.c, d, w.u.params) ? DECL_FLAG_MACRO_NAME : 0));
  w.refs.set(d, ref);
  w.bind(sym, name, type, BIND_FUNC, ref);
  return ref;
}

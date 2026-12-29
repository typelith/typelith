// Statements. A statement of the program gives any number of nodes: none for a type, one per variable of a declaration.
import {
  awaitModifier, blockOf, caseBlock, catchClause, clauses, declarationList, declarationsOf, elseStatement, expression, finallyBlock, forCondition, forIncrementor, forInitializer, hasModifier, initializer,
  kind, labelOf, nodeFlags, nodeName, statementOf, statements, text, thenStatement, tryBlock, typeOfSymbol, variableOf, type Node,
} from "../checker.gen.ts";
import {
  K_Block, K_BreakStatement, K_CaseClause, K_ClassDeclaration, K_ContinueStatement, K_DebuggerStatement, K_DoStatement, K_EmptyStatement, K_EnumDeclaration, K_ExportAssignment, K_ExportDeclaration, K_ExpressionStatement,
  K_ForInStatement, K_ForOfStatement, K_ForStatement, K_FunctionDeclaration, K_Identifier, K_IfStatement, K_ImportDeclaration, K_InterfaceDeclaration, K_LabeledStatement, K_ModuleDeclaration, K_ReturnStatement, K_SwitchStatement,
  K_ThrowStatement, K_TryStatement, K_TypeAliasDeclaration, K_VariableDeclarationList, K_VariableStatement, K_WhileStatement, MF_Ambient, NF_Const,
} from "../flags.gen.ts";
import {
  FLAG_FOR_AWAIT, HK_BLOCK, HK_BREAK, HK_CASE, HK_CATCH, HK_CONTINUE, HK_EXPR_STMT, HK_IF, HK_RETURN, HK_SWITCH, HK_THROW, HK_TRY, TK_CLASS_DECL, TK_DO_WHILE, TK_FOR, TK_FOR_IN, TK_FOR_OF, TK_FUNC_DECL, TK_IDENT, TK_LABELED,
  TK_VAR_STMT, TK_WHILE, VAR_CONST,
} from "../../../hir/schema.ts";
import { BIND_CATCH, BIND_CONST, BIND_LET } from "../../../hir/shared/bind-kinds.ts";
import { DECL_ENUM } from "../../../hir/tree/segment.ts";
import { TY_STRING } from "../../../hir/types/type-tags.ts";
import { aliasedClass } from "../nodes.ts";
import { checkCaptures, classNode } from "./classes.ts";
import { expr } from "./expressions.ts";
import { functionNode, predeclare } from "./functions.ts";
import { defaultDeclaration } from "./module.ts";
import { bindingPattern, loopTarget, widenLiteral } from "./patterns.ts";
import { TypeRejected } from "./types.ts";
import { kindText } from "./unit.ts";
import { isBrandKeys, isOverload, type Writer } from "./writer.ts";

export function block(w: Writer, n: Node): number {
  predeclare(w, statements(n));
  return w.u.seg.slice(HK_BLOCK, 0, 0, statements(n).flatMap((st) => statement(w, st)), w.u.pos(n));
}
/** The statement as one node */
function single(w: Writer, n: Node): number {
  const all = statement(w, n);
  return all.length === 1 ? all[0]! : w.u.seg.slice(HK_BLOCK, 0, 0, all, w.u.pos(n));
}
export const statement = (w: Writer, n: Node): number[] => w.u.within(n, () => write(w, n));

function write(w: Writer, n: Node): number[] {
  const { u } = w, { seg } = u, p = u.pos(n);
  switch (kind(n)) {
    case K_ImportDeclaration: case K_ExportDeclaration: case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EmptyStatement: return [];
    case K_ExportAssignment: {
      const bind = defaultDeclaration(w, n) === 0 ? w.binds.get(u.symbolOf(n)) : undefined;
      if (bind === undefined) return [];
      const to = seg.node(TK_IDENT, 0, seg.bindType(bind), bind, w.str("default"), p);
      return [seg.node(TK_VAR_STMT, VAR_CONST, 0, to, expr(w, expression(n)), p)];
    }
    case K_Block: return [block(w, n)];
    case K_ExpressionStatement: return [seg.node(HK_EXPR_STMT, 0, 0, expr(w, expression(n)), 0, p)];
    case K_VariableStatement:
      if (isBrandKeys(w, n)) return [];
      if (hasModifier(n, MF_Ambient)) {
        u.unsupported(n, "an ambient variable declaration");
        return [];
      }
      return variables(w, declarationList(n));
    case K_FunctionDeclaration: {
      if (isOverload(u, n)) return [];
      const ref = w.refs.get(n);
      if (ref === undefined) return refused(w, n, "a function declaration in this position");
      const fn = functionNode(w, n, TK_FUNC_DECL, ref, 0);
      seg.setBody(ref, fn);
      return [fn];
    }
    case K_ClassDeclaration:
      if (!w.refs.has(n)) return refused(w, n, "a class declaration in this position");
      if (w.names.localPath(n) !== "") checkCaptures(w, n);
      return [classNode(w, n, TK_CLASS_DECL, 0)];
    case K_IfStatement: {
      const otherwise = elseStatement(n) ? single(w, elseStatement(n)) : 0, test = expr(w, expression(n));
      return [seg.struct(HK_IF, 0, 0, test, [single(w, thenStatement(n)), otherwise], p)];
    }
    case K_WhileStatement: { const test = expr(w, expression(n)); return [seg.struct(TK_WHILE, 0, 0, 0, [test, single(w, statementOf(n))], p)]; }
    case K_DoStatement: { const run = single(w, statementOf(n)); return [seg.struct(TK_DO_WHILE, 0, 0, 0, [run, expr(w, expression(n))], p)]; }
    case K_ForStatement: {
      const from = forInitializer(n);
      let init = 0;
      if (from && kind(from) === K_VariableDeclarationList) {
        const list = variables(w, from);
        if (list.length === 0) return [];
        init = list.length === 1 ? list[0]! : seg.slice(HK_BLOCK, 0, 0, list, u.pos(from));
      } else if (from) init = expr(w, from);
      const test = forCondition(n) ? expr(w, forCondition(n)) : 0, step = forIncrementor(n) ? expr(w, forIncrementor(n)) : 0;
      return [seg.struct(TK_FOR, 0, 0, 0, [init, test, step, single(w, statementOf(n))], p)];
    }
    case K_ForInStatement: case K_ForOfStatement: return loop(w, n);
    case K_ReturnStatement: return [seg.node(HK_RETURN, 0, 0, expression(n) ? expr(w, expression(n)) : 0, 0, p)];
    case K_ThrowStatement: return [seg.node(HK_THROW, 0, 0, expr(w, expression(n)), 0, p)];
    case K_BreakStatement: case K_ContinueStatement: return [seg.node(kind(n) === K_BreakStatement ? HK_BREAK : HK_CONTINUE, 0, 0, labelOf(n) ? w.str(text(labelOf(n))) : 0, 0, p)];
    case K_LabeledStatement: { const run = single(w, statementOf(n)); return [seg.node(TK_LABELED, 0, 0, run, w.str(text(labelOf(n))), p)]; }
    case K_TryStatement: {
      const run = block(w, tryBlock(n)), caught = catchClause(n), handler = caught ? catchNode(w, caught) : 0;
      return [seg.struct(HK_TRY, 0, 0, run, [handler, finallyBlock(n) ? block(w, finallyBlock(n)) : 0], p)];
    }
    case K_SwitchStatement: {
      const value = expr(w, expression(n)), all = clauses(caseBlock(n)), cases: number[] = [];
      for (const clause of all) predeclare(w, statements(clause));
      for (const clause of all) {
        const test = kind(clause) === K_CaseClause ? expr(w, expression(clause)) : 0;
        cases.push(seg.headSlice(HK_CASE, 0, 0, test, statements(clause).flatMap((st) => statement(w, st)), u.pos(clause)));
      }
      return [seg.headSlice(HK_SWITCH, 0, 0, value, cases, p)];
    }
    case K_EnumDeclaration:
      declareEnum(w, n);
      return [];
    case K_ModuleDeclaration:
      u.report(n, "TSS1025", "`namespace` / `declare global` / `declare module` are not allowed");
      return [];
    case K_DebuggerStatement: return refused(w, n, "`debugger`");
    default: return refused(w, n, "statement of the form " + kindText(n));
  }
}
function refused(w: Writer, n: Node, what: string): number[] {
  w.u.unsupported(n, what);
  return [];
}

function catchNode(w: Writer, clause: Node): number {
  const { u } = w, d = variableOf(clause);
  let bind = 0, pattern = 0;
  if (d && kind(nodeName(d)) === K_Identifier) {
    const sym = u.symbolOf(d), type = w.typeOfSymbol(sym), name = text(nodeName(d));
    bind = w.bind(sym, name, type, BIND_CATCH, 0);
    pattern = u.seg.node(TK_IDENT, 0, type, bind, w.str(name), u.pos(d));
  } else if (d) pattern = bindingPattern(w, nodeName(d), BIND_LET);
  return u.seg.struct(HK_CATCH, 0, 0, bind, [pattern, block(w, blockOf(clause))], u.pos(clause));
}

/** TK_FOR_OF and TK_FOR_IN have one shape: [left, iterated value, body]. */
function loop(w: Writer, n: Node): number[] {
  const { u } = w, { seg } = u, isIn = kind(n) === K_ForInStatement, from = forInitializer(n);
  let to: number;
  if (kind(from) === K_VariableDeclarationList) {
    if (isIn) bindKey(w, from);
    const list = variables(w, from);
    if (list.length !== 1) return [];
    to = list[0]!;
    if (isIn && seg.kindOf(seg.firstOf(to)) !== TK_IDENT) return refused(w, from, "a destructuring pattern as the `for..in` variable");
  } else to = loopTarget(w, n);
  const value = expr(w, expression(n)), flags = !isIn && awaitModifier(n) ? FLAG_FOR_AWAIT : 0;
  return [seg.struct(isIn ? TK_FOR_IN : TK_FOR_OF, flags, 0, 0, [to, value, single(w, statementOf(n))], u.pos(n))];
}
/** The key of a generic value has the type `Extract<keyof T, string>`, which is outside the model: it is a string. */
function bindKey(w: Writer, list: Node): void {
  const [d, ...more] = declarationsOf(list), sym = d !== undefined && more.length === 0 && kind(nodeName(d)) === K_Identifier ? w.u.symbolOf(d) : undefined;
  if (d === undefined || !sym || w.binds.has(sym) || !(w.types.attempt(typeOfSymbol(w.u.c, sym)) instanceof TypeRejected)) return;
  w.bind(sym, text(nodeName(d)), w.u.types.prim(TY_STRING), nodeFlags(list) & NF_Const ? BIND_CONST : BIND_LET, 0);
}

function variables(w: Writer, list: Node): number[] {
  const { u } = w, { seg } = u, out: number[] = [];
  for (const d of declarationsOf(list)) {
    const [as, bindAs] = w.variableKinds(d), name = nodeName(d), init = initializer(d), cls = aliasedClass(d);
    if (kind(name) !== K_Identifier) {
      const pattern = bindingPattern(w, name, bindAs);
      if (init) widenLiteral(w, init);
      out.push(seg.node(TK_VAR_STMT, as, 0, pattern, init ? expr(w, init) : 0, u.pos(d)));
      continue;
    }
    if (cls && w.refs.has(cls)) {
      if (w.names.localPath(cls) !== "") checkCaptures(w, cls);
      out.push(classNode(w, cls, TK_CLASS_DECL, 0));
      continue;
    }
    const sym = u.symbolOf(d);
    let bind = w.binds.get(sym);
    const type = bind === undefined ? w.variableType(sym) : seg.bindType(bind);
    bind ??= w.bind(sym, text(name), type, bindAs, 0);
    const to = seg.node(TK_IDENT, 0, type, bind, w.str(text(name)), u.pos(name));
    out.push(seg.node(TK_VAR_STMT, as, 0, to, init ? expr(w, init) : 0, u.pos(d)));
  }
  return out;
}

/** An enum is a declaration only: its members are constants where they are read. */
export function declareEnum(w: Writer, n: Node): void {
  if (w.refs.has(n)) return;
  const sym = w.u.symbolOf(n), name = text(nodeName(n)), type = w.u.within(n, () => w.declaredType(sym)), ref = w.u.seg.addDecl(w.names.localPath(n) || name, name, DECL_ENUM, type, 0);
  w.refs.set(n, ref);
  w.enums.set(sym, ref);
}

// Props destructuring on the Web, the twin of the native macro/destructure-spread.ts: a function
// with JSX that destructures its first parameter (`function Btn({ size = "md", label, ...rest }: P)`, or a first statement
// `const { … } = p`) reads each destructured prop where it is used, so a read inside an effect, a prop or a child tracks it.
// `rest` stays live when it is only spread into JSX, otherwise it is JavaScript's own rest. A default that is no literal and no module
// function or class is evaluated once, as in JavaScript; a computed key, a nested pattern or a binding that is written leaves the
// whole function as it is.
import { ast, each, shadowed } from "../../i18n/compiler/syntax.ts";
import { Span } from "../../i18n/compiler/edits.ts";
import type { Piece, SourceEdits } from "../../i18n/compiler/edits.ts";

type Fn = ast.FunctionDeclaration | ast.FunctionExpression | ast.ArrowFunction;
interface Prop { readonly name: string; readonly key: string; readonly element: ast.BindingElement }

const spanOf = (n: ast.Node): Span => new Span(n.getStart(), n.end);
const comma = (items: readonly Piece[]): Piece[] => items.flatMap((item, i) => i ? [", ", item] : [item]);
const isJsx = (n: ast.Node): boolean => ast.isJsxElement(n) || ast.isJsxSelfClosingElement(n) || ast.isJsxFragment(n);
const hasJsx = (n: ast.Node): boolean => isJsx(n) || n.forEachChild(child => hasJsx(child) || undefined) === true;
function bare(e: ast.Expression): ast.Expression {
  while (ast.isParenthesizedExpression(e) || ast.isAsExpression(e) || ast.isSatisfiesExpression(e) || ast.isNonNullExpression(e)) e = e.expression;
  return e;
}

/** An identifier that reads (or writes) a variable: not a declared, member, attribute or label name, nor an intrinsic tag. */
function isReference(id: ast.Identifier): boolean {
  const parent: ast.Node = id.parent, named = parent as ast.Node & { name?: ast.Node; propertyName?: ast.Node; label?: ast.Node };
  if (ast.isShorthandPropertyAssignment(parent)) return true;
  if ((ast.isJsxOpeningElement(parent) || ast.isJsxSelfClosingElement(parent)) && /^[a-z]/.test(id.text)) return false;
  return named.name !== id && named.propertyName !== id && named.label !== id;
}

class Uses {
  readonly reads = new Map<string, ast.Identifier[]>();
  written = false;
  private readonly names: ReadonlySet<string>;
  private readonly scope: ast.Node;
  private readonly skip: ast.Node;
  constructor(names: ReadonlySet<string>, scope: ast.Node, skip: ast.Node) { this.names = names; this.scope = scope; this.skip = skip; }
  readonly walk = (n: ast.Node): void => {
    if (n === this.skip || ast.isJsxClosingElement(n) || ast.isTypeNode(n) && !ast.isExpressionWithTypeArguments(n)) return;
    if (ast.isIdentifier(n)) {
      if (!this.uses(n)) return;
      const reads = this.reads.get(n.text);
      if (reads) reads.push(n); else this.reads.set(n.text, [n]);
    } else if (ast.isBinaryExpression(n) && n.operatorToken.kind >= ast.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ast.SyntaxKind.LastAssignment) {
      this.target(n.left);
      this.walk(n.right);
    } else if ((ast.isPrefixUnaryExpression(n) || ast.isPostfixUnaryExpression(n)) &&
        (n.operator === ast.SyntaxKind.PlusPlusToken || n.operator === ast.SyntaxKind.MinusMinusToken)) this.target(n.operand);
    else {
      if (ast.isForInStatement(n) || ast.isForOfStatement(n)) this.target(n.initializer);
      // `var` can declare a parameter's name again: then both are one variable
      if (ast.isVariableDeclaration(n) && ast.isIdentifier(n.name) && this.names.has(n.name.text) && ast.isVariableDeclarationList(n.parent) &&
          (n.parent.flags & (ast.NodeFlags.Let | ast.NodeFlags.Const | ast.NodeFlags.Using)) === 0) this.written = true;
      each(n, this.walk);
    }
  };
  private uses(id: ast.Identifier): boolean {
    return this.names.has(id.text) && isReference(id) && !shadowed(id, id.text, this.scope);
  }
  private target(n: ast.Node): void {
    if (ast.isIdentifier(n)) this.written ||= this.uses(n);
    else if (ast.isExpression(n) && bare(n) !== n) this.target(bare(n));
    else if (ast.isArrayLiteralExpression(n) || ast.isObjectLiteralExpression(n)) each(n, child => this.target(child));
    else if (ast.isSpreadElement(n) || ast.isSpreadAssignment(n)) this.target(n.expression);
    else if (ast.isPropertyAssignment(n)) this.target(n.initializer);
    else if (ast.isShorthandPropertyAssignment(n)) this.target(n.name);
    else this.walk(n);
  }
}

/** The lazy reads of a source: `reads` holds, by the identifier's position, what it reads now. */
export class LazyProps {
  readonly reads = new Map<number, Piece>();
  /** Some `rest` is spread through the `restProps` helper. */
  rest = false;
  private readonly bodies: (() => void)[] = [];
  private readonly moduleNames = new Set<string>();
  private readonly edits: SourceEdits;
  private readonly unique: (base: string) => string;
  private readonly restProps: string;
  constructor(sf: ast.SourceFile, edits: SourceEdits, unique: (base: string) => string, restProps: string) {
    this.edits = edits; this.unique = unique; this.restProps = restProps;
    for (const stmt of sf.statements) {
      if ((ast.isFunctionDeclaration(stmt) || ast.isClassDeclaration(stmt)) && stmt.name) this.moduleNames.add(stmt.name.text);
      const clause = ast.isImportDeclaration(stmt) ? stmt.importClause : undefined, named = clause?.namedBindings;
      if (clause?.name) this.moduleNames.add(clause.name.text);
      if (named && ast.isNamedImports(named)) for (const spec of named.elements) this.moduleNames.add(spec.name.text);
    }
    const visit = (n: ast.Node): void => {
      if ((ast.isFunctionDeclaration(n) || ast.isFunctionExpression(n) || ast.isArrowFunction(n)) && n.body && hasJsx(n)) this.rewrite(n);
      each(n, visit);
    };
    visit(sf);
  }
  /** Wraps the expression bodies that need a statement; call it after every other edit (the later of two equal ranges is the outer). */
  finish(): void { for (const wrap of this.bodies) wrap(); }

  private rewrite(fn: Fn): void {
    const first: ast.ParameterDeclaration | undefined = fn.parameters[0], body = fn.body!;
    if (!first?.name || first.dotDotDotToken) return;
    let pattern: ast.Node = first.name, declared: ast.VariableDeclaration | undefined;
    if (ast.isIdentifier(pattern)) {
      const stmt = ast.isBlock(body) ? body.statements[0] : undefined;
      if (!stmt || !ast.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) return;
      declared = stmt.declarationList.declarations[0]!;
      if (!declared.initializer || !ast.isIdentifier(declared.initializer) || declared.initializer.text !== pattern.text) return;
      pattern = declared.name;
    }
    if (!ast.isObjectBindingPattern(pattern)) return;
    const props: Prop[] = [];
    let rest: string | undefined;
    for (const element of pattern.elements) {
      if (!element.name || !ast.isIdentifier(element.name)) return;
      if (element.dotDotDotToken) { rest = element.name.text; continue; }
      const key = element.propertyName ?? element.name;
      if (!ast.isIdentifier(key) && !ast.isStringLiteralLikeNode(key) && !ast.isNumericLiteral(key)) return;
      props.push({ name: element.name.text, key: key.text, element });
    }
    const names = new Set(props.map(prop => prop.name));
    if (rest !== undefined) names.add(rest);
    if (declared) names.add((first.name as ast.Identifier).text);
    const scope = declared ? body : fn, uses = new Uses(names, scope, declared ?? first);
    for (const parameter of fn.parameters) uses.walk(parameter);
    uses.walk(body);
    const defaults = new Uses(names, scope, pattern);
    for (const { element } of props) if (element.initializer) defaults.walk(element.initializer);
    if (uses.written || defaults.written || declared && defaults.reads.has((first.name as ast.Identifier).text)) return;

    const source = this.unique("_props"), keep: ast.BindingElement[] = [];
    let changed = false;
    for (const { name, key, element } of props) {
      const reads = uses.reads.get(name) ?? [];
      if (defaults.reads.has(name) || element.initializer && !this.repeatable(element.initializer, reads)) { keep.push(element); continue; }
      changed = true;
      const access = source + (/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(key) ? "." + key : "[" + JSON.stringify(key) + "]");
      const value: Piece = element.initializer ? ["(", access, " !== undefined ? ", access, " : ", spanOf(element.initializer), ")"] : access;
      for (const read of reads) this.read(read, value, element.initializer === undefined);
    }
    if (!changed && rest === undefined) return;
    const restReads = rest === undefined ? [] : uses.reads.get(rest) ?? [];
    const live = restReads.every(read => ast.isJsxSpreadAttribute(read.parent));
    const constants: Piece[] = [];
    // A rest used as a value stays JavaScript's own: its pattern keeps every prop, so it still leaves them out.
    const kept = live ? keep : pattern.elements;
    if (kept.length) constants.push(["{ ", comma(kept.map(spanOf)), " } = ", source]);
    if (live && restReads.length) {
      this.rest = true;
      constants.push([rest, " = ", this.restProps, "(", source, ", ", JSON.stringify(props.map(prop => prop.key)), ")"]);
    }
    if (declared) {
      this.edits.replace(declared.getStart(), declared.end, comma([[source, " = ", spanOf(declared.initializer!)], ...constants]));
      return;
    }
    this.edits.replace(pattern.getStart(), pattern.end, source);
    if (!constants.length) return;
    const statement: Piece = ["const ", comma(constants), ";"];
    if (ast.isBlock(body)) this.edits.insert(body.getStart() + 1, [" ", statement]);
    else this.bodies.push(() => this.edits.replace(body.getStart(), body.end, ["{ ", statement, " return ", spanOf(body), "; }"]));
  }
  /** Whether each read may write the default again: a literal, or a module function or class that no read's scope hides. */
  private repeatable(init: ast.Expression, reads: readonly ast.Identifier[]): boolean {
    const e = bare(init);
    if (ast.isIdentifier(e)) return (e.text === "undefined" || this.moduleNames.has(e.text)) && [e, ...reads].every(at => !shadowed(at, e.text));
    return ast.isStringLiteralLikeNode(e) || ast.isNumericLiteral(e) || e.kind === ast.SyntaxKind.TrueKeyword || e.kind === ast.SyntaxKind.FalseKeyword ||
      e.kind === ast.SyntaxKind.NullKeyword || ast.isPrefixUnaryExpression(e) && e.operator === ast.SyntaxKind.MinusToken && ast.isNumericLiteral(e.operand);
  }
  private read(id: ast.Identifier, value: Piece, member: boolean): void {
    this.reads.set(id.pos, value);
    if (ast.isShorthandPropertyAssignment(id.parent)) { this.edits.replace(id.getStart(), id.end, [id.text, ": ", value]); return; }
    let callee: ast.Node = id;
    while (ast.isParenthesizedExpression(callee.parent) || ast.isNonNullExpression(callee.parent) || ast.isAsExpression(callee.parent) || ast.isSatisfiesExpression(callee.parent)) callee = callee.parent;
    // A called prop is a plain function call: the props object is not its receiver.
    const called = ast.isCallExpression(callee.parent) && callee.parent.expression === callee || ast.isTaggedTemplateExpression(callee.parent) && callee.parent.tag === callee;
    const start = id.getStart();
    let replacement: Piece = member && called ? ["(0, ", value, ")"] : value;
    // A leading "(" can continue the previous statement, but a semicolon would turn an unbraced body into an empty statement.
    if (!member || called) {
      for (let stmt: ast.Node = id.parent; stmt && stmt.getStart() === start; stmt = stmt.parent) {
        if (!ast.isExpressionStatement(stmt)) continue;
        const parent = stmt.parent;
        if (ast.isBlock(parent) || ast.isSourceFile(parent) || ast.isCaseClause(parent) || ast.isDefaultClause(parent) || ast.isModuleBlock(parent)) replacement = [";", replacement];
        break;
      }
    }
    this.edits.replace(start, id.end, replacement);
  }
}

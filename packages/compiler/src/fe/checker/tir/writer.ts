// The state that the writers of declarations, statements and expressions share: what each symbol is bound to, what is imported, and the
// types that a node is written with instead of the checker's.
import * as q from "lith:native:checker";
import {
  body, declarations, declaredType, exportSymbol, expression, hasModifier, initializer, isDeclarationFile, isUnassignedLet, kind, nodeFlags, nodeName, parent, pos, propertiesOf, signatureDeclaration,
  signatureOf, signatureTarget, symbolAt, symbolFlags, symbolName, tag, text, typeArguments, typeAt, typeFlags, typeOfSymbol, typeText, valueDeclaration, declarationsOf, declarationList, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_CallExpression, K_FunctionDeclaration, K_Identifier, K_MethodDeclaration, K_PropertyAccessExpression, K_SourceFile, K_TaggedTemplateExpression, K_VariableStatement, MF_Abstract, MF_Ambient, NF_AwaitUsing, NF_BlockScoped,
  NF_Const, NF_JsonFile, NF_Using, SF_Class, SF_Enum, SF_Function, SF_Optional, SF_Value, SF_ValueModule, TF_Any, TF_UniqueESSymbol,
} from "../flags.gen.ts";
import { HK_LIT_UNDEF, VAR_AWAIT_USING, VAR_CONST, VAR_LET, VAR_USING } from "../../../hir/schema.ts";
import { BIND_CONST, BIND_LET } from "../../../hir/shared/bind-kinds.ts";
import { IMP_CLASS, IMP_FUNC, IMP_TYPE, IMP_VALUE } from "../../../hir/tree/segment.ts";
import { TY_UNDEFINED, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import { isAmbientModule, isSameValue, memberText, skipParens, snippet } from "../nodes.ts";
import { ThisAnalysis } from "../this.ts";
import { Names } from "./names.ts";
import { Stored } from "./stored.ts";
import { TypeRejected, Types } from "./types.ts";
import { Unit, declarationSite } from "./unit.ts";

/** A body-less function or method of a source file that is not ambient: the type of the implementation's symbol has every overload. */
export const isOverload = (u: Unit, n: Node): boolean => !body(n) && !hasModifier(n, MF_Ambient | MF_Abstract) && !u.isDeclared(n);
export const hasOverloads = (u: Unit, sym: Sym): boolean =>
  declarations(sym).some((d) => (kind(d) === K_FunctionDeclaration || kind(d) === K_MethodDeclaration) && isOverload(u, d));

/** `declare const BRAND: unique symbol;` names a member that never exists at run time: the statement writes nothing. */
export function isBrandKeys(w: Writer, st: Node): boolean {
  if (kind(st) !== K_VariableStatement || !hasModifier(st, MF_Ambient)) return false;
  const list = declarationList(st);
  return (nodeFlags(list) & NF_Const) !== 0 && declarationsOf(list).every((d) => {
    const sym = kind(nodeName(d)) === K_Identifier ? symbolAt(w.u.c, nodeName(d)) : 0 as Sym;
    return sym !== 0 && (typeFlags(typeOfSymbol(w.u.c, sym)) & TF_UniqueESSymbol) !== 0;
  });
}

export class Writer {
  readonly u: Unit;
  readonly names: Names;
  readonly types: Types;
  readonly stored: Stored;
  readonly receivers: ThisAnalysis;

  readonly binds = new Map<Sym, number>();
  /** The declaration or import that a binding stands for */
  private readonly owners = new Map<number, number>();
  /** The declarations of a declaration file, which have no binding */
  readonly ambient = new Map<Sym, number>();
  readonly enums = new Map<Sym, number>();
  /** The declaration that a node of the file made */
  readonly refs = new Map<Node, number>();
  private readonly imports = new Map<string, number>();
  /** The modules that the file needs besides itself */
  readonly externals = new Set<string>();
  /** The addresses of static assets that the file imports */
  readonly assets = new Map<Sym, string>();
  nativeSymbol: Sym | undefined;
  /** The type that an expression is written with */
  readonly override = new Map<Node, number>();

  /** Declarations of parameters that are patterns or are captured before their turn: they go to the start of the body. */
  prologue: number[] = [];
  /** The class whose constructor is being written: its instance type; 0 outside of one */
  constructed = 0;
  /** The class of an object literal that is one, and the statements that declare such classes: they join the roots of the module */
  readonly literalClasses = new Map<Node, number>();
  readonly classDeclarations: number[] = [];
  /** The decorators for macros, which join the roots */
  readonly decorators: number[] = [];
  /** The import of `jsx`, once it is needed */
  jsxFactory = 0;

  constructor(u: Unit) {
    this.u = u;
    this.names = new Names(u);
    this.stored = new Stored(u);
    this.types = new Types(u, this.names, this.stored);
    this.receivers = new ThisAnalysis(u.c);
  }

  str(text: string): number { return this.u.seg.str(text); }
  /** The value of an expression that was reported */
  bad(n: Node): number { return this.u.seg.node(HK_LIT_UNDEF, 0, this.u.types.prim(TY_UNDEFINED), 0, 0, this.u.pos(n)); }
  unsupported(n: Node, what: string): number {
    this.u.unsupported(n, what);
    return this.bad(n);
  }

  // ---- bindings

  bind(sym: Sym, name: string, type: number, of: number, owner: number): number {
    const id = this.u.seg.addBind(name, type, of, owner);
    if (sym) this.binds.set(sym, id);
    this.owners.set(id, owner);
    return id;
  }
  /** The declaration or import that a symbol is bound to; 0 for none */
  refOf(of: Sym): number {
    const sym = of ? exportSymbol(this.u.c, of) || of : of, b = this.binds.get(sym);
    return b !== undefined ? this.owners.get(b)! : this.ambient.get(sym) ?? 0;
  }
  /** VAR_* and BIND_* of a declaration in a variable statement or a loop */
  variableKinds(d: Node): readonly [number, number] {
    const c = this.u.c, flags = nodeFlags(parent(d)) & NF_BlockScoped;
    if (flags === NF_AwaitUsing) return [VAR_AWAIT_USING, BIND_CONST];
    if (flags === NF_Using) return [VAR_USING, BIND_CONST];
    if (flags === NF_Const) return [VAR_CONST, BIND_CONST];
    // A `let` that is never assigned and names a global of the library needs its static members, as a const does.
    const e = initializer(d) && kind(nodeName(d)) === K_Identifier ? skipParens(initializer(d)) : 0 as Node;
    return e && kind(e) === K_Identifier && this.u.isLibrary(symbolAt(c, e)) && isUnassignedLet(c, d) ? [VAR_CONST, BIND_CONST] : [VAR_LET, BIND_LET];
  }

  // ---- types

  typeAt(n: Node): number {
    const known = this.override.get(n);
    if (known !== undefined) return known;
    const t = typeAt(this.u.c, n);
    return this.u.within(n, () => t && typeFlags(t) & TF_Any ? this.anyAt(n) : this.types.of(t));
  }
  /** Reports an expression of type `any`, with the declaration of the library that it reads. */
  anyAt(n: Node): number {
    let read = kind(n) === K_CallExpression ? expression(n) : n;
    if (kind(read) === K_PropertyAccessExpression) read = nodeName(read);
    const sym = symbolAt(this.u.c, read), all = sym ? declarations(sym) : [];
    const from = all.length > 0 && this.u.isDeclared(all[0]!) ? ` (reads ${memberText(symbolName(sym))}${declarationSite(all)})` : "";
    this.u.report(n, "TSS1001", `the type \`any\` is not allowed: \`${snippet(n)}\` is \`any\`${from} (use unknown and narrow before use)`);
    return this.u.types.prim(TY_UNKNOWN);
  }
  typeOfSymbol(sym: Sym): number { return this.types.of(typeOfSymbol(this.u.c, sym)); }
  declaredType(sym: Sym): number { return this.types.of(declaredType(this.u.c, sym)); }
  /** The type of a variable: what it can hold, with the receiver that its value needs (`const f = a.m`) */
  variableType(sym: Sym): number { return this.withReceiverOf(sym, this.types.of(this.stored.storageOf(sym))); }
  withReceiverOf(sym: Sym, type: number): number {
    const of = this.receivers.variable(sym);
    return of?.required === true && of.unbound ? this.u.types.withReceiver(type, this.types.of(of.type)) : type;
  }
  /** The type of a member that is read. A method that uses `this` and is not called at once has the type of its receiver as `this`. */
  memberValue(n: Node): number {
    const type = this.typeAt(n);
    if (this.override.has(n)) return type; // a callee has the signature of its call
    let top = n;
    while (parent(top) && isSameValue(parent(top))) top = parent(top);
    const p = parent(top);
    if (kind(p) === K_CallExpression && expression(p) === top || kind(p) === K_TaggedTemplateExpression && tag(p) === top) return type;
    const receiver = this.receivers.methodValue(n);
    return receiver ? this.u.types.withReceiver(type, this.types.of(receiver)) : type;
  }

  /**
   * The type of a function declaration: that of the implementation when the symbol says more, by overloads, members assigned to the function or
   * an optional method, whose symbol also admits undefined.
   */
  functionType(d: Node, sym: Sym): number {
    const t = typeOfSymbol(this.u.c, sym);
    return body(d) && (hasOverloads(this.u, sym) || symbolFlags(sym) & SF_Optional || propertiesOf(this.u.c, t).length > 0) ? this.implementationType(d) : this.types.of(t);
  }
  implementationType(d: Node): number { return this.types.ofSignature(signatureOf(this.u.c, d)); }
  /** A function expression makes the function before members are assigned to it. */
  functionValueType(n: Node): number {
    return propertiesOf(this.u.c, typeAt(this.u.c, n)).length > 0 ? this.u.within(n, () => this.implementationType(n)) : this.typeAt(n);
  }

  /** The type arguments of a call: written ones keep their place for diagnostics, only inferred ones of an ambient callee may be left out. */
  typeArguments(call: Node): number[] {
    const c = this.u.c, written = typeArguments(call), signature = this.stored.callOf(call);
    q.instantiation(c, call, signature);
    if (q.outAt(c, 0) !== 0) this.u.unsupported(call, "a generic call whose type arguments cannot be inferred (write them out)");
    const args = Array.from({ length: q.outAt(c, 1) }, (_, i) => q.outAt(c, i + 2) as Type), out: number[] = [];
    for (const [i, t] of args.entries()) {
      if (i < written.length) {
        out.push(this.u.within(written[i]!, () => this.types.of(t)));
        continue;
      }
      const id = this.types.attempt(t);
      if (id instanceof TypeRejected) {
        this.inferredOutside(signature, t, id);
        return [];
      }
      out.push(id);
    }
    return out;
  }
  /** A generic function with a body is instantiated from the type arguments; an ambient one is bound natively and needs only the signature of the call. */
  private inferredOutside(signature: Sig, t: Type, why: TypeRejected): void {
    const target = signature ? signatureTarget(signature) : signature, d = signature ? (target ? signatureDeclaration(target) : 0 as Node) || signatureDeclaration(signature) : 0 as Node;
    if (d && this.u.isDeclared(d)) {
      const mapped = this.types.attemptSignature(signature);
      if (mapped instanceof TypeRejected) this.types.reject(mapped);
      return;
    }
    this.types.reject(new TypeRejected(why.code, `the inferred type argument ${typeText(this.u.c, t)} of this call is outside the type model (${why.message}); write the type arguments explicitly`));
  }

  // ---- imports

  importRef(module: string, path: string, of: number, type: number): number {
    const key = `${module}#${path}`;
    let ref = this.imports.get(key);
    if (ref === undefined) this.imports.set(key, ref = this.u.seg.addImport(module, path, of, type));
    return ref;
  }
  /** The key of the module that a specifier resolves to; "" after a diagnostic */
  moduleOf(specifier: Node): string { return this.moduleOfSymbol(symbolAt(this.u.c, specifier), specifier); }
  /** A module that a declaration file declares (`declare module "S"`) has the key of that file. */
  moduleOfSymbol(sym: Sym, at: Node): string {
    const ambient = sym ? declarations(sym).find((d) => isAmbientModule(d) && this.u.isDeclared(d)) : undefined;
    if (ambient !== undefined) return this.u.keyOf(ambient);
    const file = sym ? valueDeclaration(sym) : 0 as Node;
    if (!file || kind(file) !== K_SourceFile) {
      this.u.report(at, "TSS0001", `cannot resolve module ${JSON.stringify(text(at))}`);
      return "";
    }
    return this.needs(file);
  }
  /** The key of a file that this one depends on */
  needs(file: Node): string {
    const key = this.u.keyOf(file);
    if (!isDeclarationFile(file) && key !== this.u.params.moduleKey) this.externals.add(key);
    return key;
  }
  /** IMP_* and the type of what an import refers to. An overloaded function has the type of its implementation: each call has its own signature. */
  importedAs(sym: Sym): readonly [number, number] {
    const flags = sym ? symbolFlags(sym) : 0;
    const file = flags & SF_ValueModule ? valueDeclaration(sym) : 0 as Node;
    if (file && nodeFlags(file) & NF_JsonFile) return [IMP_VALUE, this.typeOfSymbol(sym)]; // the data, not a namespace
    if (flags & SF_Enum) return [IMP_TYPE, 0]; // its members are constants
    if (flags & SF_Class) return [IMP_CLASS, this.declaredType(sym)];
    if (flags & SF_Function) {
      const implementation = hasOverloads(this.u, sym) ? declarations(sym).find((d) => kind(d) === K_FunctionDeclaration && body(d) !== 0) : undefined;
      return [IMP_FUNC, implementation === undefined ? this.typeOfSymbol(sym) : this.implementationType(implementation)];
    }
    return flags & SF_Value ? [IMP_VALUE, this.variableType(sym)] : [IMP_TYPE, 0];
  }

  /** `flag` when a block comment before the node is `#name` or `@name` */
  hint(n: Node, name: string, flag: number): number {
    const around = q.sourceSlice(this.u.file, pos(n), this.u.pos(n));
    if (!around.includes(name)) return 0;
    for (let rest = around.trim(); rest.startsWith("//") || rest.startsWith("/*");) {
      const isLine = rest.startsWith("//"), end = isLine ? rest.search(/[\r\n]/) : rest.indexOf("*/", 2);
      if (end < 0) return 0;
      const comment = rest.slice(2, end).trim();
      if (!isLine && (comment === "#" + name || comment === "@" + name)) return flag;
      rest = rest.slice(isLine ? end : end + 2).trim();
    }
    return 0;
  }
}

// What other modules read of this one: the part of its declHash that is behind the rows of its exports and declarations.
//
// An importer reads far more of a declaration than the type it is lowered to: readonly and optional marks, predicates, accessors, the order of
// members, whether a method uses `this`. So the fingerprint is made of the declarations themselves: every declaration that the exports reach by
// name, across files, token for token without blanks and comments.
//   - A name is written as the declaration that it resolves to, which is recorded too: the same text over another import, `export *` or merged
//     declaration is another fingerprint.
//   - Where nothing is written, the inferred type is: by structure, types with a name by their declaration.
//   - Bodies and initializers are left out, so that an ordinary edit of one stops here. What another file does read of them is written by
//     bodyFacts and initializerFacts, the only two places that know of such facts.
// Every line depends on its declaration alone and the lines are sorted, so neither the order of the visit nor a cycle shows. The declaration files
// of std are not entered: their content is in every key.
import * as q from "lith:native:checker";
import {
  aliasSymbol, body, combinedModifierFlags, combinedNodeFlags, constraintOf, declarations, defaultOf, end, exportExpressionType, exportsOf, expression, fileOf, hasRestParameter, importTypeArgument, indexInfosOf, indexIsReadonly,
  indexKeyType, indexValueType, initializer, isDeclaration, isDeclarationName, isEntityName, isFunctionDeclarationLike, isInstantiated, isReadonlySymbol, isReadonlyTuple, isThisType, isTuple, isTypeOnlyAlias, kind,
  literalText, minArgumentCount, nodeName, nodeSymbol, objectFlags, parameters, parent, propertiesOf, properties, questionToken, returnType, shorthandValue, signatureDeclaration, signatureFlags, signatureOf,
  signatureParameters, signatureTypeParameters, signaturesOf, symbolAt, symbolFlags, symbolName, text, thisParameter, tokenPos, tupleElementCount, tupleElementFlags, tupleLabel, typeArgumentsOf, typeAt, typeFlags, typeMembers,
  typeNode, typeOfSymbol, typeSymbol, typeTarget, typeText, valueDeclaration, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  GF_Abstract, K_ArrowFunction, K_BinaryExpression, K_BindingElement, K_ClassExpression, K_Constructor, K_EnumMember, K_ExportAssignment, K_ExpressionWithTypeArguments, K_FunctionDeclaration, K_FunctionExpression, K_Identifier,
  K_CallSignature, K_ConstructSignature, K_GetAccessor, K_ImportType, K_IndexSignature, K_JsxText, K_MethodDeclaration, K_MethodSignature, K_NoSubstitutionTemplateLiteral, K_ObjectLiteralExpression, K_Parameter, K_PrivateIdentifier, K_PropertyAccessExpression, K_PropertyAssignment, K_PropertyDeclaration, K_PropertySignature, K_RegularExpressionLiteral, K_SetAccessor, K_ShorthandPropertyAssignment, K_SourceFile,
  K_SpreadAssignment, K_StringLiteral, K_TemplateHead, K_TemplateMiddle, K_TemplateTail, K_TypeParameter, K_VariableDeclaration, NF_BlockScoped, OF_ClassOrInterface, OF_Reference, SF_Class, SF_Enum, SF_Function, SF_Method, SF_Optional, SF_TypeLiteral, SF_Value, SF_ValueModule,
  TF_BigIntLiteral, TF_BooleanLiteral, TF_EnumLike, TF_Intersection, TF_NumberLiteral, TF_Object, TF_StringLiteral, TF_TypeParameter, TF_Union, TF_UniqueESSymbol,
} from "../flags.gen.ts";
import { Sha256 } from "../../../hir/shared/hash.ts";
import type { Sha256Hex } from "../../../hir/ids.ts";
import { DECL_CLASS, DECL_STRIDE, IMPORT_STRIDE } from "../../../hir/tree/segment.ts";
import { callsMacro, forwardingStatement } from "../macros.ts";
import { INTERNAL_PREFIX, Tree, children, unalias } from "../nodes.ts";
import { stripTypeOnly } from "../subset/context.ts";
import { returnsFresh } from "../subset/flow.ts";
import { bodyUsesThis, thisParts } from "../this.ts";
import type { Writer } from "./writer.ts";

/** Fields with their lengths, so that two lists of fields never give one text */
const record = (...fields: readonly (string | number | boolean)[]): string => fields.map((f) => { const s = String(f); return `${s.length}:${s}`; }).join("");
/** The version of this fingerprint and of the TIR */
const VERSION = "tir-1";

/** The hash of what the module shows to others: its exports with the declarations behind them, and what they reach */
export function declHash(w: Writer): Sha256Hex {
  const { decls, exports, imports } = w.u.seg, name = (id: number): string => w.u.seg.text(id), lines: string[] = [], members = new Map<number, number[]>();
  const row = (i: number): string => record(name(decls[i * DECL_STRIDE]!), decls[i * DECL_STRIDE + 2]!, decls[i * DECL_STRIDE + 4]!);
  for (let i = 0; i < decls.length / DECL_STRIDE; i++) {
    const owner = decls[i * DECL_STRIDE + 6]!, all = members.get(owner);
    if (all === undefined) members.set(owner, [i]);
    else all.push(i);
  }
  for (let e = 0; e < exports.length; e += 4) {
    const ref = exports[e + 1]!, at = (ref >> 1) - 1;
    let line = record("export", name(exports[e]!), exports[e + 3]!, name(exports[e + 2]!));
    if ((ref & 1) !== 0) line += record("import", name(imports[at * IMPORT_STRIDE]!), name(imports[at * IMPORT_STRIDE + 1]!), imports[at * IMPORT_STRIDE + 2]!);
    else if (ref !== 0) {
      line += row(at);
      if (decls[at * DECL_STRIDE + 2] === DECL_CLASS) for (const m of members.get(at) ?? []) line += record("member", row(m));
    }
    lines.push(line);
  }
  const sha = new Sha256().updateFramedUtf8(VERSION);
  for (const l of [...lines, ...new Surface(w).lines()].sort()) sha.updateFramedUtf8(l);
  return sha.digestHex();
}

class Surface {
  private readonly w: Writer;
  /** The declarations of the symbols that are still to be recorded */
  private readonly queue: (readonly Node[])[] = [];
  private readonly queued = new Set<Node>();
  private readonly texts = new Map<Type, string>();
  private readonly active = new Set<Type>();
  /** An active type was met: what is being written holds for this path only. */
  private cut = false;

  constructor(w: Writer) { this.w = w; }

  lines(): string[] {
    const module = nodeSymbol(this.w.u.file);
    if (!module) return [];
    const out = this.exportsOf(module);
    for (let i = 0; i < this.queue.length; i++) {
      const all = this.queue[i]!;
      out.push(record("declaration", this.place(all[0]!), ...all.map((d) => this.declaration(d))));
    }
    return out;
  }
  private exportsOf(module: Sym): string[] {
    const { c } = this.w.u;
    return exportsOf(c, module).map((s) => record("export", symbolName(s), isTypeOnlyAlias(c, s), this.ref(s))).sort();
  }

  /** Names the declaration that a symbol stands for, and has it recorded. */
  private ref(of: Sym): string {
    const { u } = this.w, sym = unalias(u.c, of), all = sym ? declarations(sym) : [], first = all[0];
    if (first === undefined) return "unresolved";
    if (kind(first) === K_TypeParameter || kind(first) === K_Parameter) return "local " + symbolName(sym); // the declaration that holds it writes it
    if (!u.isLibrary(sym) && !this.queued.has(first)) {
      this.queued.add(first);
      this.queue.push(all);
    }
    return this.place(first);
  }
  /** The key of a declaration; one without is named by its place below the nearest node that has one. */
  private place(d: Node): string {
    if (kind(d) === K_SourceFile) return this.w.u.keyOf(d);
    const key = isDeclaration(d) ? this.w.names.defKey(d) : undefined;
    return key ?? `${this.place(parent(d))}/${children(this.w.u.c, parent(d)).indexOf(d) + 1}`;
  }

  private declaration(d: Node): string {
    const { u } = this.w;
    if (kind(d) === K_SourceFile) return record(...this.exportsOf(nodeSymbol(d)));
    let out = `${combinedModifierFlags(d)} ${combinedNodeFlags(d) & NF_BlockScoped}`;
    if (kind(d) === K_FunctionDeclaration) { // `f.x = v` adds a member to the type of f
      const t = typeOfSymbol(u.c, u.symbolOf(d));
      if (propertiesOf(u.c, t).length > 0) out += this.signatures(t) + this.members(t);
    }
    return out + this.node(d);
  }

  /**
   * The tokens of a node in one pass, with its names resolved. The text between two places of interest is one piece without blanks; so a name and a
   * literal are pieces of their own (`static x` is not `staticx`), and a member begins with its kind (a line break may end one).
   */
  private node(root: Node): string {
    const { c } = this.w.u, file = fileOf(root), all = new Tree(root), out: string[] = [], hidden: Node[] = [];
    let at = tokenPos(root, file), module = 0 as Node;
    for (let i = 0; i < all.count;) {
      const n = all.node(i), k = all.kind(i);
      let whole = ""; // what stands for the node with everything below it
      let before = ""; // what is written ahead of its tokens
      if (n === hidden[hidden.length - 1]) {
        hidden.pop();
        whole = "…";
      } else if (n === module) whole = `<${this.ref(symbolAt(c, q.literalOf(n) as Node))}>`;
      else switch (k) {
        case K_Identifier: whole = isDeclarationName(n) ? `|${text(n)}|` : `<${this.ref(symbolAt(c, n))}>${text(n)}`; break;
        case K_PrivateIdentifier: whole = `|${text(n)}|`; break;
        case K_StringLiteral: case K_NoSubstitutionTemplateLiteral: case K_TemplateHead: case K_TemplateMiddle: case K_TemplateTail: case K_RegularExpressionLiteral: case K_JsxText:
          whole = `|${q.sourceSlice(file, tokenPos(n, file), end(n))}|`;
          break;
        case K_BinaryExpression: whole = "expando"; break; // the member is in the type of its function
        case K_PropertyAccessExpression: if (isDeclaration(n)) whole = "expando"; break;
        case K_FunctionDeclaration: case K_FunctionExpression: case K_ArrowFunction: case K_Constructor: case K_MethodDeclaration: case K_GetAccessor: case K_SetAccessor:
          if (body(n)) hidden.push(body(n));
          before = `;${k} ${this.brand(n)}${this.bodyFacts(n)}`;
          break;
        case K_VariableDeclaration: case K_BindingElement: case K_Parameter: case K_PropertyDeclaration:
          if (initializer(n)) hidden.push(initializer(n));
          before = `;${k} ${this.brand(n)}`;
          if (k === K_Parameter && callsMacro(c, initializer(n))) before += "macro " + this.node(initializer(n));
          if (k === K_BindingElement || !typeNode(n)) before += this.type(typeAt(c, n));
          if (k === K_VariableDeclaration || k === K_BindingElement) before += this.initializerFacts(n);
          break;
        case K_PropertyAssignment:
          hidden.push(initializer(n));
          before = this.value(initializer(n));
          break;
        case K_EnumMember: {
          if (initializer(n)) hidden.push(initializer(n));
          const v = this.w.types.constant(n);
          before = `${typeof v} ${Object.is(v, -0) ? "-0" : String(v)} `;
          break;
        }
        case K_ExportAssignment:
          hidden.push(expression(n));
          before = this.type(exportExpressionType(c, n)) + this.value(expression(n));
          break;
        case K_ExpressionWithTypeArguments: if (!isEntityName(expression(n))) before = this.type(typeAt(c, expression(n))); break;
        case K_ImportType: module = importTypeArgument(n); break;
        case K_PropertySignature: case K_MethodSignature: case K_CallSignature: case K_ConstructSignature: case K_IndexSignature: before = `;${k} `;
      }
      if (whole !== "" || before !== "") {
        const start = tokenPos(n, file);
        if (start > at) out.push(q.bareText(file, at, start));
        at = whole !== "" ? end(n) : Math.max(at, start);
        out.push(whole !== "" ? whole : before);
      }
      i = whole !== "" ? all.after(i) : i + 1;
    }
    if (end(root) > at) out.push(q.bareText(file, at, end(root)));
    return out.join("");
  }
  /** A private member that `#x in o` asks for is one more field in the layout that subclasses extend. */
  private brand(n: Node): string {
    const name = nodeName(n);
    return name && kind(name) === K_PrivateIdentifier && this.w.names.lateBrands(parent(n)).has(n) ? "brand " : "";
  }

  /** What is read of a function from outside besides its text up to the body: whether it uses `this`, whether it is one `return new X()`, and for every caller the inferred result and predicate */
  private bodyFacts(fn: Node): string {
    const { c } = this.w.u;
    if (!body(fn)) return "";
    let out = `this ${bodyUsesThis(c, fn)} fresh ${returnsFresh(fn)} `;
    const forward = forwardingStatement(c, fn, this.w.u.params);
    if (forward) out += "macro " + this.node(forward);
    if (!typeNode(fn) && kind(fn) !== K_Constructor && kind(fn) !== K_SetAccessor) {
      const s = signatureOf(c, fn);
      out += "returns " + this.type(returnType(c, s)) + this.type(this.w.stored.returnsBeyond(fn)) + this.predicate(s);
    }
    return out;
  }
  /** What is read of the initializer of a variable from outside: the receiver that its value needs, what a mutable place behind it may hold, and the class or the const object literal that it names */
  private initializerFacts(d: Node): string {
    const { u, stored, receivers } = this.w, sym = u.symbolOf(d);
    if (!sym) return ""; // a pattern: its elements are declarations of their own
    const held = stored.variable(sym), init = initializer(d);
    let out = `place ${this.type(held.type)}${held.through}`;
    if (init && kind(d) === K_VariableDeclaration && !typeNode(d)) out += this.type(stored.storageOf(sym)) + this.type(stored.typeOf(init)) + String(stored.isThroughPlace(init)) + this.value(init);
    const receiver = receivers.variable(sym);
    for (const p of receiver === undefined ? [] : thisParts(receiver)) out += `receiver ${this.type(p.type)}${p.required}${p.literal ? this.place(p.literal) : ""}`;
    return out;
  }
  /** The form of an initializer, not the values in it */
  private value(e: Node): string {
    const { c } = this.w.u, v = stripTypeOnly(e);
    switch (kind(v)) {
      case K_Identifier: return `<${this.ref(symbolAt(c, v))}>`;
      case K_PropertyAccessExpression: return `${this.value(expression(v))}.${text(nodeName(v))}<${this.ref(symbolAt(c, nodeName(v)))}>`;
      case K_ArrowFunction: case K_FunctionExpression: case K_ClassExpression: return this.node(v);
      case K_ObjectLiteralExpression: return "{" + properties(v).map((p) => {
        switch (kind(p)) {
          case K_PropertyAssignment: return `${this.node(nodeName(p))}:${this.value(initializer(p))},`;
          case K_ShorthandPropertyAssignment: return `${text(nodeName(p))}<${this.ref(shorthandValue(c, p))}>,`;
          case K_SpreadAssignment: return `...${this.value(expression(p))},`;
          default: return this.node(p) + ",";
        }
      }).join("") + "}";
      default: return `(${kind(v)})`;
    }
  }

  // ---- inferred types. Whatever has a name is written as the name and its type arguments, so only a type without one can contain itself; it is
  // then written as its place.

  private type(t: Type): string {
    if (!t) return "none";
    const known = this.texts.get(t);
    if (known !== undefined) return known;
    if (this.active.has(t)) {
      this.cut = true;
      return record("recursive", typeSymbol(t) ? this.ref(typeSymbol(t)) : "");
    }
    const around = this.cut;
    this.cut = false;
    this.active.add(t);
    const out = this.structure(t);
    this.active.delete(t);
    if (!this.cut) this.texts.set(t, out);
    this.cut ||= around;
    return out;
  }
  private list(name: string, all: readonly Type[]): string { return record(name, ...all.map((t) => this.type(t))); }
  /** The types that a deferred type is made of, after its node and its fixed texts; undefined for a type that is not deferred */
  private deferred(t: Type): string | undefined {
    const { c } = this.w.u, count = q.deferredParts(c, t);
    if (count === 0) return undefined;
    const node = q.outAt(c, 0) as Node, parts = Array.from({ length: count - 1 }, (_, i) => q.outAt(c, i + 1) as Type), texts = q.deferredTexts(c);
    return (node ? this.node(node) : "") + record(texts) + this.list("of", parts);
  }

  private structure(t: Type): string {
    const { c } = this.w.u, f = typeFlags(t), sym = typeSymbol(t), alias = aliasSymbol(t);
    if (alias) return record("alias", this.ref(alias), this.list("of", Array.from({ length: q.aliasArguments(c, t) }, (_, i) => q.outAt(c, i) as Type)));
    if (f & TF_EnumLike && sym) return record("enum", this.ref(sym));
    if (f & (TF_StringLiteral | TF_NumberLiteral | TF_BigIntLiteral | TF_BooleanLiteral)) return record("literal", f, Object.is(q.literalNumber(t), -0) ? "-0" : literalText(t));
    if (f & TF_UniqueESSymbol) return record("symbol", this.ref(sym));
    if (f & TF_TypeParameter) {
      const d = sym ? declarations(sym)[0] : undefined;
      return d === undefined ? record("parameter", this.type(constraintOf(c, t))) : record("parameter", isThisType(t), this.place(d));
    }
    if (f & TF_Union) return record("union", ...typeMembers(t).map((m) => this.type(m)).sort());
    if (f & TF_Intersection) return this.list("intersection", typeMembers(t));
    if (f & TF_Object) return this.object(t, sym);
    const deferred = this.deferred(t);
    return deferred === undefined ? typeText(c, t) : record("deferred", f, deferred);
  }
  private object(t: Type, sym: Sym): string {
    const { c } = this.w.u, flags = objectFlags(t);
    if (isTuple(t)) {
      const shape = Array.from({ length: tupleElementCount(t) }, (_, i) => `${tupleElementFlags(t, i)}${tupleLabel(t, i) ? text(nodeName(tupleLabel(t, i))) : ""}`);
      return this.list(`tuple ${isReadonlyTuple(t)} ${shape.join(" ")}`, typeArgumentsOf(c, t));
    }
    if (flags & OF_Reference) return record("reference", this.ref(typeSymbol(typeTarget(t))), this.list("of", typeArgumentsOf(c, t)));
    if (flags & OF_ClassOrInterface) return record("reference", this.ref(sym));
    if (sym && !isInstantiated(t)) {
      if (symbolFlags(sym) & (SF_Class | SF_Enum | SF_ValueModule | SF_Function | SF_Method)) return record("typeof", this.ref(sym));
      const all = declarations(sym);
      if (symbolFlags(sym) & SF_TypeLiteral && all.length === 1) return record("written", this.place(all[0]!), this.node(all[0]!));
    }
    const mapped = this.deferred(t);
    if (mapped !== undefined) return record("mapped", mapped);
    return record("object", this.signatures(t), this.members(t), ...indexInfosOf(c, t).map((i) => record("index", indexIsReadonly(i), this.type(indexKeyType(i)), this.type(indexValueType(i)))));
  }
  private members(t: Type): string {
    const { c } = this.w.u;
    return record("properties", ...propertiesOf(c, t).flatMap((p) => {
      // The checker may give a copy of a property: only its kind and whether it is optional count.
      const facts = declarations(p).map((d) => `${kind(d)} ${combinedModifierFlags(d)} ${isFunctionDeclarationLike(d) ? this.bodyFacts(d) : ""}`).join("");
      return [this.memberName(p), `${symbolFlags(p) & (SF_Value | SF_Optional)} ${isReadonlySymbol(c, p)}`, facts, this.type(typeOfSymbol(c, p))];
    }));
  }
  /** The checker puts a number of its own into the name of a private member and of a member with a symbol as its key. */
  private memberName(p: Sym): string {
    const d = valueDeclaration(p), name = d ? nodeName(d) : d;
    if (name && kind(name) === K_PrivateIdentifier) return text(name);
    return this.w.names.propertyKey(p)?.name ?? "unique symbol " + symbolName(p).slice(INTERNAL_PREFIX.length + 1).split("@", 1)[0]!;
  }
  private signatures(t: Type): string {
    const { c } = this.w.u, out: string[] = [];
    for (const of of [0, 1]) for (const s of signaturesOf(c, t, of)) {
      const d = signatureDeclaration(s), self = thisParameter(s);
      out.push(`${of} ${hasRestParameter(s)} ${minArgumentCount(s)} ${signatureFlags(s) & GF_Abstract}`);
      for (const p of signatureTypeParameters(s)) out.push("type", symbolName(typeSymbol(p)), this.type(constraintOf(c, p)), this.type(defaultOf(c, p)));
      if (self) out.push("this", this.type(typeOfSymbol(c, self)));
      for (const p of signatureParameters(s)) out.push(symbolName(p), this.type(typeOfSymbol(c, p)));
      if (d && isFunctionDeclarationLike(d)) out.push(parameters(d).map((p) => `${questionToken(p) !== 0}${initializer(p) !== 0} `).join(""));
      out.push(this.type(returnType(c, s)), this.predicate(s));
    }
    return record("signatures", ...out);
  }
  private predicate(s: Sig): string {
    const { c } = this.w.u;
    return q.predicate(c, s) === 0 ? "" : record("predicate", q.outAt(c, 0), q.outAt(c, 1), this.type(q.outAt(c, 2) as Type));
  }
}

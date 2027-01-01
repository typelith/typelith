// The Swift textual interface reader of `lith bindgen swift`: the declarations of a `.swiftinterface`
// (a pure-Swift SDK framework such as StoreKit 2) or of the interface the Swift clang importer synthesizes for an `@objc`
// framework from its SDK headers and `.apinotes` (Xcode's generated interface, `swift-synthesize-interface`): both are the
// same Swift declaration syntax, so one reader serves both. It reads declarations only — attributes, modifiers, types,
// parameters, generic clauses, accessors — and skips bodies (`@inlinable` code), default argument expressions and the
// `#else` branches of `#if` blocks (the first branch is the one the interface's compiler took). What a declaration means
// for the projection is swift-lower.ts's business; this module never decides support.
//
// One parser for both the interface and the normalized type spellings swift-lower.ts records for swift-emit.ts
// (`parseSwiftType`), so a Swift type is spelled and read in exactly one place.

export type SType =
  | { readonly k: "named"; readonly name: string; readonly args: readonly SType[] }
  | { readonly k: "opt"; readonly of: SType }
  | { readonly k: "array"; readonly of: SType }
  | { readonly k: "dict"; readonly key: SType; readonly value: SType }
  | { readonly k: "tuple"; readonly items: readonly SType[] }
  | { readonly k: "fn"; readonly params: readonly SType[]; readonly result: SType; readonly async: boolean; readonly throws: boolean; readonly attrs: readonly string[] }
  | { readonly k: "some" | "any"; readonly of: SType }
  | { readonly k: "compose"; readonly items: readonly SType[] }
  | { readonly k: "special"; readonly what: string }; // inout / variadic / metatype / pack: never projected

export interface SAttr { readonly name: string; readonly args: string }
export interface SParam {
  readonly label: string; // "_" when the argument has no label
  readonly name: string;
  readonly type: SType;
  readonly attrs: readonly string[];
  readonly hasDefault: boolean;
}
export interface SGeneric { readonly name: string; readonly bound: SType | undefined }
/** `where A: P` / `where A.Element == T` as written (left side, operator, right side). */
export interface SRequirement { readonly left: string; readonly op: ":" | "=="; readonly right: SType }
interface Common { readonly attrs: readonly SAttr[]; readonly modifiers: readonly string[] }
export type SDecl =
  | (Common & { readonly k: "type"; readonly kind: "struct" | "class" | "enum" | "actor" | "protocol" | "extension"; readonly name: string;
    readonly generics: readonly SGeneric[]; readonly inherits: readonly SType[]; readonly where: readonly SRequirement[]; readonly members: readonly SDecl[] })
  | (Common & { readonly k: "func"; readonly name: string; readonly generics: readonly SGeneric[]; readonly params: readonly SParam[];
    readonly async: boolean; readonly throws: boolean; readonly result: SType; readonly where: readonly SRequirement[] })
  | (Common & { readonly k: "init"; readonly failable: boolean; readonly generics: readonly SGeneric[]; readonly params: readonly SParam[];
    readonly async: boolean; readonly throws: boolean; readonly where: readonly SRequirement[] })
  | (Common & { readonly k: "var"; readonly name: string; readonly type: SType; readonly settable: boolean; readonly accessorAsync: boolean;
    /** Stored (no accessor block: `let x: T` / `var x: T`) rather than computed (`{ get }` / `{ get set }` / a getter body). */
    readonly accessorThrows: boolean; readonly stored: boolean })
  | (Common & { readonly k: "case"; readonly elements: ReadonlyArray<{ readonly name: string; readonly params: readonly SParam[] }> })
  | (Common & { readonly k: "typealias"; readonly name: string; readonly generics: readonly SGeneric[]; readonly type: SType })
  | (Common & { readonly k: "skipped"; readonly what: string; readonly name: string });

export interface SInterface {
  /** `-module-name` of the `// swift-module-flags:` header, when the interface has one. */
  readonly moduleName: string | undefined;
  readonly imports: readonly string[];
  readonly decls: readonly SDecl[];
}

export class SwiftSyntaxError extends Error {}

/** nl: first on its line; adj: no whitespace before it (an attribute's argument list must be adjacent: `@convention(c)`). */
interface Tok { readonly t: string; readonly nl: boolean; readonly adj: boolean; readonly line: number; readonly ident: boolean }

const PUNCT = ["->", "...", "==", "{", "}", "(", ")", "[", "]", "<", ">", ":", ",", ".", "?", "!", "=", "@", "&", ";", "#"];

/** Drops `#else` / `#elseif` branches (keeps the `#if` branch) and the directive lines themselves. */
function directives(src: string): string {
  const out: string[] = [];
  const stack: boolean[] = []; // per #if: are we past the first branch?
  for (const line of src.split("\n")) {
    const t = line.trim();
    if (t.startsWith("#if")) { stack.push(false); out.push(""); continue; }
    if (t.startsWith("#elseif") || t.startsWith("#else")) { if (stack.length > 0) stack[stack.length - 1] = true; out.push(""); continue; }
    if (t.startsWith("#endif")) { stack.pop(); out.push(""); continue; }
    out.push(stack.includes(true) ? "" : line);
  }
  return out.join("\n");
}

function tokenize(src: string): Tok[] {
  const s = directives(src);
  const out: Tok[] = [];
  let i = 0;
  let line = 1;
  let nl = true;
  let adj = false;
  const push = (t: string, ident: boolean): void => { out.push({ t, nl, adj, line, ident }); nl = false; adj = true; };
  while (i < s.length) {
    const c = s[i]!;
    if (c === "\n") { line++; nl = true; adj = false; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { adj = false; i++; continue; }
    if (s.startsWith("//", i)) { while (i < s.length && s[i] !== "\n") i++; adj = false; continue; }
    if (s.startsWith("/*", i)) {
      let depth = 0;
      do {
        if (s.startsWith("/*", i)) { depth++; i += 2; } else if (s.startsWith("*/", i)) { depth--; i += 2; } else { if (s[i] === "\n") line++; i++; }
      } while (depth > 0 && i < s.length);
      adj = false;
      continue;
    }
    if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end < 0) throw new SwiftSyntaxError(`line ${line}: unterminated \``);
      push(s.slice(i + 1, end), true);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      push(s.slice(i, j + 1), false);
      i = j + 1;
      continue;
    }
    const id = /^[\p{ID_Start}_$][\p{ID_Continue}$]*/u.exec(s.slice(i, i + 256));
    if (id !== null) { push(id[0], true); i += id[0].length; continue; }
    const num = /^-?[0-9][0-9A-Za-z_.]*/.exec(s.slice(i, i + 64));
    if (num !== null) { push(num[0], false); i += num[0].length; continue; }
    const p = PUNCT.find(x => s.startsWith(x, i));
    if (p !== undefined) { push(p, false); i += p.length; continue; }
    // operator characters (operator declarations, `==` in where clauses / operator funcs)
    const op = /^[-+*/%<>=!&|^~?]+/.exec(s.slice(i, i + 16));
    if (op !== null) { push(op[0], false); i += op[0].length; continue; }
    throw new SwiftSyntaxError(`line ${line}: unexpected character ${JSON.stringify(c)}`);
  }
  return out;
}

const MODIFIERS = new Set(["public", "open", "final", "static", "nonisolated", "mutating", "nonmutating", "override", "required",
  "convenience", "dynamic", "optional", "indirect", "internal", "private", "fileprivate", "package", "weak", "unowned", "lazy",
  "isolated", "consuming", "borrowing", "__consuming", "distributed", "prefix", "postfix", "infix"]);
const SETTER_ACCESS = new Set(["public", "open", "internal", "private", "fileprivate", "package"]);
const TYPE_SPECIFIERS = new Set(["inout", "__owned", "__shared", "consuming", "borrowing", "sending", "isolated", "__isolated"]);

class Parser {
  readonly toks: Tok[];
  i = 0;
  readonly modules: ReadonlyMap<string, string>;
  constructor(toks: Tok[], modules: ReadonlyMap<string, string> = new Map()) { this.toks = toks; this.modules = modules; }

  qualify(parts: string[]): void {
    if (parts.length > 1) parts[0] = this.modules.get(parts[0]!) ?? parts[0]!;
  }

  peek(o = 0): Tok | undefined { return this.toks[this.i + o]; }
  at(t: string, o = 0): boolean { return this.toks[this.i + o]?.t === t; }
  next(): Tok {
    const t = this.toks[this.i++];
    if (t === undefined) throw new SwiftSyntaxError("unexpected end of the interface");
    return t;
  }
  fail(msg: string): never {
    const t = this.peek();
    throw new SwiftSyntaxError(`line ${t?.line ?? "end"}: ${msg}${t === undefined ? "" : ` (at ${JSON.stringify(t.t)})`}`);
  }
  expect(t: string): Tok { if (!this.at(t)) this.fail(`expected ${JSON.stringify(t)}`); return this.next(); }
  eat(t: string): boolean { if (this.at(t)) { this.i++; return true; } return false; }
  identifier(): string { const t = this.peek(); if (t === undefined || !t.ident) this.fail("expected an identifier"); return this.next().t; }

  /** Tokens of a balanced group starting at an opener, as text (attribute arguments). */
  balanced(open: string, close: string): string {
    const parts: string[] = [];
    let depth = 0;
    do {
      const t = this.next();
      if (t.t === open) depth++;
      else if (t.t === close) depth--;
      parts.push(t.t);
    } while (depth > 0);
    return parts.slice(1, -1).join(" ");
  }
  /** The caller has consumed the introducer. A semicolon or enclosing brace belongs to the declaration list. */
  skipDecl(): void {
    let depth = 0;
    let first = true;
    while (this.i < this.toks.length) {
      const t = this.peek()!;
      if (depth === 0 && ((!first && t.nl) || t.t === "}" || t.t === ";")) return;
      first = false;
      if (t.t === "{" || t.t === "(" || t.t === "[") depth++;
      else if (t.t === "}" || t.t === ")" || t.t === "]") depth--;
      if (depth < 0) this.fail("unexpected closing delimiter");
      this.i++;
    }
    if (depth !== 0) this.fail("unclosed declaration");
  }
  skipBody(): void { if (this.at("{")) this.balanced("{", "}"); }

  attrs(): SAttr[] {
    const out: SAttr[] = [];
    while (this.at("@")) {
      this.next();
      // `@_Concurrency.MainActor`: the attribute is its last name
      let name = this.identifier();
      while (this.at(".") && this.peek(1)?.ident) { this.next(); name = this.identifier(); }
      const args = this.at("(") && this.peek()!.adj ? this.balanced("(", ")") : "";
      out.push({ name, args });
    }
    return out;
  }
  modifiers(): string[] {
    const out: string[] = [];
    for (;;) {
      const t = this.peek();
      if (t === undefined) return out;
      if (MODIFIERS.has(t.t) && !this.at(":", 1) && !this.at(",", 1)) {
        this.next();
        if (this.eat("(")) {
          const arg = this.identifier();
          this.expect(")");
          if (SETTER_ACCESS.has(t.t) && arg === "set") {
            // A restricted setter does not restrict the getter.
            out.push(t.t + "(set)");
            continue;
          }
          if (!(t.t === "unowned" && (arg === "safe" || arg === "unsafe")) &&
              !(t.t === "nonisolated" && (arg === "unsafe" || arg === "nonsending"))) this.fail("invalid modifier argument");
        }
        out.push(t.t);
        continue;
      }
      // `class func` / `class var`: the type-level modifier
      if (t.t === "class" && ["func", "var", "let", "subscript", "final", "override", "public", "open"].includes(this.peek(1)?.t ?? "")) { this.next(); out.push("class"); continue; }
      return out;
    }
  }

  generics(): SGeneric[] {
    if (!this.at("<")) return [];
    this.next();
    const out: SGeneric[] = [];
    while (!this.at(">")) {
      this.eat("each");
      const name = this.identifier();
      out.push({ name, bound: this.eat(":") ? this.type() : undefined });
      if (!this.eat(",")) break;
    }
    this.expect(">");
    return out;
  }
  whereClause(): SRequirement[] {
    if (!this.eat("where")) return [];
    const out: SRequirement[] = [];
    for (;;) {
      const pack = this.eat("repeat");
      if (pack) this.expect("each");
      const left = [this.identifier()];
      while (this.eat(".")) left.push(this.identifier());
      const op = this.at(":") ? ":" : this.at("==") ? "==" : this.fail("expected ':' or '==' in a where clause");
      this.next();
      out.push({ left: (pack ? "repeat each " : "") + left.join("."), op, right: this.type() });
      if (!this.eat(",")) return out;
    }
  }

  type(): SType {
    const attrs: string[] = [];
    let special: string | undefined;
    for (;;) {
      if (this.at("@")) {
        this.next();
        let n = this.identifier();
        while (this.at(".") && this.peek(1)?.ident) { this.next(); n = this.identifier(); }
        if (this.at("(") && this.peek()!.adj) this.balanced("(", ")");
        attrs.push(n);
        continue;
      }
      const t = this.peek();
      if (t !== undefined && TYPE_SPECIFIERS.has(t.t) && !this.at(":", 1)) { this.next(); if (t.t === "inout") special = "inout"; continue; }
      break;
    }
    if (this.eat("repeat") || this.eat("each")) { this.type(); return { k: "special", what: "pack" }; }
    const prefix = this.eat("some") ? "some" : this.eat("any") ? "any" : undefined;
    const items = [this.postfix(this.primary(attrs))];
    while (this.eat("&")) items.push(this.postfix(this.primary([])));
    let t: SType = items.length === 1 ? items[0]! : { k: "compose", items };
    if (prefix !== undefined) t = { k: prefix, of: t };
    if (this.at("...")) { this.next(); t = { k: "special", what: "variadic" }; }
    return special === undefined ? t : { k: "special", what: special };
  }
  primary(attrs: readonly string[]): SType {
    if (this.at("(")) {
      this.next();
      const items: SType[] = [];
      while (!this.at(")")) {
        // `(_ x: T)` / `(x: T)` labels in function types and tuples
        if (this.peek()?.ident && this.at(":", 1)) this.i += 2;
        else if (this.peek()?.ident && this.peek(1)?.ident && this.at(":", 2)) this.i += 3;
        items.push(this.type());
        if (!this.eat(",")) break;
      }
      this.expect(")");
      let isAsync = false;
      let isThrows = false;
      for (;;) {
        if (this.eat("async")) { isAsync = true; continue; }
        if (this.at("throws") || this.at("rethrows")) { this.next(); isThrows = true; if (this.at("(")) this.balanced("(", ")"); continue; }
        break;
      }
      if (this.eat("->")) return { k: "fn", params: items, result: this.type(), async: isAsync, throws: isThrows, attrs };
      return items.length === 1 ? items[0]! : { k: "tuple", items };
    }
    if (this.at("[")) {
      this.next();
      const a = this.type();
      if (this.eat(":")) { const v = this.type(); this.expect("]"); return { k: "dict", key: a, value: v }; }
      this.expect("]");
      return { k: "array", of: a };
    }
    const parts = [this.identifier()];
    let args: SType[] = [];
    for (;;) {
      if (this.at("<") && !this.peek()!.nl) {
        this.next();
        args = [];
        while (!this.at(">")) { args.push(this.type()); if (!this.eat(",")) break; }
        this.expect(">");
      }
      if (this.at(".") && this.peek(1)?.ident && this.peek(1)!.t !== "Type" && this.peek(1)!.t !== "Protocol") {
        // `G<T>.Nested`: the nested type's path; the outer arguments are dropped (swift-lower.ts refuses a nested type that
        // uses its outer generic parameters, so nothing depends on them).
        args = [];
        this.next();
        parts.push(this.identifier());
        continue;
      }
      break;
    }
    this.qualify(parts);
    return normalize(parts, args);
  }
  postfix(t: SType): SType {
    for (;;) {
      if ((this.at("?") || this.at("!")) && !this.peek()!.nl) { this.next(); t = { k: "opt", of: t }; continue; }
      if (this.at(".") && (this.at("Type", 1) || this.at("Protocol", 1))) { this.i += 2; t = { k: "special", what: "metatype" }; continue; }
      if (t.k === "special" && t.what === "pack" && this.eat(".")) { this.identifier(); continue; }
      return t;
    }
  }

  params(): SParam[] {
    this.expect("(");
    const out: SParam[] = [];
    while (!this.at(")")) {
      const attrs = this.attrs().map(a => a.name);
      const first = this.identifier();
      const second = this.at(":") ? first : this.identifier();
      this.expect(":");
      const type = this.type();
      let hasDefault = false;
      if (this.eat("=")) {
        hasDefault = true;
        let depth = 0;
        while (!(depth === 0 && (this.at(",") || this.at(")")))) {
          const t = this.next().t;
          if (t === "(" || t === "[" || t === "{") depth++;
          else if (t === ")" || t === "]" || t === "}") depth--;
        }
      }
      out.push({ label: first, name: second, type, attrs, hasDefault });
      if (!this.eat(",")) break;
    }
    this.expect(")");
    return out;
  }
  effects(): { async: boolean; throws: boolean } {
    let isAsync = false;
    let isThrows = false;
    for (;;) {
      if (this.eat("async")) { isAsync = true; continue; }
      if (this.at("throws") || this.at("rethrows")) { this.next(); isThrows = true; if (this.at("(")) this.balanced("(", ")"); continue; }
      return { async: isAsync, throws: isThrows };
    }
  }

  decls(until: string | undefined): SDecl[] {
    const out: SDecl[] = [];
    for (;;) {
      if (until !== undefined && this.at(until)) return out;
      if (this.i >= this.toks.length) {
        if (until !== undefined) this.fail(`expected ${JSON.stringify(until)}`);
        return out;
      }
      if (this.eat(";")) continue;
      const d = this.decl();
      if (d !== undefined) out.push(d);
    }
  }

  decl(): SDecl | undefined {
    const attrs = this.attrs();
    const modifiers = this.modifiers();
    const c = { attrs, modifiers };
    const kw = this.peek();
    if (kw === undefined) this.fail("expected a declaration after its attributes / modifiers");
    switch (kw.t) {
      case "import": {
        this.next();
        if (["struct", "class", "enum", "protocol", "func", "var", "let", "typealias"].includes(this.peek()?.t ?? "")) this.next();
        const parts = [this.identifier()];
        while (this.eat(".")) parts.push(this.identifier());
        return { ...c, k: "skipped", what: "import", name: parts.join(".") };
      }
      case "struct": case "class": case "enum": case "actor": case "protocol": case "extension": {
        this.next();
        const nameParts = [this.identifier()];
        while (kw.t === "extension" && this.eat(".")) nameParts.push(this.identifier());
        this.qualify(nameParts);
        const generics = this.generics();
        const inherits: SType[] = [];
        if (this.eat(":")) { do inherits.push(this.type()); while (this.eat(",")); }
        const where = this.whereClause();
        this.expect("{");
        const members = this.decls("}");
        this.expect("}");
        return { ...c, k: "type", kind: kw.t, name: nameParts.join("."), generics, inherits, where, members };
      }
      case "func": {
        this.next();
        const nt = this.next();
        if (!nt.ident) { this.skipDecl(); return { ...c, k: "skipped", what: "operator func", name: nt.t }; }
        const generics = this.generics();
        const params = this.params();
        const fx = this.effects();
        const result: SType = this.eat("->") ? this.type() : { k: "tuple", items: [] };
        const where = this.whereClause();
        this.skipBody();
        return { ...c, k: "func", name: nt.t, generics, params, async: fx.async, throws: fx.throws, result, where };
      }
      case "init": {
        this.next();
        const failable = this.eat("?") || this.eat("!");
        const generics = this.generics();
        const params = this.params();
        const fx = this.effects();
        const where = this.whereClause();
        this.skipBody();
        return { ...c, k: "init", failable, generics, params, async: fx.async, throws: fx.throws, where };
      }
      case "var": case "let": {
        this.next();
        const name = this.identifier();
        this.expect(":");
        const type = this.type();
        let settable = kw.t === "var";
        let accessorAsync = false;
        let accessorThrows = false;
        const stored = !this.at("{");
        if (this.at("{")) {
          // `{ get }` / `{ get set }` / `{ get async throws }` / an @inlinable getter body
          this.next();
          const words: string[] = [];
          let depth = 1;
          while (depth > 0) {
            const t = this.next().t;
            if (t === "{") depth++;
            else if (t === "}") depth--;
            else if (depth === 1) words.push(t);
          }
          settable = words.includes("set") || words.includes("_modify");
          accessorAsync = words.includes("async");
          accessorThrows = words.includes("throws");
          if (!words.includes("get") && !words.includes("set") && !words.includes("_read")) settable = false; // a getter body
        } else if (this.eat("=")) {
          this.skipDecl();
        }
        if (modifiers.some(m => ["internal(set)", "private(set)", "fileprivate(set)", "package(set)"].includes(m))) settable = false;
        return { ...c, k: "var", name, type, settable, accessorAsync, accessorThrows, stored };
      }
      case "case": {
        this.next();
        const elements: Array<{ name: string; params: SParam[] }> = [];
        do {
          const name = this.identifier();
          let params: SParam[] = [];
          if (this.at("(")) {
            this.next();
            while (!this.at(")")) {
              let label = "_";
              if (this.peek()?.ident && this.at(":", 1)) { label = this.next().t; this.next(); }
              params.push({ label, name: label, type: this.type(), attrs: [], hasDefault: false });
              if (this.eat("=")) { this.skipDecl(); }
              if (!this.eat(",")) break;
            }
            this.expect(")");
          }
          if (this.eat("=")) this.next(); // raw value
          elements.push({ name, params });
          params = [];
        } while (this.eat(","));
        return { ...c, k: "case", elements };
      }
      case "typealias": {
        this.next();
        const name = this.identifier();
        const generics = this.generics();
        this.expect("=");
        return { ...c, k: "typealias", name, generics, type: this.type() };
      }
      case "deinit":
        this.next();
        this.skipBody();
        return { ...c, k: "skipped", what: kw.t, name: kw.t };
      case "subscript": case "associatedtype": case "operator": case "precedencegroup": case "macro": {
        this.next();
        const name = kw.t === "subscript" ? kw.t : this.peek()?.t ?? "";
        this.skipDecl();
        return { ...c, k: "skipped", what: kw.t, name };
      }
      default:
        if (attrs.length > 0 || modifiers.length > 0) this.fail("expected a declaration after its attributes / modifiers");
        this.fail("expected a declaration");
    }
  }
}

/** The one canonical form of the standard containers: `Optional<T>` / `T?` / `T!`, `Array<T>` / `[T]`, `Dictionary` / `[K: V]`. */
function normalize(parts: readonly string[], args: readonly SType[]): SType {
  const bare = parts.length === 2 && parts[0] === "Swift" ? parts[1]! : parts.length === 1 ? parts[0]! : "";
  if ((bare === "Optional" || bare === "ImplicitlyUnwrappedOptional") && args.length === 1) return { k: "opt", of: args[0]! };
  if (bare === "Array" && args.length === 1) return { k: "array", of: args[0]! };
  if (bare === "Dictionary" && args.length === 2) return { k: "dict", key: args[0]!, value: args[1]! };
  return { k: "named", name: parts.join("."), args };
}

/** Reads a Swift textual interface. */
export function parseSwiftInterface(src: string, reexports: readonly string[] = [], module?: string): SInterface {
  const flags = /^\/\/ swift-module-flags:(.*)$/m.exec(src)?.[1] ?? "";
  const moduleName = /(?:^|\s)-module-name\s+(\S+)/.exec(flags)?.[1];
  const owner = module ?? moduleName;
  const p = new Parser(tokenize(src), owner === undefined ? new Map() : new Map(reexports.map(m => [m, owner] as const)));
  const all = p.decls(undefined);
  const imports = all.filter(d => d.k === "skipped" && d.what === "import").map(d => (d as { name: string }).name);
  return { moduleName, imports, decls: all.filter(d => !(d.k === "skipped" && d.what === "import")) };
}

/** Reads one type in the spelling `printSwiftType` writes (the `native.swift` of a lowered parameter / field / result). */
export function parseSwiftType(src: string): SType {
  const p = new Parser(tokenize(src));
  const t = p.type();
  if (p.i !== p.toks.length) throw new SwiftSyntaxError(`not one type: ${src}`);
  return t;
}

/** The canonical spelling of a type (sugared containers, `?` optionals): what Swift source and `parseSwiftType` both read. */
export function printSwiftType(t: SType): string {
  switch (t.k) {
    case "named": return t.args.length === 0 ? t.name : `${t.name}<${t.args.map(printSwiftType).join(", ")}>`;
    case "opt": return t.of.k === "fn" || t.of.k === "some" || t.of.k === "any" || t.of.k === "compose" ? `(${printSwiftType(t.of)})?` : `${printSwiftType(t.of)}?`;
    case "array": return `[${printSwiftType(t.of)}]`;
    case "dict": return `[${printSwiftType(t.key)}: ${printSwiftType(t.value)}]`;
    case "tuple": return `(${t.items.map(printSwiftType).join(", ")})`;
    case "fn": return `${t.attrs.map(a => `@${a} `).join("")}(${t.params.map(printSwiftType).join(", ")})${t.async ? " async" : ""}${t.throws ? " throws" : ""} -> ${printSwiftType(t.result)}`;
    case "some": case "any": return `${t.k} ${printSwiftType(t.of)}`;
    case "compose": return t.items.map(printSwiftType).join(" & ");
    case "special": return `<${t.what}>`;
  }
}

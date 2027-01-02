// `lith bindgen objc --ffi`: classes and protocols of Objective-C, and C functions of frameworks, over `objc` of lith:ffi. What is written here
// uses public names only, so it is what a person would write by hand.
//
// Clang parses the headers. The tree of a framework with everything that it includes is 200 MB of JSON, so each declaration is asked for by
// its name when it is needed (`Headers`).
import { ScopeNamer, Unsupported, canDeclareMember, isIdent, skipUnsupported } from "../ir.ts";

export interface ObjcNode {
  readonly id?: string;
  /** Missing where Clang has a hole in its tree */
  readonly kind?: string;
  readonly name?: string;
  readonly isImplicit?: boolean;
  /** Without a name in a forward declaration */
  readonly super?: { readonly name?: string };
  readonly interface?: { readonly name: string };
  readonly protocols?: readonly { readonly name: string }[];
  /** A method: not one of the class itself */
  readonly instance?: boolean;
  readonly variadic?: boolean;
  /** A property */
  readonly class?: boolean;
  readonly readonly?: boolean;
  readonly returnType?: { readonly qualType: string };
  readonly type?: { readonly qualType: string; readonly desugaredQualType?: string };
  readonly fixedUnderlyingType?: { readonly qualType: string };
  readonly completeDefinition?: boolean;
  /** Of a constant, in digits; of other expressions in other forms */
  readonly value?: unknown;
  /** What the type of a typedef is */
  readonly decl?: { readonly id: string };
  readonly inner?: readonly ObjcNode[];
}
export interface Headers {
  /** The declarations whose name has `name` in it. */
  declarations(name: string): readonly ObjcNode[];
  /** The names of the categories of a class. */
  categories(of: string): readonly string[];
}
export interface ObjcClasses { readonly code: string; readonly count: number; readonly skipped: readonly string[] }

/** What `-ast-dump-filter` prints: one JSON text after the other. */
export function parseDeclarations(text: string): ObjcNode[] {
  const all: ObjcNode[] = [];
  for (let at = 0; ;) {
    const end = text.indexOf("\n}\n", at);
    if (end < 0) return all;
    all.push(JSON.parse(text.slice(at, end + 2)) as ObjcNode);
    at = end + 3;
  }
}
/** The names of the categories in preprocessed headers, by the class. Clang's filter does not find a category by its class. */
export function categoriesOf(preprocessed: string): Map<string, string[]> {
  const all = new Map<string, string[]>();
  for (const [, of, name] of preprocessed.matchAll(/@interface\s+(\w+)\s*(?:<[^>{]*>\s*)?\(\s*(\w+)\s*\)/g)) {
    const names = all.get(of!) ?? [];
    names.push(name!);
    all.set(of!, names);
  }
  return all;
}

/** A type as `objc` takes it, and what stands for it in TypeScript. */
interface Shape {
  /** The literal, as code */
  readonly text: string;
  readonly got: string;
  readonly given: string;
  /** What `objc` itself gives, where `got` has classes of the output */
  readonly raw?: string;
  /** A class of the output, to which a value is turned */
  readonly cls?: string;
  /** The same for the elements of an array */
  readonly each?: string;
  readonly nullable: boolean;
  /** It can be an element of a collection, by this name. */
  readonly element?: string;
  /** The size and the alignment of what is no pointer */
  readonly layout?: readonly [number, number];
}
const plain = (name: string, got: string, given = got): Shape => ({ text: quoted(name), got, given, nullable: false });
const LONG = "bigint | number", ANY = `objc.Input<"id">`;
const SCALARS: Readonly<Record<string, string>> = {
  BOOL: "BOOL", bool: "bool", _Bool: "bool", NSInteger: "NSInteger", NSUInteger: "NSUInteger", CGFloat: "CGFloat", NSTimeInterval: "NSTimeInterval",
  char: "int8", "signed char": "int8", "unsigned char": "uint8", short: "int16", "unsigned short": "uint16", int: "int32", "unsigned int": "uint32", long: "int64", "unsigned long": "uint64",
  "long long": "int64", "unsigned long long": "uint64", float: "float", double: "double",
};
const VALUES: Readonly<Record<string, readonly [string, string]>> = {
  NSString: ["string", "string"], NSData: ["Uint8Array", "Uint8Array"], NSNumber: ["number | bigint | boolean", "number | bigint | boolean"], NSError: ["objc.ObjcError", "objc.ObjcError"],
};
/** What every generated class has from `objc.ObjcObject`, and every class of JavaScript. */
export const TAKEN = ["constructor", "as", "className", "close", "is", "isSame", "pointer", "responds", "toString", "type"];
export const STATIC = ["length", "name", "prototype", "arguments", "caller", "implement"];
function bad(): never { throw new Unsupported("a type that ends too early"); }
export const quoted = (text: string): string => JSON.stringify(text);
const either = (type: string): string => type.includes("=>") ? `(${type})` : type;

/** `URLSession:dataTask:didReceiveData:` as `URLSessionDataTaskDidReceiveData`, as JavaScriptCore names methods. */
function methodName(selector: string): string {
  return selector.split(":").filter(p => p !== "").map((p, i) => i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1)).join("");
}
interface Scope {
  /** The class for `instancetype` */
  readonly self: string;
  /** The type parameters of a class, which are any object here */
  readonly parameters: ReadonlySet<string>;
}

/** Reads a type as Clang prints it. */
class Tokens {
  readonly #all: readonly string[];
  #at = 0;
  constructor(text: string) { this.#all = Array.from(text.matchAll(/\w+|\.\.\.|[^\s\w]/g), m => m[0]); }
  get next(): string | undefined { return this.#all[this.#at]; }
  /** What is next is the start of `(^` or `(*`, and not the parameters of a function. */
  get declarator(): boolean { return this.next === "(" && (this.#all[this.#at + 1] === "^" || this.#all[this.#at + 1] === "*"); }
  take(): string | undefined { return this.#all[this.#at++]; }
  is(text: string): boolean {
    if (this.next !== text) return false;
    this.#at++;
    return true;
  }
  expect(text: string): void { if (!this.is(text)) throw new Unsupported(`"${text}" expected in a type, and not "${this.next ?? ""}"`); }
}
const QUALIFIERS = new Set(["volatile", "restrict", "__kindof", "__strong", "__weak", "__autoreleasing", "_Nonnull", "_Null_unspecified", "struct", "enum", "oneway", "bycopy", "byref", "in", "inout", "out", "const", "_Nullable", "__unsafe_unretained", "_Nullable_result"]);

/** An object of Core Foundation, and whether a declaration says that it is one. */
const FOUNDATION = plain("CFTypeRef", `objc.Instance<"CFTypeRef">`, "objc.ObjcObject");
const bridged = (node: ObjcNode | undefined): boolean => node?.inner?.some(a => a.kind === "ObjCBridgeAttr" || a.kind === "ObjCBridgeMutableAttr") ?? false;

/** The names and the values of an enum. */
function enumerators(node: ObjcNode): (readonly [string, bigint])[] {
  const value = (n: ObjcNode): string | undefined => typeof n.value === "string" ? n.value : n.inner?.map(value).find(v => v !== undefined);
  let next = 0n;
  return (node.inner ?? []).filter(c => c.kind === "EnumConstantDecl").map((c): readonly [string, bigint] => {
    const own = c.inner?.map(value).find(v => v !== undefined), is = own === undefined ? next : BigInt(own);
    next = is + 1n;
    return [c.name!, is];
  });
}

class Emitter {
  readonly headers: Headers;
  readonly skipped: string[] = [];
  /** The classes among the roots, which are classes of the output too. */
  readonly classes: ReadonlySet<string>;
  readonly main: ReadonlySet<string>;
  /** Structs and enums that the output needs, by name. */
  readonly structs = new Map<string, readonly string[]>();
  readonly enums = new Map<string, readonly string[]>();
  constructor(headers: Headers, classes: ReadonlySet<string>, main: ReadonlySet<string>) {
    this.headers = headers;
    this.classes = classes;
    this.main = main;
  }

  find(name: string, ...kinds: string[]): ObjcNode | undefined {
    const all = this.headers.declarations(name).filter(d => d.name === name && kinds.some(k => k === d.kind));
    // of several declarations only one has what is in it
    return all.reduce<ObjcNode | undefined>((best, d) => best === undefined || (d.inner?.length ?? 0) > (best.inner?.length ?? 0) ? d : best, undefined);
  }

  /** The type at the start of `t`. */
  type(t: Tokens, scope: Scope): Shape {
    const words: string[] = [];
    let constant = false, nullable = false;
    const qualifiers = (): void => {
      while (t.next !== undefined && QUALIFIERS.has(t.next)) {
        const word = t.take();
        if (word === "const" || word === "__unsafe_unretained") constant = true;
        if (word === "_Nullable" || word === "_Nullable_result") nullable = true;
      }
    };
    // a macro in front of a type says something else about the declaration: API_AVAILABLE(macos(14.0)) NSString *
    while (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(t.next ?? "") && this.find(t.next!, "TypedefDecl") === undefined) {
      t.take();
      for (let depth = 0; t.next === "(" || depth > 0;) {
        const word = t.take() ?? bad();
        depth += word === "(" ? 1 : word === ")" ? -1 : 0;
      }
    }
    qualifiers();
    while (t.next !== undefined && /^\w/.test(t.next) && !QUALIFIERS.has(t.next)) words.push(t.take()!);
    const base = words.join(" ");
    if (base === "") throw new Unsupported(`no type at "${t.next ?? ""}"`);
    const generics: Shape[] = [], protocols: string[] = [];
    if (t.is("<")) {
      if (base === "id" || base === "Class" || this.find(base, "ObjCInterfaceDecl") !== undefined && this.find(t.next ?? "", "ObjCProtocolDecl") !== undefined) {
        do protocols.push(t.take() ?? ""); while (t.is(","));
      } else do generics.push(this.type(t, scope)); while (t.is(","));
      t.expect(">");
      // both: NSArray<X *><P>
      if (t.is("<")) { while (!t.is(">")) t.take(); }
    }
    qualifiers();
    let stars = 0;
    while (t.is("*")) { stars++; nullable = false; qualifiers(); }
    if (t.declarator) {
      if (stars > 0) return this.declarator(t, this.pointed(base, generics, protocols, stars, constant, nullable, scope), scope);
      return this.declarator(t, this.base(base, generics, protocols, nullable, scope), scope);
    }
    if (t.is("[")) {
      while (!t.is("]")) t.take();
      return plain("pointer", "bigint", "bigint | Uint8Array");
    }
    return stars > 0 ? this.pointed(base, generics, protocols, stars, constant, nullable, scope) : this.base(base, generics, protocols, nullable, scope);
  }
  /** A block or a pointer to a function with this result. */
  declarator(t: Tokens, result: Shape, scope: Scope): Shape {
    t.expect("(");
    const block = t.is("^");
    if (!block) t.expect("*");
    let nullable = false;
    while (t.next !== undefined && QUALIFIERS.has(t.next)) nullable = t.take() === "_Nullable" || nullable;
    t.expect(")");
    t.expect("(");
    const parameters: Shape[] = [];
    while (!t.is(")")) {
      if (t.is("...")) throw new Unsupported("a block with any number of arguments");
      parameters.push(this.type(t, scope));
      t.is(",");
    }
    if (!block) return plain("pointer", "bigint", "bigint | Uint8Array");
    const list = parameters.filter(p => p.got !== "void"), isVoid = result.got === "void";
    const text = `{ block: [${list.map(p => p.text).join(", ")}], return: ${result.text}${nullable ? ", nullable: true" : ""} }`;
    const rawOf = (s: Shape): string => s.raw ?? s.got, names = (type: (s: Shape) => string): string => list.map((p, i) => `a${i + 1}: ${type(p)}`).join(", ");
    // what the one side gives the other gets
    const or = (type: string): string => nullable ? `(${type}) | null` : type;
    return { text, got: or(`(${names(p => p.given)}) => ${rawOf(result)}`), given: or(`(${names(rawOf)}) => ${isVoid ? "void" : result.given}`), nullable };
  }

  base(base: string, generics: readonly Shape[], protocols: readonly string[], nullable: boolean, scope: Scope): Shape {
    if (base === "void") return plain("void", "void");
    const scalar = SCALARS[base];
    if (scalar !== undefined) {
      const of = /64$|Integer$/.test(scalar) ? plain(scalar, "bigint", LONG) : /^bool$/i.test(scalar) ? plain(scalar, "boolean") : plain(scalar, "number"), size = /^(NS|CG|double)|64$/.test(scalar) ? 8 : /32$|^float$/.test(scalar) ? 4 : /16$/.test(scalar) ? 2 : 1;
      return { ...of, layout: [size, size] };
    }
    if (base === "SEL" || base === "Class") return this.nullable(base === "SEL" ? plain("SEL", "string") : { ...plain("Class", `objc.Instance<"Class">`, `objc.Input<"Class">`), element: "Class" }, nullable);
    if (base === "instancetype") return this.object(scope.self, nullable);
    if (base === "id" || scope.parameters.has(base)) {
      const name = protocols.length === 1 ? `id<${protocols[0]}>` : "id";
      return this.nullable({ ...plain(name, `objc.Instance<${quoted(name)}>`, name === "id" ? ANY : `objc.ObjcObject<${quoted(name)}>`), element: name }, nullable);
    }
    const typedef = this.find(base, "TypedefDecl");
    // CFTypeRef is an address without a struct, and says at its typedef that it is an object
    if (bridged(typedef)) return this.nullable(FOUNDATION, nullable);
    if (typedef?.type !== undefined && typedef.type.qualType !== base && typedef.type.qualType !== "struct " + base && typedef.type.qualType !== "enum " + base) {
      const of = this.type(new Tokens(typedef.type.qualType), { self: scope.self, parameters: new Set() });
      return nullable && !of.nullable ? this.nullable(of, true) : of;
    }
    // one without a name of its own, in `typedef struct { … } CMTime;`, is found by what the typedef says it is
    const own = typedef?.inner?.find(i => i.decl !== undefined)?.decl!.id;
    const declared = (kind: string): ObjcNode | undefined => this.find(base, kind) ?? this.headers.declarations(base).find(d => d.kind === kind && d.id !== undefined && d.id === own);
    const enumeration = declared("EnumDecl");
    if (enumeration !== undefined) {
      const values = enumerators(enumeration);
      // C takes a type with a sign only if a value needs one
      const of = this.type(new Tokens(enumeration.fixedUnderlyingType?.qualType ?? (values.some(v => v[1] < 0n) ? "int" : "unsigned int")), scope);
      if (!this.enums.has(base)) this.enums.set(base, values.map(([name, value]) => `export const ${name} = ${value}${of.got === "bigint" ? "n" : ""};`));
      return of;
    }
    const record = declared("RecordDecl");
    if (record !== undefined) return this.struct(base, record, scope);
    throw new Unsupported(`the type ${base}`);
  }
  pointed(base: string, generics: readonly Shape[], protocols: readonly string[], stars: number, constant: boolean, nullable: boolean, scope: Scope): Shape {
    const address = plain("pointer", "bigint", "bigint | Uint8Array");
    if (scope.parameters.has(base) || base === "id") return stars === 1 && !constant ? this.out(this.base(base, [], protocols, true, scope)) : address;
    if (this.find(base, "ObjCInterfaceDecl") !== undefined) {
      if (stars === 1) return this.instance(base, generics, nullable);
      if (stars > 2 || constant) return address;
      return base === "NSError" ? plain("NSError**", "never") : this.out(this.instance(base, generics, true));
    }
    if (base === "BOOL" && stars === 1 && !constant) return this.out(plain("BOOL", "boolean"));
    const record = stars === 1 ? this.find(base, "RecordDecl") : undefined;
    if (bridged(record)) return this.nullable(FOUNDATION, nullable);
    return address;
  }
  out(of: Shape): Shape {
    const cell = `objc.Cell<${of.raw ?? of.got}>`;
    return { text: `{ out: ${of.text} }`, got: cell, given: cell + " | null", nullable: false };
  }
  nullable(of: Shape, nullable: boolean): Shape {
    if (!nullable || of.nullable || !of.text.endsWith('"') || of.text === '"pointer"' || of.element === undefined && of.text !== '"SEL"' && of.text !== '"CFTypeRef"') return of;
    return { ...of, text: of.text.slice(0, -1) + '?"', ...of.raw === undefined ? {} : { raw: `${of.raw} | null` }, got: either(of.got) + " | null", given: either(of.given) + " | null", nullable: true };
  }
  instance(name: string, generics: readonly Shape[], nullable: boolean): Shape {
    const value = VALUES[name], item = generics.map(g => g.element ?? "id"), typed = generics.length > 0 && generics.every(g => g.element !== undefined);
    if (value !== undefined) return this.nullable({ ...plain(name, value[0], `${value[1]} | objc.ObjcObject`), element: name }, nullable);
    if (name === "NSArray" || name === "NSSet" || name === "NSDictionary") {
      const text = typed ? `${name}<${item.join(", ")}>` : name, element = (i: number, side: "got" | "raw" | "given"): string => typed ? generics[i]![side] ?? generics[i]!.got : side === "given" ? ANY : "objc.ObjcObject";
      const list = (side: "got" | "raw" | "given"): string => {
        const first = element(0, side), ro = side === "given";
        return name === "NSDictionary" ? `${ro ? "ReadonlyMap" : "Map"}<${first}, ${element(1, side)}>` : name === "NSSet" ? `${ro ? "ReadonlySet" : "Set"}<${first}>` : `${ro ? "readonly " : ""}${/[ |]/.test(first) ? `(${first})` : first}[]`;
      };
      const each = typed && name === "NSArray" ? generics[0]!.cls : undefined;
      return this.nullable({ ...plain(text, list(each === undefined ? "raw" : "got"), `${list("given")} | objc.ObjcObject`), element: text, raw: list("raw"), ...each === undefined ? {} : { each } }, nullable);
    }
    return this.object(name, nullable);
  }
  object(name: string, nullable: boolean): Shape {
    const cls = this.classes.has(name) ? name : undefined;
    return this.nullable({ ...plain(name, cls ?? `objc.Instance<${quoted(name)}>`, `objc.ObjcObject<${quoted(name)}>`), element: name, ...cls === undefined ? {} : { cls, raw: `objc.Instance<${quoted(name)}>` } }, nullable);
  }
  struct(name: string, record: ObjcNode, scope: Scope): Shape {
    const fields = (record.inner ?? []).filter(f => f.kind === "FieldDecl").map(f => ({ name: f.name ?? "", type: this.type(new Tokens(f.type!.qualType), scope) }));
    if (fields.length === 0 || fields.some(f => f.name === "" || f.type.got === "void")) throw new Unsupported(`the struct ${name}`);
    let end = 0, align = 1;
    for (const { type } of fields) {
      const [size, own] = type.layout ?? [8, 8], at = Math.ceil(end / own) * own;
      if (at !== end && record.inner!.some(a => a.kind === "MaxFieldAlignmentAttr" || a.kind === "PackedAttr")) throw new Unsupported(`the packed struct ${name}`);
      [end, align] = [at + size, Math.max(align, own)];
    }
    const constant = "$" + name, side = (s: "got" | "given"): string => `{ ${fields.map(f => `${s === "given" ? "readonly " : ""}${f.name}: ${s === "got" ? f.type.raw ?? f.type.got : f.type.given}`).join("; ")} }`;
    if (!this.structs.has(name)) this.structs.set(name, [`const ${constant} = { struct: { ${fields.map(f => `${f.name}: ${f.type.text}`).join(", ")} } } as const;`]);
    return { text: constant, got: side("got"), given: side("given"), nullable: false, layout: [Math.ceil(end / align) * align, align] };
  }
  /** `value`, which `objc` gave for the type, as the generated class. */
  wrap(of: Shape, value: string): string {
    if (of.each !== undefined) return `${value}${of.nullable ? "?" : ""}.map(v => new ${of.each}(v))${of.nullable ? " ?? null" : ""}`;
    return of.cls === undefined ? value : of.nullable ? `${of.cls}.$of(${value})` : `new ${of.cls}(${value})`;
  }

  /** The class and what it extends, without NSObject. */
  ancestry(name: string): ObjcNode[] {
    const out: ObjcNode[] = [];
    for (let at: string | undefined = name; at !== undefined && at !== "NSObject";) {
      const node = this.find(at, "ObjCInterfaceDecl");
      if (node === undefined) throw new Unsupported(`no class ${at} in the headers`);
      out.push(node);
      at = node.super?.name;
    }
    return out;
  }
  /** What a class or a protocol declares, with its categories. */
  members(of: ObjcNode): { readonly node: ObjcNode; readonly scope: Set<string> }[] {
    const parameters = new Set((of.inner ?? []).filter(p => p.kind === "ObjCTypeParamDecl").map(p => p.name!));
    const all = [of, ...of.kind === "ObjCInterfaceDecl" ? this.headers.categories(of.name!).flatMap(c => this.headers.declarations(c).filter(d => d.kind === "ObjCCategoryDecl" && d.name === c && d.interface?.name === of.name)) : []];
    return all.flatMap(d => {
      // a category names the parameters itself
      const scope = new Set([...parameters, ...(d.inner ?? []).filter(p => p.kind === "ObjCTypeParamDecl").map(p => p.name!)]);
      return (d.inner ?? []).filter(m => (m.kind === "ObjCMethodDecl" || m.kind === "ObjCPropertyDecl") && m.isImplicit !== true).map(node => ({ node, scope }));
    });
  }
  parameters(m: ObjcNode, scope: Scope): { readonly name: string; readonly type: Shape }[] {
    const all = (m.inner ?? []).filter(p => p.kind === "ParmVarDecl"), names = ScopeNamer.parameters(all.map(p => p.name ?? ""), "p");
    return all.map((p, i) => ({ name: names[i]!, type: this.type(new Tokens(p.type!.qualType), scope) }));
  }

  emitClass(name: string, wanted: ReadonlySet<string> | undefined): string[] {
    const ancestry = this.ancestry(name), onMain = ancestry.some(a => this.main.has(a.name!)), thread = onMain ? ', thread: "main"' : "";
    const consts = [`const $${name} = objc.find(${quoted(name)});`], body: string[] = [], taken = { static: new Set(STATIC), object: new Set(TAKEN) }, offered = new Set<string>(), selectors = new Set<string>(), constants = new Set<string>();
    const promised = (type: string): string => onMain ? `Promise<${type}>` : type;
    const add = (at: string, plainName: string, fixed: boolean, build: (name: string, constant: string) => void): void => {
      const names = fixed ? taken.static : taken.object;
      let own = isIdent(plainName) ? plainName : plainName + "_";
      offered.add(own);
      if (wanted !== undefined && !wanted.has(own)) return;
      // a name that every object here has, such as `type`
      while (names.has(own)) own += "_";
      if (!canDeclareMember(this.skipped, names, name, at, own)) return;
      try {
        let constant = `$${name}_${own}`;
        // a method of the class can have the name of one of its objects
        while (constants.has(constant)) constant += "_";
        constants.add(constant);
        build(own, constant);
        names.add(own);
      } catch (e) {
        skipUnsupported(this.skipped, at, e);
      }
    };
    const method = (m: ObjcNode, scope: Scope): void => {
      const selector = m.name!, fixed = m.instance !== true, create = !fixed && /^_*init(?![a-z])/.test(selector), at = `${fixed ? "+" : "-"}[${name} ${selector}]`;
      if (selectors.has(at)) return;
      selectors.add(at);
      if ((m.inner ?? []).some(a => a.kind === "UnavailableAttr") || ["alloc", "allocWithZone:", "new", "dealloc"].includes(selector)) return;
      add(at, methodName(selector), fixed || create, (own, constant) => {
        if (m.variadic === true) throw new Unsupported("any number of arguments");
        const all = this.parameters(m, scope), params = all.filter(p => p.type.text !== '"NSError**"'), result = create ? this.object(name, /_Nullable/.test(m.returnType!.qualType) && params.length === all.length) : this.type(new Tokens(m.returnType!.qualType), scope);
        const kind = create ? "constructorMethod" : fixed ? "staticMethod" : "method", args = [...fixed || create ? [] : ["this"], ...params.map(p => p.name)].join(", ");
        const types = `{ arguments: [${all.map(p => p.type.text).join(", ")}]${create ? result.nullable ? ", nullable: true" : "" : `, return: ${result.text}`}${thread} }`;
        consts.push(`const ${constant} = $${name}.${kind}(${quoted(selector)}, ${types});`);
        const call = `${constant}(${args})`, later = onMain && this.wrap(result, "v") !== "v", value = this.wrap(result, later ? `(await ${call})` : call);
        body.push(`  ${fixed || create ? "static " : ""}${later ? "async " : ""}${own}(${params.map(p => `${p.name}: ${p.type.given}`).join(", ")}): ${promised(result.got)} { ${result.got === "void" && !onMain ? "" : "return "}${value}; }`);
      });
    };
    const property = (p: ObjcNode, scope: Scope): void => {
      const own = p.name!, fixed = p.class === true, at = `${fixed ? "+" : "-"}${name}.${own}`, self = fixed ? "" : "this";
      if (selectors.has(at)) return;
      selectors.add(at);
      if ((p.inner ?? []).some(a => a.kind === "UnavailableAttr")) return;
      add(at, own, fixed, (js, constant) => {
        const t = this.type(new Tokens(p.type!.qualType), scope), side = fixed ? "static " : "", writes = p.readonly !== true;
        consts.push(`const ${constant} = $${name}.${fixed ? "staticProperty" : "property"}(${quoted(own)}, ${t.text}${onMain ? ', { thread: "main" }' : ""});`);
        const upper = js.charAt(0).toUpperCase() + js.slice(1), get = `${constant}.get(${self})`, set = `${constant}.set(${self}${self && ", "}value)`;
        if (onMain) {
          const same = this.wrap(t, "v") === "v";
          body.push(`  ${side}${same ? "" : "async "}get${upper}(): Promise<${t.got}> { return ${this.wrap(t, same ? get : `(await ${get})`)}; }`);
          if (writes) body.push(`  ${side}set${upper}(value: ${t.given}): Promise<void> { return ${set}; }`);
        } else {
          body.push(`  ${side}get ${js}(): ${t.got} { return ${this.wrap(t, get)}; }`);
          if (writes) body.push(`  ${side}set ${js}(value: ${t.given}) { ${set}; }`);
        }
      });
    };
    for (const a of ancestry) for (const { node, scope } of this.members(a)) {
      const of = { self: name, parameters: scope };
      // a class does not inherit its constructors here: which of them it supports, only its documentation says
      if (a.name !== name && node.kind === "ObjCMethodDecl" && /^init(?![a-z])/.test(node.name!)) continue;
      if (node.kind === "ObjCMethodDecl") method(node, of); else property(node, of);
    }
    // NSObject has it, unless the class takes it away
    if (!selectors.has(`-[${name} init]`)) method({ kind: "ObjCMethodDecl", name: "init", instance: true, returnType: { qualType: "instancetype _Nonnull" } }, { self: name, parameters: new Set() });
    const missing = [...wanted ?? []].filter(n => !offered.has(n));
    if (missing.length > 0) throw new Unsupported(`${name} has no ${missing.join(", ")}`);
    const known = [...new Set([...ancestry.map(a => a.name!), "NSObject", ...ancestry.flatMap(a => a.protocols ?? []).map(p => `id<${p.name}>`), "id"])];
    return ["", ...consts, `/** \`${name}\` */`, `export class ${name} extends objc.ObjcObject<${known.map(quoted).join(" | ")}> {`,
      `  constructor(object: objc.Instance<${quoted(name)}>) { super(object); }`,
      `  static $of(object: objc.Instance<${quoted(name)}> | null): ${name} | null { return object && new ${name}(object); }`, ...body, "}"];
  }
  emitFunction(name: string): string[] {
    const node = this.find(name, "FunctionDecl"), has = (...kinds: string[]): boolean => node?.inner?.some(a => kinds.some(k => k === a.kind)) ?? false;
    if (node?.type === undefined) throw new Unsupported(`no class, no protocol and no function ${name} in the headers`);
    if (node.variadic === true) throw new Unsupported(`${name} takes any number of arguments`);
    const scope = { self: "id", parameters: new Set<string>() }, params = this.parameters(node, scope), result = this.type(new Tokens(node.type.qualType), scope);
    if ((node.inner ?? []).some(p => p.kind === "ParmVarDecl" && p.inner?.some(a => a.kind === "NSConsumedAttr" || a.kind === "CFConsumedAttr" || a.kind === "OSConsumedAttr")))
      throw new Unsupported(`${name} takes over a reference to an argument`);
    const object = result.element !== undefined || result.cls !== undefined || result.text.startsWith('"CFTypeRef'), audited = has("CFAuditedTransferAttr");
    // for an object of Objective-C the attribute is a part of the type of the function, which a macro can hide in the text of the header
    const retained = /__attribute__\(\(ns_returns_retained\)\)/.test(`${node.type.qualType} ${node.type.desugaredQualType ?? ""}`);
    const marked = retained || has("CFReturnsRetainedAttr", "OSReturnsRetainedAttr");
    if (marked && !object) throw new Unsupported(`${name} gives a reference to ${result.text}, which is no object here`);
    const owned = object && (marked || audited && !has("CFReturnsNotRetainedAttr") && creates(name));
    if (!owned && !audited && result.text.startsWith('"CFTypeRef') && !has("CFReturnsNotRetainedAttr")) throw new Unsupported(`the header does not say who releases the result of ${name}`);
    const visible = params.filter(p => p.type.text !== '"NSError**"'), args = visible.map(p => p.name).join(", ");
    return ["", `const $${name} = objc.function(${quoted(name)}, { arguments: [${params.map(p => p.type.text).join(", ")}], return: ${result.text}${owned ? ", owned: true" : ""} });`, `/** \`${name}\` */`,
      `export function ${name}(${visible.map(p => `${p.name}: ${p.type.given}`).join(", ")}): ${result.got} { ${result.got === "void" ? "" : "return "}${this.wrap(result, `$${name}(${args})`)}; }`];
  }

  emitProtocol(name: string, wanted: ReadonlySet<string> | undefined): string[] {
    const node = this.find(name, "ObjCProtocolDecl");
    if (node === undefined) throw new Unsupported(`no class and no protocol ${name} in the headers`);
    const all: { readonly node: ObjcNode; readonly scope: Set<string> }[] = [], seen = new Set<string>();
    const visit = (p: ObjcNode): void => {
      if (seen.has(p.name!)) return;
      seen.add(p.name!);
      all.push(...this.members(p));
      for (const other of p.protocols ?? []) if (other.name !== "NSObject") visit(this.find(other.name, "ObjCProtocolDecl") ?? { kind: "ObjCProtocolDecl", name: other.name });
    };
    visit(node);
    const types: string[] = [], functions: string[] = [], offered = new Set<string>(), selectors = new Set<string>();
    for (const { node: m, scope } of all) {
      if (m.kind !== "ObjCMethodDecl" || m.instance !== true || selectors.has(m.name!)) continue;
      selectors.add(m.name!);
      const own = methodName(m.name!), at = `-[${name} ${m.name!}]`;
      offered.add(own);
      if (wanted !== undefined && !wanted.has(own) || (m.inner ?? []).some(a => a.kind === "UnavailableAttr")) continue;
      try {
        const parameters = this.parameters(m, { self: "id", parameters: scope }), params = parameters.filter(p => p.type.text !== '"NSError**"'), result = this.type(new Tokens(m.returnType!.qualType), { self: "id", parameters: scope }), isVoid = result.got === "void";
        types.push(`  ${own}(${params.map(p => `${p.name}: ${p.type.got}`).join(", ")}): ${isVoid ? "void" : result.given};`);
        functions.push(`    ${quoted(m.name!)}: { arguments: [${parameters.map(p => p.type.text).join(", ")}], return: ${result.text}, timeout,`,
          `      call(${params.map(p => p.name).join(", ")}) { ${isVoid ? "" : "return "}methods.${own}(${params.map(p => this.wrap(p.type, p.name)).join(", ")}); } },`);
      } catch (e) {
        skipUnsupported(this.skipped, at, e);
      }
    }
    const missing = [...wanted ?? []].filter(n => !offered.has(n));
    if (missing.length > 0) throw new Unsupported(`${name} has no ${missing.join(", ")}`);
    return ["", `/** Functions for the methods of \`${name}\`. */`, `export interface ${name} {`, ...types, "}",
      `/** An object with these functions, which has to be kept as long as it is needed. \`timeout\` is how many milliseconds another thread waits for one. */`,
      `export function implement${name}(methods: ${name}, timeout = 5000): objc.Implementation<${quoted(`id<${name}>`)}> {`, `  return objc.protocol(${quoted(name)}).implement({`, ...functions, "  });", "}"];
  }
}

/** Whether a name says that the caller owns the result (the Create rule of Core Foundation), which headers promise where they are audited. */
const creates = (name: string): boolean => /(?:Create|Copy)(?![a-z])|^(?:create|copy)(?![a-z])/.test(name);

/** The start of a module over `objc`. */
export const fileHead = (source: string): string[] => ["// SPDX-License-Identifier: MIT", `// Generated by \`lith bindgen ${source}\`. Do not edit: re-run lith bindgen.`, 'import { objc } from "lith:ffi";'];

/** `framework` is loaded by the output, unless it is "". `members` has the names that are wanted, by class or protocol; `main` the classes that belong to the main thread. */
export function emitObjcClasses(headers: Headers, framework: string, roots: readonly string[], members: ReadonlyMap<string, ReadonlySet<string>>, main: ReadonlySet<string>): ObjcClasses {
  const unused = [...members.keys(), ...main].filter(n => !roots.includes(n));
  if (unused.length > 0) throw new Unsupported(`--members or --main names ${unused.join(", ")}, which is no root`);
  const twice = roots.find((n, i) => !isIdent(n) || roots.indexOf(n) !== i);
  if (twice !== undefined) throw new Unsupported(`"${twice}" cannot be the name of one class`);
  const is = (name: string, kind: string): boolean => headers.declarations(name).some(d => d.kind === kind && d.name === name);
  const e = new Emitter(headers, new Set(roots.filter(r => is(r, "ObjCInterfaceDecl"))), main);
  const out = roots.flatMap(r => e.classes.has(r) ? e.emitClass(r, members.get(r)) : is(r, "ObjCProtocolDecl") ? e.emitProtocol(r, members.get(r)) : e.emitFunction(r));
  const code = [
    ...fileHead("objc"),
    ...framework === "Foundation" || framework === "" ? [] : ["", `objc.load(${quoted(framework)});`],
    ...e.structs.size > 0 ? [""] : [], ...[...e.structs.values()].flat(),
    ...[...e.enums].flatMap(([name, lines]) => lines.length === 0 ? [] : ["", `/** The values of \`${name}\`. */`, ...lines]),
    ...out,
  ];
  return { code: code.join("\n") + "\n", count: roots.length, skipped: e.skipped };
}

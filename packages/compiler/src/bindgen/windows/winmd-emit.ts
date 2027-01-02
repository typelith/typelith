// `lith bindgen winmd`: classes over `winrt` and `wincom` of lith:ffi, which a person could write as well. The entry of a method in its
// table, and the identifier of an interface of COM, are written into the output; what the Windows Runtime needs of both it looks up when the
// program runs. The metadata does not say which objects can be null, so every one that Windows gives can be.
import { canDeclareMember, isIdent, ScopeNamer, skipUnsupported, Unsupported } from "../ir.ts";
import { supportsX64 } from "./win32-data.ts";
import { E, FD, fullName, MD, PARAM, TD, type Attribute, type Method, type Param, type SigType, type TypeDef, type Winmd } from "./winmd-read.ts";

export interface WindowsClasses { readonly code: string; readonly count: number; readonly skipped: readonly string[] }

/** A type with full names, and with what a generic one was made for. */
type Resolved =
  | { readonly k: "prim"; readonly e: number }
  | { readonly k: "def"; readonly full: string; readonly of: readonly Resolved[] }
  | { readonly k: "szarray" | "byref" | "ptr"; readonly to: Resolved };
interface Entry { readonly md: Winmd; readonly def: TypeDef }
/** A type as the output has it. */
interface Shape {
  /** The literal, as an expression */
  readonly text: string;
  /** The type of TypeScript of what comes, and of what can be given */
  readonly got: string;
  readonly given: string;
  /** The generated class, whose constructor takes what comes */
  readonly cls?: string;
  /** What comes is null or an object. */
  readonly nullable?: boolean;
  /** What an operation ends with */
  readonly later?: Shape;
  readonly progress?: Shape;
}
/** The identifier that the numbers of a `GuidAttribute` are */
function guidOf(numbers: readonly number[]): string {
  const hex = numbers.map((n, i) => (n >>> 0).toString(16).padStart([8, 4, 4][i] ?? 2, "0"));
  return `${hex.slice(0, 3).join("-")}-${hex.slice(3, 5).join("")}-${hex.slice(5).join("")}`;
}
const quoted = (s: string): string => JSON.stringify(s), isText = (s: Shape): boolean => s.text.startsWith('"');
const plain = (name: string, got: string, given = got): Shape => ({ text: quoted(name), got, given });
const LONG = "bigint | number";
const PRIMITIVES: ReadonlyMap<number, Shape> = new Map([
  [E.BOOLEAN, plain("Boolean", "boolean")], [E.CHAR, plain("Char16", "string")], [E.I1, plain("Int8", "number")], [E.U1, plain("UInt8", "number")], [E.I2, plain("Int16", "number")],
  [E.U2, plain("UInt16", "number")], [E.I4, plain("Int32", "number")], [E.U4, plain("UInt32", "number")], [E.I8, plain("Int64", "bigint", LONG)], [E.U8, plain("UInt64", "bigint", LONG)],
  [E.R4, plain("Single", "number")], [E.R8, plain("Double", "number")], [E.STRING, plain("String", "string")], [E.I, plain("pointer", "bigint")], [E.U, plain("pointer", "bigint")],
]);
const ADDRESS = plain("pointer", "bigint", "bigint | Uint8Array");
const WIN32 = "Windows.Win32.", FOUNDATION = "Windows.Foundation.", COLLECTIONS = FOUNDATION + "Collections.";
/** Types that have a name of their own in a literal. */
const KNOWN: Readonly<Record<string, Shape>> = {
  "System.Guid": plain("Guid", "string"),
  [FOUNDATION + "DateTime"]: plain("DateTime", "Date"), [FOUNDATION + "TimeSpan"]: plain("TimeSpan", "number"), [FOUNDATION + "HResult"]: plain("HResult", "number"),
  [FOUNDATION + "EventRegistrationToken"]: plain("EventRegistrationToken", "bigint", LONG),
  [FOUNDATION + "Point"]: plain("Point", "{ X: number; Y: number }"), [FOUNDATION + "Size"]: plain("Size", "{ Width: number; Height: number }"),
  [FOUNDATION + "Rect"]: plain("Rect", "{ X: number; Y: number; Width: number; Height: number }"),
  [WIN32 + "Foundation.BOOL"]: plain("BOOL", "boolean"), [WIN32 + "Foundation.HRESULT"]: plain("HRESULT", "number"),
  [WIN32 + "Foundation.PWSTR"]: { text: '"PWSTR?"', got: "string | null", given: "string | null" }, [WIN32 + "Foundation.PCWSTR"]: { text: '"PCWSTR?"', got: "string | null", given: "string | null" },
  [WIN32 + "Foundation.BSTR"]: { text: '"BSTR?"', got: "string | null", given: "string | null" },
  [WIN32 + "System.Variant.VARIANT"]: plain("VARIANT", "wincom.VariantValue", "wincom.VariantInput"),
  [WIN32 + "System.Com.StructuredStorage.PROPVARIANT"]: plain("PROPVARIANT", "wincom.VariantValue", "wincom.VariantInput"),
  [WIN32 + "System.Com.IUnknown"]: { text: '"IUnknown?"', got: 'wincom.WincomObject<"IUnknown"> | null', given: "wincom.WincomObject<never> | null" },
};
const IUNKNOWN = WIN32 + "System.Com.IUnknown";
const SHORT = new Set([
  ...["IIterable", "IIterator", "IVector", "IVectorView", "IMap", "IMapView", "IKeyValuePair", "IObservableVector", "IObservableMap", "IVectorChangedEventArgs", "IMapChangedEventArgs", "VectorChangedEventHandler", "MapChangedEventHandler"].map(n => COLLECTIONS + n),
  ...["IReference", "IReferenceArray", "IAsyncAction", "IAsyncActionWithProgress", "IAsyncOperation", "IAsyncOperationWithProgress", "TypedEventHandler", "EventHandler"].map(n => FOUNDATION + n),
]);

/** Those whose type arguments are what the function gets. */
const HANDLERS = new Set(["TypedEventHandler", "EventHandler"]);

const bare = (name: string): string => name.replace(/`\d+$/, "");
const last = (full: string): string => bare(full).slice(full.lastIndexOf(".") + 1);
const short = (full: string): string => SHORT.has(bare(full)) ? last(full) : bare(full);
const camel = (s: string): string => /^[A-Z]+$/.test(s) ? s.toLowerCase() : s.charAt(0).toLowerCase() + s.slice(1);
/** An attribute by the last part of its name: Win32Metadata has namespaces of its own. */
const attribute = (all: readonly Attribute[], name: string): Attribute | undefined => all.find(a => a.type.endsWith("." + name));
const paren = (type: string): string => /=>|[|]/.test(type) ? `(${type})` : type;
const TAKEN = ["constructor", "className", "pointer", "as", "isSame", "toString", "close", "type", "is"], STATIC = ["$of", "from", "prototype", "length", "name", "nativeOf"];
const TO_MAIN = ', thread: "main"';

class Emitter {
  readonly types = new Map<string, Entry>();
  /** The roots that become a class, by the full name of the type */
  readonly classes = new Map<string, string>();
  readonly main: ReadonlySet<string>;
  readonly skipped: string[] = [];
  /** Structs and interfaces of COM that the signatures use, in the order in which they can be defined */
  readonly constants = new Map<string, string>();
  readonly enums = new Map<string, string[]>();
  readonly #names = new ScopeNamer();
  readonly #named = new Map<string, string>();

  constructor(files: readonly Winmd[], main: ReadonlySet<string>) {
    this.main = main;
    for (const md of files) for (const def of md.types) {
      const full = bare(def.namespace === "" ? def.name : `${def.namespace}.${def.name}`);
      // names of nested types are not unique
      if (def.name !== "<Module>" && !this.types.has(full) && !md.nested.has(def.row) && supportsX64(def)) this.types.set(full, { md, def });
    }
  }
  entry(full: string): Entry {
    const e = this.types.get(full);
    if (e === undefined) throw new Unsupported(`${full} is in metadata that was not given (add its .winmd)`);
    return e;
  }
  /** The name of a constant for a type. */
  #constant(full: string): string {
    let name = this.#named.get(full);
    if (name === undefined) this.#named.set(full, name = this.#names.claim("$" + ScopeNamer.safe(last(full)).replace(/^_/, "")));
    return name;
  }

  resolve(md: Winmd, t: SigType, of: readonly Resolved[]): Resolved {
    switch (t.k) {
      case "prim": return t;
      case "named":
        if (t.table === "spec") return this.resolve(md, md.typeSpecs[t.row - 1]!, of);
        if (t.table === "def" ? md.nested.has(t.row) : md.typeRefs[t.row - 1]?.scope !== undefined) throw new Unsupported(`the nested type ${fullName(md, t.table, t.row)}`);
        return { k: "def", full: bare(fullName(md, t.table, t.row)), of: [] };
      case "generic": return { k: "def", full: bare(fullName(md, t.table, t.row)), of: t.args.map(a => this.resolve(md, a, of)) };
      case "var": {
        const a = of[t.n];
        if (a === undefined) throw new Unsupported("a type parameter without an argument");
        return a;
      }
      case "szarray": case "byref": case "ptr": return { k: t.k, to: this.resolve(md, t.of, of) };
      case "array": throw new Unsupported("an array of a fixed size");
      case "other": throw new Unsupported(`the element type 0x${t.e.toString(16)}`);
    }
  }
  parent(e: Entry): string {
    const b = e.def.extends;
    return b?.k === "named" && b.table !== "spec" ? fullName(e.md, b.table, b.row) : "";
  }
  isCom(full: string): boolean {
    for (let at = full, i = 0; i < 32; i++) {
      if (at === IUNKNOWN) return true;
      const e = this.types.get(at), of = e?.def.interfaces[0];
      if (e === undefined || of === undefined || (e.def.flags & TD.WINDOWS_RUNTIME) !== 0) return false;
      const next = this.resolve(e.md, of.type, []);
      if (next.k !== "def") return false;
      at = next.full;
    }
    return false;
  }

  /** `inner`: as a part of a generic type, where nothing that comes is null. */
  shape(t: Resolved, inner = false): Shape {
    if (t.k === "prim") {
      if (t.e === E.OBJECT) return this.#orNull({ text: '"Object"', got: 'winrt.Instance<"Object">', given: 'winrt.Input<"Object">' }, false);
      const p = PRIMITIVES.get(t.e);
      if (p === undefined) throw new Unsupported(`the element type 0x${t.e.toString(16)}`);
      return p;
    }
    if (t.k === "ptr") return ADDRESS;
    if (t.k !== "def") throw new Unsupported("an array or a reference in a type");
    const known = KNOWN[t.full];
    if (known !== undefined) return known;
    if (t.of.length > 0 || t.full === FOUNDATION + "IAsyncAction") return this.#generic(t, inner);
    const e = this.entry(t.full), parent = this.parent(e);
    if (parent === "System.Enum") {
      this.#enumerate(t.full, e);
      const unsigned = e.def.fields.some(f => (f.flags & FD.LITERAL) === 0 && f.type.k === "prim" && f.type.e === E.U4);
      return t.full.startsWith(WIN32) ? plain(unsigned ? "UInt32" : "Int32", "number") : plain("enum " + t.full, "number");
    }
    if (parent === "System.ValueType") return this.#struct(t.full, e);
    if (parent === "System.MulticastDelegate") {
      if (t.full.startsWith(WIN32)) return ADDRESS;
      return this.#delegate(t, e);
    }
    if (this.isCom(t.full)) {
      const iid = `typeof ${this.interface(t.full)}.iid`, cls = this.classes.get(t.full);
      return { text: `${this.interface(t.full)}.orNull`, nullable: true, got: `${cls ?? `wincom.WincomObject<${iid} | "IUnknown">`} | null`, given: `wincom.WincomObject<${iid}> | null`, ...cls === undefined ? {} : { cls } };
    }
    if (t.full.startsWith(WIN32)) throw new Unsupported(`the type ${t.full}`);
    const cls = this.classes.get(t.full);
    return this.#orNull({ text: quoted(short(t.full)), got: cls ?? `winrt.Instance<${quoted(short(t.full))}>`, given: `winrt.WinrtObject<${quoted(short(t.full))}>`, ...cls === undefined ? {} : { cls } }, inner);
  }
  #orNull(of: Shape, inner: boolean): Shape {
    return inner ? of : { ...of, text: of.text.slice(0, -1) + '?"', got: `${paren(of.got)} | null`, given: `${paren(of.given)} | null`, nullable: true };
  }
  #generic(t: Extract<Resolved, { k: "def" }>, inner: boolean): Shape {
    const name = short(t.full), of = t.of.map((a, i) => this.shape(a, !(HANDLERS.has(name) || name.startsWith("IAsync") && i === 0))), [a, b] = of;
    const text = of.length === 0 ? quoted(name) : of.every(isText) ? quoted(`${name}<${of.map(p => p.text.slice(1, -1)).join(", ")}>`) : `{ generic: ${quoted(name)}, of: [${of.map(p => p.text).join(", ")}] } as const`;
    const object = `winrt.WinrtObject<${quoted(text.startsWith('"') ? text.slice(1, -1) : name)}>`, live = object.replace("WinrtObject", "Instance");
    // what is inside comes as it is, and not as a generated class
    const raw = (s: Shape): string => s.cls === undefined ? s.got : `winrt.Value<${s.text}>`;
    switch (name) {
      case "IIterable": case "IVectorView": return { text, got: `${paren(raw(a!))}[]`, given: `readonly ${paren(a!.given)}[] | ${object}` };
      case "IMapView": return { text, got: `Map<${raw(a!)}, ${raw(b!)}>`, given: `ReadonlyMap<${a!.given}, ${b!.given}> | ${object}` };
      case "IVector": return { text, got: live, given: `readonly ${paren(a!.given)}[] | ${object}` };
      case "IMap": return { text, got: live, given: `ReadonlyMap<${a!.given}, ${b!.given}> | ${object}` };
      case "IKeyValuePair": return { text, got: `[${raw(a!)}, ${raw(b!)}]`, given: `readonly [${a!.given}, ${b!.given}] | ${object}` };
      case "IReference": return { text, got: `${a!.got} | null`, given: `${a!.given} | null` };
      case "IAsyncAction": return { text, got: "void", given: object, later: plain("void", "void") };
      case "IAsyncActionWithProgress": return { text, got: "void", given: object, later: plain("void", "void"), progress: { ...a!, got: raw(a!) } };
      case "IAsyncOperation": return { text, got: a!.got, given: object, later: a! };
      case "IAsyncOperationWithProgress": return { text, got: a!.got, given: object, later: a!, progress: { ...b!, got: raw(b!) } };
    }
    const e = this.types.get(t.full);
    if (e !== undefined && this.parent(e) === "System.MulticastDelegate") return this.#delegate(t, e, text);
    return this.#orNull({ text, got: live, given: object }, inner || !text.startsWith('"'));
  }
  #delegate(t: Extract<Resolved, { k: "def" }>, e: Entry, known?: string): Shape {
    const m = e.def.methods.find(m => m.name === "Invoke");
    if (m === undefined) throw new Unsupported(`${t.full} has no Invoke`);
    // the literals of these say it all
    const own = known !== undefined && known.startsWith('"') && SHORT.has(t.full) ? known : undefined;
    const names = ScopeNamer.parameters(m.sig.params.map((_, i) => camel(m.params.find(p => p.seq === i + 1)?.name ?? "")), "p");
    const parameters = m.sig.params.map(p => this.shape(this.resolve(e.md, p, t.of), own !== undefined && !HANDLERS.has(last(t.full)))), result = m.sig.ret === undefined ? undefined : this.shape(this.resolve(e.md, m.sig.ret, t.of));
    const raw = (s: Shape): string => s.later !== undefined ? s.given.replace("WinrtObject", "Instance") : s.cls === undefined ? s.got : `winrt.Value<${s.text}>`;
    const type = `(${parameters.map((p, i) => `${names[i]}: ${own !== undefined && last(t.full) === "EventHandler" && i === 0 ? 'winrt.Instance<"Object"> | null' : raw(p)}`).join(", ")}) => ${result?.given ?? "void"}`;
    const text = own ?? `{ delegate: ${known !== undefined && known.startsWith('"') ? known : quoted(t.full)}, arguments: [${parameters.map(p => p.text).join(", ")}]${result === undefined ? "" : `, return: ${result.text}`} } as const`;
    return { text, got: type, given: type };
  }
  #struct(full: string, e: Entry): Shape {
    const of = e.def.fields.filter(f => (f.flags & FD.STATIC) === 0);
    // a handle, or another number with a name
    if (attribute(e.def.attrs, "NativeTypedefAttribute") !== undefined && of.length === 1) return this.shape(this.resolve(e.md, of[0]!.type, []));
    if (of.length === 0 || (e.def.flags & 0x18) === 0x10 || (e.def.classLayout?.pack ?? 8) % 8 !== 0) throw new Unsupported(`the struct ${full}: it is a union, packed or empty`);
    const name = this.#constant(full), fields = of.map(f => ({ name: f.name, type: this.shape(this.resolve(e.md, f.type, []), false) }));
    if (!this.constants.has(name)) this.constants.set(name, `const ${name} = { struct: ${quoted(full)}, fields: { ${fields.map(f => `${f.name}: ${f.type.text.replace(/ as const$/, "")}`).join(", ")} } } as const;`);
    return { text: name, got: `{ ${fields.map(f => `${f.name}: ${f.type.got}`).join("; ")} }`, given: `{ ${fields.map(f => `readonly ${f.name}: ${f.type.given}`).join("; ")} }` };
  }
  #enumerate(full: string, e: Entry): void {
    if (this.enums.has(full)) return;
    const all = e.def.fields.filter(f => (f.flags & FD.LITERAL) !== 0);
    this.enums.set(full, all.length === 0 ? [] : [`/** The values of \`${full}\`. */`, `export const ${this.#names.claim(last(full))} = { ${all.map(f => `${f.name}: ${String(f.constant ?? 0)}`).join(", ")} } as const;`]);
  }
  /** The constant with an interface of COM. Those that it extends come first. */
  interface(full: string): string {
    const name = this.#constant(full);
    if (this.constants.has(name)) return name;
    const e = this.entry(full), id = attribute(e.def.attrs, "GuidAttribute"), base = this.base(full);
    if (id === undefined) throw new Unsupported(`${full} has no identifier`);
    const of = base === undefined || base === IUNKNOWN ? "" : `, extends: ${this.interface(base)}`;
    this.constants.set(name, `const ${name} = wincom.find(${quoted(guidOf(id.args as number[]))}, { name: ${quoted(last(full))}${of} });`);
    return name;
  }
  base(full: string): string | undefined {
    const e = this.entry(full), of = e.def.interfaces[0], t = of && this.resolve(e.md, of.type, []);
    return t?.k === "def" ? t.full : undefined;
  }

  /** `value`, which a function of lith:ffi gave, as the generated class. */
  wrap(of: Shape, value: string): string { return of.cls === undefined ? value : of.nullable ? `${of.cls}.$of(${value})` : `new ${of.cls}(${value})`; }

  // ---- Classes of the Windows Runtime

  emitClass(full: string, js: string, wanted: ReadonlySet<string> | undefined): string[] {
    const e = this.entry(full), own = quoted(short(full)), $ = this.#constant(full), consts = [`const ${$} = winrt.find(${own});`], body: string[] = [], known = new Set([own]), offered = new Set<string>();
    const sta = attribute(e.def.attrs, "ThreadingAttribute")?.args[0] === 1, onMain = sta || this.main.has(full), taken = { static: new Set(STATIC), object: new Set(TAKEN) };
    const constant = (fixed: boolean, name: string): string => `${$}_${fixed ? "$" : ""}${name}`;
    const add = (at: string, plainName: string, fixed: boolean, build: (name: string) => void): void => {
      let name = isIdent(plainName) ? plainName : plainName + "_";
      offered.add(name);
      if (wanted !== undefined && !wanted.has(name)) return;
      const names = fixed ? taken.static : taken.object;
      if ((fixed ? STATIC : TAKEN).includes(name)) name += "_";
      if (!canDeclareMember(this.skipped, names, js, at, name)) return;
      try {
        build(name);
        names.add(name);
      } catch (error) { skipUnsupported(this.skipped, at, error); }
    };
    const signature = (md: Winmd, m: Method, of: readonly Resolved[], drop = 0) => {
      const list = m.sig.params.slice(0, m.sig.params.length - drop), names = ScopeNamer.parameters(list.map((_, i) => camel(m.params.find(p => p.seq === i + 1)?.name ?? "")), "p");
      const parameters = list.map((p, i) => {
        const t = this.resolve(md, p, of), out = ((m.params.find(x => x.seq === i + 1)?.flags ?? 0) & PARAM.OUT) !== 0;
        return { name: names[i]!, shape: this.#argument(t, out) };
      });
      const ret = m.sig.ret === undefined ? undefined : this.resolve(md, m.sig.ret, of);
      return { parameters, result: ret === undefined ? plain("void", "void") : ret.k === "szarray" ? this.#array(ret.to) : this.shape(ret) };
    };
    const thread = onMain ? TO_MAIN : "";
    /** A function that calls `call`. */
    const member = (name: string, fixed: boolean, parameters: readonly { readonly name: string; readonly shape: Shape }[], result: Shape, make: (args: readonly string[]) => string): void => {
      const later = result.later ?? result, promised = onMain || result.later !== undefined, async = promised && this.wrap(later, "v") !== "v";
      const options = result.later === undefined ? [] : [`options?: winrt.AsyncOptions${result.progress === undefined ? "" : `<${result.progress.got}>`}`], call = make([...fixed ? [] : ["this"], ...parameters.map(p => p.name), ...options.length > 0 ? ["options"] : []]);
      const value = this.wrap(later, async ? `(await ${call})` : call), type = promised ? `Promise<${later.got}>` : later.got;
      body.push(`  ${fixed ? "static " : ""}${async ? "async " : ""}${name}(${[...parameters.map(p => `${p.name}: ${p.shape.given}`), ...options].join(", ")}): ${type} { ${type === "void" ? "" : "return "}${value}; }`);
    };
    const types = (parameters: readonly { readonly shape: Shape }[]): string => `arguments: [${parameters.map(p => p.shape.text.replace(/ as const$/, "")).join(", ")}]`;
    const create = (at: string, name: string, parameters: readonly { readonly name: string; readonly shape: Shape }[]): void => add(at, name, true, n => {
      const c = constant(true, n);
      consts.push(`const ${c} = ${$}.constructorMethod({ ${types(parameters)}${thread} });`);
      member(n, true, parameters, { text: own, got: js, given: js, cls: js }, args => `${c}(${args.join(", ")})`);
    });
    const members = (t: Resolved, fixed: boolean): void => {
      if (t.k !== "def") return;
      const i = this.entry(t.full);
      i.def.methods.forEach(m => {
        const at = `${t.full}.${m.name}`, overload = attribute(m.attrs, "OverloadAttribute")?.args[0], [, verb, of] = (m.flags & MD.SPECIAL_NAME) !== 0 ? /^(get|put|add|remove)_(.*)$/.exec(m.name) ?? [] : [];
        if (verb === "remove" || verb === "put" && i.def.methods.some(g => g.name === "get_" + of)) return;
        const s = fixed ? "static" : "", called = (n: string): string => constant(fixed, n);
        if (verb === "add") return add(at, "on" + of!, fixed, n => {
          const handler = signature(i.md, m, t.of).parameters[0]!.shape;
          consts.push(`const ${called(n)} = ${$}.${fixed ? "staticEvent" : "event"}(${quoted(of!)}, ${handler.text}${onMain ? ', { thread: "main" }' : ""});`);
          member(n, fixed, [{ name: "handler", shape: handler }], plain("", "winrt.Subscription"), args => `${called(n)}(${args.join(", ")})`);
        });
        if (verb !== undefined) return add(at, camel(of!), fixed, n => {
          const both = i.def.methods.find(p => p.name === "put_" + of), { result, parameters } = signature(i.md, m, t.of), type = verb === "put" ? parameters[0]!.shape : result, self = fixed ? "" : "this", upper = n.charAt(0).toUpperCase() + n.slice(1);
          if (type.later !== undefined) throw new Unsupported("a property that is an operation");
          consts.push(`const ${called(n)} = ${$}.${fixed ? "staticProperty" : "property"}(${quoted(of!)}, ${type.text}${onMain ? ', { thread: "main" }' : ""});`);
          const get = `${called(n)}.get(${self})`, set = `${called(n)}.set(${self}${self && ", "}value)`, async = this.wrap(type, "v") !== "v";
          if (verb === "get") body.push(onMain ? `  ${s && s + " "}${async ? "async " : ""}get${upper}(): Promise<${type.got}> { return ${this.wrap(type, async ? `(await ${get})` : get)}; }` : `  ${s && s + " "}get ${n}(): ${type.got} { return ${this.wrap(type, get)}; }`);
          if (verb === "put" || both !== undefined) body.push(onMain ? `  ${s && s + " "}set${upper}(value: ${type.given}): Promise<void> { return ${set}; }` : `  ${s && s + " "}set ${n}(value: ${type.given}) { ${set}; }`);
        });
        add(at, camel(typeof overload === "string" ? overload : m.name), fixed, n => {
          const { parameters, result } = signature(i.md, m, t.of);
          consts.push(`const ${called(n)} = ${$}.${fixed ? "staticMethod" : "method"}(${quoted(m.name)}, { ${types(parameters)}, return: ${result.text.replace(/ as const$/, "")}${thread} });`);
          member(n, fixed, parameters, result, args => `${called(n)}(${args.join(", ")})`);
        });
      });
    };
    const named = (a: Attribute): string | undefined => typeof a.args[0] === "string" && a.args[0].includes(".") ? bare(a.args[0].split(",")[0]!.trim()) : undefined;
    const attributes = (name: string): Attribute[] => e.def.attrs.filter(a => a.type === `${FOUNDATION}Metadata.${name}`);
    const seen = new Set<string>();
    const visit = (t: Resolved): void => {
      if (t.k !== "def") return;
      const text = this.#generic1(t);
      if (seen.has(text)) return;
      seen.add(text);
      if (!this.types.has(t.full)) return void this.skipped.push(`${full}: ${t.full} is in metadata that was not given`);
      const i = this.entry(t.full);
      if ((i.def.flags & TD.INTERFACE) !== 0) {
        if (!text.includes("{")) known.add(quoted(text));
        members(t, false);
      }
      // what the newer ones have under the same names takes more arguments
      const isDefault = (r: (typeof i.def.interfaces)[number]): boolean => attribute(r.attrs, "DefaultAttribute") !== undefined;
      for (const r of [...i.def.interfaces.filter(isDefault), ...i.def.interfaces.filter(r => !isDefault(r))]) visit(this.resolve(i.md, r.type, t.of));
      const parent = this.parent(i);
      if (parent !== "" && !parent.startsWith("System.")) {
        known.add(quoted(short(parent)));
        visit({ k: "def", full: bare(parent), of: [] });
      }
    };
    for (const a of attributes("ActivatableAttribute")) {
      const factory = named(a);
      if (factory === undefined) create(full, "create", []);
      else for (const m of this.entry(factory).def.methods) {
        try { create(`${factory}.${m.name}`, camel(m.name), signature(this.entry(factory).md, m, []).parameters); } catch (error) { skipUnsupported(this.skipped, `${factory}.${m.name}`, error); }
      }
    }
    for (const a of attributes("ComposableAttribute")) {
      const factory = named(a);
      for (const m of factory === undefined ? [] : this.entry(factory).def.methods) {
        try { create(`${factory}.${m.name}`, camel(m.name), signature(this.entry(factory!).md, m, [], 2).parameters); } catch (error) { skipUnsupported(this.skipped, `${factory}.${m.name}`, error); }
      }
    }
    for (const a of attributes("StaticAttribute")) { const of = named(a); if (of !== undefined) members({ k: "def", full: of, of: [] }, true); }
    visit({ k: "def", full, of: [] });
    this.#wanted(js, wanted, offered);
    return ["", ...consts, `/** \`${full}\`${onMain ? ", which belongs to the thread with a message loop" : ""} */`, `export class ${js} extends winrt.WinrtObject<${[...known, '"Object"'].join(" | ")}> {`,
      `  constructor(object: winrt.Instance<${own}>) { super(object); }`,
      `  static $of(object: winrt.Instance<${own}> | null): ${js} | null { return object && new ${js}(object); }`, ...body, "}"];
  }
  /** The name of an interface as a literal has it. */
  #generic1(t: Resolved): string {
    if (t.k !== "def" || t.of.length === 0) return t.k === "def" ? short(t.full) : t.k;
    try {
      const { text } = this.#generic(t, true);
      return isText({ text, got: "", given: "" }) ? text.slice(1, -1) : text;
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      return `{${t.full}}`;
    }
  }
  #wanted(js: string, wanted: ReadonlySet<string> | undefined, offered: ReadonlySet<string>): void {
    const missing = [...wanted ?? []].filter(n => !offered.has(n));
    if (missing.length > 0) throw new Unsupported(`${js} has no ${missing.join(", ")}`);
  }
  #array(of: Resolved): Shape {
    const item = this.shape(of, true);
    if (item.text === '"UInt8"') return plain("UInt8[]", "Uint8Array");
    return { text: isText(item) ? quoted(item.text.slice(1, -1) + "[]") : `{ array: ${item.text} }`, got: `${paren(item.cls === undefined ? item.got : `winrt.Value<${item.text}>`)}[]`, given: `${paren(item.given)}[]` };
  }
  #out(of: Shape): Shape {
    const cell = `winrt.Cell<${of.cls === undefined ? of.got : `winrt.Value<${of.text}>`}>`;
    return { text: `{ out: ${of.text.replace(/ as const$/, "")} }`, got: cell, given: cell + " | null" };
  }
  #argument(t: Resolved, out: boolean): Shape {
    if (t.k === "szarray") return this.#array(t.to);
    if (t.k !== "byref") return this.shape(t);
    if (t.to.k === "szarray") return this.#out(this.#array(t.to.to));
    return out ? this.#out(this.shape(t.to)) : this.shape(t.to);
  }

  // ---- Interfaces of COM

  /** The methods of an interface and of those that it extends, with their entries. */
  #entries(full: string): { readonly m: Method; readonly md: Winmd; readonly at: string; readonly slot: number }[] {
    const base = this.base(full), before = base === undefined || base === IUNKNOWN ? [] : this.#entries(base), e = this.entry(full);
    const first = 3 + before.length;
    return [...before, ...e.def.methods.map((m, i) => ({ m, md: e.md, at: `${full}.${m.name}`, slot: first + i }))];
  }
  #comArgument(t: Resolved, p: Param | undefined): Shape {
    const flags = p?.flags ?? 0, out = (flags & PARAM.OUT) !== 0, attrs = p?.attrs ?? [];
    const count = attribute(attrs, "NativeArrayInfoAttribute")?.named["CountParamIndex"] ?? attribute(attrs, "MemorySizeAttribute")?.named["BytesParamIndex"];
    const size = typeof count === "number" ? count : undefined, orNull = (s: string): string => s.endsWith("| null") ? s : `${paren(s)} | null`;
    const text = t.k === "def" && t.full === WIN32 + "Foundation.PWSTR" && out;
    // the room for a text is the program's
    if (text) return size === undefined ? ADDRESS : { text: `{ out: "UInt16[]", size: ${size} }`, got: "number[]", given: "number[]" };
    if (t.k !== "ptr") return this.shape(t);
    const isVoid = t.to.k === "prim" && t.to.e === E.VOID;
    if (size !== undefined) {
      const items = isVoid || t.to.k === "prim" && t.to.e === E.U1 ? plain("UInt8[]", "Uint8Array") : this.#array(t.to);
      if (items.text.startsWith('"') || !out) return { text: `{ ${out ? "out" : "in"}: ${items.text}, size: ${size} }`, got: out ? items.got : orNull(items.got), given: out ? items.given : orNull(items.given) };
      return ADDRESS;
    }
    if (isVoid) return ADDRESS;
    // an address says enough where the struct has no form here, such as an item list
    let of = ADDRESS;
    try { if (t.to.k !== "ptr") of = this.shape(t.to); } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      return ADDRESS;
    }
    if (out) return { ...this.#out(of.text === ADDRESS.text ? plain("pointer", "bigint") : of) };
    return { text: `{ in: ${of.text} }`, got: orNull(of.got), given: orNull(of.given) };
  }
  #comMethod(md: Winmd, m: Method) {
    const names = ScopeNamer.parameters(m.sig.params.map((_, i) => m.params.find(p => p.seq === i + 1)?.name ?? ""), "p");
    let parameters = m.sig.params.map((p, i) => {
      const row = m.params.find(x => x.seq === i + 1), t = this.resolve(md, p, []);
      return { name: names[i]!, shape: this.#comArgument(t, row), row, t };
    });
    const ret = m.sig.ret === undefined ? undefined : this.resolve(md, m.sig.ret, []), isResult = ret?.k === "def" && ret.full === WIN32 + "Foundation.HRESULT";
    // one that succeeds in several ways says with the HRESULT how
    const checked = isResult && attribute(m.attrs, "CanReturnMultipleSuccessValuesAttribute") === undefined;
    let result = checked || ret === undefined ? plain("void", "void") : this.shape(ret);
    const end = parameters[parameters.length - 1], outs = parameters.filter(p => p.shape.text.startsWith("{ out: "));
    if (checked && end !== undefined && outs.length === 1 && outs[0] === end && !end.shape.text.includes(", size: ") && ((end.row?.flags ?? 0) & PARAM.OPTIONAL) === 0 && end.t.k === "ptr") {
      result = end.t.to.k === "ptr" ? plain("pointer", "bigint") : this.shape(end.t.to);
      parameters = parameters.slice(0, -1);
    }
    const types = `arguments: [${parameters.map(p => p.shape.text).join(", ")}], return: ${result.text}${checked ? "" : ", hresult: false"}`;
    return { parameters, result, types };
  }
  /** `clsid`: that of a class, whose objects the output can create. */
  emitInterface(full: string, js: string, clsid: string | undefined, wanted: ReadonlySet<string> | undefined): string[] {
    const $ = this.interface(full), consts: string[] = [], body: string[] = [], taken = new Set(TAKEN), offered = new Set<string>(), onMain = this.main.has(full), thread = onMain ? TO_MAIN : "";
    const iids: string[] = [];
    for (let at: string | undefined = full; at !== undefined && at !== IUNKNOWN; at = this.base(at)) iids.push(`typeof ${this.interface(at)}.iid`);
    for (const { m, md, at, slot } of this.#entries(full)) {
      let name = camel(m.name);
      if (!isIdent(name)) name += "_";
      offered.add(name);
      if (wanted !== undefined && !wanted.has(name)) continue;
      if (TAKEN.includes(name)) name += "_";
      // an interface can have a method of the same name as one that it extends
      while (taken.has(name)) name += "_";
      try {
        const { parameters, result, types } = this.#comMethod(md, m), c = `${$}_${name}`, call = `${c}(${["this", ...parameters.map(p => p.name)].join(", ")})`, async = onMain && result.cls !== undefined;
        consts.push(`const ${c} = ${$}.method(${slot}, { ${types}${thread} });`);
        const type = onMain ? `Promise<${result.got}>` : result.got;
        body.push(`  ${async ? "async " : ""}${name}(${parameters.map(p => `${p.name}: ${p.shape.given}`).join(", ")}): ${type} { ${type === "void" ? "" : "return "}${this.wrap(result, async ? `(await ${call})` : call)}; }`);
        taken.add(name);
      } catch (error) { skipUnsupported(this.skipped, at, error); }
    }
    this.#wanted(js, wanted, offered);
    const type = `wincom.WincomObject<${iids.join(" | ")} | "IUnknown">`, options = `{ context = "all" }: { readonly context?: "inproc" | "local" | "all" } = {}`;
    const create = clsid === undefined ? [] : onMain
      ? [`  static async create(${options}): Promise<${js}> { return new ${js}(await wincom.create(${quoted(clsid)}, ${$}, { context, thread: "main" })); }`]
      : [`  static create(${options}): ${js} { return new ${js}(wincom.create(${quoted(clsid)}, ${$}, { context })); }`];
    return ["", ...consts, `/** \`${full}\`${onMain ? ", which belongs to the thread with a message loop" : ""} */`, `export class ${js} extends ${type} {`,
      `  constructor(object: ${type}) { super(object); }`,
      `  static $of(object: ${type} | null): ${js} | null { return object && new ${js}(object); }`,
      "  /** The interface of another object, or a `TypeError` when it has none. */",
      onMain ? `  static async from(object: wincom.WincomObject<never>): Promise<${js}> { return new ${js}(await object.as(${$}, { thread: "main" })); }`
        : `  static from(object: wincom.WincomObject<never>): ${js} { return new ${js}(object.as(${$})); }`, ...create, ...body, "}"];
  }
  emitImplementation(full: string, wanted: ReadonlySet<string> | undefined): string[] {
    const $ = this.interface(full), js = last(full), types: string[] = [], functions: string[] = [], offered = new Set<string>(), taken = new Set<string>();
    for (const { m, md, at, slot } of this.#entries(full)) {
      let name = camel(m.name);
      offered.add(name);
      if (wanted !== undefined && !wanted.has(name)) continue;
      while (taken.has(name)) name += "_";
      try {
        const { parameters, result, types: signature } = this.#comMethod(md, m), names = parameters.map(p => p.name).join(", ");
        types.push(`  ${name}(${parameters.map(p => `${p.name}: ${p.shape.cls === undefined ? p.shape.got : `wincom.Value<typeof ${p.shape.text}>`}`).join(", ")}): ${result.got === "void" ? "void" : result.given};`);
        functions.push(`    ${name}: { entry: ${slot}, ${signature}, timeout, call(${names}) { ${result.got === "void" ? "" : "return "}methods.${name}(${names}); } },`);
        taken.add(name);
      } catch (error) { skipUnsupported(this.skipped, at, error); }
    }
    this.#wanted(js, wanted, offered);
    return ["", `/** Functions for the methods of \`${full}\`. */`, `export interface ${js}Methods {`, ...types, "}",
      "/** An object with these functions, which has to be kept as long as it is needed. `timeout` is how many milliseconds another thread waits for one. */",
      `export function implement${js}(methods: ${js}Methods, timeout = 5000): wincom.Implementation<typeof ${$}.iid | "IUnknown"> {`, `  return ${$}.implement({`, ...functions, "  });", "}"];
  }
}

/**
 * `roots`: classes and interfaces of the Windows Runtime, interfaces of COM, and classes of COM as `<class>` or `<class>=<interface>`.
 * `implemented`: interfaces of COM that the program has functions for. `main`: what belongs to the thread with a message loop.
 */
export function emitWindowsClasses(files: readonly Winmd[], roots: readonly string[], members: ReadonlyMap<string, ReadonlySet<string>>, main: readonly string[], implemented: readonly string[]): WindowsClasses {
  let e = new Emitter(files, new Set());
  const find = (name: string, of: Emitter = e): string => {
    const all = of.types.has(name) ? [name] : [...of.types.keys()].filter(full => last(full) === name);
    if (all.length !== 1) throw new Unsupported(all.length === 0 ? `no type or function ${name} in the metadata that was given` : `${name} can be ${all.join(" or ")}: give the whole name`);
    return all[0]!;
  };
  e = new Emitter(files, new Set(main.map(n => find(n))));
  const unused = [...members.keys()].filter(n => !roots.some(r => r.split("=")[0] === n) && !implemented.includes(n));
  if (unused.length > 0) throw new Unsupported(`--members names ${unused.join(", ")}, which is no root`);
  const all = roots.map(root => {
    const [name, as] = root.split("=") as [string, string?], full = find(name), { def } = e.entry(full), id = attribute(def.attrs, "GuidAttribute");
    // Win32Metadata has a class of COM as a struct without fields
    const isClass = full.startsWith(WIN32) && (def.flags & TD.INTERFACE) === 0 && id !== undefined;
    if (!isClass && as !== undefined) throw new Unsupported(`${name} is no class of COM, so it has no =${as}`);
    const js = last(full);
    return { root: name, js, full: isClass ? find(as ?? "I" + js) : full, clsid: isClass ? guidOf(id!.args as number[]) : undefined };
  });
  const twice = all.find((a, i) => !isIdent(a.js) || all.some((b, j) => j < i && (a.js === b.js || a.full === b.full)));
  if (twice !== undefined) throw new Unsupported(`"${twice.root}" cannot be the name of one class`);
  for (const a of all) e.classes.set(a.full, a.js);
  const out = all.flatMap(a => e.isCom(a.full) ? e.emitInterface(a.full, a.js, a.clsid, members.get(a.root)) : e.emitClass(a.full, a.js, members.get(a.root)));
  out.push(...implemented.flatMap(n => e.emitImplementation(find(n), members.get(n))));
  const text = [...e.constants.values(), ...out].join("\n"), uses = ["winrt", "wincom"].filter(n => text.includes(n + "."));
  const code = [
    "// SPDX-License-Identifier: MIT",
    "// Generated by `lith bindgen winmd`. Do not edit: re-run lith bindgen.",
    `import { ${uses.join(", ")} } from "lith:ffi";`,
    ...e.constants.size > 0 ? ["", ...e.constants.values()] : [],
    ...[...e.enums.values()].flatMap(lines => lines.length === 0 ? [] : ["", ...lines]),
    ...out,
  ];
  return { code: code.join("\n") + "\n", count: all.length + implemented.length, skipped: e.skipped };
}

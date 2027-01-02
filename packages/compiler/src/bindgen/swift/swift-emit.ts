// Both halves of a `lith bindgen swift` projection. Only Swift can call a Swift interface, so one `<Module>.gen.swift` holds it in classes of
// Objective-C, and the `.gen.ts` calls those through `objc` of lith:ffi, as the output of `lith bindgen objc` calls a framework.
//
// Each type of the closure has one class: a box with the Swift value, whose methods are the members. An object or a struct with methods is
// that box in TypeScript too. A struct of values and an enum are plain values there: they are read out of the box, and made by its `make`.
// What a member needs besides its arguments comes last: a function for the answer where Swift answers later, else the place for an error
// where there can be one. How a type crosses is said once for both halves, in `Crossing`.
import type { Closure } from "../closure.ts";
import { IOS_MINIMUM, MACOS_MINIMUM } from "../../util/target.ts";
import { sha256Utf8 } from "../../hir/shared/hash.ts";
import { fileHead, quoted } from "../clang/objc.ts";
import { IrError, declOf, type Case, type Decl, type Fn, type Ir, type Method, type Native, type Param, type Scalar, type Type } from "../ir.ts";
import { builtinOf, BYTE_SEQUENCE } from "./swift-lower.ts";
import { parseSwiftType, printSwiftType, type SType } from "./swift-syntax.ts";

/** One type in both languages. `v` stands for an expression. */
interface Crossing {
  /** For `objc`, as it is written in TypeScript */
  readonly objc: string;
  /** In the signature of the method in Swift */
  readonly swift: string;
  readonly ts: string;
  /** What `objc` gives, where that is not `ts` */
  readonly raw: string;
  /** Swift to Objective-C and back. What can fail says so, and the statement around it has the `try`. */
  readonly out: (v: string) => string;
  readonly into: () => { readonly of: (v: string) => string; readonly fails: boolean };
  readonly outFails: boolean;
  /** The same in TypeScript */
  readonly read: (v: string) => string;
  readonly write: (v: string) => string;
  /** The result when there is an error instead; an object has none. */
  readonly zero: string | undefined;
  /** True when `write` creates a fresh Objective-C box that lives only for one call. */
  readonly temp?: true;
}
const same = (v: string): string => v;
const SCALARS: Readonly<Record<Scalar, readonly [objc: string, swift: string, number: string]>> = {
  bool: ["BOOL", "Bool", "boolValue"], i8: ["int8", "Int8", "int8Value"], i16: ["int16", "Int16", "int16Value"], i32: ["int32", "Int32", "int32Value"], i64: ["int64", "Int64", "int64Value"],
  u8: ["uint8", "UInt8", "uint8Value"], u16: ["uint16", "UInt16", "uint16Value"], u32: ["uint32", "UInt32", "uint32Value"], u64: ["uint64", "UInt64", "uint64Value"],
  f32: ["float", "Float", "floatValue"], f64: ["double", "Double", "doubleValue"],
};
const jsOf = (s: Scalar): string => s === "bool" ? "boolean" : s === "i64" || s === "u64" ? "bigint" : "number";

/** Swift that a file has when it uses it, by the name that it is called by. */
const SWIFT_HELPERS: readonly (readonly [name: string, source: string])[] = [
  ["attempt", `/// A call that can fail: the caller finds the error where \`place\` points.
private func attempt<T>(_ place: NSErrorPointer, _ otherwise: T, _ body: () throws -> T) -> T {
  do { return try body() } catch { place?.pointee = failure(error); return otherwise }
}`],
  ["run", `/// A call that answers later, on whatever thread ends it.
private func run<T>(_ done: @escaping (T?, NSError?) -> Void, _ body: @escaping () async throws -> T?) {
  Task { do { done(try await body(), nil) } catch { done(nil, failure(error)) } }
}`],
  ["Cursor", `/// The iterator of a sequence. An iterator may sit out a cancellation, so \`cancel\` answers the one who waits, and \`next\` ends by itself.
private final class Cursor<I: AsyncIteratorProtocol>: @unchecked Sendable {
  private let lock = NSLock()
  private var iterator: I?
  private var waiting: ((Result<I.Element?, Error>) -> Void)?
  private var task: Task<Void, Never>?
  private var cancelled = false
  init(_ iterator: I) { self.iterator = iterator }
  func next(_ done: @escaping (Result<I.Element?, Error>) -> Void) {
    lock.lock()
    guard !cancelled, var iterator = iterator else {
      let error: Error = cancelled ? CancellationError() : refusal("next was called before the last one answered")
      lock.unlock()
      return done(.failure(error))
    }
    self.iterator = nil
    waiting = done
    task = Task {
      let result: Result<I.Element?, Error>
      do { result = .success(try await iterator.next()) } catch { result = .failure(error) }
      self.end(result) { self.iterator = iterator }
    }
    lock.unlock()
  }
  func cancel() { end(.failure(CancellationError())) { cancelled = true; task?.cancel() } }
  private func end(_ result: Result<I.Element?, Error>, _ change: () -> Void) {
    lock.lock()
    change()
    let done = waiting
    waiting = nil
    lock.unlock()
    done?(result)
  }
}`],
  ["failure", `/// An error as Objective-C has it. It says what the Swift one says, has the error inside it as its cause, and carries the Swift one itself.
private func failure(_ error: Error) -> NSError {
  if error is CancellationError { return NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError, userInfo: [NSLocalizedDescriptionKey: "cancelled"]) }
  let known = error as NSError
  if type(of: error) is NSError.Type { return known }
  var info = known.userInfo
  if !(error is LocalizedError) { info[NSLocalizedDescriptionKey] = String(describing: error) }
  let carried = Mirror(reflecting: error).children.first?.value
  if let cause = (carried as? Error) ?? carried.flatMap({ Mirror(reflecting: $0).children.lazy.compactMap { $0.value as? Error }.first }) { info[NSUnderlyingErrorKey] = failure(cause) }
  info["lith.error"] = error
  return NSError(domain: known.domain, code: known.code, userInfo: info)
}`],
  ["there", `/// An Objective-C method declared non-null can still answer nil, and Swift then dies at the first use of it. Inlined, the check would go away.
@inline(never) @_optimize(none) private func there<T: AnyObject>(_ object: T) throws -> T {
  if unsafeBitCast(object, to: UInt.self) == 0 { throw refusal("the framework answered nil where its interface promises an object") }
  return object
}`],
  ["link", `/// Another name for a file that its owner removes as soon as the function returns. It belongs to the receiver. A hard link cannot leave its
/// volume, so the directory of the file is the second choice.
private func link(_ source: URL?) -> String? {
  guard let source = source, source.isFileURL else { return nil }
  for directory in [FileManager.default.temporaryDirectory, source.absoluteURL.deletingLastPathComponent()] {
    let name = directory.appendingPathComponent(UUID().uuidString)
    do { try FileManager.default.linkItem(at: source, to: name) } catch { continue }
    return name.absoluteString
  }
  return nil
}`],
  ["url", `private func url(_ text: String) throws -> URL {
  guard let url = URL(string: text) else { throw refusal("not a URL: \\(text)") }
  return url
}`],
  ["uuid", `private func uuid(_ text: String) throws -> UUID {
  guard let uuid = UUID(uuidString: text) else { throw refusal("not a UUID: \\(text)") }
  return uuid
}`],
  ["decimal", `private func decimal(_ text: String) throws -> Decimal {
  guard let decimal = Decimal(string: text, locale: Locale(identifier: "en_US_POSIX")) else { throw refusal("not a decimal: \\(text)") }
  return decimal
}`],
  ["refusal", `private func refusal(_ message: String) -> NSError { NSError(domain: "lith.bindgen", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }`],
];
/** The same for TypeScript. No declaration has a name with two `$`. */
const TS_HELPERS: readonly (readonly [name: string, source: string])[] = [
  ["$$done", `/** What Swift answers later, as a promise. */
const $$done = <T>(start: (done: (value: T, error: objc.ObjcError | null) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => { start((value, error) => { if (error === null) resolve(value); else reject(error); }); });`],
  ["$$opt", "const $$opt = <A, B>(value: A | null, as: (value: A) => B): B | null => value === null ? null : as(value);"],
  ["$$null", 'const $$null = objc.find("NSNull").staticMethod("null", { arguments: [], return: "id" });'],
  ["$$some", `/** An element that can be missing, for which a collection has NSNull. */
const $$some = <B>(value: objc.ObjcObject, as: (value: objc.ObjcObject) => B): B | null => { using box = value; return box.className === "NSNull" ? null : as(box); };`],
  ["$$unknown", "function $$unknown(what: string): never { throw new TypeError(`a case of ${what} that its interface did not have`); }"],
  ["$$since", `const $$version = { struct: { majorVersion: "NSInteger", minorVersion: "NSInteger", patchVersion: "NSInteger" } } as const;
const $$system = objc.find("NSProcessInfo").staticProperty("processInfo", "NSProcessInfo");
const $$isAtLeast = objc.find("NSProcessInfo").method("isOperatingSystemAtLeastVersion:", { arguments: [$$version], return: "BOOL" });
/** Swift would not survive a call that the system does not have. */
function $$since(what: string, system: string, majorVersion: number, minorVersion: number): void {
  using info = $$system.get();
  if (!$$isAtLeast(info, { majorVersion, minorVersion, patchVersion: 0 })) throw new objc.ObjcError("lith.bindgen", 2, \`\${what} needs \${system} \${majorVersion}.\${minorVersion}\`);
}`],
];
function helpers(all: readonly (readonly [name: string, source: string])[], code: string): string[] {
  const used = new Set<string>();
  const visit = (text: string): void => {
    for (const [name, source] of all) if (!used.has(name) && new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}[(<]`).test(text)) { used.add(name); visit(source); }
  };
  visit(code);
  return all.filter(([name]) => used.has(name)).flatMap(([, source]) => ["", source]);
}

function str(n: Native, key: string, at: string): string {
  const v = n[key];
  if (typeof v !== "string") throw new IrError(`${at}: native.${key} missing (not a swift-lowered declaration)`);
  return v;
}
/** `macOS 15.4` if it is newer than every system that a program runs on, for which alone a check says something. */
function newer(...of: readonly Native[]): string | undefined {
  const at = of.find(n => typeof n.available === "string")?.available;
  if (typeof at !== "string") return undefined;
  const [system, version] = at.split(" ") as [string, string], [major = 0, minor = 0] = version.split(".").map(Number), [least = 0, minorLeast = 0] = (system === "iOS" ? IOS_MINIMUM : MACOS_MINIMUM).split(".").map(Number);
  return major > least || major === least && minor > minorLeast ? at : undefined;
}
const annotated = (at: string | undefined): string => at === undefined ? "" : `@available(${at}, *) `;
/** The check of the system before a call, which says what would have been called. */
function checked(what: string, since: string | undefined): string {
  if (since === undefined) return "";
  const [system = "", version = ""] = since.split(" "), [major, minor = "0"] = version.split(".");
  return `$$since(${quoted(what)}, ${quoted(system)}, ${major}, ${minor}); `;
}
const nullable = (type: string): string => type.endsWith("?") ? type : type + "?";
const nullableTs = (type: string): string => type.endsWith(" | null") ? type : type + " | null";
/** An argument of a call in Swift. */
function labelled(p: Param, value: string): string {
  const label = str(p.native, "label", p.name);
  return label === "_" ? value : `${label}: ${value}`;
}
/** What `head` opens, on one line if it is one. */
const braced = (head: string, lines: readonly string[]): string[] => lines.length === 1 ? [`${head} ${lines[0]!} }`] : [head, ...lines.map(l => "  " + l), "}"];
/** Until the names of the classes are known, which depend on all of the Swift */
const PREFIX = "<Lith>";

type Class = Extract<Decl, { kind: "class" }>;
/** What belongs to a declaration in both languages: Swift beside its class and inside it, constants and the rest of the TypeScript. */
interface Box { readonly free: string[]; readonly swift: string[]; readonly consts: string[]; readonly ts: string[]; readonly wanted: Set<"out" | "into"> }

class SwiftEmitter {
  readonly ir: Ir;
  /** Functions that read an error */
  readonly from: string[] = [];
  readonly boxes = new Map<string, Box>();
  constructor(closure: Closure) {
    this.ir = closure.ir;
    for (const d of closure.decls) this.boxes.set(d.kind === "function" ? "" : d.name, { free: [], swift: [], consts: [], ts: [], wanted: new Set() });
  }

  decl(name: string): Decl { return declOf(this.ir, name); }
  swiftOf(d: Decl): string { return str(d.native, "swift", d.name); }
  shape(d: Decl): string { return str(d.native, "shape", d.name); }
  /** The class of a box as a type of TypeScript */
  object(d: string): string { return `objc.Instance<${quoted(PREFIX + d)}>`; }

  /** An object that stands for the value, for what cannot hold a number. */
  boxed(t: Type, sw: SType): Crossing {
    if (t.kind === "opt") {
      // a collection of Objective-C has no nil
      const of = this.boxed(t.of, this.inner(sw));
      return { objc: quoted("id"), swift: "Any", zero: undefined, ts: `${of.ts} | null`, raw: "objc.ObjcObject", outFails: of.outFails, out: v => `${v}.map { x in ${of.outFails ? "try " : ""}${of.out("x")} as Any } ?? NSNull()`,
        into: () => { const { of: into, fails } = of.into(); return { fails, of: v => `${v} is NSNull ? nil : ${into(`(${v} as! ${of.swift})`)}` }; },
        read: v => `$$some(${v}, v => ${of.read(`v.as(${of.objc})`)})`, write: v => `${v} === null ? $$null() : objc.box(${of.objc}, ${of.write(v)})` };
    }
    const c = this.crossing(t, sw), number = c.zero === undefined ? undefined : t.kind === "scalar" ? t.scalar : "i32";
    if (number === undefined) return c;
    const js = jsOf(number);
    return { ...c, objc: quoted("NSNumber"), swift: "NSNumber", raw: "number | bigint | boolean", zero: undefined, out: v => `NSNumber(value: ${c.out(v)})`,
      into: () => { const { of, fails } = c.into(); return { fails, of: v => of(`${v}.${SCALARS[number][2]}`) }; },
      read: v => c.read(`${js === "boolean" ? "Boolean" : js === "bigint" ? "BigInt" : "Number"}(${v})`) };
  }
  inner(sw: SType): SType {
    if (sw.k === "opt" || sw.k === "array") return sw.of;
    if (sw.k === "named" && sw.args.length === 1) return sw.args[0]!;
    throw new IrError(`bindgen swift: ${printSwiftType(sw)} holds no other type`);
  }
  /** `of` for what an optional or a collection holds, or nothing to do */
  each(v: string, fails: boolean, of: (v: string) => string): string {
    return of("x") === "x" ? v : `${v}.map { x in ${fails ? "try " : ""}${of("x")} }`;
  }

  crossing(t: Type, sw: SType): Crossing {
    switch (t.kind) {
      case "void": return { objc: quoted("void"), swift: "Void", ts: "void", raw: "void", out: same, outFails: false, into: () => ({ of: same, fails: false }), read: same, write: same, zero: "()" };
      case "scalar": case "string": case "attachment": case "bytes": {
        const digest = sw.k === "named" && sw.name === BYTE_SEQUENCE, b = builtinOf(sw);
        if (b === undefined && !digest) throw new IrError(`bindgen swift: ${printSwiftType(sw)} is no value here`);
        const [objc, swift] = t.kind === "scalar" ? SCALARS[t.scalar] : t.kind === "string" ? ["NSString", "String"] : ["NSData", "Data"], ts = t.kind === "scalar" ? jsOf(t.scalar) : t.kind === "string" ? "string" : "Uint8Array";
        return { objc: quoted(objc), swift, ts, raw: ts, out: digest ? v => `Data(${v})` : b!.toWire, outFails: false, into: () => ({ of: v => b!.fromWire(v), fails: b!.fails === true }), read: same, write: same,
          zero: t.kind !== "scalar" ? undefined : t.scalar === "bool" ? "false" : "0" };
      }
      case "opt": {
        const of = this.boxed(t.of, this.inner(sw)), plain = of.read("v") === "v";
        return { ...of, objc: of.objc.slice(0, -1) + '?"', swift: of.swift + "?", ts: `${of.ts} | null`, raw: `${of.raw} | null`, out: v => this.each(v, of.outFails, of.out),
          into: () => { const { of: into, fails } = of.into(); return { fails, of: v => this.each(v, fails, into) }; },
          read: v => plain ? v : `$$opt(${v}, v => ${of.read("v")})`, write: v => of.write(v) === v ? v : `$$opt(${v}, v => ${of.write("v")})`,
          ...(of.temp ? { temp: true as const } : {}) };
      }
      case "array": {
        const of = this.boxed(t.of, this.inner(sw)), set = sw.k === "named", each = (v: string, f: (v: string) => string): string => f("v") === "v" ? v : `${v}.map(v => ${f("v")})`;
        return { zero: undefined, objc: quoted(`NSArray<${of.objc.slice(1, -1)}>`), swift: `[${of.swift}]`, ts: `ReadonlyArray<${of.ts}>`, raw: /[ |]/.test(of.raw) ? `(${of.raw})[]` : `${of.raw}[]`, outFails: of.outFails, out: v => { const all = this.each(v, of.outFails, of.out); return set && all === v ? `Array(${v})` : all; },
          into: () => { const { of: into, fails } = of.into(); return { fails, of: v => { const all = this.each(v, fails, into); return set ? `${printSwiftType(sw)}(${all})` : all; } }; }, read: v => each(v, of.read), write: v => each(v, of.write) };
      }
      case "map": {
        if (sw.k !== "dict") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a dictionary`);
        const key = this.boxed(t.key, sw.key), value = this.boxed(t.value, sw.value), ts = `${key.ts}, ${value.ts}`;
        const pairs = (v: string, fails: boolean, k: (v: string) => string, x: (v: string) => string): string => k("k") === "k" && x("x") === "x" ? v : `Dictionary(uniqueKeysWithValues: ${v}.map { k, x in ${fails ? "try " : ""}(${k("k")}, ${x("x")}) })`;
        const entries = (v: string, k: (v: string) => string, x: (v: string) => string, to: string): string => k("k") === "k" && x("v") === "v" ? v : `new Map(Array.from(${v}, ([k, v]): [${to}] => [${k("k")}, ${x("v")}]))`;
        return { zero: undefined, objc: quoted(`NSDictionary<${key.objc.slice(1, -1)}, ${value.objc.slice(1, -1)}>`), swift: `[${key.swift}: ${value.swift}]`, ts: `ReadonlyMap<${ts}>`, raw: `Map<${key.raw}, ${value.raw}>`, outFails: value.outFails, out: v => pairs(v, value.outFails, key.out, value.out),
          into: () => { const k = key.into(), x = value.into(); return { fails: k.fails || x.fails, of: v => pairs(v, k.fails || x.fails, k.of, x.of) }; },
          read: v => entries(v, key.read, value.read, ts), write: v => entries(v, key.write, value.write, `${key.ts}, objc.Input<${value.objc}>`) };
      }
      case "ref": return this.reference(this.decl(t.name));
      case "callback": throw new IrError("bindgen swift: a callback is only an argument");
    }
  }
  reference(d: Decl): Crossing {
    const box = `L_${d.name}`, want = (side: "out" | "into"): void => { this.boxes.get(d.name)!.wanted.add(side); };
    if (this.isFlat(d)) return { objc: quoted("int32"), swift: "Int32", ts: d.name, raw: "number", zero: "0", outFails: false,
      out: v => { want("out"); return `kind_${d.name}(${v})`; }, into: () => { want("into"); return { of: v => `case_${d.name}(${v})`, fails: true }; },
      read: v => `$$read_${d.name}(${v})`, write: v => `$$kinds_${d.name}.indexOf(${v}.kind)` };
    const common = { zero: undefined, objc: quoted(PREFIX + d.name), swift: box, ts: d.name, raw: this.object(d.name) };
    if (d.kind === "class") {
      const shape = this.shape(d), foreign = d.native.foreign === true;
      if (shape === "namespace") throw new IrError(`bindgen swift: ${d.name} has no values`);
      if (shape === "error") return { objc: quoted("NSError"), swift: "NSError", ts: "objc.ObjcError", raw: "objc.ObjcError", outFails: false, zero: undefined, out: v => `failure(${v})`, read: same, write: same,
        into: () => { throw new IrError("bindgen swift: an error only comes out of Swift"); } };
      return { ...common, outFails: foreign, out: v => foreign ? `${box}(there(${v}))` : `${box}(${v})`, read: v => `new ${d.name}(${v})`, write: same, into: () => {
        if (shape === "cursor") throw new IrError(`bindgen swift: ${this.swiftOf(d)} is a cursor (it holds the iterator), it cannot go back to Swift`);
        return { of: v => `${v}.value`, fails: false };
      } };
    }
    return { ...common, outFails: false, temp: true, out: v => { want("out"); return `${box}(${v})`; }, read: v => `$$read_${d.name}(${v})`, write: v => `$$write_${d.name}(${v})`, into: () => {
      if (d.kind === "struct" && d.native.memberwise !== true)
        throw new IrError(`bindgen swift: ${this.swiftOf(d)} has no public memberwise init, so it cannot come from TypeScript (a parameter or a field of one)`);
      want("into");
      return { of: v => `${v}.value`, fails: false };
    } };
  }
  /** An enum whose cases carry nothing crosses as the number of its case. */
  isFlat(d: Decl): boolean { return d.kind === "enum" && d.cases.every(c => c.fields.length === 0); }
  swiftType(p: Param, at = p.name): SType { return parseSwiftType(str(p.native, "swift", at)); }

  constant(owner: string, name: string): string { return `$${owner || "_"}_${name.replace(/^s_/, "")}`; }
  /** A method of a box in both halves. In Swift `body` comes before `call`, which gives the result and uses the arguments a0, a1…. */
  entry(owner: string, name: string, fixed: boolean, takes: readonly { readonly objc: string; readonly swift: string }[], returns: Crossing, body: readonly string[], call: string,
    how: { readonly fails: boolean; readonly later?: boolean; readonly main?: boolean; readonly since?: string | undefined } = { fails: false }): void {
    const box = this.boxes.get(owner)!, given = takes.map((t, i) => `_ a${i}: ${t.swift}`), types = takes.map(t => t.objc), isVoid = returns.swift === "Void", fails = how.fails || returns.outFails;
    const last = call === "" ? [] : [`${body.length > 0 && !isVoid ? "return " : ""}${fails ? "try " : ""}${isVoid ? call : returns.out(call)}${how.later === true && isVoid ? "; return nil" : ""}`];
    let lines = [...body, ...last], result = isVoid ? "" : ` -> ${returns.swift}`, native = returns.objc;
    if (how.later === true) {
      given.push(`_ done: @escaping (${isVoid ? "NSNumber?" : nullable(returns.swift)}, NSError?) -> Void`);
      types.push(`{ block: [${isVoid ? '"NSNumber?"' : quoted(nullable(returns.objc.slice(1, -1)))}, "NSError?"], return: "void", timeout: 0 }`);
      lines = braced(`run(done) {${how.main === true ? " @MainActor in" : ""}`, lines);
      [result, native] = ["", quoted("void")];
    } else if (fails) {
      given.push("_ error: NSErrorPointer");
      types.push(quoted("NSError**"));
      if (returns.zero === undefined) result = ` -> ${nullable(returns.swift)}`;
      lines = braced(`attempt(error, ${returns.zero ?? "nil"}) {${body.length > 0 ? ` () throws${result || " -> Void"} in` : ""}`, lines);
    }
    const selector = given.length === 0 ? name : `${name}:${given.slice(1).map((_, i) => `a${i + 1}:`).join("")}`;
    box.swift.push(...braced(`${annotated(how.since)}@objc(${selector}) ${fixed ? "static " : ""}func ${name}(${given.join(", ")})${result} {`, lines).map(l => "  " + l));
    box.consts.push(`const ${this.constant(owner, name)} = $${owner || "_"}.${fixed ? "staticMethod" : "method"}(${quoted(selector)}, { arguments: [${types.join(", ")}], return: ${native} });`);
  }

  /** One argument: how it crosses, and what the Swift call gets. */
  argument(p: Param, i: number, at: string): { readonly objc: string; readonly swift: string; readonly ts: string; readonly write: string; readonly pass: string; readonly fails: boolean; readonly temp?: true; readonly before?: string } {
    const sw = this.swiftType(p, `${at}(${p.name})`), a = `a${i}`;
    if (p.type.kind !== "callback") {
      const c = this.crossing(p.type, sw), { of, fails } = c.into(), given = { objc: c.objc, swift: c.swift, ts: p.type.kind === "scalar" && c.ts === "bigint" ? "bigint | number" : c.ts, write: c.write(p.name), fails, ...(c.temp ? { temp: true as const } : {}) };
      if (typeof p.native.answer !== "string") return { ...given, pass: of(a) };
      // the closure only hands out what was said when it was given
      const f = parseSwiftType(p.native.answer);
      if (f.k !== "fn") throw new IrError(at + ": expected native-sync closure");
      return { ...given, before: `let answer${i}: ${printSwiftType(f.result)} = ${fails ? "try " : ""}${of(a)}`, pass: `{ ${f.params.length > 0 ? f.params.map(() => "_").join(", ") + " in " : ""}answer${i} }` };
    }
    if (sw.k !== "fn") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a closure`);
    const t = p.type, captured = t.mode === "capture-before-return", sync = t.mode === "native-sync", text: SType = { k: "named", name: "Swift.String", args: [] };
    const all = t.params.map((q, j) => this.crossing(q.type, captured ? { k: "opt", of: text } : sw.params[j]!)), names = all.map((_, j) => `x${j}`);
    const takes = captured ? sw.params.map((_, j) => j === 0 ? "x0" : "_") : names, call = `${a}(${captured ? "link(x0)" : all.map((c, j) => c.out(names[j]!)).join(", ")})`;
    // nobody would hear of an error there
    const safe = all.some(c => c.outFails) ? `do { try ${call} } catch { NSLog("lith: a call of a function for %@ is dropped: %@", ${quoted(at)}, String(describing: error)) }` : call;
    return { objc: `{ block: [${all.map(c => c.objc).join(", ")}], return: "void"${sync ? "" : ", timeout: 0"} }`, swift: `${sync ? "" : "@escaping "}(${all.map(c => c.swift).join(", ")}) -> Void`, fails: false,
      ts: `(${t.params.map((q, j) => `${q.name}: ${all[j]!.ts}`).join(", ")}) => void`,
      write: all.every(c => c.read("v") === "v") ? p.name : `(${names.join(", ")}) => { ${p.name}(${all.map((c, j) => c.read(names[j]!)).join(", ")}); }`,
      pass: `{ ${takes.length > 0 ? takes.join(", ") + " in " : ""}${safe} }` };
  }

  /** A member of a class or of an enum, or a function of the module (`owner` undefined). */
  member(owner: Extract<Decl, { kind: "class" | "enum" }> | undefined, fn: Fn): void {
    const n = fn.native, box = owner?.name ?? "", at = `${this.ir.module}.${owner === undefined ? "" : box + "."}${fn.name}`, kind = str(n, "member", at), name = str(n, "swift", at);
    const fixed = owner === undefined || (fn as Method).static, main = fn.thread === "main", later = main || fn.async, isValue = owner?.kind === "enum", isStatic = fixed || isValue;
    // the value of an enum is the first argument
    const self: Param[] = isValue && !fixed ? [{ name: "self", type: { kind: "ref", name: box }, native: { swift: this.swiftOf(owner), label: "_" } }] : [];
    const all = [...self, ...fn.params], args = all.map((p, i) => this.argument(p, i, at)), passed = args.slice(self.length).map((a, i) => labelled(fn.params[i]!, a.pass));
    const body = args.flatMap(a => a.before ?? []), errorOut = n.errorOut;
    if (typeof errorOut === "string") { body.push("var fault: NSError?"); passed.push(errorOut === "_" ? "&fault" : `${errorOut}: &fault`); }
    const target = owner === undefined ? this.ir.module : fixed ? this.swiftOf(owner) : isValue ? args[0]!.pass : later ? "self.value" : "value";
    const access = target + (kind === "init" ? `(${passed.join(", ")})` : kind === "func" ? `.${name}(${passed.join(", ")})` : `.${name}`);
    let call = kind === "set" ? `${access} = ${args[args.length - 1]!.pass}` : `${n.await === true ? "await " : ""}${access}`;
    const type = parseSwiftType(str(n, "returns", at)), plain = this.crossing(fn.returns, type), isVoid = plain.ts === "void";
    // what is answered later is an object, or nil beside an error
    const returns = later && !isVoid && plain.zero !== undefined ? this.boxed(fn.returns, type) : plain, since = newer(n, owner?.native ?? {});
    const fails = n.throws === true || args.some(a => a.fails);
    if (typeof errorOut === "string") {
      body.push(`${isVoid ? "" : "let result = "}${fails ? "try " : ""}${call}`, "if let fault = fault { throw fault }");
      call = isVoid ? "" : "result";
    }
    this.entry(box, "s_" + fn.name, isStatic, args, returns, body, call, { fails: fails || typeof errorOut === "string", later, main, since });

    const hold = args.flatMap((a, i) => a.temp ? [`using $${i} = ${a.write};`] : []);
    const given = [...isStatic ? [] : ["this"], ...args.map((a, i) => a.temp ? `$${i}` : a.write)], constant = this.constant(box, "s_" + fn.name), params = all.map((p, i) => `${p.name}: ${args[i]!.ts}`).join(", ");
    const prefix = checked(at, since) + (hold.length > 0 ? hold.join(" ") + " " : "");
    const answer = `await $$done<${isVoid ? "unknown" : nullableTs(returns.raw)}>(done => { ${constant}(${[...given, "done"].join(", ")}); })`, awaited = isVoid ? answer : fn.returns.kind === "opt" ? `(${answer})` : `(${answer})!`;
    const got = later ? awaited : `${constant}(${given.join(", ")})`;
    const result = `${later ? `Promise<${plain.ts}>` : plain.ts} { ${prefix}${isVoid ? "" : "return "}${isVoid ? got : returns.read(got)}; }`, side = fixed ? "static " : "", before = later ? "async " : "";
    const { ts } = this.boxes.get(box)!;
    if (owner === undefined || isValue) ts.push(`export ${before}function ${owner === undefined ? "" : box + "_"}${fn.name}(${params}): ${result}`);
    else if (kind === "get" && !later) ts.push(`  ${side}get ${fn.name}(): ${result}`);
    else if (kind === "set" && !later) {
      const read = owner.methods.find(m => m.native.member === "get" && m.native.swift === name && m.static === fixed)?.name ?? name;
      ts.push(`  ${side}set ${read}(${params}) { ${prefix}${got}; }`);
    } else ts.push(`  ${side}${before}${fn.name}(${params}): ${result}`);
  }

  /** The parts of a struct or an enum that somebody reads (`out`) or makes (`into`). */
  value(d: Extract<Decl, { kind: "struct" | "enum" }>, side: "out" | "into"): void {
    const box = this.boxes.get(d.name)!, sw = this.swiftOf(d), isFlat = this.isFlat(d);
    const field = (name: string, f: Param, body: readonly string[], get: string): string => {
      const c = this.crossing(f.type, this.swiftType(f));
      this.entry(d.name, name, false, [], c, body, get);
      return `${f.name}: ${c.read(`${this.constant(d.name, name)}(box)`)}`;
    };
    const make = (name: string, fields: readonly Param[], value: (args: string) => string, since?: string): string => {
      const args = fields.map((f, i) => this.argument(f, i, d.name));
      this.entry(d.name, name, true, args, this.reference(d), [], value(fields.map((f, i) => labelled(f, args[i]!.pass)).join(", ")), { fails: args.some(a => a.fails), since });
      const vals = fields.map(f => { const c = this.crossing(f.type, this.swiftType(f)); return { expr: c.write("v." + f.name), temp: c.temp === true }; });
      const hold = vals.flatMap((x, i) => x.temp ? [`using $${i} = ${x.expr};`] : []);
      const pass = vals.map((x, i) => x.temp ? `$${i}` : x.expr).join(", ");
      return `${hold.join(" ")}${hold.length > 0 ? " " : ""}return ${this.constant(d.name, name)}(${pass});`;
    };
    const reads = (...lines: readonly string[]): void => { box.ts.push(`function $$read_${d.name}(object: ${this.object(d.name)}): ${d.name} {`, "  using box = object;", ...lines, "}"); };
    if (d.kind === "struct") {
      if (side === "out") reads(`  return { ${d.fields.map(f => field("s_" + f.name, f, [], `value.${str(f.native, "label", f.name)}`)).join(", ")} };`);
      else box.ts.push(`function $$write_${d.name}(v: ${d.name}): ${this.object(d.name)} { ${make("make", d.fields, args => `${sw}(${args})`)} }`);
      return;
    }
    const swiftName = (c: Case): string => str(c.native, "swift", c.name), since = annotated(newer(d.native));
    if (side === "out") {
      const kinds = ["switch value {", ...d.cases.map((c, i) => `case .${swiftName(c)}: return ${i}`), "@unknown default: return -1", "}"];
      if (isFlat) {
        box.free.push(`${since}private func kind_${d.name}(_ value: ${sw}) -> Int32 {`, ...kinds.map(l => "  " + l), "}");
        box.ts.push(`function $$read_${d.name}(kind: number): ${d.name} { return { kind: $$kinds_${d.name}[kind] ?? $$unknown(${quoted(d.name)}) }; }`);
        return;
      }
      this.entry(d.name, "kind", false, [], this.crossing({ kind: "scalar", scalar: "i32" }, { k: "named", name: "Swift.Int32", args: [] }), kinds, "");
      reads(`  switch (${this.constant(d.name, "kind")}(box)) {`, ...d.cases.map((c, i) => `    case ${i}: return { ${[`kind: ${quoted(c.name)}`, ...c.fields.map((f, j) =>
        field(`case_${i}_${j}`, f, [`guard case .${swiftName(c)}(${c.fields.map((_, k) => k === j ? "let x" : "_").join(", ")}) = value else { preconditionFailure() }`], "x"))].join(", ")} };`), "  }", `  return $$unknown(${quoted(d.name)});`);
    } else if (isFlat) {
      box.free.push(`${since}private func case_${d.name}(_ kind: Int32) throws -> ${sw} {`, "  switch kind {", ...d.cases.map((c, i) => {
        const needs = newer(c.native), value = `return ${sw}.${swiftName(c)}`;
        return `  case ${i}: ${needs === undefined ? value : `if #available(${needs}, *) { ${value} } else { throw refusal("${sw}.${swiftName(c)} needs ${needs}") }`}`;
      }), `  default: throw refusal("no case of ${sw}")`, "  }", "}");
    } else box.ts.push(`function $$write_${d.name}(v: ${d.name}): ${this.object(d.name)} {`, "  switch (v.kind) {", ...d.cases.map((c, i) => {
      const needs = newer(c.native), body = make(`make_${i}`, c.fields, args => `${sw}.${swiftName(c)}${args === "" ? "" : `(${args})`}`, needs);
      const stmt = body.startsWith("using ") ? `{ ${checked(`${d.name}.${c.name}`, needs)}${body} }` : `${checked(`${d.name}.${c.name}`, needs)}${body}`;
      return `    case ${quoted(c.name)}: ${stmt}`;
    }), "  }", "}");
  }
  /** The value inside an error that Swift threw. */
  thrown(d: Exclude<Decl, { kind: "function" }>): void {
    const sw = this.swiftOf(d), of = this.crossing({ kind: "opt", of: { kind: "ref", name: d.name } }, { k: "opt", of: parseSwiftType(sw) });
    this.entry(d.name, "carried", true, [{ objc: quoted("NSError"), swift: "NSError" }], of, [], `(a0.userInfo["lith.error"] as? ${sw})`);
    this.from.push(`/** The \`${sw}\` that a call threw, or null for any other error. */`,
      `export function ${d.name}_from(error: unknown): ${d.name} | null { return error instanceof objc.ObjcError ? ${of.read(`$${d.name}_carried(error)`)} : null; }`);
  }

  cursor(d: Class): void {
    const box = this.boxes.get(d.name)!, sw = this.swiftOf(d), c = this.boxed((d.methods[0]!.returns as Extract<Type, { kind: "opt" }>).of, this.inner(parseSwiftType(str(d.methods[0]!.native, "returns", d.name))));
    box.swift.push(`  let cursor: Cursor<${sw}.AsyncIterator>`, `  init(_ sequence: ${sw}) { cursor = Cursor(sequence.makeAsyncIterator()) }`, "  deinit { cursor.cancel() }",
      `  @objc(next:) func next(_ done: @escaping (${c.swift}?, NSError?) -> Void) {`, `    cursor.next { result in do { done(try ${this.each("result.get()", c.outFails, c.out)}, nil) } catch { done(nil, failure(error)) } }`, "  }",
      "  @objc(cancel) func cancel() { cursor.cancel() }");
    box.consts.push(`const $${d.name}_next = $${d.name}.method("next:", { arguments: [{ block: [${quoted(nullable(c.objc.slice(1, -1)))}, "NSError?"], return: "void", timeout: 0 }], return: "void" });`,
      `const $${d.name}_cancel = $${d.name}.method("cancel", { arguments: [], return: "void" });`);
    const got = `await $$done<${nullableTs(c.raw)}>(done => { $${d.name}_next(this, done); })`;
    box.ts.push("  #open = true;", "  /** The next element, or null at the end. */", `  async next(): Promise<${c.ts} | null> { return ${c.read("v") === "v" ? got : `$$opt(${got}, v => ${c.read("v")})`}; }`,
      "  /** Ends the sequence too, and a `next` that waits: with NSUserCancelledError, 3072 of NSCocoaErrorDomain. */",
      "  override close(): void {", "    if (!this.#open) return;", "    this.#open = false;", `    $${d.name}_cancel(this);`, "    super.close();", "  }",
      "  /** Leaving a loop early closes it. */", `  [Symbol.asyncIterator](): AsyncIterator<${c.ts}> {`, "    return {",
      `      next: async (): Promise<IteratorResult<${c.ts}>> => {`, "        const value = await this.next();", "        return value === null ? { done: true, value: undefined } : { done: false, value };", "      },",
      `      return: async (): Promise<IteratorResult<${c.ts}>> => {`, "        this.close();", "        return { done: true, value: undefined };", "      },", "    };", "  }");
  }

  /** The Swift of a box: what stands beside its class, and the class if it has anything. */
  swiftClass(name: string, d: Decl | undefined): string[] {
    const { free, swift } = this.boxes.get(name)!, shape = d?.native.shape, holds = d !== undefined && shape !== "cursor" && shape !== "namespace" && !this.isFlat(d);
    if (swift.length === 0 && !(holds && d.kind === "class")) return free;
    const head: string[] = [];
    if (holds) {
      const sw = this.swiftOf(d), changes = shape === "box" && d.kind === "class" && d.methods.some(m => m.native.mutating === true || m.native.member === "set");
      head.push(`  ${changes ? "var" : "let"} value: ${sw}`, `  init(_ value: ${sw}) { self.value = value }`);
      // it may be the last reference, and the object wants to go away on the main thread
      if (d.kind === "class" && d.releaseOnMain) head.push("  deinit { let value = self.value; DispatchQueue.main.async { withExtendedLifetime(value) {} } }");
    }
    return [...free, `${annotated(newer(d?.native ?? {}))}@objc(${PREFIX}${name}) private final class L_${name}: NSObject {`, ...head, ...swift, "}"];
  }
  tsType(d: Exclude<Decl, { kind: "function" }>): string[] {
    const box = this.boxes.get(d.name)!, consts = box.consts.length === 0 ? [] : [`const $${d.name} = objc.find(${quoted(PREFIX + d.name)});`, ...box.consts];
    const fields = (all: readonly Param[]): string[] => all.map(f => `readonly ${f.name}: ${this.crossing(f.type, this.swiftType(f)).ts}`);
    if (d.kind === "class") return [...consts, `/** \`${this.swiftOf(d)}\` */`, `export class ${d.name} extends objc.ObjcObject<${quoted(PREFIX + d.name)} | "NSObject" | "id"> {`,
      `  constructor(object: ${this.object(d.name)}) { super(object); }`, ...box.ts, "}"];
    if (d.kind === "struct") return [...consts, `export interface ${d.name} { ${fields(d.fields).join("; ")} }`, ...box.ts];
    if (this.isFlat(d)) return [...consts, `const $$kinds_${d.name} = [${d.cases.map(c => quoted(c.name)).join(", ")}] as const;`, `export interface ${d.name} { readonly kind: (typeof $$kinds_${d.name})[number] }`, ...box.ts];
    return [...consts, `export type ${d.name} =`, ...d.cases.map((c, i) => `  | { ${[`readonly kind: ${quoted(c.name)}`, ...fields(c.fields)].join("; ")} }${i === d.cases.length - 1 ? ";" : ""}`), ...box.ts];
  }
}

/** The `.gen.swift` and the `.gen.ts` of a closure of a swift-lowered IR, without the constant that states what the build needs. */
export function emitSwift(closure: Closure, roots: readonly string[], file = `${closure.ir.platform}.gen.ts`): { readonly swift: string; readonly ts: string } {
  const e = new SwiftEmitter(closure), { module } = closure.ir;
  for (const d of closure.decls) {
    if (d.kind === "function") e.member(undefined, d);
    else if (d.kind === "class" && d.cursor) e.cursor(d);
    else if (d.kind !== "struct") for (const m of d.methods) e.member(d, m);
    if (d.kind !== "function" && d.native.error === true) e.thrown(d);
  }
  // what a value holds can need others
  const done = new Set<string>();
  for (let size = -1; size !== done.size;) {
    size = done.size;
    for (const d of closure.decls) if (d.kind === "struct" || d.kind === "enum") for (const side of ["out", "into"] as const) {
      if (!e.boxes.get(d.name)!.wanted.has(side) || done.has(side + d.name)) continue;
      done.add(side + d.name);
      e.value(d, side);
    }
  }
  const types = closure.decls.flatMap(d => d.kind === "function" || d.native.shape === "error" ? [] : [d]), functions = e.boxes.get("");
  const boxes = [...types.map(d => e.swiftClass(d.name, d)), functions === undefined ? [] : e.swiftClass("", undefined)].filter(c => c.length > 0).flatMap(c => ["", ...c]);
  const body = [...boxes, ...helpers(SWIFT_HELPERS, boxes.join("\n"))].join("\n") + "\n";
  const swift = [
    "// SPDX-License-Identifier: MIT",
    `// Generated by \`lith bindgen swift\`: what ${file} calls, module ${module}, roots ${roots.join(", ")}. Do not edit: re-run lith bindgen.`,
    ...[...new Set(["Foundation", module, ...body.includes("CoreGraphics.") ? ["CoreGraphics"] : []])].sort().map(x => `import ${x}`), body,
  ].join("\n");
  // a class has its name in the whole process, where two packages can have a part of one module each
  const named = (text: string): string => text.replaceAll(PREFIX, `Lith_${module}_${sha256Utf8(swift).slice(0, 8)}_`);
  const ts = [...types.flatMap(d => ["", ...e.tsType(d)]), ...e.from.length > 0 ? ["", ...e.from] : [], ...functions === undefined ? [] : ["", `const $_ = objc.find(${quoted(PREFIX)});`, ...functions.consts, ...functions.ts]];
  return { swift: named(swift), ts: named([...fileHead("swift"), ...helpers(TS_HELPERS, ts.join("\n")), ...ts, ""].join("\n")) };
}

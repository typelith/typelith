// `objc` of lith:ffi: the classes of Objective-C, which are the system APIs of macOS and iOS, and objects that they call.
//
//   import { objc } from "lith:ffi";
//   objc.load("AVFoundation");
//   const Device = objc.find("AVCaptureDevice");
//   const status = Device.staticMethod("authorizationStatusForMediaType:", { arguments: ["NSString"], return: "NSInteger" });
//   status(objc.constant("AVMediaTypeVideo", "NSString")); // 0n, a bigint
//
// A type is a literal, written as in the documentation of Apple, and the types of TypeScript follow from it (`Value`, `Input`). The code
// here reads the same literal at run time: `write` and `read` are the only two places that know what a type means. Rust compares each
// value with its type, and the whole signature with the one that the runtime has for the method, before it is called.
//
// The last overload of a generic function takes `Nobody`, so no call means it (see dbus.ts). lith:ffi exports this file as one namespace,
// so a program without `objc` has nothing of it. The calls are made in Rust (crates/lith-objc-rt).
import {
  ObjcCallable, ObjcClass as NativeClass, ObjcFunctions, ObjcInbox, ObjcMember, ObjcObject as NativeObject, ObjcProtocol as NativeProtocol, ObjcProtocols, ObjcRuntime,
  ObjcType, ObjcTypes, ObjcValues, type ObjcHandler,
} from "lith:internal:system";

// ---- Types

/** A struct by value, with its fields in their order: `{ struct: { location: "NSUInteger", length: "NSUInteger" } }`. */
export interface StructType { readonly struct: { readonly [field: string]: AnyType } }
/** A block with the types of its arguments and of its result: `{ block: ["bool"], return: "void" }`. */
export interface BlockType {
  readonly block: readonly AnyType[];
  readonly return: AnyType;
  /** It can be null. */
  readonly nullable?: boolean;
  /** For a block that is a function of the program: see `Functions`. */
  readonly timeout?: number;
  readonly otherwise?: unknown;
}
/** A pointer to one value that the callee writes, such as `BOOL *` or `NSString **`: `{ out: "BOOL" }`. */
export interface OutType { readonly out: AnyType }
export type AnyType = string | StructType | BlockType | OutType;

interface Plain {
  bool: boolean; BOOL: boolean;
  int8: number; uint8: number; int16: number; uint16: number; int32: number; uint32: number;
  int64: bigint; uint64: bigint; NSInteger: bigint; NSUInteger: bigint;
  float: number; double: number; CGFloat: number; NSTimeInterval: number;
  SEL: string;
  pointer: bigint;
  NSString: string;
  NSNumber: number | bigint | boolean;
  NSData: Uint8Array;
  NSError: ObjcError;
  CGPoint: { x: number; y: number };
  CGSize: { width: number; height: number };
  CGRect: { origin: Plain["CGPoint"]; size: Plain["CGSize"] };
  NSRange: { location: bigint; length: bigint };
}
/** What may also be given for one of these. */
interface Wider {
  int64: bigint | number; uint64: bigint | number; NSInteger: bigint | number; NSUInteger: bigint | number;
  pointer: bigint | Uint8Array;
  NSString: string | ObjcObject; NSNumber: number | bigint | boolean | ObjcObject; NSData: Uint8Array | ObjcObject; NSError: ObjcError | ObjcObject;
  id: ObjcObject | string | number | bigint | boolean | Uint8Array;
  Class: ObjcObject<"Class"> | AnyClass;
  CFTypeRef: ObjcObject;
  NSRange: { readonly location: bigint | number; readonly length: bigint | number };
}
/** An `ObjcClass` of any name. */
export interface AnyClass { toObject(): ObjcObject<"Class"> }
/** More arguments than any method has, so that an error of a call is not explained with this overload. */
type Nobody = [never, never, never, never, never, never, never, never, never, never, never, never];
type Trim<T extends string> = T extends ` ${infer Of}` ? Trim<Of> : T;

/**
 * What a value of a type is in TypeScript: `Value<"CGFloat">` is `number`, `Value<"NSArray<NSString>">` is `string[]`, and
 * `Value<"NSURL">` is `Instance<"NSURL">`. A type with `?` can also be null: `Value<"NSString?">` is `string | null`.
 */
export type Value<T extends AnyType> = string extends T ? unknown :
  T extends string ? OfText<T> :
  T extends BlockType ? T extends { readonly nullable: true } ? BlockOf<T> | null : BlockOf<T> :
  T extends StructType ? { -readonly [K in keyof T["struct"]]: Value<T["struct"][K]> } :
  T extends OutType ? Cell<Value<T["out"]>> : never;
type OfText<T extends string> =
  T extends `${infer Of}?` ? OfText<Of> | null :
  T extends `NSArray<${infer Of}>` ? OfText<Of>[] : T extends "NSArray" ? ObjcObject[] :
  T extends `NSSet<${infer Of}>` ? Set<OfText<Of>> : T extends "NSSet" ? Set<ObjcObject> :
  T extends `NSDictionary<${infer K},${infer V}>` ? Map<OfText<K>, OfText<Trim<V>>> : T extends "NSDictionary" ? Map<ObjcObject, ObjcObject> :
  T extends keyof Plain ? Plain[T] : Instance<T>;
type BlockOf<T extends BlockType> = (...args: Arguments<T["block"]>) => Result<T["return"]>;

/**
 * What may be given for a value of a type: an integer of 64 bits also as a number, a collection also read-only, any object of Objective-C
 * for a class that is a value here, and for `id` also what Objective-C can make an object of.
 */
export type Input<T extends AnyType> = string extends T ? unknown :
  T extends string ? FromText<T> :
  T extends BlockType ? ((...args: Received<T["block"]>) => Answer<T["return"]>) | ObjcObject | (T extends { readonly nullable: true } ? null : never) :
  T extends StructType ? { readonly [K in keyof T["struct"]]: Input<T["struct"][K]> } :
  T extends OutType ? Cell<Value<T["out"]>> | null : never;
type FromText<T extends string> =
  T extends `${infer Of}?` ? FromText<Of> | null :
  T extends `NSArray<${infer Of}>` ? readonly FromText<Of>[] | ObjcObject : T extends "NSArray" ? readonly Wider["id"][] | ObjcObject :
  T extends `NSSet<${infer Of}>` ? ReadonlySet<FromText<Of>> | ObjcObject : T extends "NSSet" ? ReadonlySet<Wider["id"]> | ObjcObject :
  T extends `NSDictionary<${infer K},${infer V}>` ? ReadonlyMap<FromText<K>, FromText<Trim<V>>> | ObjcObject :
  T extends "NSDictionary" ? ReadonlyMap<Wider["id"], Wider["id"]> | ObjcObject :
  T extends keyof Wider ? Wider[T] : T extends keyof Plain ? Plain[T] : ObjcObject<T>;
/** The place of one value that is written: make one with `{ value: undefined }`, or with the value that the callee should find. */
export interface Cell<T> { value: T | undefined }

export type Result<T extends AnyType> = T extends "void" ? void : Value<T>;
/** The arguments of a call. An `NSError**` is none of them: the error is thrown. */
export type Arguments<A extends readonly AnyType[]> = number extends A["length"] ? unknown[] :
  A extends readonly [infer T extends AnyType, ...infer Rest extends readonly AnyType[]] ? T extends "NSError**" ? Arguments<Rest> : [Input<T>, ...Arguments<Rest>] : [];
/** An object of a class, or `Instance<"id<NSCopying>">` of a protocol. */
export type Instance<C extends string> = ObjcObject<C | "id">;

/** The class of a collection, which does not know what is in it. */
type ClassOf<T extends string> = T extends `NSArray<${string}>` ? "NSArray" : T extends `NSSet<${string}>` ? "NSSet" : T extends `NSDictionary<${string}>` ? "NSDictionary" : T;

/**
 * Where a call runs. Without it, on the thread of the program, which waits. `"pool"`: on a thread of its own, for a call that can take
 * long. `"main"`: on the main thread, which AppKit and UIKit need. With either, the function returns a promise.
 */
export type Thread = "pool" | "main";
export interface ThreadOption { readonly thread?: Thread }
export interface ConstructorDefinition extends ThreadOption {
  /** The type of each argument. */
  readonly arguments: readonly AnyType[];
  /** It can give null instead of an object. */
  readonly nullable?: boolean;
}
export interface MethodDefinition extends ThreadOption {
  /** The type of each argument. */
  readonly arguments: readonly AnyType[];
  /** The type of the result, or `"void"`. */
  readonly return: AnyType;
}
export interface FunctionDefinition extends MethodDefinition {
  /**
   * The result comes with a reference that the caller has to release, which is done here. The documentation says so of functions with Create or
   * Copy in their name, and the header of others with `RETURNS_RETAINED`.
   */
  readonly owned?: boolean;
}
type Returned<D, R> = D extends { readonly thread: Thread } ? Promise<R> : R;
export type Constructor<C extends string, D extends ConstructorDefinition> =
  (...args: Arguments<D["arguments"]>) => Returned<D, D extends { readonly nullable: true } ? Instance<C> | null : Instance<C>>;
export type StaticMethod<D extends MethodDefinition> = (...args: Arguments<D["arguments"]>) => Returned<D, Result<D["return"]>>;
export type Method<C extends string, D extends MethodDefinition> = (object: ObjcObject<C>, ...args: Arguments<D["arguments"]>) => Returned<D, Result<D["return"]>>;

/** What a type means at run time. */
interface Type {
  /** As it was written, without the `?` at the end */
  readonly name: string;
  readonly nullable: boolean;
  /**
   * `v` void, `b` a boolean, `i` an integer below 64 bits, `f` a float, `q` and `Q` 64 bits with and without a sign, `:` a selector, `^` an address, `!` the
   * `NSError**`, `@` an object, `#` a class, `s` `n` `d` `e` the values NSString, NSNumber, NSData and NSError, `[` an array, `<` a set, `{` a dictionary, `(` a struct,
   * `?` a block, `*` a pointer to one value
   */
  readonly code: string;
  readonly native: ObjcType;
  /** The type of the elements, of the keys, or of what a pointer leads to */
  readonly of?: Type;
  /** The type of the values of a dictionary */
  readonly to?: Type;
  readonly fields?: readonly (readonly [string, Type])[];
  /** The smallest and the largest integer */
  readonly range?: readonly [number, number];
  readonly block?: Handled;
}
/** The number of a scalar (`Scalar` in Rust), or -1. */
function scalarOf(name: string): number {
  switch (name) {
    case "bool": case "BOOL": return 0;
    case "int8": return 1;
    case "uint8": return 2;
    case "int16": return 3;
    case "uint16": return 4;
    case "int32": return 5;
    case "uint32": return 6;
    case "int64": case "NSInteger": return 7;
    case "uint64": case "NSUInteger": return 8;
    case "float": return 9;
    case "double": case "CGFloat": case "NSTimeInterval": return 10;
    default: return -1;
  }
}
/** The number of a type that has one (`ObjcType.plain` in Rust), and its code. */
function plainOf(name: string): readonly [number, string] | undefined {
  switch (name) {
    case "void": return [0, "v"];
    case "SEL": return [1, ":"];
    case "pointer": return [2, "^"];
    case "NSError**": return [3, "!"];
    case "id": return [4, "@"];
    case "Class": return [5, "#"];
    case "CFTypeRef": return [6, "@"];
    case "NSString": return [7, "s"];
    case "NSNumber": return [8, "n"];
    case "NSData": return [9, "d"];
    case "NSError": return [10, "e"];
    default: return undefined;
  }
}
/** The structs that have a name here. */
function structOf(name: string): StructType | undefined {
  switch (name) {
    case "CGPoint": return { struct: { x: "double", y: "double" } };
    case "CGSize": return { struct: { width: "double", height: "double" } };
    case "CGRect": return { struct: { origin: "CGPoint", size: "CGSize" } };
    case "NSRange": return { struct: { location: "uint64", length: "uint64" } };
    default: return undefined;
  }
}
function bad(text: string): never {
  throw new TypeError(`"${text}" is not a type as it is written here: "NSInteger", "double", "NSString", "NSArray<NSString>", "NSURL", "id<NSCopying>", "NSString?" for one that can be null, and none of them with a *`);
}
function typeOf(type: AnyType): Type {
  if (typeof type !== "string") return shapeOf(type);
  const nullable = type.endsWith("?"), name = nullable ? type.slice(0, -1) : type, scalar = scalarOf(name), plain = plainOf(name), struct = structOf(name);
  if (nullable && (scalar >= 0 || struct !== undefined || plain !== undefined && "v^!".includes(plain[1]))) throw new TypeError(`"${name}" cannot be null`);
  if (scalar >= 0) {
    const native = ObjcType.scalar(scalar);
    if (scalar === 0) return { name, nullable, code: "b", native };
    if (scalar >= 9) return { name, nullable, code: "f", native };
    if (scalar >= 7) return { name, nullable, code: scalar === 7 ? "q" : "Q", native };
    const bits = 8 << (scalar - 1 >> 1), signed = scalar % 2 === 1;
    return { name, nullable, code: "i", native, range: signed ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1] };
  }
  if (struct !== undefined) return shapeOf(struct);
  if (plain !== undefined) return { name, nullable, code: plain[1], native: ObjcType.plain(plain[0]) };
  const generic = /^(NSArray|NSSet|NSDictionary)(?:<(.+)>)?$/.exec(name);
  if (generic !== null) {
    const [, collection, inside] = generic;
    if (collection === "NSDictionary") {
      const comma = inside === undefined ? -1 : inside.indexOf(",");
      if (inside !== undefined && comma < 0) bad(type);
      const of = elementOf(inside === undefined ? "id" : inside.slice(0, comma)), to = elementOf(inside === undefined ? "id" : inside.slice(comma + 1).trimStart());
      return { name, nullable, code: "{", native: ObjcType.dictionary(of.native, to.native), of, to };
    }
    const of = elementOf(inside ?? "id");
    return { name, nullable, code: collection === "NSArray" ? "[" : "<", native: collection === "NSArray" ? ObjcType.array(of.native) : ObjcType.set(of.native), of };
  }
  if (!/^[A-Za-z_$][\w$.]*$|^id<[\w$.]+(, ?[\w$.]+)*>$/.test(name)) bad(type);
  return { name, nullable, code: "@", native: ObjcType.object(name) };
}
function elementOf(text: string): Type {
  const type = typeOf(text);
  if (type.nullable || !isObjectType(type)) throw new TypeError(`"${text}" cannot be in a collection, which has objects and no null: "NSNumber" is one for a number`);
  return type;
}
const isObjectType = (type: Type): boolean => "@#snde[<{".includes(type.code);
function shapeOf(type: StructType | BlockType | OutType): Type {
  if ("struct" in type) {
    const types = new ObjcTypes(), all = type.struct, fields = Object.keys(all).map((name): readonly [string, Type] => [name, valueType(all[name]!)]);
    if (fields.length === 0) throw new TypeError("A struct needs the types of its fields");
    for (const [, field] of fields) types.add(field.native);
    return { name: "a struct", nullable: false, code: "(", native: ObjcType.structure(types), fields };
  }
  if ("out" in type) {
    const of = valueType(type.out);
    return { name: "a cell", nullable: true, code: "*", native: ObjcType.out(of.native), of };
  }
  const block = handle("a block", type.block, type.return, type.timeout, type.otherwise);
  return { name: "a function or a block", nullable: type.nullable === true, code: "?", native: ObjcType.block(block.types, block.returned.native), block };
}
/** The type of a value, so neither `void` nor `NSError**`. */
function valueType(type: AnyType): Type { return isValue(typeOf(type)); }
function isValue(of: Type): Type {
  if (of.code === "v" || of.code === "!") throw new TypeError(`"${of.name}" is not the type of a value`);
  return of;
}
const argumentType = (type: AnyType): Type => {
  const of = typeOf(type);
  return of.code === "!" ? of : isValue(of);
};
function typesOf(types: readonly Type[]): ObjcTypes {
  const all = new ObjcTypes();
  for (const t of types) all.add(t.native);
  return all;
}

const INT64 = 1n << 63n;
/** An integer, if `value` is one: a bigint, or a number that is exact. */
function longOf(value: unknown): bigint | undefined {
  const long = typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0) ? BigInt(value) : value;
  return typeof long === "bigint" ? long : undefined;
}
// `instanceof` alone gives the type argument `any`, which is no type here.
const isObject = (value: unknown): value is ObjcObject => value instanceof ObjcObject;
const isClass = (value: unknown): value is ObjcClass<string> => value instanceof ObjcClass;
const isSet = (value: unknown): value is ReadonlySet<unknown> => value instanceof Set;
const isMap = (value: unknown): value is ReadonlyMap<unknown, unknown> => value instanceof Map;
const isCell = (value: unknown): value is Cell<unknown> => typeof value === "object" && value !== null && "value" in value;
type AnyBlock = (...args: unknown[]) => unknown;

/** Puts `value` into `out` as a `type`. */
function write(out: ObjcValues, type: Type, value: unknown, what: () => string): void {
  if (value === null && type.nullable) return out.putNull();
  if (isObject(value) && (isObjectType(type) || type.code === "?")) return out.putObject(ObjcObject.nativeOf(value));
  switch (type.code) {
    case "b":
      if (typeof value === "boolean") return out.putBoolean(value);
      break;
    case "i": {
      const [least, most] = type.range!;
      // -0 is no integer of C
      if (typeof value === "number" && Number.isInteger(value) && value >= least && value <= most && !Object.is(value, -0)) return out.putNumber(value);
      break;
    }
    case "f":
      if (typeof value === "number") return out.putNumber(value);
      break;
    case "q": {
      const long = longOf(value);
      if (long !== undefined && long >= -INT64 && long < INT64) return out.putLong(long);
      break;
    }
    case "Q": {
      const long = longOf(value);
      if (long !== undefined && long >= 0n && long < 2n * INT64) return out.putLong(BigInt.asIntN(64, long));
      break;
    }
    case "^":
      if (typeof value === "bigint" && value >= 0n && value < 2n * INT64) return out.putLong(BigInt.asIntN(64, value));
      if (value instanceof Uint8Array) return out.putBytes(value);
      break;
    case ":": case "s":
      if (typeof value === "string") return out.putText(value);
      break;
    case "d":
      if (value instanceof Uint8Array) return out.putBytes(value);
      break;
    case "n":
      if (writeNumber(out, value)) return;
      break;
    case "e":
      if (value instanceof ObjcError) return writeError(out, value);
      break;
    case "#":
      if (isClass(value)) return out.putObject(ObjcObject.nativeOf(value.toObject()));
      break;
    case "@":
      if (type.name !== "id") break;
      if (typeof value === "string") return out.putText(value);
      if (value instanceof Uint8Array) return out.putBytes(value);
      if (writeNumber(out, value)) return;
      break;
    case "[":
      if (Array.isArray(value)) return writeItems(out, value, [type.of!], what);
      break;
    case "<":
      if (isSet(value)) return writeItems(out, [...value], [type.of!], what);
      break;
    case "{":
      if (isMap(value)) return writeItems(out, [...value].flat(), [type.of!, type.to!], what);
      break;
    case "(":
      if (typeof value === "object" && value !== null) {
        const fields = type.fields!, from = value as { readonly [field: string]: unknown };
        for (const [name, field] of fields) write(out, field, from[name], () => `${what()}, ${name},`);
        return out.putList(fields.length);
      }
      break;
    case "?":
      if (typeof value === "function") {
        // it lives as long as somebody can call it, and until then the program has something to wait for
        const made = makeBlock(type.block!, value as AnyBlock, true);
        out.putObject(made.object);
        return made.object.close();
      }
      break;
    case "*":
      if (isCell(value)) {
        if (value.value !== undefined) write(out, type.of!, value.value, () => `The value of ${lower(what())}`);
        return out.putList(value.value === undefined ? 0 : 1);
      }
  }
  throw new TypeError(`${what()} must be ${type.name}${value === null && !type.nullable ? `, and not null${isObjectType(type) ? `: "${type.name}?" takes null` : ""}` : ""}`);
}
function writeNumber(out: ObjcValues, value: unknown): boolean {
  if (typeof value === "boolean") out.putBoolean(value);
  else if (typeof value === "number") out.putNumber(value);
  else if (typeof value === "bigint" && value >= -INT64 && value < INT64) out.putLong(value);
  else if (typeof value === "bigint" && value >= 0n && value < 2n * INT64) out.putUnsigned(value);
  else return false;
  return true;
}
/** `types` in turn are those of the items. */
function writeItems(out: ObjcValues, items: readonly unknown[], types: readonly Type[], what: () => string): void {
  items.forEach((item, i) => { write(out, types[i % types.length]!, item, () => `Element ${i} of ${lower(what())}`); });
  out.putList(items.length);
}
const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** The next value of `from`, which Rust made for a `type`. */
function read(from: ObjcValues, type: Type, what: () => string): unknown {
  if (type.code === "v") return undefined;
  if (from.takeNull()) {
    // a pointer that leads nowhere: what the function writes goes nowhere too
    if (type.code === "*") return { value: undefined };
    if (type.nullable) return null;
    throw new TypeError(`${what()} is null: its type has to say so${type.code === "?" ? " with nullable: true" : `, as "${type.name}?"`}`);
  }
  switch (type.code) {
    case "b": return from.boolean();
    case "i": case "f": return from.number();
    case "q": return from.long();
    case "Q": case "^": return BigInt.asUintN(64, from.long());
    case ":": case "s": return from.text();
    case "d": return from.bytes();
    case "n": return readNumber(from);
    case "e": return readError(from);
    case "@": case "#": return new ObjcObject(from.object(), type.name);
    case "[": return readItems(from, [type.of!], what);
    case "<": return new Set(readItems(from, [type.of!], what));
    case "{": {
      const items = readItems(from, [type.of!, type.to!], what), map = new Map<unknown, unknown>();
      for (let i = 0; i < items.length; i += 2) map.set(items[i], items[i + 1]);
      return map;
    }
    case "(": {
      const out: { [field: string]: unknown } = {};
      from.list();
      for (const [name, field] of type.fields!) out[name] = read(from, field, () => `${what()}, ${name},`);
      return out;
    }
    case "?": return functionOf(from.object(), type.block!);
    case "*": {
      const cell: Cell<unknown> = { value: undefined };
      if (from.list() > 0) cell.value = read(from, type.of!, what);
      return cell;
    }
    default: throw new TypeError(`${what()} is no value`);
  }
}
function readNumber(from: ObjcValues): unknown {
  switch (from.kind()) {
    case 1: return from.boolean();
    case 2: return from.number();
    case 3: return from.long();
    default: return from.unsigned();
  }
}
function readItems(from: ObjcValues, types: readonly Type[], what: () => string): unknown[] {
  const count = from.list(), items: unknown[] = [];
  for (let i = 0; i < count; i++) items.push(read(from, types[i % types.length]!, () => `Element ${i} of ${lower(what())}`));
  return items;
}

// ---- Errors

/**
 * An `NSError`. `message` is its localized description and `cause` the error below it. A method with an `NSError**` throws one when it
 * fails. Throw one in a function for such a method, and its caller gets an `NSError` with the same domain and code.
 */
export class ObjcError extends Error {
  override readonly name = "ObjcError";
  /** Such as `NSCocoaErrorDomain`. */
  readonly domain: string;
  readonly code: number;
  /** The error itself, when it came from Objective-C. */
  readonly object: ObjcObject<"NSError" | "id"> | undefined;
  constructor(domain: string, code: number, message?: string);
  /** @internal */
  constructor(domain: string, code: number, message: string, object: ObjcObject<"NSError" | "id">, cause: unknown);
  constructor(domain: string, code: number, message = "", object?: ObjcObject<"NSError" | "id">, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.domain = domain;
    this.code = code;
    this.object = object;
  }
}
/** An `NSException`, which says that the program did something that it must not. `name` is its name, such as `NSRangeException`, and `message` its reason. */
export class ObjcException extends Error {
  readonly object: ObjcObject<"NSException" | "id">;
  /** @internal */
  constructor(name: string, message: string, object: ObjcObject<"NSException" | "id">) {
    super(message);
    this.name = name;
    this.object = object;
  }
}
function readError(from: ObjcValues): unknown {
  from.list();
  const native = from.object(), known = state.passing.find(p => p.object.isSame(native));
  const domain = from.text(), code = Number(from.long()), message = from.text(), cause = from.takeNull() ? undefined : readError(from);
  return known !== undefined ? known.error : new ObjcError(domain, code, message, new ObjcObject<"NSError" | "id">(native, "NSError"), cause);
}
function writeError(out: ObjcValues, error: ObjcError): void {
  if (error.object !== undefined) return out.putObject(ObjcObject.nativeOf(error.object));
  out.putText(error.domain);
  out.putLong(longOf(error.code) ?? 0n);
  out.putText(error.message);
  out.putList(3);
}
/** What a call threw, of which `values` has what Rust said. */
function thrown(values: ObjcValues): unknown {
  if (values.failed() === 1) return readError(values);
  const native = values.object(), name = values.text();
  return new ObjcException(name, values.text(), new ObjcObject<"NSException" | "id">(native, "NSException"));
}

// ---- Objects

/**
 * An object of Objective-C. `C` is every class and protocol that the program knows it to be. The program holds it until `close` or
 * `using`, or until this one is collected; Objective-C can hold it longer. A class of generated code extends this one.
 */
export class ObjcObject<C extends string = "id"> implements Disposable {
  readonly #native: NativeObject;
  /** The type it was declared with; the class of the object can be one that extends it. */
  readonly type: string;
  /** Never set. It makes an object of several classes one of each of them. */
  readonly is?: (type: C) => void;

  /** The same object as one of a class that extends this one: `close` closes both. What it is not, the calls refuse. */
  constructor(object: ObjcObject);
  /** @internal */
  constructor(native: NativeObject, type: string);
  constructor(from: ObjcObject | NativeObject, type = "") {
    if (from instanceof ObjcObject) {
      this.#native = from.#native;
      this.type = from.type;
    } else {
      this.#native = from;
      this.type = type;
    }
  }
  /** @internal */
  static nativeOf(object: { readonly type: string }): NativeObject { return (object as ObjcObject).#native; }

  /** The class of the object itself. It is often a hidden one that extends the one of the documentation. */
  get className(): string { return this.#native.className(); }
  /** Its address, for a C function of lith:ffi. The object lives there as long as the program or somebody else holds it. */
  get pointer(): bigint { return this.#native.address(); }
  /**
   * The object as another type, or a `TypeError` when it is none: `as("NSHTTPURLResponse")` for a class that it has, and `as("NSString")`
   * or `as("NSArray<NSNumber>")` for the value that it stands for, which is a copy.
   */
  as<const T extends string>(type: T): Value<T>;
  /** @internal */
  as(...args: Nobody): never;
  as(type: string): unknown {
    const to = typeOf(type);
    if (!isObjectType(to)) bad(type);
    return read(this.#native.convert(to.native), to, () => "The object");
  }
  /** Whether both are the same object. */
  isSame(other: ObjcObject): boolean { return this.#native.isSame(other.#native); }
  /** Whether it has a method, as `respondsToSelector:` says. */
  responds(selector: string): boolean { return this.#native.responds(selector); }
  /** Its `description`. */
  toString(): string { return this.#native.description().text(); }
  /** The object cannot be used here any more. */
  close(): void { this.#native.close(); }
  [Symbol.dispose](): void { this.close(); }
}

/** A new object for a value, where the object itself is wanted: `box("NSArray<NSString>", ["a"])`. */
export function box<const T extends string>(type: T, value: Input<T>): Instance<ClassOf<T>>;
/** @internal */
export function box(...args: Nobody): never;
export function box(type: string, value: unknown): unknown {
  const of = typeOf(type), values = new ObjcValues();
  if (!isObjectType(of) || of.nullable) bad(type);
  write(values, of, value, () => "The value");
  return new ObjcObject(NativeObject.make(values, of.native), of.name);
}
/**
 * The object at an address that a C function of lith:ffi gave, or null for `0n`. With `owned: true` the program has to release it, as the
 * documentation says of functions with Create or Copy in their name, and this does it.
 */
export function fromPointer<const T extends string>(type: T, pointer: bigint, options?: { readonly owned?: boolean }): Instance<ClassOf<T>> | null;
/** @internal */
export function fromPointer(...args: Nobody): never;
export function fromPointer(type: string, pointer: bigint, options?: { readonly owned?: boolean }): unknown {
  const of = typeOf(type), native = NativeObject.at(pointer, options?.owned === true);
  if (!isObjectType(of) || of.nullable) bad(type);
  return native === undefined ? null : new ObjcObject(native, of.name);
}

/** Loads a framework of the system by its name, such as `"AVFoundation"`, or any library by its path. Foundation is always there. */
export function load(framework: string): void { ObjcRuntime.load(framework); }
/**
 * The value of a constant that a framework exports, such as `NSString * const AVMediaTypeVideo`. Nothing at run time knows its type: a
 * wrong one reads wrong memory.
 */
export function constant<const T extends AnyType>(name: string, type: T): Value<T>;
/** @internal */
export function constant(...args: Nobody): never;
export function constant(name: string, type: AnyType): unknown {
  const of = valueType(type);
  return read(ObjcRuntime.constant(name, of.native), of, () => name);
}

// ---- Calls

/** What a call gives besides its result: the place for it, and how it is read. */
type After = (from: ObjcValues) => void;
/** Puts the arguments into `values`. What the callee writes through them is read by what this returns. */
function writeArguments(values: ObjcValues, types: readonly Type[], args: readonly unknown[], label: string): After[] {
  const after: After[] = [];
  types.forEach((type, i) => {
    const value = args[i], what = () => `Argument ${i + 1} of ${label}`;
    write(values, type, value, what);
    if (type.code === "*" && isCell(value)) after.push(from => { value.value = from.takeNull() && type.of!.nullable ? null : read(from, type.of!, () => `The value of ${lower(what())}`); });
    if (type.code === "^" && value instanceof Uint8Array) after.push(from => { value.set(from.bytes()); });
  });
  return after;
}
function readResult(values: ObjcValues, result: Type, after: readonly After[], what: () => string): unknown {
  if (values.failed() !== 0) throw thrown(values);
  if (result.code === "v") values.takeNull();
  const value = read(values, result, what);
  for (const a of after) a(values);
  return value;
}
/** Runs a call on this thread. An error of a function that it called comes out of it. */
function inside(values: ObjcValues, call: () => void, finish: () => unknown): unknown {
  const before = state.failed;
  state.failed = undefined;
  state.open++;
  state.inside++;
  try {
    call();
    state.rethrow();
    return finish();
  } finally {
    state.failed = before;
    state.inside--;
    state.over();
  }
}

/** A method with its signature, which is looked up when it is used first: its framework may not be loaded before. */
class Member {
  readonly #label: string;
  readonly #types: readonly Type[];
  readonly #result: Type;
  readonly #takesObject: number;
  readonly #find: (types: ObjcTypes, result: ObjcType) => ObjcMember;
  #found: ObjcMember | undefined;
  constructor(label: string, types: readonly Type[], result: Type, takesObject: boolean, find: (types: ObjcTypes, result: ObjcType) => ObjcMember) {
    this.#label = label;
    this.#types = types;
    this.#result = result;
    this.#takesObject = takesObject ? 1 : 0;
    this.#find = find;
  }
  #native(): ObjcMember { return this.#found ??= this.#find(typesOf(this.#types), this.#result.native); }
  #prepare(values: ObjcValues, args: readonly unknown[]): After[] {
    const types = this.#types.filter(t => t.code !== "!"), skip = this.#takesObject;
    if (args.length !== types.length + skip) throw new TypeError(`${this.#label} takes ${skip ? "an object and " : ""}${types.length} arguments, got ${args.length}`);
    if (skip) {
      const object = args[0];
      if (!isObject(object)) throw new TypeError(`The object of ${this.#label} must be one of Objective-C`);
      values.putObject(ObjcObject.nativeOf(object));
    }
    return writeArguments(values, types, args.slice(skip), this.#label);
  }
  readonly #what = (): string => "The result of " + this.#label;
  function(thread: Thread | undefined): (...args: unknown[]) => unknown {
    if (thread === undefined) return (...args) => {
      const member = this.#native(), values = new ObjcValues(), after = this.#prepare(values, args);
      return inside(values, () => { member.call(values, receive); }, () => readResult(values, this.#result, after, this.#what));
    };
    return async (...args) => {
      const member = this.#native(), values = new ObjcValues(), after = this.#prepare(values, args);
      state.open++;
      try {
        return readResult(await member.callElsewhere(values, thread === "main"), this.#result, after, this.#what);
      } finally {
        state.over();
      }
    };
  }
}

const METHOD = 0, STATIC_METHOD = 1, CONSTRUCTOR = 2, SUPER = 3;

/** A property of an object as a pair of functions. */
export type Property<C extends string, T extends AnyType, D> = {
  get(object: ObjcObject<C>): Returned<D, Value<T>>;
  set(object: ObjcObject<C>, value: Input<T>): Returned<D, void>;
};
export type StaticProperty<T extends AnyType, D> = {
  get(): Returned<D, Value<T>>;
  set(value: Input<T>): Returned<D, void>;
};
interface AnyProperty { get(...args: unknown[]): unknown; set(...args: unknown[]): unknown }

/** A class. */
export class ObjcClass<C extends string> {
  readonly name: C;
  #found: NativeClass | undefined;
  /** @internal */
  constructor(name: C, native?: NativeClass) {
    this.name = name;
    this.#found = native;
  }

  #native(): NativeClass { return this.#found ??= NativeClass.find(this.name); }
  /** `selector` is asked for when the method is used first. */
  #function(selector: () => string, label: string, parameters: readonly AnyType[], result: Type, kind: number, thread: Thread | undefined): (...args: unknown[]) => unknown {
    const member = new Member(`${kind === STATIC_METHOD ? "+" : "-"}[${this.name} ${label}]`, parameters.map(argumentType), result, kind === METHOD || kind === SUPER,
      (types, native) => this.#native().member(selector(), types, native, kind));
    return member.function(thread);
  }
  #method(selector: string, definition: MethodDefinition, kind: number): unknown {
    return this.#function(() => selector, selector, definition.arguments, typeOf(definition.return), kind, definition.thread);
  }

  /** Whether this version of the system has the class, and its framework is loaded. */
  get exists(): boolean { return this.#found !== undefined || NativeClass.exists(this.name); }

  /** A function that makes an object: `alloc`, and then this method, whose name starts with `init`. */
  constructorMethod<const D extends ConstructorDefinition>(selector: string, definition: D): Constructor<C, D>;
  /** @internal */
  constructorMethod(...args: Nobody): never;
  constructorMethod(selector: string, definition: ConstructorDefinition): unknown {
    return this.#function(() => selector, selector, definition.arguments, typeOf(definition.nullable === true ? this.name + "?" : this.name), CONSTRUCTOR, definition.thread);
  }

  /** A method as a function of the object and the arguments. Nothing is looked up before the first call. */
  method<const D extends MethodDefinition>(selector: string, definition: D): Method<C, D>;
  /** @internal */
  method(...args: Nobody): never;
  method(selector: string, definition: MethodDefinition): unknown { return this.#method(selector, definition, METHOD); }

  /** A method of the class itself (`+`). */
  staticMethod<const D extends MethodDefinition>(selector: string, definition: D): StaticMethod<D>;
  /** @internal */
  staticMethod(...args: Nobody): never;
  staticMethod(selector: string, definition: MethodDefinition): unknown { return this.#method(selector, definition, STATIC_METHOD); }

  /** The method as this very class has it, also for an object whose class overrides it: `super` in a function of `extend`. */
  superMethod<const D extends MethodDefinition>(selector: string, definition: D): Method<C, D>;
  /** @internal */
  superMethod(...args: Nobody): never;
  superMethod(selector: string, definition: MethodDefinition): unknown { return this.#method(selector, definition, SUPER); }

  #property(name: string, type: AnyType, fixed: boolean, thread: Thread | undefined): AnyProperty {
    const of = valueType(type), kind = fixed ? STATIC_METHOD : METHOD;
    return {
      // a property can have a getter of another name, as `enabled` has `isEnabled`
      get: this.#function(() => this.#native().accessor(name, fixed, false) || name, name, [], of, kind, thread),
      set: this.#function(() => this.#native().accessor(name, fixed, true) || `set${name.charAt(0).toUpperCase()}${name.slice(1)}:`, `${name} =`, [type], VOID, kind, thread),
    };
  }
  property<const T extends AnyType, const D extends ThreadOption = {}>(name: string, type: T, options?: D): Property<C, T, D>;
  /** @internal */
  property(...args: Nobody): never;
  property(name: string, type: AnyType, options?: ThreadOption): unknown { return this.#property(name, type, false, options?.thread); }
  staticProperty<const T extends AnyType, const D extends ThreadOption = {}>(name: string, type: T, options?: D): StaticProperty<T, D>;
  /** @internal */
  staticProperty(...args: Nobody): never;
  staticProperty(name: string, type: AnyType, options?: ThreadOption): unknown { return this.#property(name, type, true, options?.thread); }

  /**
   * A class that extends this one, with functions for some of its methods, those of `protocols`, and new ones. Each function gets the
   * object before its arguments. A class stays for ever, so make one and not one for each object. `name` is for a system that looks for
   * it by name.
   */
  extend<const A extends ArgumentTypes, const R extends ResultTypes, const P extends string = never>(
    definition: { readonly methods: Functions<A, R, [object: Instance<C>]>; readonly protocols?: readonly P[]; readonly name?: string },
  ): Extension<C | `id<${P}>`>;
  /** @internal */
  extend(...args: Nobody): never;
  extend(definition: unknown): unknown {
    const { methods, protocols = [], name = "" } = definition as { readonly methods: unknown; readonly protocols?: readonly string[]; readonly name?: string };
    const list = handled(methods), handler = inbox().extend(this.#native(), name, protocolsOf(protocols), functionsOf(list));
    return new Extension(name === "" ? this.name : name, handler.class()!, register(handler, list, this.name, false));
  }

  /** The class as an object, for a method that wants a `Class` in an `id`. */
  toObject(): Instance<"Class"> { return new ObjcObject(this.#native().object(), "Class"); }
}
const VOID = typeOf("void");

/** A class by its name. It is looked up when it is used, so its framework can be loaded after this. */
export function find<const C extends string>(name: C): ObjcClass<C>;
/** @internal */
export function find(...args: Nobody): never;
export function find(name: string): unknown {
  if (!/^[A-Za-z_$][\w$.]*$/.test(name)) bad(name);
  return new ObjcClass(name);
}

/** One protocol, or several that one object implements. */
export class ObjcProtocol<C extends string> {
  readonly #names: readonly string[];
  /** @internal */
  constructor(names: readonly string[]) { this.#names = names; }

  /** A method as a function of the object and the arguments, for an object that is known by its protocol: `id<NSCopying>`. */
  method<const D extends MethodDefinition>(selector: string, definition: D): Method<C, D>;
  /** @internal */
  method(...args: Nobody): never;
  method(selector: string, definition: MethodDefinition): unknown {
    const owner = this.#names.join(", ");
    return new Member(`-[${owner} ${selector}]`, definition.arguments.map(argumentType), typeOf(definition.return), true,
      (types, result) => ObjcMember.ofProtocol(owner, selector, types, result)).function(definition.thread);
  }
  /**
   * An object that implements the protocol with functions, such as a delegate. A method that is optional and has no function is not there,
   * as Cocoa expects. Most delegates are not held by what calls them: keep the object as long as it is needed.
   */
  implement<const A extends ArgumentTypes, const R extends ResultTypes>(methods: Functions<A, R, []>): Implementation<C>;
  /** @internal */
  implement(...args: Nobody): never;
  implement(methods: unknown): unknown {
    const list = handled(methods), handler = inbox().implement(protocolsOf(this.#names), functionsOf(list));
    return new Implementation(handler.object()!, `id<${this.#names.join(", ")}>`, register(handler, list, "", false));
  }
}
export function protocol<const P extends string>(...names: readonly P[]): ObjcProtocol<`id<${P}>`>;
/** @internal */
export function protocol(...args: Nobody): never;
export function protocol(...names: readonly string[]): unknown {
  if (names.length === 0) bad("");
  return new ObjcProtocol(names);
}
function protocolsOf(names: readonly string[]): ObjcProtocols {
  const all = new ObjcProtocols();
  for (const name of names) {
    const found = NativeProtocol.find(name);
    if (found === undefined) throw new TypeError(`No library that is loaded uses the protocol ${name}, so its methods are not known here. Load its framework (objc.load). If it is, extend NSObject with functions for the methods instead: those are not compared with anything`);
    all.add(found);
  }
  return all;
}

/**
 * A C function that a framework exports, with the types of a method. It is looked up when it is called first. Nothing at run time knows its
 * signature: a wrong one breaks the program, as with `dlopen`. One with a variable number of arguments cannot be called, and neither can one that
 * takes over a reference to an argument.
 */
function exported<const D extends FunctionDefinition>(name: string, definition: D): StaticMethod<D>;
/** @internal */
function exported(...args: Nobody): never;
function exported(name: string, definition: FunctionDefinition): unknown {
  if (definition.arguments.includes("...")) throw new TypeError(`${name} cannot be called: it takes a variable number of arguments`);
  return new Member(name, definition.arguments.map(argumentType), typeOf(definition.return), false,
    (types, result) => ObjcMember.function(name, types, result, definition.owned === true)).function(definition.thread);
}
export { exported as function };

// ---- Objective-C calls the program

/** What the program and Objective-C are doing with each other. Every thread of the program has its own. */
class State {
  /** Errors of the program that are on their way as an `NSError`. They come out as they went in. */
  readonly passing: { readonly object: NativeObject; readonly error: unknown }[] = [];
  /** Calls, in either direction, that are not over. */
  open = 0;
  /** Those of them that this thread is in. */
  inside = 0;
  /** What a function threw that the innermost of them called. */
  failed: { readonly error: unknown } | undefined = undefined;
  /** What has functions, by the number that its calls come with. */
  readonly targets = new Map<number, Target>();
  /** Where the calls arrive. It is there once something has functions. */
  inbox: ObjcInbox | undefined = undefined;
  /** How many want the program to keep running. */
  keeping = 0;

  over(): void {
    if (--this.open === 0) this.passing.length = 0;
  }
  rethrow(): void {
    if (this.failed !== undefined) throw this.failed.error;
  }
}
const state = new State();

export interface ArgumentTypes { readonly [selector: string]: readonly AnyType[] }
export interface ResultTypes { readonly [selector: string]: AnyType }
export type Received<A extends readonly AnyType[]> = number extends A["length"] ? unknown[] :
  A extends readonly [infer T extends AnyType, ...infer Rest extends readonly AnyType[]] ? T extends "NSError**" ? Received<Rest> : [Value<T>, ...Received<Rest>] : [];
export type Answer<T extends AnyType> = T extends "void" ? void : Input<T>;
/**
 * Functions for methods, by their selectors. Objective-C can call them on any thread, and they always run on the thread of the program. When
 * it calls on that thread, because the program is inside a call, the function runs at once. Another thread waits for it.
 */
export type Functions<A extends ArgumentTypes, R extends ResultTypes, O extends unknown[]> = { readonly [K in keyof A]: {
  /** The types of the arguments of the method. */
  readonly arguments: A[K];
  /**
   * What it throws comes out of the call that the program is inside of, and Objective-C goes on with `otherwise`, else with zero. A method
   * with an `NSError**` gives the error to its caller instead.
   */
  call(...args: [...O, ...Received<A[K]>]): K extends keyof R ? Answer<R[K]> : never;
  /**
   * How many milliseconds another thread waits, 5000 without it. The program can be inside a call that waits for that very thread, and then
   * only this ends it. With 0 the method must be `void`, and its caller goes on at once.
   */
  readonly timeout?: number;
  /** The result for a caller that has waited as long as `timeout`. Without it that caller gets zero, so null or false. A warning is printed. */
  readonly otherwise?: K extends keyof R ? Answer<R[K]> : never;
} } & { readonly [K in keyof R]: { readonly return: R[K] } };

interface AnyFunction { readonly arguments: readonly AnyType[]; readonly return: AnyType; readonly timeout?: number; readonly otherwise?: unknown; call(...args: unknown[]): unknown }
/** The signature of a function and how long its callers wait. */
interface Handled {
  readonly name: string;
  readonly types: ObjcTypes;
  readonly parameters: readonly Type[];
  readonly returned: Type;
  readonly patience: number;
  readonly otherwise: unknown;
}
interface Bound { readonly handled: Handled; readonly call: AnyBlock }
function handle(name: string, parameters: readonly AnyType[], returned: AnyType, timeout = 5000, otherwise?: unknown): Handled {
  const types = parameters.map(argumentType), result = typeOf(returned);
  if (!(timeout >= 0 && timeout <= 0xffffffff)) throw new RangeError(`The timeout of ${name} must be a number of milliseconds`);
  if (timeout === 0 && result.code !== "v") throw new RangeError(`The timeout of ${name} must be more than 0: its caller waits for ${result.name}`);
  return { name, types: typesOf(types), parameters: types, returned: result, patience: timeout === 0 ? -1 : timeout, otherwise };
}
function handled(methods: unknown): Bound[] {
  const all = methods as { readonly [selector: string]: AnyFunction };
  return Object.keys(all).map(selector => {
    const f = all[selector]!;
    return { handled: handle(selector, f.arguments, f.return, f.timeout, f.otherwise), call: (...args) => f.call(...args) };
  });
}
function functionsOf(methods: readonly Bound[]): ObjcFunctions {
  const functions = new ObjcFunctions();
  for (const { handled: m } of methods) {
    const otherwise = new ObjcValues();
    if (m.otherwise !== undefined) write(otherwise, m.returned, m.otherwise, () => `The otherwise of ${m.name}`);
    functions.add(m.name, m.types, m.returned.native, m.patience, otherwise);
  }
  return functions;
}

interface Target {
  readonly methods: readonly Bound[];
  /** The class that is extended, whose functions get the object; "" for anything else */
  readonly parent: string;
  /** The program keeps running for it. */
  kept: boolean;
}
function inbox(): ObjcInbox { return state.inbox ??= ObjcInbox.open(receive); }
function keep(target: Target, kept: boolean): void {
  if (target.kept === kept) return;
  target.kept = kept;
  state.keeping += kept ? 1 : -1;
  if (state.keeping === (kept ? 1 : 0)) inbox().keepRunning(kept);
}
function register(handler: ObjcHandler, methods: readonly Bound[], parent: string, kept: boolean): Registration {
  const target: Target = { methods, parent, kept: false };
  state.targets.set(handler.id(), target);
  keep(target, kept);
  return new Registration(handler, target);
}
function makeBlock(of: Handled, call: AnyBlock, kept: boolean): { readonly object: NativeObject; readonly registration: Registration } {
  const methods = [{ handled: of, call }], handler = inbox().block(functionsOf(methods));
  return { object: handler.object()!, registration: register(handler, methods, "", kept) };
}
/** A block of Objective-C as a function. */
function functionOf(block: NativeObject, of: Handled): AnyBlock {
  const callable = ObjcCallable.of(of.types, of.returned.native), types = of.parameters.filter(t => t.code !== "!");
  return (...args) => {
    if (args.length !== types.length) throw new TypeError(`The block takes ${types.length} arguments, got ${args.length}`);
    const values = new ObjcValues(), after = writeArguments(values, types, args, "the block");
    return inside(values, () => { callable.call(block, values, receive); }, () => readResult(values, of.returned, after, () => "The result of the block"));
  };
}

/** Something arrived. */
function receive(ticket: number): void {
  const call = state.inbox?.take(ticket);
  if (call === undefined) return;
  const target = state.targets.get(call.id()), method = call.method();
  if (method < 0) {
    if (target !== undefined) keep(target, false);
    state.targets.delete(call.id());
    return;
  }
  const m = target?.methods[method];
  // closed after it was called and before it came here: the caller gets what it gets for no answer
  if (target === undefined || m === undefined) return call.throw(new ObjcValues());
  const { name, parameters, returned } = m.handled;
  state.open++;
  try {
    const values = call.values(), args: unknown[] = target.parent === "" ? [] : [new ObjcObject(values.object(), target.parent)], types = parameters.filter(t => t.code !== "!");
    const received = types.map((type, i) => read(values, type, () => `Argument ${i + 1} of ${name}`));
    args.push(...received);
    const result = m.call(...args), answer = new ObjcValues();
    if (returned.code !== "v") write(answer, returned, result, () => "The result of " + name);
    types.forEach((type, i) => {
      if (type.code !== "*") return;
      const { value } = received[i] as Cell<unknown>;
      // what was not set stays as it is
      if (value !== undefined) write(answer, type.of!, value, () => `The value of argument ${i + 1} of ${name}`);
      answer.putList(value === undefined ? 0 : 1);
    });
    call.answer(answer);
  } catch (error) {
    const answer = new ObjcValues();
    if (parameters.some(t => t.code === "!")) {
      const object = errorFor(error);
      state.passing.push({ object, error });
      answer.putObject(object);
      call.throw(answer);
      return;
    }
    call.throw(answer);
    // nobody else would hear of it
    if (state.inside === 0) throw error;
    state.failed ??= { error };
  } finally {
    state.over();
  }
}
/** The `NSError` for what a function threw. */
function errorFor(error: unknown): NativeObject {
  const values = new ObjcValues();
  writeError(values, error instanceof ObjcError ? error : new ObjcError("lith.ffi", 1, error instanceof Error ? `${error.name}: ${error.message}` : String(error)));
  return NativeObject.make(values, typeOf("NSError").native);
}

/** What has functions for Objective-C. It ends with `close` or `using`, or when nobody can call it any more. */
class Registration {
  readonly #handler: ObjcHandler;
  readonly #target: Target;
  constructor(handler: ObjcHandler, target: Target) {
    this.#handler = handler;
    this.#target = target;
  }
  keep(kept: boolean): void { keep(this.#target, kept); }
  end(): void {
    this.keep(false);
    this.#handler.close();
    state.targets.delete(this.#handler.id());
  }
}

/** An object that implements a protocol with functions of the program, or a block that is one. */
export class Implementation<C extends string> extends ObjcObject<C | "id"> {
  readonly #registration: Registration;
  /** @internal */
  constructor(native: NativeObject, type: string, registration: Registration) {
    super(native, type);
    this.#registration = registration;
  }
  /** The program keeps running to be called, until `unref` or `close`. Without this it ends when it has nothing else to do. */
  ref(): this { this.#registration.keep(true); return this; }
  unref(): this { this.#registration.keep(false); return this; }
  /** Objective-C gets zero when it still calls the object, and a warning is printed. */
  override close(): void {
    this.#registration.end();
    super.close();
  }
}
/**
 * A block for a function, where the function itself is not enough: one that `close` ends, or that does not keep the program running. It can be
 * given for every block of this type.
 */
export function block<const T extends BlockType>(type: T, call: (...args: Received<T["block"]>) => Answer<T["return"]>): Implementation<"id">;
/** @internal */
export function block(...args: Nobody): never;
export function block(type: BlockType, call: unknown): unknown {
  const { object, registration } = makeBlock(typeOf(type).block!, call as AnyBlock, false);
  return new Implementation(object, "id", registration);
}

/** A class that extends one of Objective-C with functions of the program. */
export class Extension<C extends string> extends ObjcClass<C> implements Disposable {
  readonly #registration: Registration;
  /** @internal */
  constructor(name: C, native: NativeClass, registration: Registration) {
    super(name, native);
    this.#registration = registration;
  }
  /** As `ref` of an `Implementation`. */
  ref(): this { this.#registration.keep(true); return this; }
  unref(): this { this.#registration.keep(false); return this; }
  /** The class and its objects stay. Objective-C gets zero when it calls a method that has a function, and a warning is printed. */
  close(): void { this.#registration.end(); }
  [Symbol.dispose](): void { this.close(); }
}

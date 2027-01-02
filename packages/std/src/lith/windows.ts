// What `winrt` and `wincom` of lith:ffi share: the types, values, objects and errors of Windows, calls, and objects that Windows calls.
//
// A type is a literal, written as in the documentation of Microsoft, and the types of TypeScript follow from it (`Value`, `Input`). The code
// here reads the same literal at run time: `write` and `read` are the only two places that know what a type means. Rust compares each
// value with its type, and a method of the Windows Runtime with what Windows says of it, before it is called.
//
// The last overload of a generic function takes `Nobody`, so no call means it (see dbus.ts). The calls are made in Rust (crates/lith-com-rt).
import {
  ComFunctions, ComInbox, ComInterface as NativeInterface, ComMember, ComObject as NativeObject, ComType, ComTypes, ComValues, type ComHandler,
} from "lith:internal:system";

// ---- Types

/** A struct by value, with the names of its fields and their order as in the documentation: `{ struct: "Windows.Graphics.SizeInt32", fields: { Width: "Int32", Height: "Int32" } }`. */
export interface StructType { readonly struct: string; readonly fields: { readonly [field: string]: AnyType } }
/** A delegate with the types of its arguments: `{ delegate: "Windows.System.Threading.WorkItemHandler", arguments: ["IAsyncAction"] }`. */
export interface DelegateType {
  readonly delegate: string;
  readonly arguments: readonly AnyType[];
  /** Without it, `"void"`. */
  readonly return?: AnyType;
  /** It can be null. */
  readonly nullable?: boolean;
  /** For a delegate that is a function of the program: see `FunctionOptions`. */
  readonly timeout?: number;
  readonly otherwise?: unknown;
}
/** A generic type whose arguments are no strings: `{ generic: "IVectorView", of: [{ struct: … }] }`. */
export interface GenericType { readonly generic: string; readonly of: readonly AnyType[] }
/** An array of what is no string: `{ array: { struct: … } }`. */
export interface ArrayType { readonly array: AnyType }
/**
 * With COM, a pointer to a value that the callee reads: `{ in: "Guid" }`. To the first item of an array: `{ in: "UInt8[]", size: 1 }`, where
 * `size` is the index of the argument that has the number of items.
 */
export interface InType { readonly in: AnyType; readonly size?: number }
/** A pointer to a value that the callee writes: `{ out: "Int32" }`. With COM also the room for an array: `{ out: "UInt8[]", size: 1 }`. */
export interface OutType { readonly out: AnyType; readonly size?: number }
/** An interface of COM, which `wincom.find` makes. */
export interface AnyInterface<C extends string = string, I extends string = string> { readonly iid: I; readonly of?: C }
export type AnyType = string | StructType | DelegateType | GenericType | ArrayType | InType | OutType | AnyInterface;

interface Plain {
  Boolean: boolean;
  Int8: number; UInt8: number; Int16: number; UInt16: number; Int32: number; UInt32: number; Single: number; Double: number;
  Int64: bigint; UInt64: bigint;
  Char16: string; String: string; Guid: string;
  DateTime: Date; TimeSpan: number; HResult: number; EventRegistrationToken: bigint;
  Point: { X: number; Y: number }; Size: { Width: number; Height: number }; Rect: { X: number; Y: number; Width: number; Height: number };
  BYTE: number; WORD: number; DWORD: number; UINT: number; ULONG: number; INT: number; LONG: number; HRESULT: number;
  LONGLONG: bigint; ULONGLONG: bigint; pointer: bigint; HWND: bigint;
  BOOL: boolean;
  PWSTR: string; PCWSTR: string; LPWSTR: string; LPCWSTR: string; BSTR: string;
  REFIID: string; REFCLSID: string; REFGUID: string;
  VARIANT: VariantValue; PROPVARIANT: VariantValue; REFPROPVARIANT: VariantValue;
}
/** What may also be given for one of these. */
interface Wider {
  Int64: bigint | number; UInt64: bigint | number; LONGLONG: bigint | number; ULONGLONG: bigint | number; EventRegistrationToken: bigint | number;
  pointer: bigint | Uint8Array;
  VARIANT: VariantInput; PROPVARIANT: VariantInput; REFPROPVARIANT: VariantInput;
  Object: WinrtObject<"Object"> | string | boolean;
  IUnknown: AnyObject;
}
/** What a VARIANT or a PROPVARIANT has. */
export type VariantValue = boolean | number | bigint | string | null | WinrtObject<"IUnknown">;
/** A number needs its type: `wincom.variant("UInt32", 5)`. */
export type VariantInput = boolean | string | null | Variant | AnyObject;
/** A `WinrtObject` of any type. */
export type AnyObject = WinrtObject<never>;
/** More arguments than any method has, so that an error of a call is not explained with this overload. */
export type Nobody = [never, never, never, never, never, never, never, never, never, never, never, never];
type Trim<T extends string> = T extends ` ${infer Of}` ? Trim<Of> : T;
type Count<T extends string, C extends string> = T extends `${string}${C}${infer Rest}` ? [0, ...Count<Rest, C>] : [];
/** The types of a list. A comma inside of `<…>` separates nothing. */
type Split<T extends string, Before extends string = ""> = T extends `${infer A},${infer Rest}`
  ? Count<`${Before}${A}`, "<"> extends Count<`${Before}${A}`, ">"> ? [Trim<`${Before}${A}`>, ...Split<Rest>] : Split<Rest, `${Before}${A},`>
  : [Trim<`${Before}${T}`>];

/**
 * What a value of a type is in TypeScript: `Value<"Double">` is `number`, `Value<"IVectorView<String>">` is `string[]`, and
 * `Value<"Windows.Foundation.Uri">` is `Instance<"Windows.Foundation.Uri">`. A type with `?` can also be null.
 */
export type Value<T extends AnyType> = string extends T ? unknown :
  T extends string ? OfText<T> :
  T extends AnyInterface<infer C> ? OrNull<T, WinrtObject<C | "IUnknown">> :
  T extends DelegateType ? OrNull<T, DelegateOf<T["arguments"], ReturnOf<T>>> :
  T extends StructType ? { -readonly [K in keyof T["fields"]]: Value<T["fields"][K]> } :
  T extends ArrayType ? Value<T["array"]>[] :
  T extends OutType ? T extends { readonly size: number } ? Value<T["out"]> : Cell<Value<T["out"]>> :
  T extends InType ? Value<T["in"]> | null :
  T extends GenericType ? OfGeneric<T["generic"], T["of"]> : never;
type OfText<T extends string> =
  T extends `${infer Of}?` ? OfText<Of> | null :
  T extends "UInt8[]" | "BYTE[]" ? Uint8Array : T extends `${infer Of}[]` ? OfText<Of>[] :
  T extends `enum ${string}` ? number :
  T extends `${infer Name}<${infer Of}>` ? OfGeneric<Name, Split<Of>, T> :
  T extends keyof Plain ? Plain[T] : T extends "IUnknown" ? WinrtObject<"IUnknown"> : Instance<T>;
type OfGeneric<N extends string, A extends readonly AnyType[], Name extends string = N> =
  A extends readonly [infer T extends AnyType] ?
    N extends "IIterable" | "IVectorView" ? Value<T>[] : N extends "IReference" ? Value<T> | null :
    N extends "EventHandler" ? (sender: Instance<"Object"> | null, args: Value<T>) => void :
    N extends "VectorChangedEventHandler" ? T extends string ? (sender: Instance<`IObservableVector<${T}>`>, args: Instance<"IVectorChangedEventArgs">) => void : never : Instance<Name> :
  A extends readonly [infer K extends AnyType, infer V extends AnyType] ?
    N extends "IMapView" ? Map<Value<K>, Value<V>> : N extends "IKeyValuePair" ? [Value<K>, Value<V>] :
    N extends "TypedEventHandler" ? (sender: Value<K>, args: Value<V>) => void :
    N extends "MapChangedEventHandler" ? K extends string ? V extends string ? (sender: Instance<`IObservableMap<${K}, ${V}>`>, args: Instance<`IMapChangedEventArgs<${K}>`>) => void : never : never : Instance<Name> :
  Instance<Name>;
type OrNull<T, V> = T extends { readonly nullable: true } ? V | null : V;
type ReturnOf<T> = T extends { readonly return: infer R extends AnyType } ? R : "void";
type DelegateOf<A extends readonly AnyType[], R extends AnyType> = (...args: Arguments<A>) => R extends "void" ? void : Value<R>;

/**
 * What may be given for a value of a type: an integer of 64 bits also as a number, a collection also read-only, and for `Object` also a
 * string or a boolean.
 */
export type Input<T extends AnyType> = string extends T ? unknown :
  T extends string ? FromText<T> :
  T extends AnyInterface<string, infer I> ? OrNull<T, WinrtObject<I>> :
  T extends DelegateType ? OrNull<T, ((...args: Received<T["arguments"]>) => Answer<ReturnOf<T>>) | WinrtObject<T["delegate"]>> :
  T extends StructType ? { readonly [K in keyof T["fields"]]: Input<T["fields"][K]> } :
  T extends ArrayType ? Input<T["array"]>[] :
  T extends OutType ? T extends { readonly size: number } ? Value<T["out"]> : Cell<Value<T["out"]>> | null :
  T extends InType ? (T["in"] extends "UInt8[]" | "BYTE[]" ? Uint8Array : T["in"] extends ArrayType ? readonly Input<T["in"]["array"]>[] : Input<T["in"]>) | null :
  T extends GenericType ? FromGeneric<T["generic"], T["of"]> : never;
type FromText<T extends string> =
  T extends `${infer Of}?` ? FromText<Of> | null :
  T extends "UInt8[]" | "BYTE[]" ? Uint8Array : T extends `${infer Of}[]` ? FromText<Of>[] :
  T extends `enum ${string}` ? number :
  T extends `${infer Name}<${infer Of}>` ? FromGeneric<Name, Split<Of>, T> :
  T extends keyof Wider ? Wider[T] : T extends keyof Plain ? Plain[T] : WinrtObject<T>;
type FromGeneric<N extends string, A extends readonly AnyType[], Name extends string = N> =
  A extends readonly [infer T extends AnyType] ?
    N extends "IIterable" | "IVectorView" | "IVector" ? readonly Input<T>[] | WinrtObject<Name> : N extends "IReference" ? Input<T> | null :
    OfGeneric<N, A, Name> extends (...args: infer P) => void ? ((...args: P) => void) | WinrtObject<Name> : WinrtObject<Name> :
  A extends readonly [infer K extends AnyType, infer V extends AnyType] ?
    N extends "IMapView" | "IMap" ? ReadonlyMap<Input<K>, Input<V>> | WinrtObject<Name> : N extends "IKeyValuePair" ? readonly [Input<K>, Input<V>] | WinrtObject<Name> :
    OfGeneric<N, A, Name> extends (...args: infer P) => void ? ((...args: P) => void) | WinrtObject<Name> : WinrtObject<Name> :
  WinrtObject<Name>;
/** The place of one value that is written: make one with `{ value: undefined }`, or with the value that the callee should find. */
export interface Cell<T> { value: T | undefined }

/** What a function gives for a result of this type. An operation becomes a promise of its result. */
export type Result<T extends AnyType> = T extends "void" ? void : T extends "IAsyncAction" | `IAsyncActionWithProgress<${string}>` ? Promise<void> :
  T extends `IAsyncOperation<${infer Of}>` ? Promise<OfText<Of>> : T extends `IAsyncOperationWithProgress<${infer Of}>` ? Promise<OfText<Split<Of>[0]>> :
  T extends { readonly generic: "IAsyncOperation" | "IAsyncOperationWithProgress"; readonly of: readonly [infer Of extends AnyType, ...unknown[]] } ? Promise<Value<Of>> : Value<T>;
export type Arguments<A extends readonly AnyType[]> = number extends A["length"] ? unknown[] :
  A extends readonly [infer T extends AnyType, ...infer Rest extends readonly AnyType[]] ? [Input<T>, ...Arguments<Rest>] : [];
export type Received<A extends readonly AnyType[]> = number extends A["length"] ? unknown[] :
  A extends readonly [infer T extends AnyType, ...infer Rest extends readonly AnyType[]] ? [Value<T>, ...Received<Rest>] : [];
export type Answer<T extends AnyType> = T extends "void" ? void : Input<T>;
/** What a call of a method that returns an operation takes after its arguments. */
export interface AsyncOptions<P = never> {
  /** Cancels the operation. */
  readonly signal?: AbortSignal;
  readonly progress?: (progress: P) => void;
}
type More<T> = T extends `IAsyncActionWithProgress<${infer P}>` ? [options?: AsyncOptions<OfText<P>>] :
  T extends `IAsyncOperationWithProgress<${infer Of}>` ? [options?: AsyncOptions<Split<Of> extends [string, infer P extends string] ? OfText<P> : never>] :
  T extends "IAsyncAction" | `IAsyncOperation<${string}>` | { readonly generic: "IAsyncOperation" } ? [options?: AsyncOptions] : [];
/** An object of a class of the Windows Runtime. */
export type Instance<C extends string> = WinrtObject<C | "Object">;

/**
 * Where a call runs. Without it, on the thread of the program, which waits. `"pool"`: on a thread of its own, for a call that can take
 * long. `"main"`: on a thread with a message loop, which some objects need, as their documentation says with "STA". With either, the
 * function returns a promise.
 */
export type Thread = "pool" | "main";
export interface ThreadOption { readonly thread?: Thread }
export interface MethodDefinition extends ThreadOption {
  /** The type of each argument. */
  readonly arguments: readonly AnyType[];
  /** The type of the result, or `"void"`. */
  readonly return: AnyType;
}
export type Returned<D, R> = D extends { readonly thread: Thread } ? Promise<Awaited<R>> : R;
export type Method<C extends string, D extends MethodDefinition> = (object: WinrtObject<C>, ...args: [...Arguments<D["arguments"]>, ...More<D["return"]>]) => Returned<D, Result<D["return"]>>;
export type StaticMethod<D extends MethodDefinition> = (...args: [...Arguments<D["arguments"]>, ...More<D["return"]>]) => Returned<D, Result<D["return"]>>;

// ---- What a type means at run time

/** @internal */
export interface Type {
  /** As it was written, without the `?` at the end */
  readonly name: string;
  readonly nullable: boolean;
  /** What makes it one that can be null, where that is not a `?` */
  readonly orNull?: string;
  /**
   * `v` void, `b` a boolean, `i` an integer below 64 bits, `f` a float, `q` and `Q` 64 bits with and without a sign, `c` one UTF-16 unit, `s` a text, `g` a GUID,
   * `^` an address, `V` and `P` the two variants, `@` an object, `[` an array, `<` a collection, `{` a map, `l` and `m` the same when it is the object itself
   * that comes, `:` a pair, `r` a value or null, `(` a struct, `D` `T` `t` `h` the structs that are a date, a time, a token and an HRESULT, `?` a delegate, `~` an
   * operation, `*` a pointer that is written, `&` one that is read
   */
  readonly code: string;
  readonly native: ComType;
  /** The type of the elements, of the keys, of the result of an operation, or of what a pointer leads to */
  readonly of?: Type;
  /** The type of the values of a map, or of the progress of an operation */
  readonly to?: Type;
  readonly fields?: readonly (readonly [string, Type])[];
  /** The smallest and the largest integer */
  readonly range?: readonly [number, number];
  readonly call?: Handled;
}
/** The number of a scalar (`Scalar` in Rust), or -1. */
function scalarOf(name: string): number {
  switch (name) {
    case "Boolean": return 0;
    case "Int8": return 1;
    case "UInt8": case "BYTE": return 2;
    case "Int16": return 3;
    case "UInt16": case "WORD": return 4;
    case "Int32": case "INT": case "LONG": return 5;
    case "UInt32": case "DWORD": case "UINT": case "ULONG": return 6;
    case "Int64": case "LONGLONG": return 7;
    case "UInt64": case "ULONGLONG": return 8;
    case "Single": return 9;
    case "Double": return 10;
    case "Char16": return 11;
    default: return -1;
  }
}
/** The number of a type that has one (`ComType.plain` in Rust), and its code. */
function plainOf(name: string): readonly [number, string] | undefined {
  switch (name) {
    case "void": return [0, "v"];
    case "String": return [1, "s"];
    case "Guid": return [2, "g"];
    case "Object": return [3, "@"];
    case "IUnknown": return [4, "@"];
    case "BOOL": return [5, "b"];
    case "HRESULT": return [6, "i"];
    case "PWSTR": case "LPWSTR": return [7, "s"];
    case "PCWSTR": case "LPCWSTR": return [8, "s"];
    case "BSTR": return [9, "s"];
    case "pointer": case "HWND": return [10, "^"];
    case "VARIANT": return [11, "V"];
    case "PROPVARIANT": return [12, "P"];
    default: return undefined;
  }
}
/** The structs that have a name here, and the code of those that are one value. */
function structOf(name: string): readonly [StructType, string] | undefined {
  const of = (code: string, fields: StructType["fields"]): readonly [StructType, string] => [{ struct: "Windows.Foundation." + name, fields }, code];
  switch (name) {
    case "DateTime": return of("D", { UniversalTime: "Int64" });
    case "TimeSpan": return of("T", { Duration: "Int64" });
    case "EventRegistrationToken": return of("t", { Value: "Int64" });
    case "HResult": return of("h", { Value: "Int32" });
    case "Point": return of("(", { X: "Single", Y: "Single" });
    case "Size": return of("(", { Width: "Single", Height: "Single" });
    case "Rect": return of("(", { X: "Single", Y: "Single", Width: "Single", Height: "Single" });
    default: return undefined;
  }
}
/** The full name of what has a short one here (`short` in Rust). */
function fullName(name: string): string {
  switch (name) {
    case "IIterable": case "IIterator": case "IVector": case "IVectorView": case "IMap": case "IMapView": case "IKeyValuePair": case "IObservableVector": case "IObservableMap":
    case "IVectorChangedEventArgs": case "IMapChangedEventArgs": case "VectorChangedEventHandler": case "MapChangedEventHandler": return "Windows.Foundation.Collections." + name;
    case "IReference": case "IReferenceArray": case "IAsyncAction": case "IAsyncActionWithProgress": case "IAsyncOperation": case "IAsyncOperationWithProgress":
    case "TypedEventHandler": case "EventHandler": return "Windows.Foundation." + name;
    default: return name;
  }
}
function bad(text: string): never {
  throw new TypeError(`"${text}" is not a type as it is written here: "Int32", "String", "Windows.Foundation.Uri", "enum Windows.System.Power.BatteryStatus", "IVectorView<String>", "UInt8[]", and "Windows.Foundation.Uri?" for one that can be null`);
}
const NAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;
/** The name of a class or an interface. One of the documentation that has a short name here has only that one. */
function named(name: string): string {
  const full = fullName(name), last = name.slice(name.lastIndexOf(".") + 1);
  if (!NAME.test(name)) bad(name);
  if (full === name && !name.includes(".")) throw new TypeError(`"${name}" is no type that has a short name. Write the whole name, such as "Windows.Foundation.Uri"`);
  if (full === name && (name === fullName(last) || name === "Windows.Foundation." + last && structOf(last) !== undefined)) throw new TypeError(`"${name}" is written "${last}" here`);
  return full;
}
/** The types of a list. */
function split(text: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(text.slice(from).trim());
  return out;
}
const INT32 = 2 ** 31;
/** @internal */
export function typeOf(type: AnyType): Type {
  if (typeof type !== "string") return shapeOf(type);
  const nullable = type.endsWith("?"), name = nullable ? type.slice(0, -1) : type, of = textType(name);
  if (!nullable || of.nullable) return of;
  if (!"@lm<{:?".includes(of.code) && !(of.code === "s" && name !== "String")) throw new TypeError(`"${name}" cannot be null${"vV*&".includes(of.code) ? "" : `: "IReference<${name}>" can`}`);
  return { ...of, nullable };
}
function textType(name: string): Type {
  const scalar = scalarOf(name), plain = plainOf(name), struct = structOf(name), nullable = false;
  if (scalar >= 0) {
    const native = ComType.scalar(scalar);
    if (scalar === 0) return { name, nullable, code: "b", native };
    if (scalar === 11) return { name, nullable, code: "c", native };
    if (scalar >= 9) return { name, nullable, code: "f", native };
    if (scalar >= 7) return { name, nullable, code: scalar === 7 ? "q" : "Q", native };
    const bits = 8 << (scalar - 1 >> 1), signed = scalar % 2 === 1;
    return { name, nullable, code: "i", native, range: signed ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1] };
  }
  if (plain !== undefined) return { name, nullable, code: plain[1], native: ComType.plain(plain[0]), ...name === "HRESULT" ? { range: [-INT32, INT32 - 1] } : {} };
  if (struct !== undefined) return { ...structType(struct[0]), name, code: struct[1] };
  switch (name) {
    case "REFIID": case "REFCLSID": case "REFGUID": return pointerType({ in: "Guid" }, name);
    case "REFPROPVARIANT": return pointerType({ in: "PROPVARIANT" }, name);
  }
  if (name.endsWith("[]")) return arrayType(typeOf(name.slice(0, -2)), name);
  if (name.startsWith("enum ")) {
    const own = name.slice(5);
    if (!NAME.test(own)) bad(name);
    // those that are flags have no sign, and Rust knows which
    return { name, nullable, code: "i", native: ComType.enumeration(own), range: [-INT32, 2 * INT32 - 1] };
  }
  const generic = /^([\w.]+)<(.+)>$/.exec(name);
  if (generic !== null) return genericType(generic[1]!, split(generic[2]!), name);
  const full = named(name), native = ComType.named(full);
  return { name, nullable, code: name === "IAsyncAction" ? "~" : "@", native };
}
function genericType(name: string, of: readonly AnyType[], written: string): Type {
  const types = of.map(valueType), full = named(name), native = ComType.generic(full, typesOf(types)), [first, second] = types, plain = { name: written, nullable: false, native };
  const handler = (args: readonly AnyType[]): Type => shapeOf({ delegate: written, arguments: args }, native);
  const wants = (count: number): void => { if (types.length !== count) throw new TypeError(`"${name}" has ${count} type argument${count > 1 ? "s" : ""}, and not ${types.length}: "${written}"`); };
  switch (name) {
    case "IIterable": case "IVectorView": case "IVector": wants(1); return { ...plain, code: name === "IVector" ? "l" : "<", of: first! };
    case "IMap": case "IMapView": wants(2); return { ...plain, code: name === "IMap" ? "m" : "{", of: first!, to: second! };
    case "IKeyValuePair": wants(2); return { ...plain, code: ":", of: first!, to: second! };
    case "IReference": wants(1); return { ...plain, code: "r", nullable: true, of: first! };
    case "IAsyncOperation": wants(1); return { ...plain, code: "~", of: first! };
    case "IAsyncActionWithProgress": wants(1); return { ...plain, code: "~", to: first! };
    case "IAsyncOperationWithProgress": wants(2); return { ...plain, code: "~", of: first!, to: second! };
    case "TypedEventHandler": wants(2); return handler(of);
    case "EventHandler": wants(1); return handler(["Object?", ...of]);
    case "MapChangedEventHandler": wants(2); return handler([{ generic: "IObservableMap", of }, { generic: "IMapChangedEventArgs", of: [of[0]!] }]);
    case "VectorChangedEventHandler": wants(1); return handler([{ generic: "IObservableVector", of }, "Windows.Foundation.Collections.IVectorChangedEventArgs"]);
    default: return { ...plain, code: "@" };
  }
}
function arrayType(of: Type, name: string): Type { return { name, nullable: false, code: "[", native: ComType.array(isValue(of).native), of }; }
function pointerType(type: InType | OutType, name: string): Type {
  const out = "out" in type, of = valueType(out ? type.out : type.in), size = type.size ?? -1, native = ComType.pointer(of.native, out, size);
  // an array that is filled is the value itself
  if (out && of.code === "[" && size >= 0) return { ...of, native };
  return { name, nullable: true, code: out ? "*" : "&", native, of };
}
function structType(type: StructType): Type {
  const types = new ComTypes(), fields = Object.keys(type.fields).map((name): readonly [string, Type] => [name, valueType(type.fields[name]!)]);
  for (const [name, field] of fields) types.add(name, field.native);
  if (fields.length === 0) throw new TypeError("A struct needs the types of its fields");
  return { name: type.struct, nullable: false, code: "(", native: ComType.structure(type.struct, types), fields };
}
function shapeOf(type: Exclude<AnyType, string>, generic?: ComType): Type {
  if (isInterface(type)) return { name: type.label, nullable: type.nullable, orNull: ".orNull", code: "@", native: ComType.interface(WincomInterface.nativeOf(type)) };
  if ("struct" in type) return structType(type);
  if ("array" in type) return arrayType(typeOf(type.array), "an array");
  if ("generic" in type) return genericType(type.generic, type.of, `${type.generic}<${type.of.map(t => typeOf(t).name).join(", ")}>`);
  if ("in" in type || "out" in type) return pointerType(type, "in" in type ? "a value" : "a cell");
  if (!("delegate" in type)) return bad(String(type));
  const call = handle(type.delegate, type.arguments, type.return ?? "void", type), parsed = /^([\w.]+)<(.+)>$/.exec(type.delegate);
  const native = generic ?? (parsed === null ? ComType.named(named(type.delegate)) : ComType.generic(named(parsed[1]!), typesOf(split(parsed[2]!).map(valueType))));
  return { name: `a function or a ${type.delegate}`, nullable: type.nullable === true, code: "?", native: ComType.delegate(native, call.types, call.returned.native), call };
}
/** @internal The type of a value, so not `void`. */
export function valueType(type: AnyType): Type { return isValue(typeOf(type)); }
function isValue(of: Type): Type {
  if (of.code === "v") throw new TypeError(`"${of.name}" is not the type of a value`);
  return of;
}
/** @internal */
export function typesOf(types: readonly Type[]): ComTypes {
  const all = new ComTypes();
  for (const t of types) all.add("", t.native);
  return all;
}

// ---- Values

const INT64 = 1n << 63n;
/** An integer, if `value` is one: a bigint, or a number that is exact. */
function longOf(value: unknown): bigint | undefined {
  const long = typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0) ? BigInt(value) : value;
  return typeof long === "bigint" ? long : undefined;
}
// `instanceof` alone gives the type argument `any`, which is no type here.
const isObject = (value: unknown): value is WinrtObject => value instanceof WinrtObject;
const isInterface = (value: unknown): value is WincomInterface<string> => value instanceof WincomInterface;
const isMap = (value: unknown): value is ReadonlyMap<unknown, unknown> => value instanceof Map;
const isCell = (value: unknown): value is Cell<unknown> => typeof value === "object" && value !== null && "value" in value;
const isObjectType = (type: Type): boolean => "@lm<{:r~".includes(type.code);
type AnyFunctionOf = (...args: unknown[]) => unknown;
/** Milliseconds from 1601, where the time of Windows starts, to 1970. */
const EPOCH = 11644473600000;

/** @internal Puts `value` into `out` as a `type`. */
export function write(out: ComValues, type: Type, value: unknown, what: () => string): void {
  if (value === null && type.nullable) return type.code === "*" ? out.putList(0) : out.putNull();
  if (isObject(value) && (isObjectType(type) || type.code === "?")) return out.putObject(WinrtObject.nativeOf(value));
  const one = (put: () => void): void => { put(); out.putList(1); };
  switch (type.code) {
    case "b":
      if (typeof value === "boolean") return out.putBoolean(value);
      break;
    case "i": case "h": {
      const [least, most] = type.range ?? [-INT32, INT32 - 1] as const;
      // -0 is no integer
      if (typeof value !== "number" || !Number.isInteger(value) || value < least || value > most || Object.is(value, -0)) break;
      return type.code === "i" ? out.putNumber(value) : one(() => { out.putNumber(value); });
    }
    case "f":
      if (typeof value === "number") return out.putNumber(value);
      break;
    case "q": case "t": {
      const long = longOf(value);
      if (long === undefined || long < -INT64 || long >= INT64) break;
      return type.code === "q" ? out.putLong(long) : one(() => { out.putLong(long); });
    }
    case "Q": {
      const long = longOf(value);
      if (long !== undefined && long >= 0n && long < 2n * INT64) return out.putLong(BigInt.asIntN(64, long));
      break;
    }
    case "D":
      if (value instanceof Date && !Number.isNaN(value.getTime())) return one(() => { out.putLong((BigInt(value.getTime()) + BigInt(EPOCH)) * 10000n); });
      break;
    case "T":
      if (typeof value === "number" && Math.abs(value) < 9e14) return one(() => { out.putLong(BigInt(Math.round(value * 10000))); });
      break;
    case "^":
      if (typeof value === "bigint" && value >= 0n && value < 2n * INT64) return out.putLong(BigInt.asIntN(64, value));
      if (value instanceof Uint8Array) return out.putBytes(value);
      break;
    case "c": case "s": case "g":
      if (typeof value === "string" && (type.code !== "c" || value.length === 1)) return out.putText(value);
      break;
    case "V": case "P":
      if (writeVariant(out, value, type.code === "P")) return;
      break;
    case "@":
      if (type.name !== "Object") break;
      if (typeof value === "string") return out.putText(value);
      if (typeof value === "boolean") return out.putBoolean(value);
      break;
    case "[":
      if (value instanceof Uint8Array && type.of!.range?.[1] === 255) return out.putBytes(value);
      if (Array.isArray(value) && type.of!.range?.[1] !== 255) return writeItems(out, value, type.of!, what);
      break;
    case "<": case "l":
      if (Array.isArray(value)) return writeItems(out, value, type.of!, what);
      break;
    case "{": case "m":
      if (isMap(value)) {
        for (const [key, item] of value) writePair(out, type, key, item, what);
        return out.putList(value.size);
      }
      break;
    case ":":
      if (Array.isArray(value) && value.length === 2) return writePair(out, type, value[0], value[1], what);
      break;
    case "r": return write(out, type.of!, value, what);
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
        const made = makeDelegate(type, value as AnyFunctionOf, true);
        out.putObject(made.object);
        return made.object.close();
      }
      break;
    case "&": return write(out, type.of!, value, what);
    case "*":
      if (isCell(value)) {
        if (value.value !== undefined) write(out, type.of!, value.value, () => `The value of ${lower(what())}`);
        return out.putList(value.value === undefined ? 0 : 1);
      }
  }
  throw new TypeError(`${what()} must be ${type.name}${value === null && !type.nullable ? `, and not null${isObjectType(type) ? `: ${orNull(type)} takes null` : ""}` : ""}`);
}
function writeItems(out: ComValues, items: readonly unknown[], of: Type, what: () => string): void {
  items.forEach((item, i) => { write(out, of, item, () => `Element ${i} of ${lower(what())}`); });
  out.putList(items.length);
}
function writePair(out: ComValues, type: Type, key: unknown, value: unknown, what: () => string): void {
  write(out, type.of!, key, () => `A key of ${lower(what())}`);
  write(out, type.to!, value, () => `The value of ${String(key)} of ${lower(what())}`);
  out.putList(2);
}
const orNull = (type: Type): string => type.orNull === undefined ? `"${type.name}?"` : type.name + type.orNull;
/** @internal */
export const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** @internal The next value of `from`, which Rust made for a `type`. */
export function read(from: ComValues, type: Type, what: () => string): unknown {
  if (type.code === "v") return undefined;
  if (from.takeNull()) {
    // a pointer that leads nowhere: what the function writes goes nowhere too
    if (type.code === "*") return { value: undefined };
    if (type.nullable || type.code === "V" || type.code === "P") return null;
    throw new TypeError(`${what()} is null: its type has to say so${type.code === "?" ? " with nullable: true" : `, as ${orNull(type)}`}`);
  }
  switch (type.code) {
    case "b": return from.boolean();
    case "i": case "f": return from.number();
    case "q": return from.long();
    case "Q": case "^": return BigInt.asUintN(64, from.long());
    case "c": case "s": case "g": return from.text();
    case "V": case "P": return readVariant(from);
    case "@": case "~": case "l": case "m": return new WinrtObject(from.object(), type.name);
    case "[":
      // the room for so many items that a function fills
      if (from.kind() === 2) return roomFor(from.number(), type.of!);
      return from.kind() === 5 ? from.bytes() : readItems(from, type.of!, what);
    case "<": return readItems(from, type.of!, what);
    case "{": {
      const count = from.list(), map = new Map<unknown, unknown>();
      for (let i = 0; i < count; i++) {
        const [key, value] = readPair(from, type, what);
        map.set(key, value);
      }
      return map;
    }
    case ":": return readPair(from, type, what);
    case "r": case "&": return read(from, type.of!, what);
    case "(": {
      const out: { [field: string]: unknown } = {};
      from.list();
      for (const [name, field] of type.fields!) out[name] = read(from, field, () => `${what()}, ${name},`);
      return out;
    }
    case "D": from.list(); return new Date(Number(from.long() / 10000n) - EPOCH);
    case "T": from.list(); return Number(from.long()) / 10000;
    case "t": from.list(); return from.long();
    case "h": from.list(); return from.number();
    case "?": return functionOf(from.object(), type);
    case "*": {
      const cell: Cell<unknown> = { value: undefined };
      if (from.list() > 0) cell.value = read(from, type.of!, what);
      return cell;
    }
    default: throw new TypeError(`${what()} is no value`);
  }
}
function readItems(from: ComValues, of: Type, what: () => string): unknown[] {
  const count = from.list(), items: unknown[] = [];
  for (let i = 0; i < count; i++) items.push(read(from, of, () => `Element ${i} of ${lower(what())}`));
  return items;
}
function readPair(from: ComValues, type: Type, what: () => string): [unknown, unknown] {
  from.list();
  const key = read(from, type.of!, () => `A key of ${lower(what())}`);
  return [key, read(from, type.to!, () => `The value of ${String(key)} of ${lower(what())}`)];
}
function roomFor(count: number, of: Type): unknown {
  if (of.range?.[1] === 255) return new Uint8Array(count);
  const empty = of.code === "b" ? false : of.code === "i" || of.code === "f" ? 0 : of.code === "q" || of.code === "Q" ? 0n : of.code === "s" ? "" : null;
  if (empty === null && !of.nullable) throw new TypeError(`An array of ${of.name} cannot be filled here: "${of.name}?" can`);
  return Array.from({ length: count }, () => empty);
}

/** A value with its type, for a VARIANT or a PROPVARIANT. */
export class Variant {
  readonly type: string;
  readonly value: unknown;
  /** @internal */
  constructor(type: string, value: unknown) {
    this.type = type;
    this.value = value;
  }
}
/** The number that a VARIANT has for a type. */
function variantOf(type: string): number {
  switch (type) {
    case "Boolean": case "BOOL": return 11;
    case "Int8": return 16;
    case "UInt8": case "BYTE": return 17;
    case "Int16": return 2;
    case "UInt16": case "WORD": return 18;
    case "Int32": case "INT": case "LONG": return 3;
    case "UInt32": case "DWORD": case "UINT": case "ULONG": return 19;
    case "Int64": case "LONGLONG": return 20;
    case "UInt64": case "ULONGLONG": return 21;
    case "Single": return 4;
    case "Double": return 5;
    case "BSTR": return 8;
    case "PWSTR": case "LPWSTR": return 31;
    case "Guid": return 72;
    default: throw new TypeError(`A variant cannot have a value of the type "${type}"`);
  }
}
function writeVariant(out: ComValues, value: unknown, property: boolean): boolean {
  const put = (number: number, item: () => void): boolean => {
    out.putNumber(number);
    item();
    out.putList(2);
    return true;
  };
  if (value === null) {
    out.putNumber(0);
    out.putList(1);
    return true;
  }
  if (typeof value === "boolean") return put(11, () => { out.putBoolean(value); });
  if (typeof value === "string") return put(property ? 31 : 8, () => { out.putText(value); });
  if (isObject(value)) return put(13, () => { out.putObject(WinrtObject.nativeOf(value)); });
  if (!(value instanceof Variant)) return false;
  return put(variantOf(value.type), () => { write(out, valueType(value.type), value.value, () => "The value of a variant"); });
}
function readVariant(from: ComValues): unknown {
  switch (from.kind()) {
    case 1: return from.boolean();
    case 2: return from.number();
    case 3: return from.long();
    case 4: return from.text();
    case 6: return new WinrtObject(from.object(), "IUnknown");
    default:
      from.list();
      return BigInt.asUintN(64, from.long());
  }
}

// ---- Errors

/** A call that failed. Throw one in a function of the program, and its caller gets the HRESULT and the message. */
export class WinrtError extends Error {
  override readonly name: string = "WinrtError";
  /** As it is written in the documentation: `0x80070002`, without a sign. */
  readonly hresult: number;
  constructor(hresult: number, message = "") {
    super(message);
    this.hresult = hresult >>> 0;
  }
}
/** The same for an interface of COM. */
export class WincomError extends WinrtError { override readonly name: string = "WincomError"; }

/** What a call threw, of which `values` has the HRESULT and the text. */
function thrown(values: ComValues, com: boolean): unknown {
  const code = values.number() >>> 0, text = values.text(), known = state.passing.find(p => p.code === code && (p.own || p.text === text));
  if (known !== undefined) return known.error;
  const message = text !== "" ? text : `The call failed with the HRESULT 0x${code.toString(16).padStart(8, "0")}`;
  return com ? new WincomError(code, message) : new WinrtError(code, message);
}
/** The HRESULT for what a function threw. An error that is none of ours gets a number of its own, by which it is found again. */
function codeOf(error: unknown): { readonly code: number; readonly text: string } {
  if (error instanceof WinrtError && error.hresult >= 0x80000000) {
    state.passing.push({ code: error.hresult, text: error.message, own: false, error });
    return { code: error.hresult, text: error.message };
  }
  state.errors = state.errors + 1 & 0xffff;
  // the bit for numbers that are not Microsoft's
  const code = (0xa04c0000 | state.errors) >>> 0, text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  state.passing.push({ code, text, own: true, error });
  return { code, text };
}

// ---- Objects

/**
 * An object of Windows. `C` is every class and interface that the program knows it to be. The program holds it until `close` or `using`, or
 * until this one is collected; Windows can hold it longer. A class of generated code extends this one.
 */
export class WinrtObject<C extends string = "Object"> implements Disposable {
  readonly #native: NativeObject;
  /** The type it was declared with; the class of the object can be another one. */
  readonly type: string;
  /** Never set. It makes an object of several types one of each of them. */
  readonly is?: (type: C) => void;

  /** The same object as one of a class that extends this one: `close` closes both. What it is not, the calls refuse. */
  constructor(object: AnyObject);
  /** @internal */
  constructor(native: NativeObject, type: string);
  constructor(from: AnyObject | NativeObject, type = "") {
    if (from instanceof WinrtObject) {
      this.#native = from.#native;
      this.type = from.type;
    } else {
      this.#native = from as NativeObject;
      this.type = type;
    }
  }
  /** @internal */
  static nativeOf(object: { readonly type: string }): NativeObject { return (object as WinrtObject).#native; }

  /** The name of its class, or "" when it does not say, as with every object of COM. */
  get className(): string { return this.#native.className(); }
  /** Its address, for a function of `dlopen`. The object lives there as long as the program or somebody else holds it. `as` gives that of one interface. */
  get pointer(): bigint { return this.#native.address(); }
  /**
   * The object as another type, or a `TypeError` when it is none: `as("Windows.Foundation.IClosable")` for a class or an interface that it
   * has, and `as("String")` or `as("IVectorView<String>")` for the value that it stands for, which is a copy. An object that
   * belongs to the thread with a message loop needs `{ thread: "main" }`, and then this is a promise.
   */
  as<const T extends string | GenericType | AnyInterface, const D extends ThreadOption = {}>(type: T, options?: D): Returned<D, Value<T>>;
  /** @internal */
  as(...args: Nobody): never;
  as(type: AnyType, options?: ThreadOption): unknown {
    const to = valueType(type);
    if ("[*&?VP^".includes(to.code)) throw new TypeError(`No object stands for ${to.name}`);
    const thread = options?.thread, get = (values: ComValues): unknown => {
      if (values.failed()) throw thrown(values, false);
      return read(values, to, () => "The object");
    };
    if (thread !== undefined) return open(async () => get(await this.#native.convertElsewhere(to.native, thread === "main")));
    const values = new ComValues();
    return inside(() => { this.#native.convert(to.native, values, receive); }, () => get(values));
  }
  /** Whether both are the same object. */
  isSame(other: AnyObject): boolean { return this.#native.isSame(WinrtObject.nativeOf(other)); }
  /** What its own `ToString` gives, or the name of its class. */
  toString(): string {
    const values = new ComValues();
    inside(() => { this.#native.text(values, receive); }, () => undefined);
    if (values.failed()) throw thrown(values, false);
    return values.takeNull() || values.kind() === 0 ? `[object ${this.#native.className() || this.type}]` : values.text();
  }
  /** The object cannot be used here any more. This does not call its own `Close`. */
  close(): void { this.#native.close(); }
  [Symbol.dispose](): void { this.close(); }
}

/** A new object for a value, where the object itself is wanted: `box("Int32", 5)`. */
export function box<const T extends string | GenericType | StructType>(type: T, value: Input<T>): Instance<T extends string ? T : "Object">;
/** @internal */
export function box(...args: Nobody): never;
export function box(type: AnyType, value: unknown): unknown {
  const of = valueType(type), values = new ComValues();
  if (of.nullable || "[*&?~VP^".includes(of.code)) throw new TypeError(`No object stands for ${of.name}${of.nullable ? " or null" : ""}`);
  write(values, of, value, () => "The value");
  return new WinrtObject(NativeObject.make(values, of.native), of.name);
}
/**
 * The object at an address that a function of `dlopen` gave, or null for `0n`. With `owned: true` the program has to release it, as with
 * every object that a function returns, and this does it.
 */
export function fromPointer<const T extends string | AnyInterface>(type: T, pointer: bigint, options?: { readonly owned?: boolean }): Value<T> | null;
/** @internal */
export function fromPointer(...args: Nobody): never;
export function fromPointer(type: AnyType, pointer: bigint, options?: { readonly owned?: boolean }): unknown {
  const of = valueType(type);
  if (!"@lm~".includes(of.code)) bad(of.name);
  const native = NativeObject.at(BigInt.asUintN(64, pointer), options?.owned === true, of.native);
  return native === undefined ? null : new WinrtObject(native, of.name);
}

/** An interface of COM. `C` is its identifier `I`, and those of the interfaces that it extends. */
export class WincomInterface<C extends string, I extends string = string> implements AnyInterface<C, I> {
  readonly iid: I;
  /** For messages. */
  readonly label: string;
  /** Never set. */
  readonly of?: C;
  readonly nullable: boolean;
  readonly #native: NativeInterface;
  /** @internal */
  constructor(iid: I, label: string, parent: AnyInterface | undefined, nullable?: NativeInterface) {
    this.iid = iid;
    this.label = label;
    this.nullable = nullable !== undefined;
    this.#native = nullable ?? NativeInterface.of(label, iid);
    if (isInterface(parent)) this.#native.extends(parent.#native);
  }
  /** The type of an argument or a result that can be null. */
  get orNull(): AnyInterface<C, I> & { readonly nullable: true } { return new WincomInterface<C, I>(this.iid, this.label, undefined, this.#native) as unknown as AnyInterface<C, I> & { readonly nullable: true }; }
  /** @internal */
  static nativeOf(of: { readonly iid: string }): NativeInterface { return (of as WincomInterface<string>).#native; }

  /**
   * A method by its entry in the table of the interface, as a function of the object and the arguments. The entries count from those of
   * IUnknown, which are 0 to 2. Nothing can be compared with Windows here: a wrong entry or a wrong type calls something else.
   */
  method<const D extends EntryDefinition>(entry: number, definition: D): Method<I, D>;
  /** @internal */
  method(...args: Nobody): never;
  method(entry: number, definition: EntryDefinition): unknown {
    const types = definition.arguments.map(valueType), result = typeOf(definition.return), direct = definition.hresult === false;
    return new Member(`entry ${entry} of ${this.label}`, types, result, true, true, () => ComMember.entry(this.#native, entry, typesOf(types), result.native, direct)).function(definition.thread);
  }
  /**
   * An object that has this interface with functions of the program. An entry without a function answers that it is not implemented. Keep the
   * object as long as it is needed, unless Windows holds it.
   */
  implement<const A extends ArgumentTypes, const R extends ResultTypes>(methods: Functions<A, R, EntryOptions>): Implementation<C | "IUnknown">;
  /** @internal */
  implement(...args: Nobody): never;
  implement(methods: unknown): unknown {
    const list = handled(methods), handler = inbox().implementEntries(this.#native, functionsOf(list));
    return new Implementation(handler.object()!, this.label, register(handler, list, false, false));
  }
}
export interface EntryOptions extends FunctionOptions {
  /** The entry in the table of the interface, which is 3 or more. */
  readonly entry: number;
  /** See `EntryDefinition`. */
  readonly hresult?: boolean;
}
export interface EntryDefinition extends MethodDefinition {
  /**
   * Nearly every method of COM returns an HRESULT. One that says failure is thrown, and `return` is what the last argument, an `[out, retval]`
   * of C, leads to, or `"void"`. With `false` the method itself returns `return`.
   */
  readonly hresult?: boolean;
}

// ---- Calls

/** What a call gives besides its result: the place for it, and how it is read. */
type After = (from: ComValues) => void;
function readAfter(type: Type, value: unknown, what: () => string): After | undefined {
  if (type.code === "*") return from => {
    const got = from.takeNull() ? null : read(from, type.of!, () => `The value of ${lower(what())}`);
    if (isCell(value)) value.value = got;
  };
  if (type.code === "^" && value instanceof Uint8Array) return from => { value.set(from.bytes()); };
  // an array that the callee does not fill is null here
  if (type.code === "[") return from => {
    if (from.takeNull()) return;
    if (value instanceof Uint8Array) value.set(from.bytes());
    else readItems(from, type.of!, what).forEach((item, i) => { (value as unknown[])[i] = item; });
  };
  return undefined;
}
/** Runs a call on this thread. An error of a function that nobody else can hear of comes out of it. */
function inside(call: () => void, finish: () => unknown): unknown {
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

/** @internal A method with its signature, which is looked up when it is used first. */
export class Member {
  readonly #label: string;
  readonly #types: readonly Type[];
  readonly #result: Type;
  readonly #takesObject: number;
  readonly #com: boolean;
  readonly #find: () => ComMember;
  #found: ComMember | undefined;
  constructor(label: string, types: readonly Type[], result: Type, takesObject: boolean, com: boolean, find: () => ComMember) {
    this.#label = label;
    this.#types = types;
    this.#result = result;
    this.#takesObject = takesObject ? 1 : 0;
    this.#com = com;
    this.#find = find;
  }
  #native(): ComMember { return this.#found ??= this.#find(); }
  #prepare(values: ComValues, args: readonly unknown[]): After[] {
    const types = this.#types, skip = this.#takesObject, after: After[] = [];
    if (args.length !== types.length + skip) throw new TypeError(`${this.#label} takes ${skip ? "an object and " : ""}${types.length} argument${types.length === 1 ? "" : "s"}, got ${args.length}`);
    if (skip) {
      const object = args[0];
      if (!isObject(object)) throw new TypeError(`The object of ${this.#label} must be one of Windows`);
      values.putObject(WinrtObject.nativeOf(object));
    }
    types.forEach((type, i) => {
      const value = args[i + skip], what = (): string => `Argument ${i + 1} of ${this.#label}`;
      write(values, type, value, what);
      const then = readAfter(type, value, what);
      if (then !== undefined) after.push(then);
    });
    return after;
  }
  #read(values: ComValues, after: readonly After[]): unknown {
    if (values.failed()) throw thrown(values, this.#com);
    const value = read(values, this.#result, () => "The result of " + this.#label);
    for (const a of after) a(values);
    return value;
  }
  #here(args: readonly unknown[]): unknown {
    const member = this.#native(), values = new ComValues(), after = this.#prepare(values, args);
    return inside(() => { member.call(values, receive); }, () => this.#read(values, after));
  }
  async #elsewhere(args: readonly unknown[], thread: Thread): Promise<unknown> {
    const member = this.#native(), values = new ComValues(), after = this.#prepare(values, args);
    return this.#read(await member.callElsewhere(values, thread === "main"), after);
  }
  function(thread: Thread | undefined): AnyFunctionOf {
    if (this.#result.code === "~") return async (...args) => await open(async () => await this.#operation(args, thread));
    return thread === undefined ? (...args) => this.#here(args) : async (...args) => await open(async () => await this.#elsewhere(args, thread));
  }
  /** Calls it, and waits for the operation that it gives. */
  async #operation(args: readonly unknown[], thread: Thread | undefined): Promise<unknown> {
    const last = args.length > this.#types.length + this.#takesObject ? args[args.length - 1] : undefined, type = this.#result;
    const { signal, progress } = (last ?? {}) as AsyncOptions<unknown>, own = last === undefined && args.length <= this.#types.length + this.#takesObject ? args : args.slice(0, -1);
    signal?.throwIfAborted();
    if (progress !== undefined && type.to === undefined) throw new TypeError(`${this.#label} says nothing of its progress`);
    using operation = (thread === undefined ? this.#here(own) : await this.#elsewhere(own, thread)) as WinrtObject;
    const native = WinrtObject.nativeOf(operation);
    let handler: ReturnType<typeof makeDelegate> | undefined;
    if (progress !== undefined) {
      const name = type.of === undefined ? "AsyncActionProgressHandler" : "AsyncOperationProgressHandler", of = type.of === undefined ? [type.to!] : [type.of, type.to!];
      const call = handleTypes(name, [type, type.to!], VOID, { timeout: 0 });
      const delegate = ComType.delegate(ComType.generic("Windows.Foundation." + name, typesOf(of)), call.types, VOID.native);
      handler = makeDelegate({ name, nullable: false, code: "?", native: delegate, call }, (_operation, value) => { progress(value); }, false);
      native.progress(type.native, handler.object);
    }
    const cancel = (): void => { native.cancel(); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      // aborted while the call ran
      if (signal?.aborted) cancel();
      const values = await native.finish(type.native, thread === "main");
      if (values.failed()) {
        if (signal?.aborted) throw signal.reason;
        throw thrown(values, false);
      }
      return type.of === undefined ? undefined : read(values, type.of, () => "The result of " + this.#label);
    } finally {
      signal?.removeEventListener("abort", cancel);
      handler?.registration.end();
      handler?.object.close();
    }
  }
}
async function open<T>(run: () => Promise<T>): Promise<T> {
  state.open++;
  try { return await run(); } finally { state.over(); }
}
/** @internal */
export const VOID = typeOf("void");

// ---- Windows calls the program

interface Passing { readonly code: number; readonly text: string; readonly own: boolean; readonly error: unknown }
/** What the program and Windows are doing with each other. Every thread of the program has its own. */
class State {
  /** Errors of the program that are on their way as an HRESULT. They come out as they went in. */
  readonly passing: Passing[] = [];
  /** How many errors had a number of their own. */
  errors = 0;
  /** Calls, in either direction, that are not over. */
  open = 0;
  /** Those of them that this thread is in. */
  inside = 0;
  /** What a function threw that the innermost of them called, and nobody else hears of. */
  failed: { readonly error: unknown } | undefined = undefined;
  /** What has functions, by the number that its calls come with. */
  readonly targets = new Map<number, Target>();
  /** Where the calls arrive. It is there once something has functions. */
  inbox: ComInbox | undefined = undefined;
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

export interface FunctionOptions {
  /**
   * How many milliseconds another thread waits, 5000 without it. The program can be inside a call that waits for that very thread, and then
   * only this ends it. With 0 the method must be `void`, and its caller goes on at once.
   */
  readonly timeout?: number;
}
export interface ArgumentTypes { readonly [method: string]: readonly AnyType[] }
export interface ResultTypes { readonly [method: string]: AnyType }
/**
 * Functions for methods, by their names. Windows can call them on any thread, and they always run on the thread of the program. When it calls
 * on that thread, because the program is inside a call, the function runs at once. Another thread waits for it.
 */
export type Functions<A extends ArgumentTypes, R extends ResultTypes, O = FunctionOptions> = { readonly [K in keyof A]: O & {
  /** The types of the arguments of the method. */
  readonly arguments: A[K];
  /** What it throws goes to the caller as an HRESULT. When that comes back out of a call of the program, it is the same error again. */
  call(...args: Received<A[K]>): K extends keyof R ? Answer<R[K]> : never;
  /** The result for a caller that has waited as long as `timeout`. Without it that caller gets an error. A warning is printed. */
  readonly otherwise?: K extends keyof R ? Answer<R[K]> : never;
} } & { readonly [K in keyof R]: { readonly return: R[K] } };

interface AnyFunction extends FunctionOptions, Partial<EntryOptions> { readonly arguments: readonly AnyType[]; readonly return: AnyType; readonly otherwise?: unknown; call(...args: unknown[]): unknown }
/** @internal The signature of a function and how long its callers wait. */
export interface Handled {
  readonly name: string;
  readonly types: ComTypes;
  readonly parameters: readonly Type[];
  readonly returned: Type;
  readonly patience: number;
  readonly otherwise: unknown;
  readonly entry: number;
  readonly direct: boolean;
  /** It returns something else than an HRESULT, so its caller cannot hear of an error. */
  readonly mute: boolean;
}
interface Bound { readonly handled: Handled; readonly call: AnyFunctionOf }
function handle(name: string, parameters: readonly AnyType[], returned: AnyType, options: Pick<AnyFunction, "timeout" | "otherwise" | "entry" | "hresult">): Handled {
  return handleTypes(name, parameters.map(valueType), typeOf(returned), options);
}
function handleTypes(name: string, parameters: readonly Type[], returned: Type, { timeout = 5000, otherwise, entry = -1, hresult }: Pick<AnyFunction, "timeout" | "otherwise" | "entry" | "hresult">): Handled {
  if (!(timeout >= 0 && timeout <= 0xffffffff)) throw new RangeError(`The timeout of ${name} must be a number of milliseconds`);
  if (timeout === 0 && returned.code !== "v") throw new RangeError(`The timeout of ${name} must be more than 0: its caller waits for ${returned.name}`);
  return { name, types: typesOf(parameters), parameters, returned, patience: timeout === 0 ? -1 : timeout, otherwise, entry, direct: hresult === false, mute: hresult === false && returned.name !== "HRESULT" };
}
/** @internal */
export function handled(methods: unknown): Bound[] {
  const all = methods as { readonly [name: string]: AnyFunction };
  return Object.keys(all).map(name => {
    const f = all[name]!;
    return { handled: handle(name, f.arguments, f.return, f), call: (...args) => f.call(...args) };
  });
}
/** @internal */
export function functionsOf(methods: readonly Bound[]): ComFunctions {
  const functions = new ComFunctions();
  for (const { handled: m } of methods) {
    const otherwise = new ComValues();
    if (m.otherwise !== undefined) write(otherwise, m.returned, m.otherwise, () => `The otherwise of ${m.name}`);
    functions.add(m.name, m.entry, m.types, m.returned.native, m.direct, m.patience, otherwise);
  }
  return functions;
}

interface Target {
  readonly methods: readonly Bound[];
  /** Nobody hears of an error: an event of Windows drops what its handlers return. */
  readonly unheard: boolean;
  /** The program keeps running for it. */
  kept: boolean;
}
/** @internal */
export function inbox(): ComInbox { return state.inbox ??= ComInbox.open(receive); }
function keep(target: Target, kept: boolean): void {
  if (target.kept === kept) return;
  target.kept = kept;
  state.keeping += kept ? 1 : -1;
  if (state.keeping === (kept ? 1 : 0)) inbox().keepRunning(kept);
}
/** @internal */
export function register(handler: ComHandler, methods: readonly Bound[], unheard: boolean, kept: boolean): Registration {
  const target: Target = { methods, unheard, kept: false };
  state.targets.set(handler.id(), target);
  keep(target, kept);
  return new Registration(handler, target);
}
/** @internal */
export function makeDelegate(type: Type, call: AnyFunctionOf, kept: boolean, unheard = false): { readonly object: NativeObject; readonly registration: Registration } {
  const methods = [{ handled: type.call!, call }], handler = inbox().delegate(type.native, functionsOf(methods));
  return { object: handler.object()!, registration: register(handler, methods, unheard || type.call!.patience < 0, kept) };
}
/** A delegate of Windows as a function. */
function functionOf(delegate: NativeObject, type: Type): AnyFunctionOf {
  const { name, parameters, returned, types } = type.call!, object = new WinrtObject(delegate, name);
  const call = new Member(name, parameters, returned, true, false, () => ComMember.named(type.native, "Invoke", types, returned.native, 0)).function(undefined);
  return (...args) => call(object, ...args);
}

/** @internal Something arrived. */
export function receive(ticket: number): void {
  const call = state.inbox?.take(ticket);
  if (call === undefined) return;
  const target = state.targets.get(call.id()), method = call.method();
  if (method < 0) {
    if (target !== undefined) keep(target, false);
    state.targets.delete(call.id());
    return;
  }
  const m = target?.methods[method];
  // closed after it was called and before it came here: the caller hears what it hears from then on (RPC_E_DISCONNECTED)
  if (target === undefined || m === undefined) return call.throw(0x80010108 | 0, "The program closed the function");
  const { name, parameters, returned } = m.handled;
  state.open++;
  try {
    const values = call.values(), received = parameters.map((type, i) => {
      const filled = type.code === "[" && values.kind() === 2;
      return { type, filled, value: read(values, type, () => `Argument ${i + 1} of ${name}`) };
    });
    const result = m.call(...received.map(r => r.value)), answer = new ComValues();
    if (returned.code !== "v") write(answer, returned, result, () => "The result of " + name);
    received.forEach(({ type, filled, value }, i) => {
      const what = (): string => `The value of argument ${i + 1} of ${name}`;
      if (filled) write(answer, type, value, what);
      if (type.code !== "*") return;
      const cell = (value as Cell<unknown>).value;
      if (cell !== undefined) write(answer, type.of!, cell, what);
      answer.putList(cell === undefined ? 0 : 1);
    });
    call.answer(answer);
  } catch (error) {
    const { code, text } = codeOf(error);
    call.throw(code | 0, text);
    if (!target.unheard && !m.handled.mute) return;
    if (state.inside === 0) throw error;
    state.failed ??= { error };
  } finally {
    state.over();
  }
}

/** @internal What has functions for Windows. It ends with `close` or `using`, or when nobody can call it any more. */
export class Registration {
  readonly #handler: ComHandler;
  readonly #target: Target;
  constructor(handler: ComHandler, target: Target) {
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

/** An object that has an interface with functions of the program, or a delegate that is one. */
export class Implementation<C extends string> extends WinrtObject<C> {
  readonly #registration: Registration;
  /** @internal */
  constructor(native: NativeObject, type: string, registration: Registration) {
    super(native, type);
    this.#registration = registration;
  }
  /** The program keeps running to be called, until `unref` or `close`. Without this it ends when it has nothing else to do. */
  ref(): this { this.#registration.keep(true); return this; }
  unref(): this { this.#registration.keep(false); return this; }
  /** Whoever still calls the object gets an error. */
  override close(): void {
    this.#registration.end();
    super.close();
  }
}

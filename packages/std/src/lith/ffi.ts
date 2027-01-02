// lith:ffi — calling C functions of a shared library:
// node:ffi's `dlopen(path, { name: { arguments, return } })`, `toString`, `toBuffer`, plus Lith's `FfiCallback` (C function
// pointers to TS functions), C function pointers called directly (`fromPointer`), variadic callees (`fixedArgs`)
// and `dlopen`'s `{ global }` option. `dbus`, the services of a D-Bus, is ./dbus.ts, `jni`,
// the classes of a Java VM, is ./jni.ts, `objc`, those of Objective-C, is
// ./objc.ts, and `winrt` and `wincom`, the objects of Windows, are ./winrt.ts and ./wincom.ts.
//
//   import { dlopen, toString } from "lith:ffi";
//   const { lib, functions } = dlopen("libc.so.6", { strdup: { arguments: ["string"], return: "pointer" } });
//   const copy: bigint = functions.strdup("hello");
//
// The definitions table must be a compile-time constant (an object literal or an `as const` table): the compiler
// (emit/runtime/m5-ffi.ts) turns every function into one direct C call with the callee's own prototype, so
// there is no call shape interpreted at run time, no libffi and no executable memory. A definitions table only known at
// run time is a compile error (LITH-FFI-001). C structs by value use tuples.
//
// Values as in node:ffi: `pointer`, `int64` and `uint64` are bigints (64-bit integers also take safe-integer numbers; 0n is
// the null pointer); the other integers, `bool` and `char` are numbers; `float` / `double` are numbers. A pointer-class
// argument (`pointer`, `buffer`, `arraybuffer`, `string`) takes a bigint address, a typed array / DataView / ArrayBuffer
// (its bytes' address, valid and pinned against detach for the call) or a string (passed as NUL-terminated UTF-8 for the
// call). Pointer-class results are bigint addresses (read them with toString / toBuffer). Wrong values throw node:ffi's
// TypeErrors. `toBuffer(pointer, length, false)` is a live view of the foreign memory (no copy), as in node:ffi.
//
// The compiler (packages/std/macros/ffi.ts) rewrites every `dlopen(path, definitions, options?)` whose
// definitions are a compile-time constant into `__ffiBind(...)` plus one closure per function: the closure checks its
// arguments with the `__ffiArg*` helpers below (node:ffi's TypeErrors) and makes the call with the `ffi.call` primitive
// (one `call ccc` with the callee's prototype, packages/compiler/src/emit/runtime/m5-ffi.ts). `new FfiCallback(definition, fn)`
// becomes the constructor's hidden third argument, a static trampoline slot from the `ffi.callback` primitive, with `fn`
// wrapped so its result is checked by a `__ffiRet*` helper. The `__` helpers are the compiler's, never public
// (marked @internal: tools/codegen/gen-dts.mjs strips them from the published
// declarations and refuses any `__` name left). Rust side: lith_core::kernel::{ffi, ffi_exports}.
//
// On-demand module (packages/compiler/src/fe/spec/module-keys.ts): only programs that import lith:ffi contain it.

import { callbackSlot, dlopen as bind, fromPointer as bindPointer } from "../../macros/ffi.js" with { type: "macro" };
import {
  ffiBind, ffiCallbackClose, ffiCallbackPointer, ffiClose, ffiOpen, ffiReadBytes, ffiReadString, ffiSymbol, ffiViewBytes,
} from "lith:internal:system";
import type { Opaque } from "lith:internal:system";
import { ArrayBuffer as RtArrayBuffer, DataView as RtDataView, Uint32Array as RtUint32Array, Uint8Array as RtUint8Array, __TypedArray } from "../binary/buffer.js";
import { Map } from "../collections/collections.js";
import { WeakMap } from "../collections/weak.js";
import { __toNumber } from "../values/core.js";
import { queueMicrotask } from "../async/timers.js";
import { __isPromise } from "../async/promise.js";
import * as dbus from "./dbus.js";
import * as jni from "./jni.js";
import * as objc from "./objc.js";
import * as wincom from "./wincom.js";
import * as winrt from "./winrt.js";
import { Error as RtError, RangeError as RtRangeError, TypeError as RtTypeError } from "../values/errors.js";

export { dbus };
export { jni };
export { objc };
export { wincom };
export { winrt };

/** What a pointer-class argument accepts (as node:ffi). */
export type FfiPointerInput = bigint | string | ArrayBufferView | ArrayBuffer;

export type FfiScalarType =
  | "pointer" | "buffer" | "arraybuffer" | "string"
  | "bool" | "char" | "float" | "double"
  | "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "int64" | "uint64";

/** A C struct passed by value. Fields are never void nor recursive. */
export interface FfiStructDefinition {
  readonly struct: readonly FfiFieldType[];
}

/** A C function pointer parameter: pass an `FfiCallback` of this signature (or a bigint address). */
export interface FfiCallbackDefinition {
  readonly callback: FfiCallbackSignature;
}

/** Short vector members use an 8- or 16-byte tuple of identical numeric lanes, e.g. { vector: ["float", "float"] }. */
export type FfiFieldType = FfiScalarType | FfiStructDefinition | { readonly vector: readonly FfiScalarType[] };
export type FfiParamType = FfiScalarType | FfiCallbackDefinition | FfiStructDefinition;
export type FfiReturnType = "void" | FfiScalarType | FfiStructDefinition;

/** The keys are `arguments` and `return` (node:ffi ignores any other key); `fixedArgs` makes a variadic callee (Lith). */
export interface FfiDefinition {
  readonly arguments: readonly FfiParamType[];
  /** A C variadic function (such as printf): its count of fixed arguments (0 <= fixedArgs <= arguments.length). */
  readonly fixedArgs?: number;
  readonly return: FfiReturnType;
}

export interface FfiCallbackSignature {
  readonly arguments: readonly FfiScalarType[];
  readonly return: "void" | FfiScalarType;
}

/** A TS → C argument of declared type T. */
export type FfiParamOf<T extends FfiParamType> =
  T extends "pointer" | "buffer" | "arraybuffer" | "string" ? FfiPointerInput :
  T extends "int64" | "uint64" ? bigint | number :
  T extends FfiCallbackDefinition ? bigint | FfiCallback<T["callback"]> :
  T extends FfiStructDefinition ? FfiStructOf<T["struct"]> :
  number;

/** A C → TS result of declared type T (pointer-class results are bigint addresses, 0n for NULL, as in node:ffi). */
export type FfiReturnOf<T extends FfiReturnType> =
  T extends "void" ? void :
  T extends "pointer" | "string" | "buffer" | "arraybuffer" | "int64" | "uint64" ? bigint :
  T extends FfiStructDefinition ? FfiStructOf<T["struct"]> :
  number;

/** A struct value: its scalar fields in order (a homomorphic tuple mapping). */
export type FfiStructOf<F extends readonly FfiFieldType[]> = {
  readonly [K in keyof F]: F[K] extends FfiScalarType ? FfiCallbackParamOf<F[K]> :
    F[K] extends FfiStructDefinition ? FfiStructOf<F[K]["struct"]> :
    F[K] extends { readonly vector: readonly FfiScalarType[] } ? FfiStructOf<F[K]["vector"]> : never
};

/** A C → TS callback parameter of declared type T: pointer-class parameters are exact bigint addresses. */
export type FfiCallbackParamOf<T extends FfiScalarType> =
  T extends "pointer" | "buffer" | "arraybuffer" | "string" | "int64" | "uint64" ? bigint :
  number;

export type FfiArgs<A extends readonly FfiParamType[]> = { -readonly [K in keyof A]: FfiParamOf<A[K]> };
export type FfiCallbackArgs<A extends readonly FfiScalarType[]> = { -readonly [K in keyof A]: FfiCallbackParamOf<A[K]> };

export type FfiFnOf<D extends FfiDefinition> = (...args: FfiArgs<D["arguments"]>) => FfiReturnOf<D["return"]>;
export type FfiCallbackFnOf<D extends FfiCallbackSignature> = (...args: FfiCallbackArgs<D["arguments"]>) => FfiReturnOf<D["return"]>;
/**
 * The function an FfiCallback of signature D calls (FfiCallbackFnOf<D> as an interface: the constructor's declared type
 * then names it by reference, so it never has to be written while D is still a type parameter).
 */
export interface FfiCallbackFn<D extends FfiCallbackSignature> {
  (...args: FfiCallbackArgs<D["arguments"]>): FfiReturnOf<D["return"]>;
}

export type FfiFunctions<Defs extends { readonly [name: string]: FfiDefinition }> = {
  readonly [K in keyof Defs]: FfiFnOf<Defs[K]>;
};

/** A bound function seen through the widest call type (tests of wrong argument counts and types). */
export type FfiFunction = (...args: readonly unknown[]) => unknown;

/**
 * dlopen options (lith only; node:ffi takes none). `global`: load with RTLD_GLOBAL so libraries opened later can bind to
 * this one's symbols through the process-wide namespace; the default is RTLD_LOCAL on every platform.
 */
export interface DlopenOptions {
  readonly global?: boolean;
}

const UINT64_END = 1n << 64n;
const INT64_MIN = -(1n << 63n);

function wordsToBigint(out: Uint32Array): bigint {
  return (BigInt(out[1] as number) << 32n) | BigInt(out[0] as number);
}

/** An open shared library (node:ffi's DynamicLibrary). */
export class DynamicLibrary {
  #handle: Opaque;

  constructor(path: string, options?: DlopenOptions) {
    this.#handle = ffiOpen(path, options?.global === true);
  }

  /** @internal The native handle (for __ffiBind only). */
  static handleOf(lib: DynamicLibrary): Opaque {
    return lib.#handle;
  }

  /**
   * Unloads the library; calling its functions afterwards throws ("Library is closed"). Closing it from a callback during
   * one of its own calls defers the unload until that call returned.
   */
  close(): void {
    ffiClose(this.#handle);
  }

  /** The address of `name`. It can be called until `close`, also when nothing else has the library. */
  getSymbol(name: string): bigint {
    const out: Uint32Array = new RtUint32Array(2);
    ffiSymbol(this.#handle, name, out);
    return wordsToBigint(out);
  }
}

/** A C function pointer that calls `fn` (Lith; a static trampoline, never reused after close). */
export class FfiCallback<const D extends FfiCallbackSignature = FfiCallbackSignature> {
  #id: number;
  /** The C function pointer. */
  readonly pointer: bigint;

  constructor(definition: D, fn: FfiCallbackFn<D>);
  constructor(definition: FfiCallbackSignature, fn: unknown, slot: number = callbackSlot(definition, fn)) {
    if (slot < 0) throw new RtRangeError("FfiCallback static slot pool exhausted for signature");
    this.#id = slot;
    const out: Uint32Array = new RtUint32Array(2);
    ffiCallbackPointer(slot, out);
    this.pointer = wordsToBigint(out);
  }

  /** Releases `fn`; the pointer must not be called any more (its slot is never handed out again). */
  close(): void {
    ffiCallbackClose(this.#id);
  }
}

/** Loads a Node-API addon with an explicit concrete export interface. */
export function dlopen<T = never>(path: string): T;
/** Opens `path` and binds a compile-time constant C definitions table. */
export function dlopen<const Defs extends { readonly [name: string]: FfiDefinition }>(
  path: string,
  definitions: Defs,
  options?: DlopenOptions,
): { readonly lib: DynamicLibrary; readonly functions: FfiFunctions<Defs> };
export function dlopen(path: string, definitions?: unknown, options?: DlopenOptions): unknown {
  return bind(path, definitions, options);
}

/**
 * The C function at `pointer` with `definition`'s prototype (Lith extension): a function pointer read from memory, such as
 * slot k of a COM / WinRT vtable (`(*obj.vtable)[k]`) or a pointer a C library returned. `definition` must be a compile-time
 * constant (as dlopen's table): every call is one direct `call ccc` through the pointer, with the same argument checks,
 * call scope and callback rules as a function of dlopen. Nothing keeps the code behind `pointer` loaded: that is the
 * caller's contract (the library it belongs to stays open, the object holding the vtable alive).
 */
export function fromPointer<const D extends FfiDefinition>(pointer: bigint, definition: D): FfiFnOf<D>;
export function fromPointer(pointer: bigint, definition: unknown): unknown {
  return bindPointer(pointer, definition);
}

function addressWords(pointer: bigint, what: string): [number, number] {
  if (typeof pointer !== "bigint" || pointer < 0n || pointer >= UINT64_END) throw new RtTypeError(what + ": the pointer must be a bigint");
  return [Number(pointer & 0xffffffffn), Number(pointer >> 32n)];
}

/** The NUL-terminated UTF-8 string at `pointer`; null for the null pointer (as node:ffi). */
export function toString(pointer: bigint): string | null {
  const [low, high] = addressWords(pointer, "toString");
  return low === 0 && high === 0 ? null : ffiReadString(low, high);
}

/** The `length` bytes at `pointer`: a copy, or (copy = false) a live view of the foreign memory, as in node:ffi. */
export function toBuffer(pointer: bigint, length: number, copy?: boolean): Uint8Array {
  const [low, high] = addressWords(pointer, "toBuffer");
  if (!Number.isSafeInteger(length) || length < 0) throw new RtTypeError("toBuffer: the length must be a non-negative integer");
  return copy === false ? ffiViewBytes(low, high, length) : ffiReadBytes(low, high, length);
}

// ---- The helpers of the macros (macros/ffi.ts) ----

/**
 * @internal dlopen of a static definitions table: opens, binds `names` in order (a missing symbol closes and throws).
 * `options` is DlopenOptions written structurally: the call site's options value (a fresh literal, typed by the checker's
 * contextual type) is then checked against the object type itself, which needs no interface expansion.
 */
export function __ffiBind<F>(
  path: string, definitions: unknown, options: { readonly global?: boolean } | undefined, names: string[],
  make: (lib: DynamicLibrary, handle: unknown) => F,
): { readonly lib: DynamicLibrary; readonly functions: F } {
  const lib = new DynamicLibrary(path, options);
  const handle = DynamicLibrary.handleOf(lib);
  try {
    ffiBind(handle, names);
  } catch (e) {
    lib.close();
    throw e;
  }
  return { lib, functions: make(lib, handle) };
}

/** @internal fromPointer's pointer, checked once: a non-null bigint address. */
export function __ffiFnPointer(pointer: unknown): bigint {
  if (typeof pointer !== "bigint" || pointer <= 0n || pointer >= UINT64_END) {
    throw new RtTypeError("fromPointer: the function pointer must be a non-null pointer bigint");
  }
  return pointer;
}

function argumentError(index: number, what: string): RtTypeError {
  return new RtTypeError("Argument " + String(index) + " must be " + what);
}

function article(type: string): string {
  return (type.charCodeAt(0) === 105 /* i */ ? "an " : "a ") + type;
}

/** @internal node:ffi's arity check. */
export function __ffiArity(args: unknown[], n: number): unknown[] {
  if (args.length !== n) throw new RtTypeError("Invalid argument count: expected " + String(n) + ", got " + String(args.length));
  return args;
}

/** @internal Validate a private copy so normalization never modifies a caller's tuple. */
export function __ffiArgStruct(args: unknown[], i: number, length: number, check: (fields: unknown[]) => unknown[]): unknown[] {
  const value = args[i];
  if (!Array.isArray(value) || value.length !== length) throw argumentError(i, "a struct of length " + String(length));
  const fields: unknown[] = [];
  for (let j = 0; j < length; j++) fields.push(value[j]);
  args[i] = check(fields);
  return args;
}

/** @internal The emitter constructs exactly the tuple of the static return definition. */
export function __ffiResultStruct<T>(value: unknown): T {
  return value as T;
}

/** @internal An integer of at most 32 bits in [lo, end) (node:ffi rejects fractions, -0 and other types). `name` names it in errors. */
export function __ffiArgInt(args: unknown[], i: number, lo: number, end: number, name: string): unknown[] {
  const value = args[i];
  if (typeof value !== "number" || !Number.isInteger(value) || (value === 0 && 1 / value < 0) || value < lo || value >= end) {
    throw argumentError(i, article(name));
  }
  return args;
}

/** @internal int64 / uint64: a bigint or a safe-integer number in range. */
export function __ffiArgInt64(args: unknown[], i: number, signed: boolean): unknown[] {
  const value = args[i];
  const name = signed ? "int64" : "uint64";
  let big: bigint;
  if (typeof value === "bigint") big = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) big = BigInt(value);
  else throw argumentError(i, article(name));
  if (signed ? big < INT64_MIN || big >= -INT64_MIN : big < 0n || big >= UINT64_END) throw argumentError(i, article(name));
  return args;
}

/** @internal float / double: a number. */
export function __ffiArgFloat(args: unknown[], i: number, name: string): unknown[] {
  if (typeof args[i] !== "number") throw argumentError(i, "a " + name);
  return args;
}

/** @internal A pointer-class argument: a bigint address, a string, an ArrayBuffer or a byte view (a DataView becomes its bytes). */
export function __ffiArgPointer(args: unknown[], i: number): unknown[] {
  const value = args[i];
  if (typeof value === "bigint") {
    if (value < 0n || value >= UINT64_END) throw argumentError(i, "a non-negative pointer bigint");
  } else if (value instanceof RtDataView) {
    args[i] = new RtUint8Array(value.buffer, value.byteOffset, value.byteLength);
  } else if (!(typeof value === "string" || value instanceof RtArrayBuffer || value instanceof __TypedArray)) {
    throw argumentError(i, "a buffer, an ArrayBuffer, a string, or a bigint");
  }
  return args;
}

/**
 * The pointer of an FfiCallback (of any signature), else undefined. A checked `as` (HK_CONVERT CHECK), not `instanceof`:
 * the class value's own type has FfiCallback's generic construct signature, which the type model cannot map (TSS8001).
 */
function callbackPointer(value: unknown): bigint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    return (value as FfiCallback).pointer;
  } catch {
    return undefined;
  }
}

/** @internal A C function pointer argument: an FfiCallback (its pointer) or a bigint address. */
export function __ffiArgCallback(args: unknown[], i: number): unknown[] {
  const value = args[i];
  const pointer = callbackPointer(value);
  if (pointer !== undefined) args[i] = pointer;
  else if (typeof value !== "bigint" || value < 0n || value >= UINT64_END) throw argumentError(i, "an FfiCallback or a non-negative pointer bigint");
  return args;
}

/** @internal The result of `ffi.call` as its declared JS type (the emitter built exactly that value). */
export function __ffiResultNumber(value: unknown): number {
  return value as number;
}
/** @internal */
export function __ffiResultBigint(value: unknown): bigint {
  return value as bigint;
}
/** @internal */
export function __ffiResultVoid(_value: unknown): void {}

function returnError(what: string): RtTypeError {
  return new RtTypeError("FfiCallback return value must be " + what);
}

/** @internal A callback's result for an integer return type of at most 32 bits in [lo, end). */
export function __ffiRetInt(value: unknown, lo: number, end: number, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < lo || value >= end) throw returnError(article(name));
  return value;
}

/** @internal A callback's result for int64 / uint64: a bigint (or a safe-integer number) in range, as a bigint. */
export function __ffiRetInt64(value: unknown, signed: boolean): bigint {
  const name = signed ? "int64" : "uint64";
  let big: bigint;
  if (typeof value === "bigint") big = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) big = BigInt(value);
  else throw returnError(article(name));
  if (signed ? big < INT64_MIN || big >= -INT64_MIN : big < 0n || big >= UINT64_END) throw returnError(article(name));
  return big;
}

/** @internal A callback's result for float / double. */
export function __ffiRetFloat(value: unknown, name: string): number {
  if (typeof value !== "number") throw returnError("a " + name);
  return value;
}

/** @internal A callback's result for a pointer-class return type: a bigint address (or an FfiCallback's pointer). */
export function __ffiRetPointer(value: unknown): bigint {
  const pointer = callbackPointer(value);
  if (pointer !== undefined) return pointer;
  if (typeof value !== "bigint" || value < 0n || value >= UINT64_END) throw returnError("a non-negative pointer bigint");
  return value;
}

// The loader supplies one binding per NapiEnv. The shell owns no native
// pointer and never puts a raw value into an object's reserved extension slot.
interface AddonBinding {
  exports: unknown;
  get(raw: unknown, key: string): unknown;
  invoke(fn: unknown, receiver: unknown, args: unknown[], construct: boolean): unknown;
  set(raw: unknown, key: string, value: unknown): void;
  /** A function calling `target` that takes any property, which a compiled closure does not. */
  callable(target: unknown): unknown;
  /** The shells of a value, one per declared type (another dlopen<T> may declare the same value differently). */
  shells: WeakMap<unknown, Map<string, unknown>>;
  hooks: ReturnType<typeof napiHooks>;
  /** From a shell back to what it stands for: C values the addon got, and TS values the program got. */
  rawToProjected: WeakMap<unknown, unknown>;
  projectedToRaw: WeakMap<unknown, unknown>;
}

/** What Node-API leaves to std: the kernel calls these by name (napi/projection.rs `hook`). */
const napiHooks = () => ({
  text: (value: unknown): string => String(value),
  number: (value: unknown): number => __toNumber(value),
  date: (time: unknown): Date => new Date(time as number),
  time: (date: unknown): number => (date as Date).getTime(),
  dataView: (buffer: unknown, offset: unknown, length: unknown): DataView => new DataView(buffer, offset, length),
  viewParts: (value: unknown): unknown[] => {
    const view = value as DataView;
    try {
      return [view.buffer, view.byteOffset, view.byteLength];
    } catch {
      return [view.buffer, 0, 0]; // detached
    }
  },
  raise: (error: unknown): void => { queueMicrotask(() => { throw error; }); },
});

/** @internal Created once per loaded environment, shared by all projections of that addon. */
export function __ffiEnvironment(
  exports: unknown, get: (raw: unknown, key: string) => unknown,
  invoke: (fn: unknown, receiver: unknown, args: unknown[], construct: boolean) => unknown,
  set: (raw: unknown, key: string, value: unknown) => void, callable: (target: unknown) => unknown,
): AddonBinding {
  return { exports, get, invoke, set, callable, hooks: napiHooks(), shells: new WeakMap<unknown, Map<string, unknown>>(),
    rawToProjected: new WeakMap<unknown, unknown>(), projectedToRaw: new WeakMap<unknown, unknown>() };
}

interface AddonShape {
  kind: string;
  refs: number[];
  names: string[];
  flags: number[];
  project?: AddonFactory | undefined;
  key?: string | undefined;
}

type AddonFactory = (read: (index: number) => unknown, write: (index: number, value: unknown) => void) => unknown;

/** @internal Objects reference fields then signatures. Signatures reference result then arguments. */
export function __ffiShape(kind: string, refs: number[], names: string[], flags: number[],
  project?: AddonFactory): AddonShape {
  return { kind, refs, names, flags, project };
}

/** @internal An archive without the Node-API kernel cannot initialize an addon. */
export function __ffiNoNapi(path: string): AddonBinding {
  throw new RtTypeError("Node-API loader unavailable in this archive: " + path);
}

function accepts(shape: AddonShape, value: unknown, graph: AddonShape[]): boolean {
  switch (shape.kind) {
    case "void": return true;
    case "null": return value === null;
    // A function is an object too: a class declared only by its static members.
    case "object": return (typeof value === "object" && value !== null) || typeof value === "function";
    case "array": return Array.isArray(value);
    case "promise": return __isPromise(value);
    case "Uint8Array": return value instanceof RtUint8Array;
    case "Error": return value instanceof RtError;
    case "union":
      for (const ref of shape.refs) if (accepts(graph[ref]!, value, graph)) return true;
      return false;
    default: return typeof value === shape.kind;
  }
}

// A structural object can also describe an array. Prefer a matching concrete
// runtime brand at any depth before considering structural or void fallbacks.
function selectArm(graph: AddonShape[], id: number, value: unknown): number {
  const shape = graph[id]!;
  if (shape.kind !== "union") return accepts(shape, value, graph) ? id : -1;
  let fallback = -1;
  for (const ref of shape.refs) {
    const arm = selectArm(graph, ref, value);
    if (arm < 0) continue;
    const kind = graph[arm]!.kind;
    if (kind !== "object" && kind !== "void") return arm;
    if (fallback < 0 || graph[fallback]!.kind === "void") fallback = arm;
  }
  return fallback;
}

function paramAt(sig: AddonShape, i: number): number {
  const last = sig.flags.length - 1;
  return sig.refs[(i > last && sig.flags[last] === 2 ? last : i) + 1]!;
}

// The declared type from row `id` on, as text: equal types of two graphs give equal text.
function shapeKey(graph: AddonShape[], id: number): string {
  const shape = graph[id]!;
  if (shape.key !== undefined) return shape.key;
  const seen: number[] = [];
  let text = "";
  const walk = (at: number): void => {
    const back = seen.indexOf(at);
    if (back >= 0) { text += "@" + back; return; }
    seen.push(at);
    const s = graph[at]!;
    text += s.kind + "(" + s.flags.join(",") + ";";
    for (const name of s.names) text += name.length + ":" + name;
    for (const ref of s.refs) walk(ref);
    text += ")";
  };
  walk(id);
  shape.key = text;
  return text;
}

// How many of `args` the signature takes.
function taken(sig: AddonShape, args: unknown[]): number {
  return args.length > sig.flags.length && sig.flags[sig.flags.length - 1] !== 2 ? sig.flags.length : args.length;
}

// `extra`: arguments past the signature are dropped, as a TS function ignores them (callbacks from the addon).
function matches(sig: AddonShape, args: unknown[], graph: AddonShape[], extra: boolean): boolean {
  const count = taken(sig, args);
  if (!extra && count < args.length) return false;
  for (let i = args.length; i < sig.flags.length; i++) if (sig.flags[i] === 0) return false;
  for (let i = 0; i < count; i++) {
    if (sig.flags[i] === 1 && args[i] === undefined) continue;
    if (!accepts(graph[paramAt(sig, i)]!, args[i], graph)) return false;
  }
  return true;
}

/** @internal Enter the graph at exports. Callback arguments cross in the opposite direction. */
export function __ffiProject<T>(binding: unknown, graph: AddonShape[]): T {
  // napiLoad's Any codec returns the exact object created by __ffiEnvironment.
  const env = binding as AddonBinding;
  function convert(id: number, value: unknown, outbound: boolean, receiver: unknown): unknown {
    const arm = selectArm(graph, id, value);
    if (arm < 0) throw new RtTypeError("Invalid Node-API value, expected " + graph[id]!.kind);
    const shape = graph[arm]!;
    if (shape.kind === "void") return undefined;
    if (shape.kind !== "object" && shape.kind !== "function" && shape.kind !== "array" && shape.kind !== "promise") return value;
    // A shell going back to the side it stands for.
    const home = outbound ? env.rawToProjected : env.projectedToRaw;
    if (home.has(value)) return home.get(value);
    let shells = env.shells.get(value);
    if (shells === undefined) env.shells.set(value, shells = new Map<string, unknown>());
    // The addon tells callbacks apart by identity, so one TS function stays one C function whatever it is declared as.
    const key = !outbound && shape.kind === "function" ? "" : shapeKey(graph, arm);
    if (shells.has(key)) return shells.get(key);
    const reverse = outbound ? env.projectedToRaw : env.rawToProjected;
    const read = (i: number): unknown => {
      const name = shape.names[i]!;
      const member = outbound ? env.get(value, name) : (value as { [key: string]: unknown })[name];
      if (member === undefined && shape.flags[i] === 1) return undefined;
      return convert(shape.refs[i]!, member, outbound, value);
    };
    const write = (i: number, next: unknown): void => {
      const name = shape.names[i]!;
      const member = next === undefined && shape.flags[i] === 1 ? undefined : convert(shape.refs[i]!, next, !outbound, undefined);
      if (outbound) env.set(value, name, member);
      else (value as { [key: string]: unknown })[name] = member;
    };

    const invoke = function (this: unknown, ...args: unknown[]): unknown {
      for (let i = shape.names.length; i < shape.refs.length; i++) {
        const sig = graph[shape.refs[i]!]!;
        if (!matches(sig, args, graph, !outbound)) continue;
        // Never pad trailing optionals. Explicit undefined still occupies a slot.
        const argv: unknown[] = [];
        for (let j = 0, count = taken(sig, args); j < count; j++) {
          argv.push(sig.flags[j] === 1 && args[j] === undefined ? undefined : convert(paramAt(sig, j), args[j], !outbound, undefined));
        }
        const result = outbound
          ? env.invoke(value, env.projectedToRaw.get(this) ?? receiver, argv, sig.kind === "new")
          : (value as FfiFunction)(...argv);
        return convert(sig.refs[0]!, result, outbound, undefined);
      }
      throw new RtTypeError("No matching Node-API signature");
    };
    const project = shape.kind === "object" ? shape.project : undefined;
    const elements: unknown[] = [];
    const statics = shape.kind === "function" && shape.names.length > 0;
    const shell: unknown = shape.kind === "function" ? (statics ? env.callable(invoke) : invoke)
      : shape.kind === "array" ? elements
      : shape.kind === "promise" && __isPromise(value) ? value.then((v: unknown) => convert(shape.refs[0]!, v, outbound, undefined))
      : project ? project(read, write) : {};
    shells.set(key, shell);
    reverse.set(shell, value);
    try {
      if (shape.kind === "array") {
        for (const v of value as unknown[]) elements.push(convert(shape.refs[0]!, v, outbound, undefined));
      }
      if (!project) for (let i = 0; i < shape.names.length; i++) {
        const member = read(i);
        if (member === undefined && shape.flags[i] === 1) continue;
        if (statics) env.set(shell, shape.names[i]!, member);
        else (shell as { [key: string]: unknown })[shape.names[i]!] = member;
      }
    } catch (err) {
      shells.delete(key);
      reverse.delete(shell);
      throw err;
    }
    return shell;
  }
  return convert(0, env.exports, true, undefined) as T;
}

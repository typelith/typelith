// Typelith standard library: the part of ECMAScript lib 'es5' that Typelith supports (adapted from TypeScript's lib.es5.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>
/// <reference path="./lib.decorators.d.ts" />

interface ImportMeta {
  readonly url: string;
}

/** What stands after `with` in an import. */
interface ImportAttributes {
  [key: string]: string;
}

interface Object {
  // `o.constructor`: only on class instances, where it is the class as a value;
  // other receivers are a compile error. The type `Object` itself still says nothing about a value (types.ts).
  constructor: Function;
}

interface Function {
  readonly length: number;
}

interface CallableFunction extends Function {
  call<T, A extends unknown[], R>(this: (this: T, ...args: A) => R, thisArg: T, ...args: A): R;
  apply<T, A extends unknown[], R>(this: (this: T, ...args: A) => R, thisArg: T, args: A): R;
  bind<T>(this: T, thisArg: ThisParameterType<T>): OmitThisParameter<T>;
  bind<T, A extends unknown[], B extends unknown[], R>(this: (this: T, ...args: [...A, ...B]) => R, thisArg: T, ...args: A): (...args: B) => R;
}

interface NewableFunction extends Function {}

interface IArguments {}

interface Boolean {
  toString(): string;
  valueOf(): boolean;
}

interface Symbol {}

declare type PropertyKey = string | number | symbol;

type ThisParameterType<T> = T extends (this: infer U, ...args: never) => unknown ? U : unknown;

type OmitThisParameter<T> = unknown extends ThisParameterType<T> ? T : T extends (...args: infer A) => infer R ? (...args: A) => R : T;

type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };

type Readonly<T> = { readonly [P in keyof T]: T[P] };

type Record<K extends PropertyKey, T> = { [P in K]: T };

type Pick<T, K extends keyof T> = { [P in K]: T[P] };

type Omit<T, K extends PropertyKey> = Pick<T, Exclude<keyof T, K>>;

type Exclude<T, U> = T extends U ? never : T;

type Extract<T, U> = T extends U ? T : never;

type NonNullable<T> = T & {};

type Uppercase<S extends string> = intrinsic;

type Lowercase<S extends string> = intrinsic;

type Capitalize<S extends string> = intrinsic;

type Uncapitalize<S extends string> = intrinsic;

type NoInfer<T> = intrinsic;

// Marks the type of `this` in an object literal's methods.
interface ThisType<T> {}

type ReturnType<T extends (...args: never) => unknown> = T extends (...args: never) => infer R ? R : unknown;

type Parameters<T extends (...args: never) => unknown> = T extends (...args: infer P) => unknown ? P : never;

type ConstructorParameters<T extends abstract new (...args: never) => unknown> = T extends abstract new (...args: infer P) => unknown ? P : never;

type InstanceType<T extends abstract new (...args: never) => unknown> = T extends abstract new (...args: never) => infer R ? R : unknown;

interface ArrayLike<T> {
  readonly length: number;
  readonly [n: number]: T;
}

interface TemplateStringsArray extends ReadonlyArray<string> {
  readonly raw: readonly string[];
}

// Arrays are dense (no holes).
/** @impl Array (the runtime's Array$m implement both) */
interface ReadonlyArray<T> {
  readonly length: number;
  readonly [n: number]: T;
  slice(start?: number, end?: number): T[];
  indexOf(x: T, from?: number): number;
  lastIndexOf(x: T, from?: number): number;
  join(sep?: string): string;
  toString(): string;
  map<U>(f: (x: T, i: number, arr: readonly T[]) => U, thisArg?: unknown): U[];
  filter<S extends T>(f: (x: T, i: number, arr: readonly T[]) => x is S, thisArg?: unknown): S[];
  filter(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): T[];
  forEach(f: (x: T, i: number, arr: readonly T[]) => void, thisArg?: unknown): void;
  some(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): boolean;
  every(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): boolean;
  reduce(f: (acc: T, x: T, i: number, arr: readonly T[]) => T): T;
  reduce(f: (acc: T, x: T, i: number, arr: readonly T[]) => T, init: T): T;
  reduce<U>(f: (acc: U, x: T, i: number, arr: readonly T[]) => U, init: U): U;
  reduceRight(f: (acc: T, x: T, i: number, arr: readonly T[]) => T): T;
  reduceRight(f: (acc: T, x: T, i: number, arr: readonly T[]) => T, init: T): T;
  reduceRight<U>(f: (acc: U, x: T, i: number, arr: readonly T[]) => U, init: U): U;
  concat(...items: (T | readonly T[])[]): T[];
}

interface Array<T> {
  length: number;
  [n: number]: T;
  push(...items: T[]): number;
  pop(): T | undefined;
  shift(): T | undefined;
  unshift(...items: T[]): number;
  slice(start?: number, end?: number): T[];
  splice(start: number, deleteCount?: number, ...items: T[]): T[];
  concat(...items: (T | readonly T[])[]): T[];
  indexOf(x: T, from?: number): number;
  lastIndexOf(x: T, from?: number): number;
  join(sep?: string): string;
  toString(): string;
  reverse(): T[];
  sort(cmp?: (a: T, b: T) => number): this;
  map<U>(f: (x: T, i: number, arr: T[]) => U, thisArg?: unknown): U[];
  filter<S extends T>(f: (x: T, i: number, arr: T[]) => x is S, thisArg?: unknown): S[];
  filter(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T[];
  forEach(f: (x: T, i: number, arr: T[]) => void, thisArg?: unknown): void;
  some(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): boolean;
  every(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): boolean;
  reduce(f: (acc: T, x: T, i: number, arr: T[]) => T): T;
  reduce(f: (acc: T, x: T, i: number, arr: T[]) => T, init: T): T;
  reduce<U>(f: (acc: U, x: T, i: number, arr: T[]) => U, init: U): U;
  reduceRight(f: (acc: T, x: T, i: number, arr: T[]) => T): T;
  reduceRight(f: (acc: T, x: T, i: number, arr: T[]) => T, init: T): T;
  reduceRight<U>(f: (acc: U, x: T, i: number, arr: T[]) => U, init: U): U;
}

interface ArrayConstructor {
  readonly prototype: unknown[]; // Instance type for narrowing.
  // `new Array<T>(n)` / `Array<T>(n)` with one number: n elements, all undefined (dense,
  // unlike JS's holes); with any other arguments: an array of the arguments.
  new <T = unknown>(n?: number): T[];
  new <T>(...items: T[]): T[];
  <T = unknown>(n?: number): T[];
  <T>(...items: T[]): T[];
  isArray(x: unknown): x is unknown[];
}

declare var Array: ArrayConstructor;

interface String {
  readonly length: number;
  readonly [n: number]: string;
  charCodeAt(i: number): number;
  charAt(i: number): string;
  indexOf(s: string, from?: number): number;
  lastIndexOf(s: string, from?: number): number;
  slice(start?: number, end?: number): string;
  substr(start: number, length?: number): string;
  substring(start: number, end?: number): string;
  concat(...strings: string[]): string;
  toString(): string;
  valueOf(): string;
  toUpperCase(): string;
  toLowerCase(): string;
  // locale-independent (same as toUpperCase / toLowerCase)
  toLocaleUpperCase(locales?: string | readonly string[]): string;
  toLocaleLowerCase(locales?: string | readonly string[]): string;
  trim(): string;
  split(separator: string | RegExp, limit?: number): string[];
  // a replacer function gets (match, offset, string) for a string pattern and (match, captures…,
  // offset, string) for a RegExp, then `groups` when the pattern has named groups (packages/std/src/text/regexp.ts)
  replace(search: string, replacement: string | ((match: string, offset: number, s: string) => string)): string;
  replace(search: RegExp, replacement: string | ((substring: string, ...args: (string | number | Record<string, string | undefined> | undefined)[]) => string)): string;
  match(re: string | RegExp): RegExpMatchArray | null;
  search(re: string | RegExp): number;
  localeCompare(that: string, locales?: string | readonly string[], options?: Intl.CollatorOptions): number;
}

interface StringConstructor {
  (x?: unknown): string;
  fromCharCode(...codes: number[]): string;
}

declare var String: StringConstructor;

// Literal patterns are validated by the front end and compiled by the runtime.
declare class RegExp {
  constructor(pattern?: string | RegExp, flags?: string);
  lastIndex: number;
  readonly source: string;
  readonly flags: string;
  readonly hasIndices: boolean;
  readonly global: boolean;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
  readonly unicode: boolean;
  readonly unicodeSets: boolean;
  readonly sticky: boolean;
  exec(s: string): RegExpExecArray | null;
  test(s: string): boolean;
  toString(): string;
  static escape(s: string): string;
}

// RegExp(...) without new is the same as new RegExp(...) (constant arguments only)
declare function RegExp(pattern?: string | RegExp, flags?: string): RegExp;

// index / input / groups of a match result are enumerable own properties of the array.
// Elements are `string | undefined` (a group that did not participate is undefined; TypeScript's lib says string); element 0 is always the whole match.
// Match metadata is read-only in this lib; the indices of the d flag are declared with groups in lib.es2018.regexp.d.ts.
interface RegExpExecArray extends Array<string | undefined> {
  0: string;
  readonly index: number;
  readonly input: string;
}

// Result of String.prototype.match: a non-g regex behaves as exec; a g regex gives the array of all matches, without index / input / groups (they read as undefined)
interface RegExpMatchArray extends Array<string | undefined> {
  0: string;
  readonly index?: number;
  readonly input?: string;
}

interface Number {
  toString(radix?: number): string;
  toLocaleString(locales?: string | readonly string[], options?: Intl.NumberFormatOptions): string;
  toFixed(digits?: number): string;
  toExponential(fractionDigits?: number): string;
  toPrecision(precision?: number): string;
}

interface NumberConstructor {
  (x?: unknown): number;
  readonly NaN: number;
  readonly POSITIVE_INFINITY: number;
  readonly NEGATIVE_INFINITY: number;
  readonly MAX_VALUE: number;
  readonly MIN_VALUE: number;
}

declare var Number: NumberConstructor;

interface BooleanConstructor {
  (x?: unknown): boolean;
}

declare var Boolean: BooleanConstructor;

declare var NaN: number;

declare var Infinity: number;

declare function isNaN(x: number): boolean;

declare function isFinite(x: number): boolean;

declare function encodeURIComponent(uriComponent: string | number | boolean): string;
declare function decodeURIComponent(encodedURIComponent: string): string;
declare function encodeURI(uri: string): string;
declare function decodeURI(encodedURI: string): string;
declare function parseInt(s: string, radix?: number): number;

declare function parseFloat(s: string): number;

interface Math {
  readonly PI: number;
  readonly E: number;
  readonly LN2: number;
  readonly LN10: number;
  readonly LOG2E: number;
  readonly LOG10E: number;
  readonly SQRT2: number;
  readonly SQRT1_2: number;
  floor(x: number): number;
  ceil(x: number): number;
  round(x: number): number;
  abs(x: number): number;
  sqrt(x: number): number;
  min(...xs: number[]): number;
  max(...xs: number[]): number;
  pow(x: number, y: number): number;
  exp(x: number): number;
  log(x: number): number;
  sin(x: number): number;
  cos(x: number): number;
  tan(x: number): number;
  atan(x: number): number;
  atan2(y: number, x: number): number;
  asin(x: number): number;
  acos(x: number): number;
  // pseudo-random in [0, 1)
  random(): number;
}

declare var Math: Math;

// Reflection over own enumerable properties (packages/std/src/values/object.ts); strings have their
// indices as keys, other primitives none.
interface ObjectConstructor {
  readonly prototype: { readonly isPrototypeOf: (this: unknown, value: unknown) => boolean; readonly propertyIsEnumerable: (this: unknown, key: unknown) => boolean; readonly toLocaleString: (this: unknown) => string; readonly valueOf: (this: unknown) => unknown; readonly toString: (this: unknown) => string; readonly hasOwnProperty: (this: unknown, key: unknown) => boolean };
  create<T = unknown>(prototype: null): Record<string, T>;
  keys(o: {}): string[];
  // of a function: TypeError (it has no such list here)
  getOwnPropertyNames(o: unknown): string[];
  freeze<T>(o: T): Readonly<T>;
  isFrozen(o: unknown): boolean;
}

declare var Object: ObjectConstructor;

// packages/std/src/serialization/json.ts. Concrete result validation is pending JSON-V2.
interface JSON {
  parse<T = unknown>(text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown): T;
  // undefined (not a string) for undefined and functions
  stringify<V>(
    value: V,
    replacer?: ((this: unknown, key: string, value: unknown) => unknown) | readonly (string | number)[] | null,
    space?: number | string,
  ): V extends undefined | ((...args: never[]) => unknown) ? undefined : string;
  // The type of the function as a value, which has no V. A call never gets here: the overload above takes every argument.
  stringify(
    value: unknown,
    replacer?: ((this: unknown, key: string, value: unknown) => unknown) | readonly (string | number)[] | null,
    space?: number | string,
  ): string;
}

declare var JSON: JSON;

declare class Error {
  /** The error as text, and below it the places of the calls that led to `new`. An own property, made at the first read. */
  stack?: string;
  constructor(message?: string, options?: ErrorOptions);
  name: string;
  message: string;
  cause?: unknown;
  toString(): string;
  static isError(x: unknown): boolean;
}

declare class TypeError extends Error {}

declare class RangeError extends Error {}

declare class SyntaxError extends Error {}

declare class ReferenceError extends Error {}

declare class EvalError extends Error {}

declare class URIError extends Error {}

// Error(...) without new is the same as new Error(...)
declare function Error(message?: string, options?: ErrorOptions): Error;

declare function TypeError(message?: string, options?: ErrorOptions): TypeError;

declare function RangeError(message?: string, options?: ErrorOptions): RangeError;

declare function SyntaxError(message?: string, options?: ErrorOptions): SyntaxError;

declare function ReferenceError(message?: string, options?: ErrorOptions): ReferenceError;

declare function EvalError(message?: string, options?: ErrorOptions): EvalError;

declare function URIError(message?: string, options?: ErrorOptions): URIError;

// WeakMap / WeakSet (packages/std/src/collections/weak.ts): keys are objects (incl. arrays and
// functions); set / add throw TypeError for anything else, get / has / delete return
// undefined / false. Not iterable, no size, no clear (as in JS). WeakRef and
// FinalizationRegistry: lib.es2021.weakref.d.ts.
type WeakKey = object;

// ---- Promise, timers, async I/O (packages/std/src/async/promise.ts, timers.ts, io.ts) ----
interface PromiseLike<T> {
  then<TResult1 = T, TResult2 = never>(
    onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
}

type Awaited<T> = T extends null | undefined
  ? T
  : T extends object & { then(onfulfilled: infer F, ...args: infer _): unknown }
    ? F extends (value: infer V, ...args: infer _) => unknown
      ? Awaited<V>
      : never
    : T;

// Fixed ArrayBuffer / DataView subset; byte TypedArray support is declared below.
// No detach/resize or species support.
// Byte backing currently uses one i16 per byte; lengths above 2^31-1 are rejected.
// Any buffer a view can be built on (SharedArrayBuffer: lib.es2017.sharedmemory.d.ts). Views are not generic over it
// (TypeScript's Uint8Array<TArrayBuffer>), so a view's `buffer` is this union.
type ArrayBufferLike = ArrayBuffer | SharedArrayBuffer;

declare class ArrayBuffer {
  static isView(value: unknown): boolean;
  constructor(byteLength?: unknown);
  get byteLength(): number;
  // ES2024; distinguishes the type from SharedArrayBuffer (which has `growable`).
  get detached(): boolean;
  slice(begin?: unknown, end?: unknown): ArrayBuffer;
}

declare class DataView {
  constructor(buffer?: unknown, byteOffset?: unknown, byteLength?: unknown);
  get buffer(): ArrayBufferLike;
  get byteOffset(): number;
  get byteLength(): number;
  getUint8(byteOffset?: unknown): number;
  getInt8(byteOffset?: unknown): number;
  getUint16(byteOffset?: unknown, littleEndian?: unknown): number;
  getInt16(byteOffset?: unknown, littleEndian?: unknown): number;
  getFloat32(byteOffset?: unknown, littleEndian?: unknown): number;
  getBigInt64(byteOffset?: unknown, littleEndian?: unknown): bigint;
  setBigInt64(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  getBigUint64(byteOffset?: unknown, littleEndian?: unknown): bigint;
  setBigUint64(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  getFloat16(byteOffset?: unknown, littleEndian?: unknown): number;
  setFloat16(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  getFloat64(byteOffset?: unknown, littleEndian?: unknown): number;
  getUint32(byteOffset?: unknown, littleEndian?: unknown): number;
  getInt32(byteOffset?: unknown, littleEndian?: unknown): number;
  setUint8(byteOffset?: unknown, value?: unknown): void;
  setInt8(byteOffset?: unknown, value?: unknown): void;
  setUint16(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  setInt16(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  setUint32(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  setInt32(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  setFloat32(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
  setFloat64(byteOffset?: unknown, value?: unknown, littleEndian?: unknown): void;
}

// Fixed byte views with private backing state; supported constructors and methods
// are listed below. This is not the complete TypedArray interface. Indexed reads
// retain number|undefined under noUncheckedIndexedAccess.

declare class Uint8Array {
  // Shared generic function getter; native descriptors/Array.toString identity are outside this subset.
  toString(): string;
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Uint8Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Uint8Array;
  static of(...items: number[]): Uint8Array;
  // ES2026 base64 / hex (src/binary/uint8-base64.ts; the shape of TypeScript's lib.esnext.typedarrays.d.ts)
  static fromBase64(string: string, options?: { alphabet?: "base64" | "base64url"; lastChunkHandling?: "loose" | "strict" | "stop-before-partial" }): Uint8Array;
  static fromHex(string: string): Uint8Array;
  // ES2026 Uint8Array.prototype base64 / hex (src/binary/uint8-base64.ts). Declared on every typed array kind so the kinds stay
  // mutually assignable (the shared methods above return AnyTypedArray); a receiver that is not a Uint8Array throws the
  // TypeError JS throws (there the method is absent: "is not a function").
  // Uint8Array-only (ES2026): not on the other kinds. Methods below return Uint8Array (not AnyTypedArray) so that a result stays usable where a Uint8Array is required.
  toBase64(options?: { alphabet?: "base64" | "base64url"; omitPadding?: boolean }): string;
  toHex(): string;
  setFromBase64(string: string, options?: { alphabet?: "base64" | "base64url"; lastChunkHandling?: "loose" | "strict" | "stop-before-partial" }): { read: number; written: number };
  setFromHex(string: string): { read: number; written: number };
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
  [index: number]: number;
  get buffer(): ArrayBufferLike;
  get byteOffset(): number;
  get byteLength(): number;
  get length(): number;
  values(): TypedArrayIterator<number>;
  keys(): TypedArrayIterator<number>;
  entries(): TypedArrayIterator<[number, number]>;
  // Subclasses may implement the iteration protocol with a structural iterator.
  [Symbol.iterator](): IterableIterator<number, undefined>;
  // Results and callback arrays are declared as any kind: a method value may be borrowed for another kind's receiver (`.call`). Results are the receiver's base kind; dynamic constructor/species is unsupported.
  filter(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): Uint8Array;
  map(callbackfn: (value: number, index: number, array: Uint8Array) => number, thisArg?: unknown): Uint8Array;
  set(source: ArrayLike<number>, offset?: unknown): void;
  reduce(callback: (accumulator: number, value: number, index: number, array: Uint8Array) => number): number;
  reduce<U>(callback: (accumulator: U, value: number, index: number, array: Uint8Array) => U, initialValue: U): U;
  reduceRight(callback: (accumulator: number, value: number, index: number, array: Uint8Array) => number): number;
  reduceRight<U>(callback: (accumulator: U, value: number, index: number, array: Uint8Array) => U, initialValue: U): U;
  find(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): number | undefined;
  findIndex(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): number;
  findLast(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): number | undefined;
  findLastIndex(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): number;
  at(index?: unknown): number | undefined;
  every(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): boolean;
  some(predicate: (value: number, index: number, array: Uint8Array) => unknown, thisArg?: unknown): boolean;
  forEach(callbackfn: (value: number, index: number, array: Uint8Array) => void, thisArg?: unknown): void;
  join(separator?: unknown): string;
  includes(searchElement: unknown, fromIndex?: unknown): boolean;
  indexOf(searchElement: unknown, fromIndex?: unknown): number;
  lastIndexOf(searchElement: unknown, fromIndex?: unknown): number;
  sort(compare?: (a: number, b: number) => number): Uint8Array;
  toSorted(compare?: (a: number, b: number) => number): Uint8Array;
  with(index: unknown, value: unknown): Uint8Array;
  toReversed(): Uint8Array;
  reverse(): Uint8Array;
  fill(value: unknown, start?: unknown, end?: unknown): Uint8Array;
  copyWithin(target?: unknown, start?: unknown, end?: unknown): Uint8Array;
  slice(begin?: unknown, end?: unknown): Uint8Array;
  subarray(begin?: unknown, end?: unknown): Uint8Array;
}

interface NumericTypedArray {
  // Shared generic function getter; native descriptors/Array.toString identity are outside this subset.
  toString(): string;
  [index: number]: number;
  get buffer(): ArrayBufferLike;
  get byteOffset(): number;
  get byteLength(): number;
  get length(): number;
  // Results and callback arrays are declared as any kind: a method value may be borrowed for another kind's receiver (`.call`). Results are the receiver's base kind; dynamic constructor/species is unsupported.
  filter(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): AnyTypedArray;
  map(callbackfn: (value: number, index: number, array: AnyTypedArray) => number, thisArg?: unknown): AnyTypedArray;
  set(source: ArrayLike<number>, offset?: unknown): void;
  reduce(callback: (accumulator: number, value: number, index: number, array: AnyTypedArray) => number): number;
  reduce<U>(callback: (accumulator: U, value: number, index: number, array: AnyTypedArray) => U, initialValue: U): U;
  reduceRight(callback: (accumulator: number, value: number, index: number, array: AnyTypedArray) => number): number;
  reduceRight<U>(callback: (accumulator: U, value: number, index: number, array: AnyTypedArray) => U, initialValue: U): U;
  find(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): number | undefined;
  findIndex(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): number;
  findLast(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): number | undefined;
  findLastIndex(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): number;
  at(index?: unknown): number | undefined;
  every(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): boolean;
  some(predicate: (value: number, index: number, array: AnyTypedArray) => unknown, thisArg?: unknown): boolean;
  forEach(callbackfn: (value: number, index: number, array: AnyTypedArray) => void, thisArg?: unknown): void;
  join(separator?: unknown): string;
  includes(searchElement: unknown, fromIndex?: unknown): boolean;
  indexOf(searchElement: unknown, fromIndex?: unknown): number;
  lastIndexOf(searchElement: unknown, fromIndex?: unknown): number;
  sort(compare?: (a: number, b: number) => number): AnyTypedArray;
  toSorted(compare?: (a: number, b: number) => number): AnyTypedArray;
  with(index: unknown, value: unknown): AnyTypedArray;
  toReversed(): AnyTypedArray;
  reverse(): AnyTypedArray;
  fill(value: unknown, start?: unknown, end?: unknown): AnyTypedArray;
  copyWithin(target?: unknown, start?: unknown, end?: unknown): AnyTypedArray;
  slice(begin?: unknown, end?: unknown): AnyTypedArray;
  subarray(begin?: unknown, end?: unknown): AnyTypedArray;
}

declare class Int8Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Int8Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Int8Array;
  static of(...items: number[]): Int8Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Uint8ClampedArray {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Uint8ClampedArray;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Uint8ClampedArray;
  static of(...items: number[]): Uint8ClampedArray;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Int16Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Int16Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Int16Array;
  static of(...items: number[]): Int16Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Uint16Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Uint16Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Uint16Array;
  static of(...items: number[]): Uint16Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Int32Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Int32Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Int32Array;
  static of(...items: number[]): Int32Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Uint32Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Uint32Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Uint32Array;
  static of(...items: number[]): Uint32Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Float32Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Float32Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Float32Array;
  static of(...items: number[]): Float32Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

declare class Float64Array {
  static readonly BYTES_PER_ELEMENT: number;
  // %TypedArray%.from / of; the result is constructed with `new this(length)`.
  static from(source: Iterable<number> | ArrayLike<number>): Float64Array;
  static from<T>(source: Iterable<T> | ArrayLike<T>, mapfn: (value: T, index: number) => number, thisArg?: unknown): Float64Array;
  static of(...items: number[]): Float64Array;
  readonly BYTES_PER_ELEMENT: number;
  constructor(length?: number);
  constructor(source: AnyTypedArray);
  constructor(source: readonly number[] | Iterable<number, unknown> | ArrayLike<number>);
  constructor(buffer: ArrayBufferLike, byteOffset?: unknown, length?: unknown);
}

// TypeScript's es5 `ArrayBufferView` is an interface over any view; here it is the closed union of the views we have
// (AnyTypedArray: lith.web.d.ts), used by the streams' BYOB reader / byte controller.
type ArrayBufferView = DataView | AnyTypedArray;

// Date (packages/std/src/time/date.ts): the local time zone comes from the host (TZ / system tzdata; UTC in deterministic mode). Date.parse follows V8's rules
// (the ES date time format + V8's legacy formats); the toString family uses V8's formats. For toLocale* see Intl below.
declare class Date {
  constructor();
  constructor(value: number | string | Date);
  constructor(year: number, monthIndex: number, date?: number, hours?: number, minutes?: number, seconds?: number, ms?: number);
  toString(): string;
  toDateString(): string;
  toTimeString(): string;
  toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
  toLocaleDateString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
  toLocaleTimeString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
  valueOf(): number;
  getTime(): number;
  getFullYear(): number;
  getUTCFullYear(): number;
  getMonth(): number;
  getUTCMonth(): number;
  getDate(): number;
  getUTCDate(): number;
  getDay(): number;
  getUTCDay(): number;
  getHours(): number;
  getUTCHours(): number;
  getMinutes(): number;
  getUTCMinutes(): number;
  getSeconds(): number;
  getUTCSeconds(): number;
  getMilliseconds(): number;
  getUTCMilliseconds(): number;
  getTimezoneOffset(): number;
  setTime(time: number): number;
  setMilliseconds(ms: number): number;
  setUTCMilliseconds(ms: number): number;
  setSeconds(sec: number, ms?: number): number;
  setUTCSeconds(sec: number, ms?: number): number;
  setMinutes(min: number, sec?: number, ms?: number): number;
  setUTCMinutes(min: number, sec?: number, ms?: number): number;
  setHours(hours: number, min?: number, sec?: number, ms?: number): number;
  setUTCHours(hours: number, min?: number, sec?: number, ms?: number): number;
  setDate(date: number): number;
  setUTCDate(date: number): number;
  setMonth(month: number, date?: number): number;
  setUTCMonth(month: number, date?: number): number;
  setFullYear(year: number, month?: number, date?: number): number;
  setUTCFullYear(year: number, month?: number, date?: number): number;
  toUTCString(): string;
  toISOString(): string;
  // An invalid date gives null (JSON.stringify writes null)
  toJSON(key?: unknown): string | null;
  static now(): number;
  static parse(s: string): number;
  static UTC(year: number, monthIndex?: number, date?: number, hours?: number, minutes?: number, seconds?: number, ms?: number): number;
}

// Date() without new: the current time as a string
declare function Date(): string;

// Intl: ICU4X (crates/lith-intl). The locales are "lith": { "locales" } of package.json (or --locales); any other locale uses the default locale.
// Behaviour can differ from V8.
declare namespace Intl {
  // TypeScript's also has Intl.Locale: the functions here take a tag, so pass `locale.toString()`.
  type LocalesArgument = string | readonly string[] | undefined;
  // DateTimeFormat: Gregorian calendar; any IANA time zone (rules read from the operating system's zoneinfo) and fixed offsets ("+08:00")
  interface DateTimeFormatOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    calendar?: string | undefined;
    numberingSystem?: string | undefined;
    dateStyle?: "full" | "long" | "medium" | "short" | undefined;
    timeStyle?: "full" | "long" | "medium" | "short" | undefined;
    weekday?: "long" | "short" | "narrow" | undefined;
    era?: "long" | "short" | "narrow" | undefined;
    year?: "numeric" | "2-digit" | undefined;
    month?: "numeric" | "2-digit" | "long" | "short" | "narrow" | undefined;
    day?: "numeric" | "2-digit" | undefined;
    dayPeriod?: "narrow" | "short" | "long" | undefined;
    hour?: "numeric" | "2-digit" | undefined;
    minute?: "numeric" | "2-digit" | undefined;
    second?: "numeric" | "2-digit" | undefined;
    fractionalSecondDigits?: 1 | 2 | 3 | undefined;
    hour12?: boolean | undefined;
    hourCycle?: "h11" | "h12" | "h23" | "h24" | undefined;
    timeZone?: string | undefined;
    timeZoneName?: "short" | "long" | "shortOffset" | "longOffset" | "shortGeneric" | "longGeneric" | undefined;
    formatMatcher?: "basic" | "best fit" | undefined;
  }
  interface ResolvedDateTimeFormatOptions {
    locale: string;
    calendar: string;
    numberingSystem: string;
    timeZone: string;
    hourCycle?: "h11" | "h12" | "h23" | "h24";
    hour12?: boolean;
    weekday?: string;
    era?: string;
    year?: string;
    month?: string;
    day?: string;
    dayPeriod?: string;
    hour?: string;
    minute?: string;
    second?: string;
    fractionalSecondDigits?: 1 | 2 | 3;
    timeZoneName?: string;
    dateStyle?: "full" | "long" | "medium" | "short";
    timeStyle?: "full" | "long" | "medium" | "short";
  }
  interface DateTimeFormatPart {
    type: string;
    value: string;
  }
  interface DateTimeFormatFunction {
    (date?: Date | number): string;
  }
  class DateTimeFormat {
    constructor(locales?: string | readonly string[], options?: DateTimeFormatOptions);
    // Getter: a function bound to this formatter (`dates.map(f.format)`)
    readonly format: DateTimeFormatFunction;
    formatToParts(date?: Date | number): DateTimeFormatPart[];
    resolvedOptions(): ResolvedDateTimeFormatOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // NumberFormat / PluralRules
  interface NumberFormatOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    numberingSystem?: string | undefined;
    style?: "decimal" | "percent" | "currency" | "unit" | undefined;
    currency?: string | undefined;
    currencyDisplay?: "code" | "symbol" | "narrowSymbol" | "name" | undefined;
    currencySign?: "standard" | "accounting" | undefined;
    unit?: string | undefined;
    unitDisplay?: "short" | "long" | "narrow" | undefined;
    notation?: "standard" | "scientific" | "engineering" | "compact" | undefined;
    compactDisplay?: "short" | "long" | undefined;
    minimumIntegerDigits?: number | undefined;
    minimumFractionDigits?: number | undefined;
    maximumFractionDigits?: number | undefined;
    minimumSignificantDigits?: number | undefined;
    maximumSignificantDigits?: number | undefined;
    roundingIncrement?: 1 | 2 | 5 | 10 | 20 | 25 | 50 | 100 | 200 | 250 | 500 | 1000 | 2000 | 2500 | 5000 | undefined;
    roundingMode?: "ceil" | "floor" | "expand" | "trunc" | "halfCeil" | "halfFloor" | "halfExpand" | "halfTrunc" | "halfEven" | undefined;
    roundingPriority?: "auto" | "morePrecision" | "lessPrecision" | undefined;
    trailingZeroDisplay?: "auto" | "stripIfInteger" | undefined;
    useGrouping?: "min2" | "auto" | "always" | "true" | "false" | boolean | undefined;
    signDisplay?: "auto" | "never" | "always" | "exceptZero" | "negative" | undefined;
  }
  interface ResolvedNumberFormatOptions {
    locale: string;
    numberingSystem: string;
    style: string;
    currency?: string;
    currencyDisplay?: string;
    currencySign?: string;
    unit?: string;
    unitDisplay?: string;
    minimumIntegerDigits: number;
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
    minimumSignificantDigits?: number;
    maximumSignificantDigits?: number;
    useGrouping: string | boolean;
    notation: string;
    compactDisplay?: string;
    signDisplay: string;
    roundingIncrement: number;
    roundingMode: string;
    roundingPriority: string;
    trailingZeroDisplay: string;
  }
  interface NumberFormatPart {
    type: string;
    value: string;
  }
  class NumberFormat {
    constructor(locales?: string | readonly string[], options?: NumberFormatOptions);
    // Getter: a bound function. The argument is a number or a decimal string (a string is formatted as the exact decimal, ES2023)
    readonly format: (value: number | string) => string;
    formatToParts(value: number | string): NumberFormatPart[];
    resolvedOptions(): ResolvedNumberFormatOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  type LDMLPluralRule = "zero" | "one" | "two" | "few" | "many" | "other";
  interface PluralRulesOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    type?: "cardinal" | "ordinal" | undefined;
    notation?: "standard" | "scientific" | "engineering" | "compact" | undefined;
    compactDisplay?: "short" | "long" | undefined;
    minimumIntegerDigits?: number | undefined;
    minimumFractionDigits?: number | undefined;
    maximumFractionDigits?: number | undefined;
    minimumSignificantDigits?: number | undefined;
    maximumSignificantDigits?: number | undefined;
    roundingIncrement?: 1 | 2 | 5 | 10 | 20 | 25 | 50 | 100 | 200 | 250 | 500 | 1000 | 2000 | 2500 | 5000 | undefined;
    roundingMode?: "ceil" | "floor" | "expand" | "trunc" | "halfCeil" | "halfFloor" | "halfExpand" | "halfTrunc" | "halfEven" | undefined;
    roundingPriority?: "auto" | "morePrecision" | "lessPrecision" | undefined;
    trailingZeroDisplay?: "auto" | "stripIfInteger" | undefined;
  }
  interface ResolvedPluralRulesOptions {
    locale: string;
    type: string;
    notation: string;
    compactDisplay?: string;
    minimumIntegerDigits: number;
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
    minimumSignificantDigits?: number;
    maximumSignificantDigits?: number;
    pluralCategories: string[];
    roundingIncrement: number;
    roundingMode: string;
    roundingPriority: string;
    trailingZeroDisplay: string;
  }
  class PluralRules {
    constructor(locales?: string | readonly string[], options?: PluralRulesOptions);
    select(n: number): LDMLPluralRule;
    selectRange(start: number, end: number): LDMLPluralRule;
    resolvedOptions(): ResolvedPluralRulesOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  type RelativeTimeFormatUnit =
    | "year" | "years" | "quarter" | "quarters" | "month" | "months" | "week" | "weeks"
    | "day" | "days" | "hour" | "hours" | "minute" | "minutes" | "second" | "seconds";
  // RelativeTimeFormat
  interface RelativeTimeFormatOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    numberingSystem?: string | undefined;
    numeric?: "always" | "auto" | undefined;
    style?: "long" | "short" | "narrow" | undefined;
  }
  interface ResolvedRelativeTimeFormatOptions {
    locale: string;
    style: "long" | "short" | "narrow";
    numeric: "always" | "auto";
    numberingSystem: string;
  }
  interface RelativeTimeFormatPart {
    type: string;
    value: string;
    unit?: string;
  }
  class RelativeTimeFormat {
    constructor(locales?: string | readonly string[], options?: RelativeTimeFormatOptions);
    format(value: number, unit: RelativeTimeFormatUnit): string;
    formatToParts(value: number, unit: RelativeTimeFormatUnit): RelativeTimeFormatPart[];
    resolvedOptions(): ResolvedRelativeTimeFormatOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // Collator: ICU4X collation (per-locale tailoring, usage search, numeric, caseFirst, ignorePunctuation)
  interface CollatorOptions {
    usage?: "sort" | "search" | undefined;
    localeMatcher?: "lookup" | "best fit" | undefined;
    collation?: string | undefined;
    numeric?: boolean | undefined;
    caseFirst?: "upper" | "lower" | "false" | undefined;
    sensitivity?: "base" | "accent" | "case" | "variant" | undefined;
    ignorePunctuation?: boolean | undefined;
  }
  interface ResolvedCollatorOptions {
    locale: string;
    usage: string;
    sensitivity: string;
    ignorePunctuation: boolean;
    collation: string;
    numeric: boolean;
    caseFirst: string;
  }
  class Collator {
    constructor(locales?: string | readonly string[], options?: CollatorOptions);
    // Getter: a bound function (`arr.sort(collator.compare)`)
    readonly compare: (x: string, y: string) => number;
    resolvedOptions(): ResolvedCollatorOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // ListFormat
  interface ListFormatOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    type?: "conjunction" | "disjunction" | "unit" | undefined;
    style?: "long" | "short" | "narrow" | undefined;
  }
  interface ResolvedListFormatOptions {
    locale: string;
    type: "conjunction" | "disjunction" | "unit";
    style: "long" | "short" | "narrow";
  }
  class ListFormat {
    constructor(locales?: string | readonly string[], options?: ListFormatOptions);
    format(list: Iterable<string>): string;
    formatToParts(list: Iterable<string>): { type: "element" | "literal"; value: string }[];
    resolvedOptions(): ResolvedListFormatOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // DisplayNames: language / region / script have names; currency / calendar / dateTimeField have no data and follow fallback
  interface DisplayNamesOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    style?: "narrow" | "short" | "long" | undefined;
    type: "language" | "region" | "script" | "currency" | "calendar" | "dateTimeField";
    fallback?: "code" | "none" | undefined;
    languageDisplay?: "dialect" | "standard" | undefined;
  }
  interface ResolvedDisplayNamesOptions {
    locale: string;
    style: "narrow" | "short" | "long";
    type: "language" | "region" | "script" | "currency" | "calendar" | "dateTimeField";
    fallback: "code" | "none";
    languageDisplay?: "dialect" | "standard";
  }
  class DisplayNames {
    constructor(locales: string | readonly string[] | undefined, options: DisplayNamesOptions);
    of(code: string): string | undefined;
    resolvedOptions(): ResolvedDisplayNamesOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // Segmenter: rule-based Unicode segmentation (UAX #29); words use no dictionary (Chinese, Japanese, Thai and others follow the rules)
  interface SegmenterOptions {
    localeMatcher?: "lookup" | "best fit" | undefined;
    granularity?: "grapheme" | "word" | "sentence" | undefined;
  }
  interface ResolvedSegmenterOptions {
    locale: string;
    granularity: "grapheme" | "word" | "sentence";
  }
  interface SegmentData {
    segment: string;
    index: number;
    input: string;
    isWordLike?: boolean;
  }
  class Segments {
    containing(codeUnitIndex?: number): SegmentData | undefined;
    [Symbol.iterator](): IterableIterator<SegmentData>;
  }
  class Segmenter {
    constructor(locales?: string | readonly string[], options?: SegmenterOptions);
    segment(input: string): Segments;
    resolvedOptions(): ResolvedSegmenterOptions;
    static supportedLocalesOf(locales: string | readonly string[], options?: { localeMatcher?: "lookup" | "best fit" | undefined }): string[];
  }
  // Locale
  interface LocaleOptions {
    language?: string | undefined;
    script?: string | undefined;
    region?: string | undefined;
    calendar?: string | undefined;
    collation?: string | undefined;
    hourCycle?: "h11" | "h12" | "h23" | "h24" | undefined;
    caseFirst?: "upper" | "lower" | "false" | undefined;
    numeric?: boolean | undefined;
    numberingSystem?: string | undefined;
  }
  class Locale {
    constructor(tag: string | Locale, options?: LocaleOptions);
    readonly baseName: string;
    readonly language: string;
    readonly script: string | undefined;
    readonly region: string | undefined;
    readonly calendar: string | undefined;
    readonly collation: string | undefined;
    readonly hourCycle: string | undefined;
    readonly caseFirst: string | undefined;
    readonly numeric: boolean;
    readonly numberingSystem: string | undefined;
    maximize(): Locale;
    minimize(): Locale;
    toString(): string;
    toJSON(): string;
  }
  function getCanonicalLocales(locales?: string | readonly string[]): string[];
  function supportedValuesOf(key: "calendar" | "collation" | "currency" | "numberingSystem" | "timeZone" | "unit"): string[];
}

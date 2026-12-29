// Typelith standard library: the part of ECMAScript lib 'es2015.core' that Typelith supports (adapted from TypeScript's lib.es2015.core.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface Function {
  readonly name: string;
}

interface ReadonlyArray<T> {
  find<S extends T>(f: (x: T, i: number, arr: readonly T[]) => x is S, thisArg?: unknown): S | undefined;
  find(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): T | undefined;
  findIndex(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): number;
}

interface Array<T> {
  fill(v: T, start?: number, end?: number): this;
  copyWithin(target: number, start: number, end?: number): this;
  find<S extends T>(f: (x: T, i: number, arr: T[]) => x is S, thisArg?: unknown): S | undefined;
  find(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T | undefined;
  findIndex(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): number;
}

interface ArrayConstructor {
  of<T>(...items: T[]): T[];
  // iterables, or array-likes (`length` and own index keys; see packages/std/src/collections/iter.ts)
  from<T>(source: Iterable<T> | ArrayLike<T>): T[];
  from<T, U>(source: Iterable<T> | ArrayLike<T>, f: (x: T, i: number) => U, thisArg?: unknown): U[];
}

interface String {
  codePointAt(i: number): number | undefined;
  includes(s: string, from?: number): boolean;
  startsWith(s: string, from?: number): boolean;
  endsWith(s: string, end?: number): boolean;
  repeat(n: number): string;
  // form: "NFC" (the default) | "NFD" | "NFKC" | "NFKD"; another one throws RangeError
  normalize(form?: string): string;
}

interface StringConstructor {
  fromCodePoint(...codePoints: number[]): string;
  // String.raw`…` (a tagged template, #36) or String.raw({ raw: [...] }, ...substitutions)
  raw(template: { readonly raw: readonly string[] }, ...substitutions: unknown[]): string;
}

interface NumberConstructor {
  readonly MAX_SAFE_INTEGER: number;
  readonly MIN_SAFE_INTEGER: number;
  readonly EPSILON: number;
  isInteger(x: unknown): boolean;
  isSafeInteger(x: unknown): boolean;
  isFinite(x: unknown): boolean;
  isNaN(x: unknown): boolean;
  parseFloat(s: string): number;
  parseInt(s: string, radix?: number): number;
}

interface Math {
  trunc(x: number): number;
  sign(x: number): number;
  log2(x: number): number;
  log10(x: number): number;
  log1p(x: number): number;
  expm1(x: number): number;
  cbrt(x: number): number;
  sinh(x: number): number;
  cosh(x: number): number;
  tanh(x: number): number;
  asinh(x: number): number;
  acosh(x: number): number;
  atanh(x: number): number;
  hypot(...xs: number[]): number;
  imul(a: number, b: number): number;
  clz32(x: number): number;
  fround(x: number): number;
}

interface ObjectConstructor {
  // SameValue
  is(a: unknown, b: unknown): boolean;
  // The strongly typed subset (checked by the compiler, TSS1067 / TSS1068, and lowered to
  // member writes: there is no runtime function). Every member a source copies must be a writable member of the target
  // with a compatible type; the result is the target itself, of type T. A fresh `{}` target (`keyof T` is never) makes a
  // new object of the sources' members, like the spread `{ ...a, ...b }`: the result type is written out per number of
  // sources (up to four; a lib file declares no helper types).
  assign<T extends {}>(target: T): T;
  assign<T extends {}, A>(target: T, a: A): [keyof T] extends [never]
    ? { -readonly [K in keyof (([A] extends [null | undefined] ? unknown : NonNullable<A>))]: (([A] extends [null | undefined] ? unknown : NonNullable<A>))[K] } : T;
  assign<T extends {}, A, B>(target: T, a: A, b: B): [keyof T] extends [never]
    ? { -readonly [K in keyof (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>))]: (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>))[K] } : T;
  assign<T extends {}, A, B, C>(target: T, a: A, b: B, c: C): [keyof T] extends [never]
    ? { -readonly [K in keyof (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>) & ([C] extends [null | undefined] ? unknown : NonNullable<C>))]: (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>) & ([C] extends [null | undefined] ? unknown : NonNullable<C>))[K] } : T;
  assign<T extends {}, A, B, C, D>(target: T, a: A, b: B, c: C, d: D): [keyof T] extends [never]
    ? { -readonly [K in keyof (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>) & ([C] extends [null | undefined] ? unknown : NonNullable<C>) & ([D] extends [null | undefined] ? unknown : NonNullable<D>))]: (([A] extends [null | undefined] ? unknown : NonNullable<A>) & ([B] extends [null | undefined] ? unknown : NonNullable<B>) & ([C] extends [null | undefined] ? unknown : NonNullable<C>) & ([D] extends [null | undefined] ? unknown : NonNullable<D>))[K] } : T;
  assign<T extends {}>(target: T, ...sources: unknown[]): T;
}

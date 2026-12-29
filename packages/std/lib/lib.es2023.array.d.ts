// Typelith standard library: the part of ECMAScript lib 'es2023.array' that Typelith supports (adapted from TypeScript's lib.es2023.array.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface ReadonlyArray<T> {
  findLast<S extends T>(f: (x: T, i: number, arr: readonly T[]) => x is S, thisArg?: unknown): S | undefined;
  findLast(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): T | undefined;
  findLastIndex(f: (x: T, i: number, arr: readonly T[]) => unknown, thisArg?: unknown): number;
  toReversed(): T[];
  toSorted(cmp?: (a: T, b: T) => number): T[];
  toSpliced(start: number, deleteCount?: number, ...items: T[]): T[];
  with(index: number, value: T): T[];
}

interface Array<T> {
  findLast<S extends T>(f: (x: T, i: number, arr: T[]) => x is S, thisArg?: unknown): S | undefined;
  findLast(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T | undefined;
  findLastIndex(f: (x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): number;
  toReversed(): T[];
  toSorted(cmp?: (a: T, b: T) => number): T[];
  toSpliced(start: number, deleteCount?: number, ...items: T[]): T[];
  with(index: number, value: T): T[];
}

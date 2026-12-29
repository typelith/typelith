// Typelith standard library: the part of ECMAScript lib 'es2024.object' that Typelith supports (adapted from TypeScript's lib.es2024.object.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface ObjectConstructor {
  // Without symbol keys (TSS1015). Number keys come back as a string dictionary, which takes a number index too: a dictionary
  // declared with a number index is outside the type model.
  groupBy<K extends string, T>(items: Iterable<T>, f: (x: T, i: number) => K): Partial<Record<K, T[]>>;
  groupBy<T>(items: Iterable<T>, f: (x: T, i: number) => string | number): Partial<Record<string, T[]>>;
}

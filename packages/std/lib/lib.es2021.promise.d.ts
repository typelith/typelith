// Typelith standard library: the part of ECMAScript lib 'es2021.promise' that Typelith supports (adapted from TypeScript's lib.es2021.promise.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

declare class AggregateError extends Error {
  constructor(errors: Iterable<unknown> | readonly unknown[], message?: string, options?: ErrorOptions);
  errors: unknown[];
}

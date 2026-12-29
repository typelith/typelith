// Typelith standard library: the part of ECMAScript lib 'es2018.asyncgenerator' that Typelith supports (adapted from TypeScript's lib.es2018.asyncgenerator.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

// Async generator object (__AsyncGenerator in packages/std/src/async/async-iter.ts)
interface AsyncGenerator<T = unknown, TReturn = void, TNext = unknown> extends AsyncIteratorObject<T, TReturn, TNext> {
  next(...[value]: [] | [TNext]): Promise<IteratorResult<T, TReturn>>;
  return(value: TReturn | PromiseLike<TReturn>): Promise<IteratorResult<T, TReturn>>;
  throw(e: unknown): Promise<IteratorResult<T, TReturn>>;
  [Symbol.asyncIterator](): AsyncGenerator<T, TReturn, TNext>;
}

interface AsyncGeneratorFunction {}

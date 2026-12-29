// Typelith standard library: the part of ECMAScript lib 'esnext.disposable' that Typelith supports (adapted from TypeScript's lib.esnext.disposable.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

declare class SuppressedError extends Error {
  constructor(error: unknown, suppressed: unknown, message?: string);
  error: unknown;
  suppressed: unknown;
}

// Explicit resource management (ES2026): the frontend desugars `using` / `await using` into try / catch / finally;
// the `[Symbol.dispose]` member is named "@@dispose" in the IR and `[Symbol.asyncDispose]` is "@@asyncDispose". Symbol.dispose /
// Symbol.asyncDispose work only as member names and member keys, not as values (TSS1015). The two Stack classes are in packages/std/src/async/disposable.ts.
interface SymbolConstructor {
  readonly dispose: unique symbol;
  readonly asyncDispose: unique symbol;
}

interface Disposable {
  [Symbol.dispose](): void;
}

interface AsyncDisposable {
  [Symbol.asyncDispose](): PromiseLike<void>;
}

declare class DisposableStack {
  constructor();
  readonly disposed: boolean;
  dispose(): void;
  use<T extends Disposable | null | undefined>(value: T): T;
  adopt<T>(value: T, onDispose: (value: T) => void): T;
  defer(onDispose: () => void): void;
  move(): DisposableStack;
  [Symbol.dispose](): void;
}

declare class AsyncDisposableStack {
  constructor();
  readonly disposed: boolean;
  disposeAsync(): Promise<void>;
  use<T extends AsyncDisposable | Disposable | null | undefined>(value: T): T;
  adopt<T>(value: T, onDisposeAsync: (value: T) => PromiseLike<void> | void): T;
  defer(onDisposeAsync: () => PromiseLike<void> | void): void;
  move(): AsyncDisposableStack;
  [Symbol.asyncDispose](): Promise<void>;
}

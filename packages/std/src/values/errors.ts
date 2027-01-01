import { errorFrames, errorFramesText, objectGetProperty } from "lith:internal:runtime";
import { internal, is, nonEnumerable, str } from "lith:internal:core";
// Error classes (packages/std/lib.d.ts: Error, TypeError, RangeError, SyntaxError, ReferenceError,
// EvalError, URIError; AggregateError lives in promise.ts).
// There is no prototype chain. `name`, `message` and `cause` are prototype-level defaults in JS: a
// field is own only once written; the constructor writes `message` and `cause` only when they are given (and not
// enumerable, as V8 defines them), `name` is never written by it (ProgramView derives each built-in default).

import { reflect } from "lith:reflect";

export interface ErrorOptions {
  cause?: unknown;
}

// Puts the suspended callers of the job that runs behind `frames`. The job runner (promise.ts) installs its own, so that a
// program without promises links nothing of theirs. A function from the start, not null: a test for null would be copied
// with this into the callers of error constructors.
function __noCallers(frames: unknown): unknown {
  return frames;
}
let __awaitingCallers: (frames: unknown) => unknown = __noCallers;

export function __setAwaitingCallers(callers: (frames: unknown) => unknown): void {
  __awaitingCallers = callers;
}

// The frames of the stack and, in a job, the suspended callers of what runs.
function __frames(): unknown {
  return __awaitingCallers(errorFrames());
}

export class Error {
  // No own property until written (Error.prototype.name / .message are the defaults, mir/ir/program-view.ts)
  declare name: string;
  declare message: string;
  cause?: unknown;
  // Where the error was made: the return addresses, and from the first read on the text, or what the program assigned.
  #stack: unknown = __frames();
  constructor(message?: string, options?: ErrorOptions) {
    if (message !== undefined) this.message = message;
    if (options !== undefined && "cause" in options) this.cause = objectGetProperty(options, "cause");
  }

  /** As in V8 an own property, whose header is that of the first read. */
  @nonEnumerable @reflect get stack(): string | undefined {
    const stack = this.#stack;
    if (is.undefined(stack) || is.string(stack)) return stack as string | undefined;
    const frames = errorFramesText(stack);
    if (!is.string(frames)) return stack as string; // assigned through a type that allows anything
    const text = str.concat(__errorToString(this), frames as string);
    this.#stack = text;
    return text;
  }
  @reflect set stack(stack: string | undefined) {
    this.#stack = stack;
  }

  // Called by the runtime, which reaches it by the key of an internal member.
  @internal @reflect
  static fromNative(message: string, name: string, code?: string): Error {
    if (name === "AbortError") return new DOMException(message, name);
    if (name === "TypeError") {
      const error = new TypeError(message);
      if (code !== undefined) error.code = code;
      return error;
    }
    if (name === "RangeError") {
      const error = new RangeError(message);
      if (code !== undefined) error.code = code;
      return error;
    }
    if (name === "SyntaxError") {
      const error = new SyntaxError(message);
      if (code !== undefined) error.code = code;
      return error;
    }
    const error = code === undefined ? new Error(message) : new NativeError(message, code);
    if (name !== "Error") error.name = name;
    return error;
  }

  // Error.prototype.toString: "name: message", dropping an empty part
  toString(): string {
    return __errorToString(this);
  }

  // Error.isError (ES2026): has [[ErrorData]], i.e. was created by an error constructor
  @reflect
  static isError(x: unknown): boolean {
    return x instanceof Error;
  }
}

// Error.fromNative is a root even in an empty program. Keep legacy codes
// independent of array initialization and the rest of the standard library.
function legacyCode(name: string): number {
  if (str.equals(name, "IndexSizeError")) return 1;
  if (str.equals(name, "HierarchyRequestError")) return 3;
  if (str.equals(name, "WrongDocumentError")) return 4;
  if (str.equals(name, "InvalidCharacterError")) return 5;
  if (str.equals(name, "NoModificationAllowedError")) return 7;
  if (str.equals(name, "NotFoundError")) return 8;
  if (str.equals(name, "NotSupportedError")) return 9;
  if (str.equals(name, "InUseAttributeError")) return 10;
  if (str.equals(name, "InvalidStateError")) return 11;
  if (str.equals(name, "SyntaxError")) return 12;
  if (str.equals(name, "InvalidModificationError")) return 13;
  if (str.equals(name, "NamespaceError")) return 14;
  if (str.equals(name, "InvalidAccessError")) return 15;
  if (str.equals(name, "TypeMismatchError")) return 17;
  if (str.equals(name, "SecurityError")) return 18;
  if (str.equals(name, "NetworkError")) return 19;
  if (str.equals(name, "AbortError")) return 20;
  if (str.equals(name, "URLMismatchError")) return 21;
  if (str.equals(name, "QuotaExceededError")) return 22;
  if (str.equals(name, "TimeoutError")) return 23;
  if (str.equals(name, "InvalidNodeTypeError")) return 24;
  if (str.equals(name, "DataCloneError")) return 25;
  return 0;
}

// In JS `name` and `code` are accessors of the prototype: no list of own keys has them.
@nonEnumerable
export class DOMException extends Error {
  readonly code: number;
  constructor(message?: string, name?: string) {
    super(message);
    const n = name === undefined ? "Error" : name;
    this.name = n;
    this.code = legacyCode(n);
  }
}

class NativeError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

export class TypeError extends Error {
  declare code?: string;
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class RangeError extends Error {
  declare code?: string;
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class SyntaxError extends Error {
  declare code?: string;
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class ReferenceError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class EvalError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class URIError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

// SuppressedError (explicit resource management, ES2026): an error raised while disposing
// that suppressed an earlier one.
export class SuppressedError extends Error {
  @nonEnumerable error: unknown;
  @nonEnumerable suppressed: unknown;
  constructor(error: unknown, suppressed: unknown, message?: string) {
    super(message);
    this.error = error;
    this.suppressed = suppressed;
  }
}

// Error.prototype.toString semantics: "name: message", dropping the empty part.
export function __errorToString(e: Error): string {
  const name = e.name;
  const msg = e.message;
  if (str.len(name) === 0) return msg;
  if (str.len(msg) === 0) return name;
  return str.concat(str.concat(name, ": "), msg);
}

export function __rt_throwTypeError(msg: string): never {
  throw new TypeError(msg);
}

export function __rt_throwRangeError(msg: string): never {
  throw new RangeError(msg);
}

export function __rt_throwReferenceError(msg: string): never {
  throw new ReferenceError(msg);
}

// Error(...) / TypeError(...) ... called without `new`
export function ErrorCtor$call(message?: string, options?: ErrorOptions): Error {
  return new Error(message, options);
}
export function TypeErrorCtor$call(message?: string, options?: ErrorOptions): TypeError {
  return new TypeError(message, options);
}
export function RangeErrorCtor$call(message?: string, options?: ErrorOptions): RangeError {
  return new RangeError(message, options);
}
export function SyntaxErrorCtor$call(message?: string, options?: ErrorOptions): SyntaxError {
  return new SyntaxError(message, options);
}
export function ReferenceErrorCtor$call(message?: string, options?: ErrorOptions): ReferenceError {
  return new ReferenceError(message, options);
}
export function EvalErrorCtor$call(message?: string, options?: ErrorOptions): EvalError {
  return new EvalError(message, options);
}
export function URIErrorCtor$call(message?: string, options?: ErrorOptions): URIError {
  return new URIError(message, options);
}

export {
  ErrorCtor$call as __lib_call_Error,
  EvalErrorCtor$call as __lib_call_EvalError,
  RangeErrorCtor$call as __lib_call_RangeError,
  ReferenceErrorCtor$call as __lib_call_ReferenceError,
  SyntaxErrorCtor$call as __lib_call_SyntaxError,
  TypeErrorCtor$call as __lib_call_TypeError,
  URIErrorCtor$call as __lib_call_URIError,
  Error as __lib_Error,
  DOMException as __lib_DOMException,
  EvalError as __lib_EvalError,
  RangeError as __lib_RangeError,
  ReferenceError as __lib_ReferenceError,
  SuppressedError as __lib_SuppressedError,
  SyntaxError as __lib_SyntaxError,
  TypeError as __lib_TypeError,
  URIError as __lib_URIError,
};

/** What a function that only forwards to a macro does when it is not called by name, where the compiler expands it. @internal */
export function __macroOnly(): never {
  throw new TypeError("this function is expanded by the compiler where it is called: call it directly");
}

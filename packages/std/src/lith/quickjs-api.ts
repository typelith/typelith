// The class of lith:quickjs, which runs JavaScript in an engine of its own (QuickJS), on the calling thread.
//
//   using js = new QuickJS({ memoryLimit: 32 << 20, timeout: 50 });
//   js.set("price", (id: string): number => prices.get(id) ?? 0);
//   const rule = js.evaluate<(id: string) => number>("id => price(id) * 0.9");
//   rule("a");
//
// Both sides keep their own heap. Plain data is copied, functions and promises cross as wrappers: a call goes to the other
// side, and a promise settles when the other one does. What comes from JavaScript is checked against the declared type.
//
import { evaluate, set } from "../../macros/quickjs.js" with { type: "macro" };
import { __QjsEngine, __qjsTakeResult, type __QjsMake } from "./quickjs-engine.js";
import * as q from "lith:native:quickjs";
import { internal } from "lith:internal:core";

export interface QuickJSOptions {
  /** The most bytes that the engine may use, and that one operation may copy out of it. Without it only the machine sets a limit. */
  memoryLimit?: number;
  /** The most milliseconds from the start of an operation until its result is taken, the functions of the program that it calls included. */
  timeout?: number;
  /** Gets what a promise of JavaScript is rejected with that nothing handles. Without it the program ends as for its own. */
  onUnhandledRejection?: (reason: unknown) => void;
}

export interface QuickJSEvaluateOptions {
  /** The name of the source in stack traces. */
  filename?: string;
}

/** An engine with its own global object. It is closed with `using` or `close()`, which frees everything in it. */
export class QuickJS {
  #engine: __QjsEngine;

  constructor(options: QuickJSOptions = {}) {
    this.#engine = new __QjsEngine(limit("memoryLimit", options.memoryLimit), limit("timeout", options.timeout), options.onUnhandledRejection);
  }

  /** The value of the script `code`. The compiler expands a direct call, for its type. */
  evaluate<T = unknown>(code: string, options?: QuickJSEvaluateOptions): T {
    return evaluate<T>(this, code, options);
  }

  /** Makes `value` the global variable `name` of JavaScript. The compiler expands a direct call, for its type. */
  set<T>(name: string, value: T): void {
    return set<T>(this, name, value);
  }

  /** The bytes that the engine uses. */
  get memoryUsage(): number {
    return this.#engine.closed ? 0 : q.memory(this.#engine.index);
  }

  /** Frees the engine. Functions that came from it throw from now on, and promises that wait for it are rejected. */
  close(): void {
    this.#engine.close();
  }

  [Symbol.dispose](): void {
    this.#engine.close();
  }

  /** @internal */
  @internal static __engineOf(js: QuickJS): __QjsEngine {
    return js.#engine;
  }
}

function limit(name: string, value: number | undefined): number {
  if (value === undefined) return 0;
  if (!(value > 0) || value > Number.MAX_SAFE_INTEGER) throw new RangeError(`QuickJS: ${name} must be a positive number`);
  return Math.ceil(value);
}

// What the compiler expands the two methods into (packages/std/macros/quickjs.ts). `type` names the
// declared type, and `make` makes its codecs.

/** @internal */
export function __qjsEvaluate<T>(js: QuickJS, code: string, options: QuickJSEvaluateOptions | undefined, type: string, make: __QjsMake): T {
  const e = QuickJS.__engineOf(js);
  e.open();
  const status = q.evaluate(e.index, code, options?.filename ?? "<evaluate>");
  if (status !== 0) e.fail(status);
  return __qjsTakeResult(e, e.table(type, make)[0]!) as T;
}
/** @internal */
export function __qjsSet(js: QuickJS, name: string, value: unknown, type: string, make: __QjsMake): void {
  const e = QuickJS.__engineOf(js);
  e.open();
  try {
    e.table(type, make)[0]!.push(e, value);
    e.read(q.setGlobal(e.index, name));
  } finally {
    e.end();
  }
}

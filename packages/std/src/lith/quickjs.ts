// lith:quickjs: runs JavaScript in an engine of its own (QuickJS), on the calling thread.
//
//   using js = new QuickJS({ memoryLimit: 32 << 20, timeout: 50 });
//   js.set("price", (id: string): number => prices.get(id) ?? 0);
//   const rule = js.evaluate<(id: string) => number>("id => price(id) * 0.9");
//   rule("a");
//
// Both sides keep their own heap. Plain data is copied, functions and promises cross as wrappers: a call goes to the other
// side, and a promise settles when the other one does. What comes from JavaScript is checked against the declared type.
//
import { __QjsEngine, __qjsFinish, __qjsTakeResult, type __QjsMake } from "./quickjs-engine.js";
import * as q from "lith:native:quickjs";

export { QuickJSLimitError } from "./quickjs-engine.js";

export interface QuickJSOptions {
  /** The most bytes that the engine may use. Without it only the machine sets a limit. */
  memoryLimit?: number;
  /** The most milliseconds from entering JavaScript to its return, the functions of the program that it calls included. */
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
    void code; void options;
    return unexpanded("evaluate");
  }

  /** Makes `value` the global variable `name` of JavaScript. The compiler expands a direct call, for its type. */
  set<T>(name: string, value: T): void {
    void name; void value;
    unexpanded("set");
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
  static __engineOf(js: QuickJS): __QjsEngine {
    return js.#engine;
  }
}

function limit(name: string, value: number | undefined): number {
  if (value === undefined) return 0;
  if (!(value > 0) || value > Number.MAX_SAFE_INTEGER) throw new RangeError(`QuickJS: ${name} must be a positive number`);
  return Math.ceil(value);
}
function unexpanded(method: string): never {
  throw new TypeError(`QuickJS: ${method} has to be called directly, because the compiler needs its type`);
}

// What the compiler expands the two methods into (packages/compiler/src/fe/passes/t2/t2-quickjs.ts). `type` names the
// declared type, and `make` makes its codecs.

/** @internal */
export function __qjsEvaluate<T>(js: QuickJS, code: string, options: QuickJSEvaluateOptions | undefined, type: string, make: __QjsMake): T {
  const e = QuickJS.__engineOf(js);
  e.open();
  const codec = e.table(type, make)[0]!;
  __qjsFinish(e, q.evaluate(e.index, code, options?.filename ?? "<evaluate>"));
  return __qjsTakeResult(e, codec) as T;
}
/** @internal */
export function __qjsSet(js: QuickJS, name: string, value: unknown, type: string, make: __QjsMake): void {
  const e = QuickJS.__engineOf(js);
  e.open();
  e.table(type, make)[0]!.push(e, value);
  __qjsFinish(e, q.setGlobal(e.index, name));
}

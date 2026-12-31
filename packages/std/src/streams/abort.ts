import { is, internal } from "lith:internal:core";
// AbortController / AbortSignal (DOM §3.1–3.2), the part the streams need: a signal with an abort
// reason, internal abort algorithms (pipeTo's signal, WritableStreamDefaultController.signal),
// `aborted`, `reason`, `throwIfAborted()`, `AbortSignal.abort()`. AbortSignal is an EventTarget (DOM §3.2): addEventListener /
// removeEventListener("abort") and the `onabort` handler share ONE ordered listener list (the handler takes the slot of its first
// non-null assignment, as an event handler IDL attribute does); every listener gets an Event of type "abort". Internal abort
// algorithms run first. DOMException carries just name / message / code.

import { reflect } from "lith:reflect";
import { __PlatformObject, __fields, type __Shown } from "../values/platform.js";
import { weakCell, weakDeref } from "lith:internal:runtime";
import { Console$error } from "../text/console.js";
import { __abortTimeout } from "../async/timers.js";
import { DOMException, RangeError } from "../values/errors.js";
import { Event, EventTarget, type AddEventListenerOptions, type EventListenerObject } from "../async/events.js";

// What a source holds of a composite, and the timer of AbortSignal.timeout of its signal. Neither may keep an unused signal
// (and all its other sources) alive; listeners and pending internal work do, until abort.
class Dependent {
  // A bare weak cell: a WeakRef would also keep the signal alive until the end of the job that makes it.
  readonly #cell: unknown;
  observed: AbortSignal | null = null;

  constructor(signal: AbortSignal) {
    this.#cell = weakCell(signal);
  }

  target(): AbortSignal | undefined {
    return this.observed ?? (weakDeref(this.#cell) as AbortSignal | undefined);
  }
}

// The deadline of AbortSignal.timeout.
function expire(link: Dependent): void {
  const signal = link.target();
  link.observed = null;
  if (signal === undefined) return;
  signal.__link = null;
  __abortSignalAbort(signal, new DOMException("The operation was aborted due to timeout", "TimeoutError"));
}

@internal
export class AbortSignal extends EventTarget {
  __sources: AbortSignal[] | null = null;
  __link: Dependent | null = null;
  __dependents: Dependent[] | null = null;
  // how many dependents are observed: they keep this signal alive too
  __watched: number = 0;
  __reason: unknown = undefined;
  __aborted: boolean = false;
  __algorithms: (() => void)[] = [];
  // False until anything listens: the many internal signals (pipeTo, request bodies) then abort without building an Event.
  __listening: boolean = false;
  #handler: ((this: AbortSignal, ev: Event) => unknown) | null = null;
  __handlerListener: ((ev: Event) => void) | null = null;

  override get "@@toStringTag"(): string { return "AbortSignal"; }
  @internal override __shown(): __Shown { return __fields("AbortSignal", ["aborted", this.aborted]); }

  get onabort(): ((this: AbortSignal, ev: Event) => unknown) | null {
    return this.#handler;
  }

  set onabort(handler: ((this: AbortSignal, ev: Event) => unknown) | null) {
    this.#handler = handler;
    if (handler === null && this.__handlerListener !== null) {
      this.removeEventListener("abort", this.__handlerListener);
      this.__handlerListener = null;
    } else if (handler !== null && this.__handlerListener === null) {
      this.__handlerListener = (ev: Event): void => this.#runHandler(ev);
      this.addEventListener("abort", this.__handlerListener);
    }
  }

  // The `onabort` slot of the listener list. DOM reports a handler's exception without throwing it back into the caller (which
  // may itself be running WritableStreamAbort or another abort algorithm).
  #runHandler(ev: Event): void {
    const h = this.#handler;
    if (h === null) return;
    try {
      h.call(this, ev);
    } catch (e) {
      Console$error("Uncaught exception in onabort:", e);
    }
  }

  override addEventListener(type: string, callback: ((this: EventTarget, evt: Event) => void) | EventListenerObject | null, options?: AddEventListenerOptions | boolean): void {
    this.__listening = true;
    super.addEventListener(type, callback, options);
    this.__retain();
  }

  @internal override __retain(): void {
    const link = this.__link;
    if (link === null) return;
    const observed = this.__watched > 0 || this.__algorithms.length > 0 || this.__hasAbortListener();
    if (observed !== (link.observed !== null)) this.__observe(link, observed);
  }

  @internal __observe(link: Dependent, observed: boolean): void {
    link.observed = observed ? this : null;
    if (this.__sources === null) return;
    for (const source of this.__sources) {
      source.__watched += observed ? 1 : -1;
      source.__retain();
    }
  }

  @internal __unfollow(): void {
    const link = this.__link;
    if (link !== null && this.__sources !== null) {
      for (const source of this.__sources) {
        const deps = source.__dependents;
        if (deps !== null) {
          const i = deps.indexOf(link);
          if (i >= 0) deps.splice(i, 1);
        }
      }
      if (link.observed !== null) this.__observe(link, false);
      this.__link = null;
      this.__sources = null;
    }
  }

  // The first reason stays.
  @internal __mark(reason: unknown): void {
    this.__aborted = true;
    this.__reason = reason;
    this.__unfollow();
  }

  // Marks every signal made from this one with any(), before a callback of any of them runs. Those have no dependents themselves.
  @internal __markDependents(): AbortSignal[] | null {
    const deps = this.__dependents;
    this.__dependents = null;
    if (deps === null) return null;
    const marked: AbortSignal[] = [];
    for (const dep of deps) {
      const target = dep.target();
      if (target === undefined || target.__aborted) continue;
      target.__mark(this.__reason);
      marked.push(target);
    }
    return marked;
  }

  // "run the abort steps"
  @internal __runAbort(): void {
    const algorithms = this.__algorithms;
    this.__algorithms = [];
    for (let i = 0; i < algorithms.length; i++) {
      const f = algorithms[i]!;
      f();
    }
    if (this.__listening) this.dispatchEvent(new Event("abort"));
  }

  get aborted(): boolean {
    return this.__aborted;
  }

  get reason(): unknown {
    return this.__reason;
  }

  throwIfAborted(): void {
    if (this.__aborted) throw this.__reason;
  }

  static timeout(ms: number): AbortSignal {
    if (!(ms >= 0 && ms <= 4294967295 && ms % 1 === 0)) throw new RangeError("Invalid timeout");
    const signal = new AbortSignal();
    const link = new Dependent(signal);
    signal.__link = link;
    __abortTimeout(expire, link, ms);
    return signal;
  }

  static any(signals: readonly AbortSignal[]): AbortSignal {
    const sources: AbortSignal[] = [];
    for (const source of signals) {
      if (source.aborted) return AbortSignal.abort(source.reason);
      const upstream = source.__sources;
      if (upstream === null) {
        if (!sources.includes(source)) sources.push(source);
      } else {
        for (const parent of upstream) if (!sources.includes(parent)) sources.push(parent);
      }
    }
    const result = new AbortSignal();
    if (sources.length === 0) return result;
    const link = new Dependent(result);
    result.__link = link;
    result.__sources = sources;
    for (const source of sources) {
      const deps: Dependent[] = source.__dependents ?? [];
      // Reclaim weak slots on reuse even if the source never aborts.
      if (deps.length > 0 && (deps.length & (deps.length - 1)) === 0) {
        let live = 0;
        for (const dep of deps) {
          if (dep.target() !== undefined) deps[live++] = dep;
        }
        deps.length = live;
      }
      deps.push(link);
      source.__dependents = deps;
    }
    return result;
  }

  static abort(reason?: unknown): AbortSignal {
    const s = new AbortSignal();
    s.__aborted = true;
    s.__reason = is.undefined(reason) ? new DOMException("This operation was aborted", "AbortError") : reason;
    return s;
  }
}

// "add an algorithm to an AbortSignal"
export function __abortSignalAdd(s: AbortSignal, f: () => void): void {
  if (s.__aborted) return;
  s.__algorithms.push(f);
  s.__retain();
}

// "remove an algorithm from an AbortSignal"
export function __abortSignalRemove(s: AbortSignal, f: () => void): void {
  const a = s.__algorithms;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === f) {
      a.splice(i, 1);
      s.__retain();
      return;
    }
  }
}

// "signal abort"
export function __abortSignalAbort(s: AbortSignal, reason: unknown): void {
  if (s.__aborted) return;
  s.__mark(is.undefined(reason) ? new DOMException("This operation was aborted", "AbortError") : reason);
  const dependents = s.__markDependents();
  s.__runAbort();
  if (dependents !== null) for (const d of dependents) d.__runAbort();
}

@internal
export class AbortController extends __PlatformObject {
  readonly __signal: AbortSignal = new AbortSignal();
  @reflect get signal(): AbortSignal { return this.__signal; }
  abort(reason?: unknown): void {
    __abortSignalAbort(this.__signal, reason);
  }
  get "@@toStringTag"(): string { return "AbortController"; }
  @internal override __shown(): __Shown { return __fields("AbortController", ["signal", this.__signal], "AbortController {}"); }
}

export {
  AbortController as __lib_AbortController,
  AbortSignal as __lib_AbortSignal,
};

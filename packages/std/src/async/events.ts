import { reflect } from "lith:reflect";
import { internal, is, str } from "lith:internal:core";
// EventTarget / Event / CustomEvent (DOM §2): the target-only part (no tree, so no capturing / bubbling path:
// dispatch runs the listeners of the target itself, eventPhase AT_TARGET). User classes may extend all three.
//
// Semantics (as Node's EventTarget, which follows the DOM standard here):
//   - addEventListener(type, callback, options): callback is a function (called with `this` = the target) or an object
//     with handleEvent (called as its method); null is ignored. options is a boolean (capture) or
//     { capture, once, passive, signal }. A listener with the same type, callback and capture is not added twice.
//     An already aborted signal adds nothing; aborting the signal later removes the listener.
//   - removeEventListener(type, callback, options): matches type, callback and capture; a removed listener is not called
//     by a dispatch already in progress.
//   - dispatchEvent(event): InvalidStateError when the event is being dispatched or was not initialized; runs the
//     listeners registered when the dispatch started, in order (once: removed before the call; passive: preventDefault
//     is ignored inside); stopImmediatePropagation stops the rest. A listener that throws does not stop the dispatch:
//     the exception is reported as uncaught after the current task (Node: process.nextTick → 'uncaughtException').
//     Returns false iff a listener cancelled the event (preventDefault on a cancelable event).
//   - Event: type, target / currentTarget / srcElement, eventPhase, bubbles / cancelable / composed (from the init
//     dictionary), defaultPrevented, returnValue, cancelBubble, isTrusted (always false), timeStamp (performance.now()),
//     composedPath(), the phase constants. CustomEvent adds `detail` (default null).
// Not here: capturing / bubbling through a tree (there is none), generic `on<type>` handler attributes (AbortSignal alone has
// `onabort`, which registers one listener of its own in streams/abort.ts).

import { __PlatformObject, __fields, type __Shown } from "../values/platform.js";
import { __className } from "../values/core.js";
import { DOMException, TypeError } from "../values/errors.js";
import { AbortSignal, __abortSignalAdd, __abortSignalRemove } from "../streams/abort.js";
import { Performance$now } from "../crypto/crypto.js";
import { __reportError } from "./promise.js";

const NONE = 0;
const CAPTURING_PHASE = 1;
const AT_TARGET = 2;
const BUBBLING_PHASE = 3;

export interface EventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
}

export interface CustomEventInit<T = unknown> extends EventInit {
  detail?: T;
}

export interface EventListenerObject {
  handleEvent(evt: Event): void;
}

export interface EventListenerOptions {
  capture?: boolean;
}

export interface AddEventListenerOptions extends EventListenerOptions {
  once?: boolean;
  passive?: boolean;
  signal?: AbortSignal;
}

type Listener = ((this: EventTarget, evt: Event) => void) | EventListenerObject;

class __Listener {
  type: string;
  callback: Listener;
  capture: boolean;
  once: boolean;
  passive: boolean;
  removed: boolean;
  // the signal that removes it, and what it runs then
  signal: AbortSignal | null;
  onabort: (() => void) | null;
  constructor(type: string, callback: Listener, capture: boolean, once: boolean, passive: boolean) {
    this.type = type;
    this.callback = callback;
    this.capture = capture;
    this.once = once;
    this.passive = passive;
    this.removed = false;
    this.signal = null;
    this.onabort = null;
  }
}

export class Event extends __PlatformObject {
  get "@@toStringTag"(): string { return "Event"; }
  static readonly NONE: number = NONE;
  static readonly CAPTURING_PHASE: number = CAPTURING_PHASE;
  static readonly AT_TARGET: number = AT_TARGET;
  static readonly BUBBLING_PHASE: number = BUBBLING_PHASE;
  @reflect get NONE(): number { return NONE; }
  @reflect get CAPTURING_PHASE(): number { return CAPTURING_PHASE; }
  @reflect get AT_TARGET(): number { return AT_TARGET; }
  @reflect get BUBBLING_PHASE(): number { return BUBBLING_PHASE; }

  #type: string;
  #bubbles: boolean;
  #cancelable: boolean;
  #composed: boolean;
  #target: EventTarget | null = null;
  #current: EventTarget | null = null;
  #phase: number = NONE;
  #canceled: boolean = false;
  #stop: boolean = false;
  #stopImmediate: boolean = false;
  #dispatching: boolean = false;
  #inPassive: boolean = false;
  #timeStamp: number;

  constructor(type: string, eventInitDict?: EventInit) {
    super();
    this.#type = __eventString(type);
    this.#bubbles = eventInitDict !== undefined && eventInitDict.bubbles === true;
    this.#cancelable = eventInitDict !== undefined && eventInitDict.cancelable === true;
    this.#composed = eventInitDict !== undefined && eventInitDict.composed === true;
    this.#timeStamp = Performance$now();
  }

  get type(): string { return this.#type; }
  get target(): EventTarget | null { return this.#target; }
  get srcElement(): EventTarget | null { return this.#target; }
  get currentTarget(): EventTarget | null { return this.#current; }
  get eventPhase(): number { return this.#phase; }
  get bubbles(): boolean { return this.#bubbles; }
  get cancelable(): boolean { return this.#cancelable; }
  get composed(): boolean { return this.#composed; }
  get defaultPrevented(): boolean { return this.#canceled; }
  get isTrusted(): boolean { return false; }
  get timeStamp(): number { return this.#timeStamp; }
  get returnValue(): boolean { return !this.#canceled; }
  set returnValue(v: boolean) {
    if (!v) this.preventDefault();
  }
  get cancelBubble(): boolean { return this.#stop; }
  set cancelBubble(v: boolean) {
    if (v) this.#stop = true;
  }

  preventDefault(): void {
    if (this.#cancelable && !this.#inPassive) this.#canceled = true;
  }
  stopPropagation(): void {
    this.#stop = true;
  }
  stopImmediatePropagation(): void {
    this.#stop = true;
    this.#stopImmediate = true;
  }
  composedPath(): EventTarget[] {
    const t = this.#current;
    return this.#dispatching && t !== null ? [t] : [];
  }

  // ---- dispatch (EventTarget.dispatchEvent) ----
  @internal static __begin(e: Event, target: EventTarget): void {
    if (e.#dispatching) throw new DOMException("The event is already being dispatched.", "InvalidStateError");
    e.#dispatching = true;
    e.#target = target;
    e.#current = target;
    e.#phase = AT_TARGET;
  }
  @internal static __stopped(e: Event): boolean {
    return e.#stopImmediate;
  }
  @internal static __passive(e: Event, on: boolean): void {
    e.#inPassive = on;
  }
  @internal static __end(e: Event): boolean {
    e.#dispatching = false;
    e.#current = null;
    e.#phase = NONE;
    e.#stop = false;
    e.#stopImmediate = false;
    return !e.#canceled;
  }
}

// ToString of an event type (DOMString conversion)
function __eventString(v: unknown): string {
  return is.string(v) ? (v as string) : String(v);
}

export class CustomEvent<T = unknown> extends Event {
  override get "@@toStringTag"(): string { return "CustomEvent"; }
  #detail: T | null;
  constructor(type: string, eventInitDict?: CustomEventInit<T>) {
    super(type, eventInitDict);
    // is.undefined does not narrow: `!== undefined` on a `T | undefined` gives `T & ({} | null)`, outside the type model
    const detail = eventInitDict === undefined ? undefined : eventInitDict.detail;
    this.#detail = is.undefined(detail) ? null : (detail as T);
  }
  get detail(): T | null { return this.#detail; }
}

function captureOf(options: unknown): boolean {
  if (is.boolean(options)) return options as boolean;
  if (is.undefined(options) || is.null(options)) return false;
  return (options as EventListenerOptions).capture === true;
}

export class EventTarget extends __PlatformObject {
  get "@@toStringTag"(): string { return "EventTarget"; }
  // As in Node, of an instance of a subclass only the name.
  @internal override __shown(): __Shown { return __fields(__className(this), [], __className(this)); }
  #listeners: __Listener[] = [];

  @internal __hasAbortListener(): boolean {
    for (const listener of this.#listeners) if (listener.type === "abort") return true;
    return false;
  }

  /** A listener is gone (AbortSignal: it may be let go of). */
  @internal __retain(): void {}

  constructor() { super(); }

  addEventListener(type: string, callback: Listener | null, options?: AddEventListenerOptions | boolean): void {
    if (callback === null || is.undefined(callback)) return;
    const t = __eventString(type);
    const capture = captureOf(options);
    let once = false;
    let passive = false;
    let signal: AbortSignal | undefined = undefined;
    if (!is.boolean(options) && !is.undefined(options) && !is.null(options)) {
      const o = options as AddEventListenerOptions;
      once = o.once === true;
      passive = o.passive === true;
      signal = o.signal;
    }
    if (signal !== undefined && signal.aborted) return;
    const ls = this.#listeners;
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i]!;
      if (str.equals(l.type, t) && l.callback === callback && l.capture === capture) return;
    }
    const l = new __Listener(t, callback, capture, once, passive);
    ls.push(l);
    if (signal !== undefined) {
      const onabort = (): void => this.#remove(l);
      l.signal = signal;
      l.onabort = onabort;
      __abortSignalAdd(signal, onabort);
    }
  }

  removeEventListener(type: string, callback: Listener | null, options?: EventListenerOptions | boolean): void {
    if (callback === null || is.undefined(callback)) return;
    const t = __eventString(type);
    const capture = captureOf(options);
    const ls = this.#listeners;
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i]!;
      if (str.equals(l.type, t) && l.callback === callback && l.capture === capture) {
        this.#remove(l);
        return;
      }
    }
  }

  #remove(l: __Listener): void {
    l.removed = true;
    if (l.signal !== null && l.onabort !== null) __abortSignalRemove(l.signal, l.onabort);
    l.signal = null;
    l.onabort = null;
    const ls = this.#listeners;
    for (let i = 0; i < ls.length; i++) {
      if (ls[i] === l) {
        ls.splice(i, 1);
        this.__retain();
        return;
      }
    }
  }

  dispatchEvent(event: Event): boolean {
    if (!(event instanceof Event)) throw new TypeError("The \"event\" argument must be an instance of Event.");
    Event.__begin(event, this);
    // the listeners registered when the dispatch starts (later additions are not called, removals are honoured)
    const snapshot = this.#listeners.slice();
    const type = event.type;
    for (let i = 0; i < snapshot.length; i++) {
      const l = snapshot[i]!;
      if (l.removed || !str.equals(l.type, type)) continue;
      if (l.once) this.#remove(l);
      if (l.passive) Event.__passive(event, true);
      try {
        const cb = l.callback;
        if (is.function(cb)) (cb as (this: EventTarget, evt: Event) => void).call(this, event); // `this` is the target
        else (cb as EventListenerObject).handleEvent(event);
      } catch (e) {
        // reported, not propagated (DOM "report an exception"; Node rethrows it on the next tick)
        __reportError(e);
      }
      if (l.passive) Event.__passive(event, false);
      if (Event.__stopped(event)) break;
    }
    return Event.__end(event);
  }
}

export {
  CustomEvent as __lib_CustomEvent,
  Event as __lib_Event,
  EventTarget as __lib_EventTarget,
};

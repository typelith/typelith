import { const as abi } from "lith:internal:core";
// lith:worker — threads with their own isolate. A subset of Node's `node:worker_threads` with
// the same names and meaning; the implementation for Node re-exports it (packages/host-node/src/lith/worker.mjs).
//
//   import { Worker, isMainThread, parentPort, workerData } from "lith:worker";
//   const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { n: 3 } });
//   w.on("message", (m: unknown) => console.log(m));
//
// Each Worker runs its own statically resolved module; messages are structured
// clones (a SharedArrayBuffer in them is shared, not copied).

import {
  isolateReferenceRelease, isolateRequestExit, portBind, portClose, portOpen, portRef,
  workerData as takeWorkerData, workerPost, workerPostParent, workerStart, workerThreadId,
} from "lith:internal:runtime";
import type { Detached, IsolateReference, PortToken } from "lith:internal:runtime";
import { __detach, __uncaughtOf } from "../values/clone.js";
import { __reportError } from "../async/promise.js";
import { setTimeout } from "../async/timers.js";
import { inspectValue } from "../text/console.js";
import { Error } from "../values/errors.js";

// lith-abi: abi.STATUS_EXCEPTION / abi.STATUS_CLOSED on a Worker's port (the exit notices), abi.PORT_KEEP_ALIVE, abi.MESSAGE_PORT,
// abi.MESSAGE_ERROR_PORT (an embedding host reports a failure to `messageerror`).

/** 0 on the main thread; Workers are numbered 1, 2, … in the order they started (in the whole process). */
export const threadId: number = workerThreadId();
export const isMainThread: boolean = threadId === 0;
/** A clone of the `workerData` option the Worker was started with; null on the main thread. */
export const workerData: unknown = takeWorkerData();

type Listener = (value: unknown) => void;

// An event's listeners in registration order; `once` listeners are removed before they run.
class Listeners {
  #list: { readonly run: Listener; readonly once: boolean; fired: boolean }[] = [];
  readonly #used: (used: boolean) => void;
  /** `used` hears of the first listener that is added and of the last one that is removed. */
  constructor(used: (used: boolean) => void = (_used: boolean): void => {}) { this.#used = used; }
  get size(): number { return this.#list.length; }
  add(run: Listener, once: boolean): void {
    this.#list.push({ run, once, fired: false });
    if (this.#list.length === 1) this.#used(true);
  }
  #removeAt(i: number): void {
    this.#list.splice(i, 1);
    if (this.#list.length === 0) this.#used(false);
  }
  remove(f: Listener): void {
    for (let i = this.#list.length - 1; i >= 0; i--) {
      if (this.#list[i]!.run === f) {
        this.#removeAt(i);
        return;
      }
    }
  }
  emit(value: unknown): void {
    for (const l of this.#list.slice()) {
      if (l.once) { // this registration: the same function may have others
        if (l.fired) continue;
        l.fired = true;
        const i = this.#list.indexOf(l);
        if (i >= 0) this.#removeAt(i);
      }
      const run = l.run;
      run(value);
    }
  }
}

export interface WorkerOptions {
  workerData?: unknown;
}

type StartProgram = (port: PortToken, data: Detached) => IsolateReference;

function messageError(status: number): Error {
  if (status === abi.STATUS_OUT_OF_MEMORY) return new Error("Out of memory adopting worker message");
  return new Error("DataCloneError: cannot adopt worker message");
}

function unknownEvent(event: string): Error {
  return new Error("lith:worker: unsupported event \"" + event + "\"");
}

export class Worker {
  #reference: IsolateReference | null;
  #port: PortToken | null;
  // As in Node, the thread and its message channel each keep the process alive. A first listener for "message" refers
  // the channel, the removal of the last one lets it go, also after unref().
  #threadRef = true;
  #channelRef = false;
  #message = new Listeners((used: boolean): void => {
    this.#channelRef = used;
    this.#refer();
    this.#stopped = !used;
    if (used) this.#deliverLater();
  });
  // After the removal of the last listener messages wait for the next one. Before the first one they are lost, as in Node.
  #stopped = false;
  #waiting: unknown[] = [];
  #error = new Listeners();
  #messageError = new Listeners();
  #exit = new Listeners();
  #exited: Promise<number>;
  #settle: (code: number) => void;

  constructor(filename: URL, options?: WorkerOptions);
  /** @internal Compiler-private overload: user source is rejected by TSS1087. */
  constructor(entry: number, options?: WorkerOptions);
  /** @internal Toolchain-private (lith:internal:jit startProgramWorker). */
  constructor(entry: StartProgram, options?: WorkerOptions);
  constructor(entry: number | URL | StartProgram, options?: WorkerOptions) {
    const program = typeof entry === "function" ? entry : undefined;
    if (typeof entry !== "number" && program === undefined) throw new Error("lith:worker: Worker URL must be lowered by the compiler");
    let settle: (code: number) => void = (_code: number): void => {};
    this.#exited = new Promise<number>((resolve: (code: number) => void): void => { settle = resolve; });
    this.#settle = settle;
    const data = __detach(options === undefined ? undefined : options.workerData);
    const port = portOpen((status: number, payload: unknown): void => { this.#receive(status, payload); }, abi.PORT_KEEP_ALIVE);
    try {
      this.#reference = program !== undefined
        ? program(port, data)
        : workerStart(entry as number, port, data);
    } catch (e) {
      portClose(port);
      throw e;
    }
    this.#port = port;
  }

  #deliverLater(): void {
    if (this.#waiting.length > 0) setTimeout((): void => this.#deliver(), 0);
  }
  // One message for each task, so that the jobs of a listener run before the next message.
  #deliver(): void {
    if (this.#stopped || this.#waiting.length === 0) return;
    const value = this.#waiting.shift();
    this.#message.emit(value);
    if (!this.#stopped) this.#deliverLater();
  }

  #receive(status: number, payload: unknown): void {
    if (status === abi.STATUS_CLOSED) {
      for (const value of this.#waiting.splice(0)) this.#message.emit(value);
      const code = payload as number;
      if (this.#port !== null) portClose(this.#port);
      this.#port = null;
      if (this.#reference !== null) isolateReferenceRelease(this.#reference);
      this.#reference = null;
      this.#settle(code);
      this.#exit.emit(code);
    } else if (status === abi.STATUS_EXCEPTION) {
      const error = payload === undefined ? new Error("Worker terminated by an uncaught exception") : __uncaughtOf(payload);
      if (this.#error.size > 0) this.#error.emit(error);
      // Nobody listens: it is an uncaught error of this program, as in Node.
      else __reportError(error instanceof Error ? error : new Error("Unhandled error. (" + inspectValue(error, 2) + ")"));
    } else if (status === abi.STATUS_OK) {
      if (this.#stopped || this.#waiting.length > 0) this.#waiting.push(payload);
      else this.#message.emit(payload);
    } else {
      this.#messageError.emit(messageError(status));
    }
  }

  #listeners(event: string): Listeners {
    if (event === "message") return this.#message;
    if (event === "messageerror") return this.#messageError;
    if (event === "error") return this.#error;
    if (event === "exit") return this.#exit;
    throw unknownEvent(event);
  }

  /** Send a structured clone of `value` to the Worker's `parentPort` (dropped once the Worker has exited). */
  postMessage(value: unknown): void {
    if (this.#reference !== null) workerPost(this.#reference, abi.STATUS_OK, __detach(value));
  }
  /** "message" (the value), "messageerror" and "error" (an Error), "exit" (the exit code). A message that cannot be
   *  read is a "messageerror" only: a listener for "error" does not hear of it. */
  on(event: string, listener: Listener): Worker {
    this.#listeners(event).add(listener, false);
    return this;
  }
  once(event: string, listener: Listener): Worker {
    this.#listeners(event).add(listener, true);
    return this;
  }
  off(event: string, listener: Listener): Worker {
    this.#listeners(event).remove(listener);
    return this;
  }
  /** Stop the Worker as soon as possible; settles with its exit code (1, as in Node, unless it had already exited). */
  terminate(): Promise<number> {
    if (this.#reference !== null) isolateRequestExit(this.#reference, 1);
    return this.#exited;
  }
  /** Keep the process alive while the Worker runs (the default). */
  ref(): void {
    this.#threadRef = this.#channelRef = true;
    this.#refer();
  }
  /** Let the process end while the Worker runs, unless a "message" listener is added later. */
  unref(): void {
    this.#threadRef = this.#channelRef = false;
    this.#refer();
  }
  #refer(): void {
    if (this.#port !== null) portRef(this.#port, this.#threadRef || this.#channelRef);
  }
}

/** A Worker's end of the channel to its parent (`parentPort`). */
export class MessagePort {
  #closed = false;
  // Open while the port keeps the Worker alive: from the first "message" listener to the removal of the last one, and
  // as ref() and unref() say.
  #hold: PortToken | null = null;
  // Messages wait in the runtime until somebody listens for them; so does the report of one that cannot be read.
  #message = new Listeners((used: boolean): void => {
    this.#bind(abi.MESSAGE_PORT, used);
    this.#refer(used);
  });
  #messageError = new Listeners((used: boolean): void => this.#bind(abi.MESSAGE_ERROR_PORT, used));

  #bind(port: number, used: boolean): void {
    if (this.#closed) return;
    portBind(port, used ? (status: number, payload: unknown): void => {
      if (status === abi.STATUS_OK) this.#message.emit(payload);
      else this.#messageError.emit(messageError(status));
    } : null, 0);
  }
  #refer(keep: boolean): void {
    if (keep === (this.#hold !== null) || (keep && this.#closed)) return;
    if (this.#hold === null) {
      this.#hold = portOpen((_status: number, _payload: unknown): void => {}, abi.PORT_KEEP_ALIVE);
    } else {
      portClose(this.#hold);
      this.#hold = null;
    }
  }
  #listeners(event: string): Listeners {
    if (event === "message") return this.#message;
    if (event === "messageerror") return this.#messageError;
    throw unknownEvent(event);
  }
  postMessage(value: unknown): void {
    const message = __detach(value); // a closed port still refuses what cannot be cloned
    if (!this.#closed) workerPostParent(abi.STATUS_OK, message);
  }
  /** "message" or "messageerror" (a message that cannot be read). Listening for "message" keeps the Worker alive
   *  (as in Node) until close() or unref(). */
  on(event: string, listener: Listener): MessagePort {
    this.#listeners(event).add(listener, false);
    return this;
  }
  once(event: string, listener: Listener): MessagePort {
    this.#listeners(event).add(listener, true);
    return this;
  }
  off(event: string, listener: Listener): MessagePort {
    this.#listeners(event).remove(listener);
    return this;
  }
  /** Stop receiving; the Worker ends when nothing else keeps it alive. */
  close(): void {
    if (this.#closed) return;
    this.#bind(abi.MESSAGE_PORT, false);
    this.#bind(abi.MESSAGE_ERROR_PORT, false);
    this.#refer(false);
    this.#closed = true;
  }
  ref(): void { this.#refer(true); }
  unref(): void { this.#refer(false); }
}

/** The channel to the parent in a Worker; null on the main thread. */
export const parentPort: MessagePort | null = isMainThread ? null : new MessagePort();

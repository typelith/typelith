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
  detachClone, isolateReferenceRelease, isolateRequestExit, portBind, portClose, portOpen, portRef,
  workerData as takeWorkerData, workerPost, workerPostParent, workerStart, workerThreadId,
} from "lith:internal:runtime";
import type { Detached, IsolateReference, PortToken } from "lith:internal:runtime";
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
  get size(): number { return this.#list.length; }
  add(run: Listener, once: boolean): void { this.#list.push({ run, once, fired: false }); }
  remove(f: Listener): void {
    for (let i = this.#list.length - 1; i >= 0; i--) {
      if (this.#list[i]!.run === f) {
        this.#list.splice(i, 1);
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
        if (i >= 0) this.#list.splice(i, 1);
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
  #message = new Listeners();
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
    const data = detachClone(options === undefined ? undefined : options.workerData);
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

  #receive(status: number, payload: unknown): void {
    if (status === abi.STATUS_CLOSED) {
      const code = payload as number;
      if (this.#port !== null) portClose(this.#port);
      this.#port = null;
      if (this.#reference !== null) isolateReferenceRelease(this.#reference);
      this.#reference = null;
      this.#settle(code);
      this.#exit.emit(code);
    } else if (status === abi.STATUS_EXCEPTION) {
      this.#error.emit(new Error("Worker terminated by an uncaught exception"));
    } else if (status === abi.STATUS_OK) {
      this.#message.emit(payload);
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
    if (this.#reference !== null) workerPost(this.#reference, abi.STATUS_OK, detachClone(value));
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
    if (this.#port !== null) portRef(this.#port, true);
  }
  unref(): void {
    if (this.#port !== null) portRef(this.#port, false);
  }
}

/** A Worker's end of the channel to its parent (`parentPort`). */
export class MessagePort {
  #message = new Listeners();
  #messageError = new Listeners();
  #keepAlive = true;
  #closed = false;

  #bind(): void {
    if (this.#closed) return;
    if (this.#message.size === 0 && this.#messageError.size === 0) {
      this.#unbind();
      return;
    }
    const receive = (status: number, payload: unknown): void => {
      if (status === abi.STATUS_OK) this.#message.emit(payload);
      else this.#messageError.emit(messageError(status));
      if (this.#message.size === 0 && this.#messageError.size === 0) this.#bind(); // the last `once` listener ran
    };
    portBind(abi.MESSAGE_PORT, receive, this.#keepAlive ? abi.PORT_KEEP_ALIVE : 0);
    // a report to this port waits until somebody listens for it
    portBind(abi.MESSAGE_ERROR_PORT, this.#messageError.size === 0 ? null : receive, 0);
  }
  #unbind(): void {
    portBind(abi.MESSAGE_PORT, null, 0);
    portBind(abi.MESSAGE_ERROR_PORT, null, 0);
  }
  #listeners(event: string): Listeners {
    if (event === "message") return this.#message;
    if (event === "messageerror") return this.#messageError;
    throw unknownEvent(event);
  }
  postMessage(value: unknown): void {
    if (!this.#closed) workerPostParent(abi.STATUS_OK, detachClone(value));
  }
  /** "message" or "messageerror" (a message that cannot be read). Listening keeps the Worker alive (as in Node) until
   *  close() or unref(). */
  on(event: string, listener: Listener): MessagePort {
    this.#listeners(event).add(listener, false);
    this.#bind();
    return this;
  }
  once(event: string, listener: Listener): MessagePort {
    this.#listeners(event).add(listener, true);
    this.#bind();
    return this;
  }
  off(event: string, listener: Listener): MessagePort {
    this.#listeners(event).remove(listener);
    this.#bind();
    return this;
  }
  /** Stop receiving; the Worker ends when nothing else keeps it alive. */
  close(): void {
    if (this.#closed) return;
    this.#unbind();
    this.#closed = true;
  }
  ref(): void {
    this.#keepAlive = true;
    this.#bind();
  }
  unref(): void {
    this.#keepAlive = false;
    this.#bind();
  }
}

/** The channel to the parent in a Worker; null on the main thread. */
export const parentPort: MessagePort | null = isMainThread ? null : new MessagePort();

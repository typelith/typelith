// The engine behind lith:quickjs and the typed boundary to it.
//
// The native module works on a value stack (crates/lith-quickjs/native/quickjs_module.c). The compiler expands
// `evaluate<T>` and `set` into code that pushes and takes values of the declared type
// (packages/std/macros/quickjs.ts), out of the `__qjs*` functions below. A `push` puts exactly one value
// on the stack and a `take` removes exactly one, also when it throws.
import * as q from "lith:native:quickjs";
import { __isPromise } from "../async/promise.js";

/** JavaScript that was stopped because it reached a limit of its engine. The engine can be used further. */
export class QuickJSLimitError extends Error {
  readonly limit: "time" | "memory";
  constructor(limit: "time" | "memory") {
    super(limit === "time" ? "JavaScript ran longer than its engine allows" : "JavaScript needs more memory than its engine allows");
    this.name = "QuickJSLimitError";
    this.limit = limit;
  }
}

/** How values of one declared type cross. */
export interface __QjsCodec {
  push(e: __QjsEngine, value: unknown): void;
  /** `self`: the reference of the object that a function was read from, or -1. */
  take(e: __QjsEngine, self: number): unknown;
}
/** Makes the codecs of a type and of all types in it. They refer to each other through `table`. */
export type __QjsMake = (table: __QjsCodec[]) => __QjsCodec[];

/** A function of the program that JavaScript can call; `type` is the declared one. */
interface Host {
  readonly target: unknown;
  readonly type: string;
  readonly run: (e: __QjsEngine, target: unknown) => void;
}

// The order of the kinds in the native module
const UNDEFINED = 0, NULL = 1, BOOLEAN = 2, NUMBER = 3, STRING = 4, BIGINT = 5, ARRAY = 6, FUNCTION = 7, OBJECT = 8, PROMISE = 9, BYTES = 10;
const kindName = (kind: number): string => "undefined null boolean number string bigint array function object promise Uint8Array symbol".split(" ")[kind]!;
const THROWN = 1, OUT_OF_TIME = 2;

export class __QjsEngine {
  readonly index: number;
  closed = false;
  readonly #tables = new Map<string, __QjsCodec[]>();
  readonly #keys = new Map<string, number>();
  #closing = false;
  /** Operations that are not over: from their first argument to the last value of their result. */
  #running = 0;
  readonly #limited: boolean;
  #scheduled = false;
  readonly #unhandled: ((reason: unknown) => void) | undefined;
  readonly hosts: (Host | undefined)[] = [];
  readonly #freeHosts: number[] = [];
  readonly #hostIds = new Map<unknown, Map<string, number>>();
  /** The functions made for a reference, by declared type and receiver. */
  readonly #made = new Map<number, Map<string, WeakRef<object>>>();
  readonly #referenceOf = new WeakMap<object, number>();
  readonly #collected: FinalizationRegistry<readonly [number, number, string]>;
  /** Rejects the promises of the program that wait for JavaScript. */
  readonly #waiting = new Set<(reason: unknown) => void>();
  /** The error that `pushThrown` made its last JavaScript error of. */
  #thrown: unknown = undefined;

  constructor(memory: number, timeout: number, unhandled: ((reason: unknown) => void) | undefined) {
    this.index = q.create(id => { this.#dispatch(id); }, memory, timeout);
    if (this.index < 0) throw new QuickJSLimitError("memory");
    this.#unhandled = unhandled;
    this.#limited = memory > 0 || timeout > 0;
    this.#collected = new FinalizationRegistry<readonly [number, number, string]>(held => { this.#release(held[0], held[1], held[2]); });
  }

  /** JavaScript calls a function of the program. Nothing leaves this method as an exception. */
  #dispatch(id: number): void {
    try {
      const host = this.hosts[id]!;
      host.run(this, host.target);
    } catch (error) {
      this.pushThrown(error);
      q.raise(this.index);
    }
  }

  /** The codecs of a type, the first for the type itself. */
  table(type: string, make: __QjsMake): __QjsCodec[] {
    let table = this.#tables.get(type);
    if (table === undefined) {
      this.#tables.set(type, table = []);
      for (const codec of make(table)) table.push(codec);
    }
    return table;
  }

  /** The index of a property name. */
  key(name: string): number {
    let key = this.#keys.get(name);
    if (key === undefined) this.#keys.set(name, key = q.key(this.index, name));
    return key;
  }

  /** Begins an operation, which `end` has to follow. Those inside another one share its limits. */
  open(): void {
    if (this.closed || this.#closing) throw new TypeError("QuickJS: the engine is closed");
    if (this.#running++ === 0 && this.#limited) q.begin(this.index);
  }
  end(): void {
    if (--this.#running > 0) return;
    if (this.#closing) this.close();
    else this.schedule();
  }
  /** Ends an operation that JavaScript did not finish. */
  fail(status: number): never {
    try {
      throw this.failure(status);
    } finally {
      this.end();
    }
  }

  close(): void {
    if (this.closed) return;
    this.#closing = true;
    // What is running still needs the engine: it goes at the end of the outermost operation
    if (this.#running > 0) return;
    this.closed = true;
    q.close(this.index);
    this.hosts.length = 0;
    this.#hostIds.clear();
    this.#made.clear();
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const reject of waiting) reject(new TypeError("QuickJS: the engine was closed"));
  }

  failure(status: number): unknown {
    if (status === THROWN) return this.takeError();
    q.drop(this.index);
    return new QuickJSLimitError(status === OUT_OF_TIME ? "time" : "memory");
  }

  /** The microtasks of JavaScript run as one microtask of the program, so never in the middle of its synchronous code. */
  schedule(): void {
    if (this.#scheduled || !q.jobsPending(this.index)) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.closed) return;
      this.open();
      try {
        const status = q.runJobs(this.index);
        if (status !== 0) this.#report(this.failure(status));
        while (q.takeRejection(this.index)) this.#report(this.takeError());
      } finally {
        this.end();
      }
    });
  }
  #report(reason: unknown): void {
    const handler = this.#unhandled;
    queueMicrotask(() => {
      if (handler === undefined) throw reason;
      handler(reason);
    });
  }

  /** A property was read, which can run JavaScript. The value is on the stack. */
  read(status: number): void {
    if (status !== 0) throw this.failure(status);
  }

  // ---- errors ----

  mismatch(expected: string): never {
    const got = kindName(q.kind(this.index));
    q.drop(this.index);
    throw new TypeError(`QuickJS: expected ${expected}, got ${got}`);
  }

  /** The string on the stack could not be taken. */
  unread(): never {
    if (!q.refused(this.index)) this.mismatch("string");
    q.drop(this.index);
    throw new QuickJSLimitError("memory");
  }

  pushThrown(error: unknown): void {
    if (error instanceof Error) {
      q.pushError(this.index, error.name, error.message);
      this.#thrown = error;
    } else {
      try {
        pushUnknown(this, error);
      } catch {
        q.pushError(this.index, "Error", String(error));
      }
    }
  }

  /** What JavaScript threw. An error of the program that went through it is the same object again. */
  takeError(): unknown {
    const i = this.index;
    if (q.passed(i)) {
      q.drop(i);
      return this.#thrown;
    }
    if (!q.isError(i)) {
      const text = q.errorText(i, "");
      try {
        return takeUnknown(this);
      } catch {
        return new Error(text);
      }
    }
    const name = q.errorText(i, "name") ?? "Error", message = q.errorText(i, "message") ?? "", stack = q.errorText(i, "stack");
    q.drop(i);
    const error = name === "TypeError" ? new TypeError(message) : name === "RangeError" ? new RangeError(message)
      : name === "SyntaxError" ? new SyntaxError(message) : name === "ReferenceError" ? new ReferenceError(message) : new Error(message);
    if (error.name !== name) error.name = name;
    if (stack !== undefined) error.stack = `${name}: ${message}\n${stack.trimEnd()}`;
    return error;
  }

  // ---- functions ----

  addHost(target: unknown, type: string, run: (e: __QjsEngine, target: unknown) => void): number {
    const id = this.#freeHosts.pop() ?? this.hosts.length;
    this.hosts[id] = { target, type, run };
    return id;
  }
  /** Forgets the functions that JavaScript no longer has. */
  sweep(): void {
    for (let id = q.nextReleased(this.index); id >= 0; id = q.nextReleased(this.index)) {
      const host = this.hosts[id]!;
      const ids = this.#hostIds.get(host.target);
      if (ids?.get(host.type) === id) {
        ids.delete(host.type);
        if (ids.size === 0) this.#hostIds.delete(host.target);
      }
      this.hosts[id] = undefined;
      this.#freeHosts.push(id);
    }
  }

  pushFunction(target: object, type: string, run: (e: __QjsEngine, target: unknown) => void): void {
    const reference = this.#referenceOf.get(target);
    if (reference !== undefined) {
      q.pushRef(this.index, reference);
      return;
    }
    this.sweep();
    let ids = this.#hostIds.get(target);
    if (ids === undefined) this.#hostIds.set(target, ids = new Map<string, number>());
    let id = ids.get(type);
    if (id === undefined) ids.set(type, id = this.addHost(target, type, run));
    q.pushHost(this.index, id);
  }

  takeFunction(self: number, type: string, make: (e: __QjsEngine, reference: number, self: number) => unknown): unknown {
    const i = this.index;
    if (q.kind(i) !== FUNCTION) this.mismatch("function");
    const id = q.hostId(i);
    if (id >= 0 && this.hosts[id]!.type === type) {
      q.drop(i);
      return this.hosts[id]!.target;
    }
    const reference = q.hold(i), key = `${self} ${type}`;
    let made = this.#made.get(reference);
    if (made === undefined) this.#made.set(reference, made = new Map<string, WeakRef<object>>());
    const known = made.get(key)?.deref();
    if (known !== undefined) {
      q.release(i, reference);
      return known;
    }
    if (self >= 0) {
      q.pushRef(i, self);
      q.hold(i);
    }
    const f = make(this, reference, self) as object;
    made.set(key, new WeakRef<object>(f));
    this.#referenceOf.set(f, reference);
    this.#collected.register(f, [reference, self, key]);
    return f;
  }
  #release(reference: number, self: number, key: string): void {
    if (this.closed) return;
    const made = this.#made.get(reference);
    // Another function may have taken the place of the collected one
    if (made !== undefined && made.get(key)?.deref() === undefined) {
      made.delete(key);
      if (made.size === 0) this.#made.delete(reference);
    }
    q.release(this.index, reference);
    if (self >= 0) q.release(this.index, self);
  }

  // ---- promises ----

  pushPromise(promise: Promise<unknown>, push: (e: __QjsEngine, value: unknown) => void): void {
    const slot = q.pushPromise(this.index);
    if (slot < 0) return;
    const settle = (value: unknown, rejected: boolean): void => {
      if (this.closed) return;
      this.open();
      try {
        this.#settle(slot, value, rejected, push);
      } finally {
        this.end();
      }
    };
    promise.then(value => { settle(value, false); }, (reason: unknown) => { settle(reason, true); });
  }
  #settle(slot: number, value: unknown, rejected: boolean, push: (e: __QjsEngine, value: unknown) => void): void {
    let failed = rejected;
    if (!failed) {
      try {
        push(this, value);
      } catch (error) {
        failed = true;
        value = error;
      }
    }
    if (failed) this.pushThrown(value);
    this.read(q.settle(this.index, slot, failed ? 1 : 0));
    q.drop(this.index);
  }

  takePromise(take: (e: __QjsEngine) => unknown): Promise<unknown> {
    const i = this.index;
    if (q.kind(i) !== PROMISE) this.mismatch("promise");
    return new Promise<unknown>((resolve, reject) => {
      this.#waiting.add(reject);
      const settled = (e: __QjsEngine, done: unknown): void => {
        this.#waiting.delete(reject);
        q.pushArgument(i, 0);
        (done as (e: __QjsEngine) => void)(e);
      };
      this.sweep();
      q.pushHost(i, this.addHost((e: __QjsEngine) => {
        try {
          resolve(take(e));
        } catch (error) {
          reject(error);
        }
      }, "", settled));
      q.pushHost(i, this.addHost((e: __QjsEngine) => { reject(e.takeError()); }, "", settled));
      this.read(q.then(i));
      q.drop(i);
    });
  }
}

// ---- what the compiler expands into ----

/** Takes the result of an operation, which ends it. */
export function __qjsTakeResult(e: __QjsEngine, codec: __QjsCodec): unknown {
  try {
    return codec.take(e, -1);
  } finally {
    e.end();
  }
}

export function __qjsPushNumber(e: __QjsEngine, v: number): void { q.pushNumber(e.index, v); }
export function __qjsPushString(e: __QjsEngine, v: string): void { q.pushString(e.index, v); }
export function __qjsPushBoolean(e: __QjsEngine, v: boolean): void { q.pushBoolean(e.index, v); }
export function __qjsPushUndefined(e: __QjsEngine): void { q.pushUndefined(e.index); }
export function __qjsTakeNumber(e: __QjsEngine): number {
  const v = q.takeNumber(e.index);
  if (v !== v && q.mismatched(e.index)) e.mismatch("number");
  return v;
}
export function __qjsTakeString(e: __QjsEngine): string {
  return q.takeString(e.index) ?? e.unread();
}
export function __qjsTakeBoolean(e: __QjsEngine): boolean {
  const v = q.takeBoolean(e.index);
  if (!v && q.mismatched(e.index)) e.mismatch("boolean");
  return v;
}
export function __qjsTakeVoid(e: __QjsEngine): void { q.drop(e.index); }
export function __qjsPush(e: __QjsEngine, table: __QjsCodec[], row: number, v: unknown): void { table[row]!.push(e, v); }
export function __qjsTake(e: __QjsEngine, table: __QjsCodec[], row: number): unknown { return table[row]!.take(e, -1); }

/** A type without parts. `unknown` is plain data. */
export class __QjsPrimitive implements __QjsCodec {
  readonly #type: string;
  constructor(type: string) {
    this.#type = type;
  }
  push(e: __QjsEngine, v: unknown): void {
    switch (this.#type) {
      case "number": q.pushNumber(e.index, v as number); return;
      case "string": q.pushString(e.index, v as string); return;
      case "void": q.pushUndefined(e.index); return;
      case "Error": e.pushThrown(v); return;
      default: pushUnknown(e, v);
    }
  }
  take(e: __QjsEngine): unknown {
    const i = e.index, type = this.#type;
    switch (type) {
      case "number": return __qjsTakeNumber(e);
      case "string": return __qjsTakeString(e);
      case "boolean": return __qjsTakeBoolean(e);
      case "void": q.drop(i); return undefined;
      case "Error": return q.isError(i) ? e.takeError() : e.mismatch(type);
      case "unknown": return takeUnknown(e);
      default: return kindName(q.kind(i)) === type ? takeUnknown(e) : e.mismatch(type); // undefined, null, Uint8Array
    }
  }
}

export function __qjsPrimitive(type: string): __QjsCodec { return new __QjsPrimitive(type); }

/** Runs `body`, and takes what it left on the stack off again when it throws. `extra`: the values it takes itself. */
function whole<T>(e: __QjsEngine, extra: number, body: () => T): T {
  const base = q.depth(e.index) - extra;
  try {
    return body();
  } catch (error) {
    if (!e.closed) q.cut(e.index, base);
    throw error;
  }
}

export function __qjsLiteral(values: unknown[]): __QjsCodec {
  return {
    push: (e, v) => { pushUnknown(e, v); },
    take: e => {
      const kind = q.kind(e.index);
      if (kind !== STRING && kind !== NUMBER && kind !== BOOLEAN) e.mismatch(values.map(v => JSON.stringify(v)).join(" | "));
      const v = takeUnknown(e);
      if (!values.includes(v)) throw new TypeError(`QuickJS: expected ${values.map(x => JSON.stringify(x)).join(" | ")}, got ${JSON.stringify(v)}`);
      return v;
    },
  };
}

/** An array of the type at `row`. */
export function __qjsArray(table: __QjsCodec[], row: number): __QjsCodec {
  return {
    push: (e, v) => whole(e, 0, () => {
      const list = v as unknown[], codec = table[row]!;
      q.newArray(e.index);
      for (let i = 0; i < list.length; i++) {
        codec.push(e, list[i]);
        q.setIndex(e.index, i);
      }
    }),
    take: e => whole(e, 1, () => {
      const length = q.length(e.index), codec = table[row]!, list: unknown[] = [];
      if (length < 0) e.mismatch("array");
      for (let i = 0; i < length; i++) {
        e.read(q.getIndex(e.index, i));
        list.push(codec.take(e, -1));
      }
      q.drop(e.index);
      return list;
    }),
  };
}

/** An object whose keys are any strings. */
export function __qjsRecord(table: __QjsCodec[], row: number): __QjsCodec {
  return {
    push: (e, v) => whole(e, 0, () => { pushFields(e, v as { [key: string]: unknown }, table[row]!); }),
    take: e => whole(e, 1, () => {
      if (q.kind(e.index) !== OBJECT) e.mismatch("object");
      return takeFields(e, table[row]!);
    }),
  };
}
function pushFields(e: __QjsEngine, from: { [key: string]: unknown }, codec: __QjsCodec): void {
  q.newObject(e.index);
  for (const name of Object.keys(from)) {
    codec.push(e, from[name]);
    q.setNamed(e.index, name);
  }
}
function takeFields(e: __QjsEngine, codec: __QjsCodec): { [key: string]: unknown } {
  const to: { [key: string]: unknown } = {}, names: string[] = [];
  e.read(q.ownKeys(e.index));
  const count = q.length(e.index);
  for (let i = 0; i < count; i++) {
    e.read(q.getIndex(e.index, i));
    names.push(__qjsTakeString(e));
  }
  q.drop(e.index);
  for (const name of names) {
    e.read(q.getNamed(e.index, name));
    to[name] = codec.take(e, -1);
  }
  q.drop(e.index);
  return to;
}

/**
 * An object with declared fields. `push` gets the new object on the stack; `take` gets the object there, with the
 * reference for its functions, and returns the required fields. The optional ones are `names[i]` of the type at `rows[i]`.
 */
export function __qjsObject(table: __QjsCodec[], functions: boolean, names: string[], rows: number[],
  push: (e: __QjsEngine, value: unknown) => void, take: (e: __QjsEngine, self: number) => unknown): __QjsCodec {
  return {
    push: (e, v) => whole(e, 0, () => {
      q.newObject(e.index);
      push(e, v);
      for (let i = 0; i < names.length; i++) {
        const field = (v as { [key: string]: unknown })[names[i]!];
        if (field === undefined) continue;
        table[rows[i]!]!.push(e, field);
        q.setField(e.index, e.key(names[i]!));
      }
    }),
    take: e => whole(e, 1, () => {
      const kind = q.kind(e.index);
      if (kind !== OBJECT && kind !== FUNCTION && kind !== ARRAY) e.mismatch("object");
      let self = -1;
      if (functions) {
        q.pushRef(e.index, self = q.hold(e.index));
      }
      try {
        const object = take(e, self);
        for (let i = 0; i < names.length; i++) {
          e.read(q.getField(e.index, e.key(names[i]!)));
          if (q.kind(e.index) === UNDEFINED) q.drop(e.index);
          else (object as { [key: string]: unknown })[names[i]!] = table[rows[i]!]!.take(e, self);
        }
        q.drop(e.index);
        return object;
      } finally {
        if (self >= 0) q.release(e.index, self);
      }
    }),
  };
}
export function __qjsSetField(e: __QjsEngine, name: string): void { q.setField(e.index, e.key(name)); }
export function __qjsGetField(e: __QjsEngine, name: string): void { e.read(q.getField(e.index, e.key(name))); }
/** A field that is a function of its object. */
export function __qjsTakeMethod(e: __QjsEngine, table: __QjsCodec[], row: number, self: number): unknown { return table[row]!.take(e, self); }

/** A union: at most one type for each kind of value, `kinds[i]` for the type at `rows[i]`. An error names null and undefined last. */
export function __qjsUnion(table: __QjsCodec[], kinds: number[], rows: number[]): __QjsCodec {
  const arm = (kind: number): __QjsCodec | undefined => {
    const i = kinds.indexOf(kind);
    return i < 0 ? undefined : table[rows[i]!];
  };
  return {
    push: (e, v) => { arm(kindOf(v))!.push(e, v); },
    take: (e, self) => (arm(q.kind(e.index)) ?? e.mismatch([...kinds].sort((a, b) => b - a).map(kindName).join(" | "))).take(e, self),
  };
}

/** A function. `run` calls the program's function for JavaScript; `make` makes one of the program that calls JavaScript's. */
export function __qjsFunction(type: string, run: (e: __QjsEngine, target: unknown) => void,
  make: (e: __QjsEngine, reference: number, self: number) => unknown): __QjsCodec {
  return {
    push: (e, v) => { e.pushFunction(v as object, type, run); },
    take: (e, self) => e.takeFunction(self, type, make),
  };
}
/** Argument `index` of the running function of the program goes onto the stack. */
export function __qjsArgument(e: __QjsEngine, index: number): void { q.pushArgument(e.index, index); }
/** Before the arguments of a call. Each way out of it ends the operation: `__qjsArguments` and `__qjsCall` when they fail, else what takes the result. */
export function __qjsOpen(e: __QjsEngine): void { e.open(); }
/** Pushes arguments of which one can fail. */
export function __qjsArguments(e: __QjsEngine, push: () => void): void {
  try {
    whole(e, 0, push);
  } catch (error) {
    e.end();
    throw error;
  }
}
/** Calls JavaScript with the `count` values on the stack. Its result is there then. */
export function __qjsCall(e: __QjsEngine, reference: number, self: number, count: number): void {
  const status = q.call(e.index, reference, self, count);
  if (status !== 0) e.fail(status);
}
// The end of a call, with its result
export function __qjsNumberResult(e: __QjsEngine): number { try { return __qjsTakeNumber(e); } finally { e.end(); } }
export function __qjsStringResult(e: __QjsEngine): string { try { return __qjsTakeString(e); } finally { e.end(); } }
export function __qjsBooleanResult(e: __QjsEngine): boolean { try { return __qjsTakeBoolean(e); } finally { e.end(); } }
export function __qjsVoidResult(e: __QjsEngine): void { q.drop(e.index); e.end(); }
export function __qjsResult(e: __QjsEngine, table: __QjsCodec[], row: number): unknown { return __qjsTakeResult(e, table[row]!); }

export function __qjsPromise(table: __QjsCodec[], row: number): __QjsCodec {
  return {
    push: (e, v) => { e.pushPromise(v as Promise<unknown>, (engine, value) => { table[row]!.push(engine, value); }); },
    take: e => e.takePromise(engine => table[row]!.take(engine, -1)),
  };
}

// ---- plain data without a declared type ----

function kindOf(v: unknown): number {
  switch (typeof v) {
    case "undefined": return UNDEFINED;
    case "boolean": return BOOLEAN;
    case "number": return NUMBER;
    case "string": return STRING;
    case "bigint": return BIGINT;
    case "function": return FUNCTION;
    default: return v === null ? NULL : Array.isArray(v) ? ARRAY : v instanceof Uint8Array ? BYTES : __isPromise(v) ? PROMISE : OBJECT;
  }
}

function pushUnknown(e: __QjsEngine, v: unknown): void {
  switch (kindOf(v)) {
    case UNDEFINED: q.pushUndefined(e.index); return;
    case NULL: q.pushNull(e.index); return;
    case BOOLEAN: q.pushBoolean(e.index, v as boolean); return;
    case NUMBER: q.pushNumber(e.index, v as number); return;
    case STRING: q.pushString(e.index, v as string); return;
    case BYTES: q.pushBytes(e.index, v as Uint8Array); return;
    case OBJECT: whole(e, 0, () => { pushFields(e, v as { [key: string]: unknown }, new __QjsPrimitive("unknown")); }); return;
    case ARRAY: __qjsArray([new __QjsPrimitive("unknown")], 0).push(e, v); return;
    default: throw new TypeError(`QuickJS: a ${kindName(kindOf(v))} needs a declared type`);
  }
}
function takeBytes(e: __QjsEngine): Uint8Array {
  const bytes = new Uint8Array(q.bytesLength(e.index));
  q.takeBytes(e.index, bytes);
  return bytes;
}
function takeUnknown(e: __QjsEngine): unknown {
  const i = e.index;
  switch (q.kind(i)) {
    case UNDEFINED: q.drop(i); return undefined;
    case NULL: q.drop(i); return null;
    case BOOLEAN: return q.takeBoolean(i);
    case NUMBER: return q.takeNumber(i);
    case STRING: return __qjsTakeString(e);
    case BYTES: return takeBytes(e);
    case ARRAY: return __qjsArray([new __QjsPrimitive("unknown")], 0).take(e, -1);
    case OBJECT: return whole(e, 1, () => takeFields(e, new __QjsPrimitive("unknown")));
    default: return e.mismatch("plain data, because no type is declared");
  }
}

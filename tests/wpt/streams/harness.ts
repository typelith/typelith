// Minimal testharness.js subset for the WPT streams ports. A test either prints "ok <name>" or "not ok <name>: <why>".
// The transcript is deterministic: tests run strictly one after another, the messages come from this file only.
interface Case {
  name: string;
  fn: () => unknown;
}

const cases: Case[] = [];

export function promise_test(fn: () => unknown, name: string): void {
  cases.push({ name, fn });
}

export function test(fn: () => void, name: string): void {
  cases.push({ name, fn });
}

function show(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (v instanceof Error) return v.name + "(" + v.message + ")";
  if (typeof v === "object" && v !== null) return Array.isArray(v) ? "[" + v.map(show).join(",") + "]" : "[object]";
  return String(v);
}

function fail(msg: string | undefined, detail: string): never {
  throw new Error((msg === undefined ? "" : msg + ": ") + detail);
}

export function assert_equals(actual: unknown, expected: unknown, msg?: string): void {
  if (!Object.is(actual, expected)) fail(msg, "expected " + show(expected) + " got " + show(actual));
}

export function assert_not_equals(actual: unknown, unexpected: unknown, msg?: string): void {
  if (Object.is(actual, unexpected)) fail(msg, "got unexpected " + show(actual));
}

export function assert_true(v: unknown, msg?: string): void {
  if (v !== true) fail(msg, "expected true got " + show(v));
}

export function assert_false(v: unknown, msg?: string): void {
  if (v !== false) fail(msg, "expected false got " + show(v));
}

export function assert_array_equals(actual: ArrayLike<unknown>, expected: ArrayLike<unknown>, msg?: string): void {
  if (actual.length !== expected.length) fail(msg, "length " + String(actual.length) + " != " + String(expected.length));
  for (let i = 0; i < expected.length; i++) {
    if (!Object.is(actual[i], expected[i])) fail(msg, "index " + String(i) + " expected " + show(expected[i]) + " got " + show(actual[i]));
  }
}

export function assert_unreached(msg?: string): never {
  return fail(msg, "unreached");
}

function isKind(e: unknown, kind: string): boolean {
  return e instanceof Error && e.name === kind;
}

export function assert_throws_js(kind: string, fn: () => unknown, msg?: string): void {
  try {
    fn();
  } catch (e) {
    if (!isKind(e, kind)) fail(msg, "expected " + kind + " got " + show(e));
    return;
  }
  fail(msg, "expected " + kind + " but nothing was thrown");
}

export function assert_throws_exactly(expected: unknown, fn: () => unknown, msg?: string): void {
  try {
    fn();
  } catch (e) {
    if (e !== expected) fail(msg, "expected " + show(expected) + " got " + show(e));
    return;
  }
  fail(msg, "nothing was thrown");
}

export async function promise_rejects_js(kind: string, p: Promise<unknown>, msg?: string): Promise<void> {
  try {
    await p;
  } catch (e) {
    if (!isKind(e, kind)) fail(msg, "expected rejection " + kind + " got " + show(e));
    return;
  }
  fail(msg, "expected rejection " + kind + " but fulfilled");
}

export async function promise_rejects_exactly(expected: unknown, p: Promise<unknown>, msg?: string): Promise<void> {
  try {
    await p;
  } catch (e) {
    if (e !== expected) fail(msg, "expected rejection " + show(expected) + " got " + show(e));
    return;
  }
  fail(msg, "expected rejection but fulfilled");
}

/** Settles to "pending" / "fulfilled" / "rejected" after one macrotask. */
export async function state(p: Promise<unknown>): Promise<string> {
  let s = "pending";
  p.then(() => { s = "fulfilled"; }, () => { s = "rejected"; });
  await delay(0);
  return s;
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms); });
}

export async function flushAsyncEvents(): Promise<void> {
  for (let i = 0; i < 5; i++) await delay(0);
}

export async function runAll(suite: string): Promise<void> {
  let ok = 0;
  let bad = 0;
  for (const c of cases) {
    try {
      await Promise.race([Promise.resolve(c.fn()), delay(1000).then(() => { throw new Error("timed out"); })]);
      console.log("ok " + c.name);
      ok++;
    } catch (e) {
      console.log("not ok " + c.name + ": " + (e instanceof Error ? e.message : String(e)));
      bad++;
    }
  }
  console.log(suite + ": " + String(ok) + " ok, " + String(bad) + " not ok");
}

/** WPT resources/recording-streams.js, typed: the events array records start/pull/cancel/write/close/abort. */
export class RecordingReadable<T> {
  readonly events: unknown[] = [];
  readonly stream: ReadableStream<T>;
  controller: ReadableStreamDefaultController<T> | undefined;
  constructor(src: UnderlyingDefaultSource<T> = {}, strategy?: QueuingStrategy<T>) {
    const events = this.events;
    const self = this;
    this.stream = new ReadableStream<T>({
      start(c) {
        self.controller = c;
        return src.start === undefined ? undefined : src.start(c);
      },
      pull(c) {
        events.push("pull");
        return src.pull === undefined ? undefined : src.pull(c);
      },
      cancel(reason) {
        events.push("cancel", reason);
        return src.cancel === undefined ? undefined : src.cancel(reason);
      },
    }, strategy);
  }
}

export class RecordingWritable<T> {
  readonly events: unknown[] = [];
  readonly chunks: T[] = [];
  readonly stream: WritableStream<T>;
  constructor(sink: UnderlyingSink<T> = {}, strategy?: QueuingStrategy<T>) {
    const events = this.events;
    const chunks = this.chunks;
    this.stream = new WritableStream<T>({
      start(c) {
        return sink.start === undefined ? undefined : sink.start(c);
      },
      write(chunk, c) {
        events.push("write", chunk);
        chunks.push(chunk);
        return sink.write === undefined ? undefined : sink.write(chunk, c);
      },
      close() {
        events.push("close");
        return sink.close === undefined ? undefined : sink.close();
      },
      abort(reason) {
        events.push("abort", reason);
        return sink.abort === undefined ? undefined : sink.abort(reason);
      },
    }, strategy);
  }
}

export async function readableStreamToArray<T>(rs: ReadableStream<T>): Promise<T[]> {
  const out: T[] = [];
  const reader = rs.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    out.push(r.value);
  }
  reader.releaseLock();
  return out;
}

export function assert_read(r: { done?: boolean; value?: unknown }, value: unknown, done: boolean, msg?: string): void {
  assert_equals(r.done, done, msg === undefined ? "done" : msg + " done");
  assert_equals(r.value, value, msg === undefined ? "value" : msg + " value");
}

/** Prints a value into the transcript (JSON) so an ordering is compared against Node instead of asserted from memory. */
export function trace(label: string, v: unknown): void {
  console.log("  trace " + label + ": " + show(v));
}

/** Marks a promise as handled (WPT's testharness tolerates unhandled rejections; Node's default does not) and returns it. */
export function h<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

/** A user-defined thenable (not a Promise) that is type-correct as PromiseLike<void>: records each then() call and defers to a real promise. */
export function thenFn(label: string, log: string[]): PromiseLike<void>["then"] {
  return <A = void, B = never>(onf?: ((v: void) => A | PromiseLike<A>) | null, onr?: ((r: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> => {
    log.push(label);
    return Promise.resolve().then(onf, onr);
  };
}

// testharness.js, typed, only what these ports use. One line per test:
//   "ok <file> #<k>"  or  "not ok <file> #<k> <name>: <error class>: <message>", then "checks <tests executed>".
// A test that runs no assertion fails: a callback that never fired must not read as a pass.
interface Case { file: string; name: string; fn: () => Promise<void> }

const cases: Case[] = [];
let current = "";
// Where a test registered by a running test goes: right after it, so that a file's lines stay together.
let insertAt = -1;
let asserts = 0;

export function file(name: string): void { current = name; }

export function promise_test(name: string, fn: () => Promise<void>): void {
  const c: Case = { file: current, name, fn };
  if (insertAt < 0) cases.push(c);
  else {
    // A test that registers tests has done something, as upstream's "Slices" does nothing else.
    cases.splice(insertAt++, 0, c);
    asserts++;
  }
}

export function test(name: string, fn: () => void): void {
  promise_test(name, async () => { fn(); });
}

/** A callback style test: it ends at done(); a throw inside a step() callback fails it. */
export interface Async {
  step<E>(fn: (e: E) => void): (e: E) => void;
  done(): void;
  fail(why: string): void;
}

export function async_test(name: string, body: (t: Async) => void): void {
  promise_test(name, () => new Promise<void>((resolve, reject) => {
    body({
      step<E>(fn: (e: E) => void): (e: E) => void {
        return (e: E) => { try { fn(e); } catch (x) { reject(x); } };
      },
      done() { resolve(); },
      fail(why: string) { reject(new Error(why)); },
    });
  }));
}

export function show(v: unknown): string {
  if (typeof v === "string") return v.length > 200 ? "string of " + String(v.length) + " " + JSON.stringify(v.slice(0, 200)) : JSON.stringify(v);
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (v instanceof Error) return v.name + "(" + v.message + ")";
  if (v === null || v === undefined || typeof v === "boolean") return String(v);
  return "a " + typeof v;
}

function fail(msg: string, detail: string): never {
  throw new Error((msg === "" ? "" : msg + ": ") + detail);
}

export function assert_equals(actual: unknown, expected: unknown, msg: string = ""): void {
  asserts++;
  if (!Object.is(actual, expected)) fail(msg, "expected " + show(expected) + " got " + show(actual));
}

export function assert_not_equals(actual: unknown, unexpected: unknown, msg: string = ""): void {
  asserts++;
  if (Object.is(actual, unexpected)) fail(msg, "got unexpected " + show(actual));
}

export function assert_true(v: boolean, msg: string = ""): void {
  asserts++;
  if (v !== true) fail(msg, "expected true got " + show(v));
}

export function assert_false(v: boolean, msg: string = ""): void {
  asserts++;
  if (v !== false) fail(msg, "expected false got " + show(v));
}

export function assert_less_than(actual: number, limit: number, msg: string = ""): void {
  asserts++;
  if (!(actual < limit)) fail(msg, "expected less than " + String(limit) + " got " + String(actual));
}

export function assert_greater_than(actual: number, limit: number, msg: string = ""): void {
  asserts++;
  if (!(actual > limit)) fail(msg, "expected more than " + String(limit) + " got " + String(actual));
}

export function assert_bytes_equals(actual: Uint8Array, expected: Uint8Array, msg: string = ""): void {
  asserts++;
  if (actual.length !== expected.length) fail(msg, "length " + String(actual.length) + " != " + String(expected.length));
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) fail(msg, "byte " + String(i) + " expected " + String(expected[i]) + " got " + String(actual[i]));
  }
}

export function assert_array_bytes(actual: Uint8Array, expected: number[], msg: string = ""): void {
  assert_bytes_equals(actual, new Uint8Array(expected), msg);
}

export function assert_strings_equals(actual: string[], expected: string[], msg: string = ""): void {
  asserts++;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(msg, "expected " + e + " got " + a);
}

export function assert_unreached(msg: string = ""): never {
  asserts++;
  return fail(msg, "unreached");
}

function isKind(e: unknown, kind: string): boolean {
  if (kind === "TypeError") return e instanceof TypeError;
  if (kind === "RangeError") return e instanceof RangeError;
  return e instanceof Error;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.name + ": " + e.message : "thrown " + show(e);
}

export function assert_throws_js(kind: string, fn: () => unknown, msg: string = ""): void {
  asserts++;
  try {
    fn();
  } catch (e) {
    if (!isKind(e, kind)) fail(msg, "expected " + kind + " got " + describe(e));
    return;
  }
  fail(msg, "expected " + kind + " but nothing was thrown");
}

/** `name` is the DOMException name; the legacy constants of WPT are spelled as the names they stand for. */
export function assert_throws_dom(name: string, fn: () => unknown, msg: string = ""): void {
  asserts++;
  try {
    fn();
  } catch (e) {
    if (!(e instanceof DOMException) || e.name !== name) fail(msg, "expected DOMException " + name + " got " + describe(e));
    return;
  }
  fail(msg, "expected DOMException " + name + " but nothing was thrown");
}

export function assert_throws_exactly(expected: unknown, fn: () => unknown, msg: string = ""): void {
  asserts++;
  try {
    fn();
  } catch (e) {
    if (e !== expected) fail(msg, "expected " + show(expected) + " got " + describe(e));
    return;
  }
  fail(msg, "nothing was thrown");
}

export async function promise_rejects_js(kind: string, p: Promise<unknown>, msg: string = ""): Promise<void> {
  asserts++;
  try {
    await p;
  } catch (e) {
    if (!isKind(e, kind)) fail(msg, "expected rejection " + kind + " got " + describe(e));
    return;
  }
  fail(msg, "expected rejection " + kind + " but it fulfilled");
}

async function withTimeout(p: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const late = new Promise<void>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); });
  try {
    await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function run(after: () => void = () => {}): Promise<void> {
  let executed = 0;
  const perFile = new Map<string, number>();
  // Tests may register more tests while they run, so the length is read each time.
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    current = c.file;
    asserts = 0;
    insertAt = i + 1;
    const k = (perFile.get(c.file) ?? 0) + 1;
    perFile.set(c.file, k);
    const id = c.file + " #" + String(k);
    try {
      await withTimeout(c.fn(), 8000);
      if (asserts === 0) throw new Error("no assertion ran");
      console.log("ok " + id);
    } catch (e) {
      console.log("not ok " + id + " " + c.name + ": " + describe(e));
    }
    after();
    executed++;
  }
  console.log("checks " + String(executed));
}

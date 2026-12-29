// @deviation: #1 — `x as Disposable` on a number / string throws TypeError at the cast, before the resource is registered (V8: "An object is expected with `using` declarations" at the declaration).
// `using` (ES2026 explicit resource management): LIFO order, SuppressedError chains, exits through
// return / break / continue / throw, null and undefined, the declaration-time checks, for heads, and the
// fast path (class with a [Symbol.dispose] method) next to the dynamic one (object literals, interface types).

const log: string[] = [];

class Res {
  name: string;
  fail: boolean;
  constructor(name: string, fail = false) {
    this.name = name;
    this.fail = fail;
  }
  [Symbol.dispose](): void {
    log.push("dispose " + this.name);
    if (this.fail) throw new Error("d-" + this.name);
  }
}

class Sub extends Res {
  override [Symbol.dispose](): void {
    log.push("sub " + this.name);
    super[Symbol.dispose]();
  }
}

function flush(title: string): void {
  console.log(title + ": " + log.join(", "));
  log.length = 0;
}

function describe(e: unknown): string {
  if (e instanceof SuppressedError) return "Suppressed(" + describe(e.error) + " over " + describe(e.suppressed) + ")";
  if (e instanceof Error) return e.name + ":" + e.message;
  return "value " + String(e);
}

// LIFO, several declarators in one statement, nested blocks
function lifo(): void {
  using a = new Res("a");
  {
    using b = new Res("b"), c = new Res("c");
    log.push("inner");
  }
  using d = new Res("d");
  log.push("body " + a.name + d.name);
}
lifo();
flush("lifo");

// body throws, every dispose throws: Suppressed(d-a over Suppressed(d-b over body))
function chain(): void {
  using a = new Res("a", true);
  using b = new Res("b", true);
  using c = new Res("c");
  throw new Error("body");
}
try { chain(); } catch (e) { log.push(describe(e)); }
flush("chain");

// only the dispose throws: that error itself, no SuppressedError
function disposeOnly(): void {
  using a = new Res("a", true);
  log.push("ok");
}
try { disposeOnly(); } catch (e) { log.push(describe(e)); }
flush("dispose-only");

// two disposals throw without a body error
function twoDispose(): void {
  using a = new Res("a", true);
  using b = new Res("b", true);
}
try { twoDispose(); } catch (e) { log.push(describe(e)); }
flush("two-dispose");

// a non-Error throw value
function throwValue(): void {
  using a = { [Symbol.dispose](): void { throw 42; } };
  throw "body";
}
try { throwValue(); } catch (e) { log.push(describe(e)); }
flush("values");

// return / break / continue / labeled break
function early(n: number): string {
  using r = new Res("ret" + n);
  if (n > 0) return "early " + n;
  log.push("fallthrough");
  return "late";
}
log.push(early(1));
log.push(early(0));
for (let i = 0; i < 4; i++) {
  using r = new Res("loop" + i);
  if (i === 1) continue;
  if (i === 3) break;
  log.push("iter " + i);
}
outer: for (const k of [1, 2]) {
  for (const j of [1, 2]) {
    using r = new Res("lab" + k + j);
    if (j === 2) continue outer;
    if (k === 2) break outer;
  }
}
flush("exits");

// the return value is computed before the disposal runs
function retValue(): number {
  const box = { v: 1 };
  using r = { [Symbol.dispose](): void { box.v = 99; } };
  return box.v;
}
console.log("return value", retValue());

// null / undefined are not registered
function nulls(x: Res | null, y: Res | undefined): void {
  using a = x;
  using b = y;
  using c = new Res("c");
  log.push("nulls body");
}
nulls(null, undefined);
nulls(new Res("x"), new Res("y"));
flush("nulls");

// the method is read at the declaration; replacing it afterwards changes nothing
{
  const o = { [Symbol.dispose](): void { log.push("original"); } };
  {
    using a = o;
    o[Symbol.dispose] = (): void => { log.push("replaced"); };
  }
  { using b = o; }
}
flush("captured method");

// checks at the declaration: not an object, no method, a method that is not callable
function bad(kind: number): void {
  if (kind === 0) {
    using a = 5 as unknown as Disposable;
  } else if (kind === 1) {
    using b = {} as unknown as Disposable;
  } else {
    using c = { [Symbol.dispose]: 7 } as unknown as Disposable;
  }
  log.push("unreachable");
}
for (let k = 0; k < 3; k++) {
  try { bad(k); } catch (e) { log.push(describe(e)); }
}
// an earlier resource is still disposed when a later declaration throws
function badLater(): void {
  using a = new Res("before");
  using b = "str" as unknown as Disposable;
}
try { badLater(); } catch (e) { log.push(describe(e)); }
flush("type errors");

// for-of heads: one disposal per iteration; break disposes the current one
for (using r of [new Res("f1"), new Res("f2"), new Res("f3")]) {
  log.push("in " + r.name);
  if (r.name === "f2") break;
}
// (C-style for heads: tests/trace/own/dev-using-for-head.ts, §4.6 R5)
flush("for heads");

// subclass override, interface-typed (dynamic) resources, closures over the binding
function viaInterface(d: Disposable): void {
  using x = d;
  log.push("interface body");
}
viaInterface(new Sub("s"));
viaInterface({ [Symbol.dispose](): void { log.push("literal"); } });
function closures(): () => string {
  using r = new Res("captured");
  return (): string => r.name;
}
log.push(closures()());
flush("dynamic");

// generators: disposal at completion and at an early return()
function* gen(): Generator<number> {
  using r = new Res("gen");
  yield 1;
  yield 2;
}
for (const v of gen()) {
  log.push("g" + v);
  break;
}
log.push("[" + [...gen()].join(",") + "]");
flush("generators");

// try / catch / finally around using
try {
  using r = new Res("t", true);
  log.push("try body");
} catch (e) {
  log.push("caught " + describe(e));
} finally {
  log.push("finally");
}
flush("try");

// module-level using: disposed when the module body finishes
using top = { [Symbol.dispose](): void { console.log("dispose top"); } };
console.log("module end");

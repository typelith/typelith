// @deviation: #1 — A value whose type is asserted is checked where the assertion is; Node checks nothing.
function report(f: () => unknown): void {
  try { console.log("passed", f()); } catch (e) { console.log("checked", e instanceof TypeError); }
}
// the call site checks a callback's result: the callback's own try does not see that failure
function invoke(f: () => number): number { return f(); }
function guarded(): unknown { try { return "bad"; } catch { return 7; } }
function fine(): unknown { try { return 8; } catch { return 7; } }
function throwing(): unknown { try { throw new Error("own"); } catch { return 9; } }
report(() => invoke(guarded as unknown as () => number));
report(() => invoke(fine as unknown as () => number));
report(() => invoke(throwing as unknown as () => number));
// a tuple's elements are checked again after they may have been written
type One = readonly [number];
function twice(x: unknown, alias: unknown[]): boolean {
  const a = x as One;
  alias[0] = "bad";
  const b = x as One;
  return a === b;
}
function unwritten(x: unknown): boolean { const a = x as One; const b = x as One; return a === b; }
function shortened(x: unknown, alias: unknown[]): number { const a = x as One; alias.length = 0; return a.length + (x as One).length; }
const xs: unknown[] = [1], ys: unknown[] = [1], zs: unknown[] = [1];
report(() => twice(xs, xs));
report(() => unwritten(ys));
report(() => shortened(zs, zs));
// written before the value came in: from a parameter, a field, an element, a global, a captured variable
function spoiled(): One { const raw: unknown[] = [1]; const t = raw as unknown as One; raw[0] = "bad"; return t; }
class Holder { t: One; constructor(t: One) { this.t = t; } }
let held: One = [1];
const again = (t: One): number => (t as unknown as One).length;
function param(t: One, depth: number): number { return depth > 0 ? param(t, depth - 1) : (t as unknown as One).length; }
function field(h: Holder): number { return (h.t as unknown as One).length; }
function element(ts: One[]): number { return (ts[0]! as unknown as One).length; }
function captured(t: One): () => number { return () => (t as unknown as One).length; }
report(() => param(spoiled(), 3));
report(() => param([1], 3));
report(() => again(spoiled()));
report(() => field(new Holder(spoiled())));
report(() => field(new Holder([1])));
report(() => element([spoiled()]));
held = spoiled();
report(() => (held as unknown as One).length);
report(captured(spoiled()));
// no assertion, no check: a direct call takes an argument of the declared type as it is, inlined or not
function plain(t: One): number { return t.length; }
function deep(t: One, depth: number): number { return depth > 0 ? deep(t, depth - 1) : t.length; }
report(() => plain(spoiled()));
report(() => deep(spoiled(), 3));
// a number array takes numbers, used or not
function unused(a: [number], value: unknown): string {
  const alias: unknown[] = a;
  alias[0] = value;
  const numbers: number[] = [a[0]];
  return "after";
}
report(() => unused([1], "bad"));
report(() => unused([1], 2));

// Several passes of a release build replace a read or a call by a value they found. Each program part gives one of them a value that is
// not of the type the source claims. The answer is that of Node or a TypeError, never memory read as something else.
class P { n = 41; m(): number { return this.n; } }
class Q { s = "abc"; t = 7; }
type Shape = { k: "circle"; r: number } | { k: "square"; side: number };
function claims<T>(x: unknown, yes: boolean): x is T { return yes; }
function probe(name: string, node: unknown, f: () => unknown): void {
  let right: boolean;
  try { right = Object.is(f(), node); } catch (e) { right = e instanceof TypeError; }
  console.log(name, right);
}
interface Printable { toString(): string }
interface Fixed { toFixed(digits: number): string }
interface Sized { readonly length: number }

/** Value numbering: a conversion that cannot fail. */
const fixed = (x: unknown): string => (x as Fixed).toFixed(1);
const size = (x: unknown): number => (x as Sized).length;
/** Inlined results and arguments. */
function id<T>(x: T): T { return x; }
function give(yes: boolean): unknown { return yes ? new Q() : new P(); }
function number(x: P): number { return x.n; }

/** The value of a type the checker has used up. */
function exhausted(s: Shape): P {
  if (s.k === "circle") return new P();
  if (s.k === "square") return new P();
  return s;
}
function passed(s: Shape): number {
  if (s.k === "circle") return 1;
  if (s.k === "square") return 2;
  return number(s);
}
function assigned(s: Shape): number {
  let p = new P();
  if (s.k === "circle") return 1;
  if (s.k === "square") return 2;
  try { p = s; } catch { return 0; }
  return p.n;
}

function all(yes: boolean): void {
  probe("check of a number", "7.0", () => fixed(7));
  probe("check of a string", 3, () => size("abc"));
  probe("inlined identity", "7", () => id<Printable>(7).toString());
  probe("inlined result", undefined, () => { const v = give(yes); return claims<P>(v, yes) ? v.n : 0; });
  probe("inlined argument", undefined, () => { const v = give(yes); return claims<P>(v, yes) ? number(v) : 0; });
  probe("object field", undefined, () => { const o: { v: unknown } = { v: new Q() }; return claims<P>(o.v, yes) ? o.v.n : 0; });
  probe("object field, joined", undefined, () => {
    const o: { v: unknown } = { v: new P() };
    if (yes) o.v = new Q();
    return claims<P>(o.v, yes) ? o.v.n : 0;
  });
  probe("object field, primitive", 6, () => { const o: { v: unknown } = { v: "3" }; return claims<number>(o.v, yes) ? o.v * 2 : 0; });
  probe("object field, printable", "5", () => { const o: { v: Printable } = { v: 5 }; return o.v.toString(); });
  class Cell { v: unknown = new Q(); }
  probe("instance field", undefined, () => { const c = new Cell(); return claims<P>(c.v, yes) ? c.v.n : 0; });
  probe("instance method", undefined, () => { const c = new Cell(); return claims<P>(c.v, yes) ? c.v.m() : 0; });
  probe("capture", undefined, () => { const o: { v: unknown } = { v: new Q() }; const f = (): unknown => claims<P>(o.v, yes) ? o.v.n : 0; return f() ?? f(); });
  probe("captured variable", undefined, () => {
    let v: unknown = new P();
    const set = (): void => { v = new Q(); };
    set();
    return claims<P>(v, yes) ? v.n : 0;
  });
  probe("loop", undefined, () => {
    const o: { v: unknown } = { v: new Q() };
    let last: unknown = 0;
    for (let i = 0; i < 3; i++) if (claims<P>(o.v, yes)) last = o.v.n;
    return last;
  });
  probe("frame slot", undefined, () => {
    let v: unknown = new P();
    try { v = give(yes); } catch { v = 0; }
    return claims<P>(v, yes) ? v.n : 0;
  });
  const line: unknown = { k: "line", r: 2, n: undefined };
  probe("exhausted, returned", undefined, () => claims<Shape>(line, yes) ? exhausted(line).n : 0);
  probe("exhausted, passed", undefined, () => claims<Shape>(line, yes) ? passed(line) : 0);
  probe("exhausted, assigned", undefined, () => claims<Shape>(line, yes) ? assigned(line) : 0);
}
all(true);

/** Values kept over a suspension. */
async function suspended(yes: boolean): Promise<void> {
  const v: unknown = give(yes), text: unknown = "3", o: { v: unknown } = { v: new Q() };
  await 0;
  probe("suspended", undefined, () => claims<P>(v, yes) ? v.n : 0);
  let got: unknown = "none";
  try { if (claims<P>(v, yes)) { await 0; got = v.n; } } catch (e) { got = e instanceof TypeError ? undefined : e; }
  console.log("suspended, narrowed", got === undefined);
  try { if (claims<P>(o.v, yes)) { got = 0; await 0; got = o.v.n; } } catch (e) { got = e instanceof TypeError ? undefined : e; }
  console.log("suspended, field", got === undefined);
  try { if (claims<number>(text, yes)) { await 0; got = text * 2; } } catch (e) { got = e instanceof TypeError ? 6 : e; }
  console.log("suspended, number", got === 6);
}
function* generated(yes: boolean): Generator<unknown> {
  const v: unknown = give(yes);
  yield 1;
  if (claims<P>(v, yes)) { yield 2; yield v.n; }
}
suspended(true).then(() => {
  probe("generated", undefined, () => [...generated(true)][2]);
});

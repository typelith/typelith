// inline-tiny: when the optimized callee (with the argument facts of the call site) is straight-line code with at most one real instruction left, it is inlined even at cold call sites.
// Hits: returning a parameter, returning a constant, one field read, one operation, a wrapper forwarding once, a function whose branch folds by the site's constants.
// Must not hit (output still matches Node): recursion, with try, throwing, with loops, branch depending on a non-constant argument, a function passed around as a value (its body remains),
// a method called only through dispatch.

class P {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

function id(v: number): number {
  return v;
}

function seven(): number {
  return 7;
}

function getX(p: P): number {
  return p.x;
}

function twice(n: number): number {
  return n * 2;
}

function label(s: string): string {
  return s + "!";
}

function wrap(a: number, b: number): number {
  return twice(a) + b;
}

function relay(s: string): string {
  return label(s);
}

function pickSide(flag: boolean, a: number, b: number): number {
  return flag ? a : b;
}

function sign(n: number): number {
  if (n > 0) return 1;
  if (n < 0) return -1;
  return 0;
}

// must not hit
function fact(n: number): number {
  return n <= 1 ? 1 : n * fact(n - 1);
}

function guarded(s: string): number {
  try {
    return JSON.parse(s) as number;
  } catch (e) {
    return -1;
  }
}

function fail(msg: string): number {
  throw new Error(msg);
}

function sumTo(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += i;
  return s;
}

function asValue(v: number): number {
  return v + 100;
}

class Shape {
  area(): number {
    return 0;
  }
}

class Sq extends Shape {
  side: number;
  constructor(s: number) {
    super();
    this.side = s;
  }
  override area(): number {
    return this.side * this.side;
  }
}

function main(): void {
  const p = new P(3, 4);
  console.log(id(5), seven(), getX(p), twice(21), label("hi"));
  console.log(wrap(4, 1), relay("r"), pickSide(true, 1, 2), pickSide(false, 1, 2));
  console.log(sign(5), sign(-5), sign(0));
  const flags = [true, false];
  for (const f of flags) console.log(pickSide(f, 10, 20));
  const ns = [3, -2, 0, NaN];
  let acc = "";
  for (const n of ns) acc += sign(n) + ",";
  console.log(acc);
  console.log(id(-1) === -1, twice(2147483647), twice(0.5));
  console.log(fact(10), guarded("12"), guarded("x"), sumTo(10));
  try {
    console.log(fail("boom"));
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
  const fs: ((v: number) => number)[] = [asValue, id, twice];
  let t = 0;
  for (const g of fs) t += g(1);
  console.log(t, asValue(1));
  const shapes: Shape[] = [new Shape(), new Sq(3)];
  for (const s of shapes) console.log(s.area());
  console.log(getX(new P(9, 1)) + getX(p));
}

main();

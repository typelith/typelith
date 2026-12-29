// Temporal dead zone: let / const accessed before their declaration ran throw ReferenceError
// (TDZ). Only references that may run early are checked.
function check(name: string, f: () => void): void {
  try {
    f();
    console.log(name, "no error");
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

// module-level: closures and hoisted functions that run before the declaration
function getX(): number { return x + 1; }
function setY(): void { y = 1; }
check("global get", () => { getX(); });
check("global set", () => { setY(); });
const x = 1;
let y: number | undefined;
check("global get after", () => { console.log(getX()); });
check("global set after", () => { setY(); console.log(y); });

// destructuring assignment target before the declaration
check("dstr", () => { [z] = [5]; });
check("compound", () => { w += 1; });
let z: number | undefined;
let w = 10;
[z] = [6];
w += 1;
console.log(z, w);

// function-local
function local(): void {
  function f(): number { return a * 2; }
  check("local get", () => { f(); });
  const a = 21;
  console.log("local after", f());
  const g = (): void => { b = 3; };
  check("local set", g);
  let b: number | undefined;
  console.log("b before", b);
  g();
  console.log("b", b);
}
local();

// block-local at module level
{
  function h(): string { return s + "!"; }
  check("block get", () => { h(); });
  const s = "hi";
  console.log(h());
}

// recursion with an early closure: each activation has its own binding
function rec(n: number): number {
  const early = (): number => v;
  if (n === 0) check("rec", () => { early(); });
  const r = n > 0 ? rec(n - 1) : 0;
  const v = n * 10;
  return r + early();
}
console.log(rec(2));

// a class whose method runs before the binding is initialized
class K {
  m(): number { return late; }
}
check("class method", () => { new K().m(); });
const late = 7;
console.log(new K().m());

// generator capturing a binding declared after it was created
function* counter(): Generator<number> {
  yield step;
  yield step * 2;
}
const it = counter();
check("generator", () => { it.next(); });
const step = 3;
console.log([...counter()]);

// typed values survive the hole representation
function objects(): string {
  const show = (): string => o.name + ":" + arr.length;
  check("object", () => { show(); });
  const o = { name: "obj" };
  const arr = [1, 2, 3];
  return show();
}
console.log(objects());

// not early: functions declared before but only called after the declaration
function safe(): number { return later * 3; }
const later = 5;
console.log(safe());

// a class used before its declaration completed, through everything that names it
function make(): number { return new Early().n; }
function call(): number { return Early.twice(2); }
function read(): string { return Early.label; }
function write(): void { Early.label = "w"; }
function accessor(): number { return Early.size; }
function value(): object { return Early; }
check("class new", () => { make(); });
check("class static call", () => { call(); });
check("class static read", () => { read(); });
check("class static write", () => { write(); });
check("class getter", () => { accessor(); });
check("class value", () => { value(); });
class Early {
  n = 1;
  static label = "early";
  static own = Early.twice(3);
  static twice(x: number): number { return x * 2; }
  static get size(): number { return Early.own; }
}
write();
console.log(make(), call(), read(), accessor(), value() === Early);
function isLater(x: object): boolean { return x instanceof Later; }
check("class instanceof", () => { isLater({}); });
class Later {}
console.log(isLater(new Later()));

// reading name / length of a function value through a structural type: under { length: number }, { name: string } and unknown views it equals writing f.name directly
interface HasLen { length: number }
interface HasName { name: string }
interface Both { name: string; length: number }

function add(a: number, b: number): number { return a + b; }
function rest(a: number, ...more: number[]): number { return a + more.length; }
function dflt(a: number, b: number = 2, c?: number): number { return a + b + (c ?? 0); }
const arrow = (x: number): number => x;
async function later(a: number, b: number, c: number): Promise<number> { return a + b + c; }
function* gen(a: number): Generator<number> { yield a; }

class Box {
  name: string = "box";
  length: number = 42;
  m(a: number, b: number): number { return a + b; }
  static make(a: number): Box { return new Box(); }
}

function len(o: HasLen): number { return o.length; }
function nm(o: HasName): string { return o.name; }
function both(o: Both): string { return o.name + "/" + String(o.length); }

console.log(len(add), len(rest), len(dflt), len(arrow), len(later), len(gen));
console.log(nm(add), nm(rest), nm(dflt), nm(arrow), nm(later), nm(gen));
console.log(both(add), both(new Box()), both({ name: "lit", length: 7 }));

// the receiver mixes arrays, strings, object literals, class instances, functions
const mixed: HasLen[] = [[1, 2, 3], "abcd", { length: 9 }, new Box(), add, arrow, (a: number, b: number, c: number): void => {}];
console.log(mixed.map((o: HasLen): number => o.length).join(","));

// method values, static methods, anonymous functions, functions stored in variables and properties
const b = new Box();
const holder = { fn: (p: number, q: number): number => p + q };
console.log(len(Box.make), nm(Box.make), len(holder.fn), nm(holder.fn));
console.log(JSON.stringify(nm((x: number): number => x)), len((x: number, y: number): number => x + y));

// unknown views
const us: unknown[] = [add, arrow, rest, b, "str", [1, 2]];
for (const u of us) {
  const v = u as Both;
  console.log(typeof u, String(v.name), String(v.length));
}

// reading in a generic
function lenOf<T extends HasLen>(x: T): number { return x.length; }
console.log(lenOf(add), lenOf("xy"), lenOf([1]), lenOf(dflt));

// parameter count of a callback (common use: dispatch by length)
function arity(cb: HasLen): string { return cb.length === 0 ? "nullary" : cb.length === 1 ? "unary" : "n-ary"; }
console.log(arity((): number => 1), arity((a: number): number => a), arity(add));

// a missing member is still undefined
const anyFn: unknown = add;
console.log(String((anyFn as { nope?: number }).nope));

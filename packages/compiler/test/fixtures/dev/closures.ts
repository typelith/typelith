// closures: mutable captures (capture boxes), immutable captures, closures as arguments and return values, nested closures, local functions, top-level functions as values (static closures in .rodata)
function makeCounter(start: number): () => number {
  let n = start;
  return () => {
    n = n + 1;
    return n;
  };
}
function apply(f: (x: number) => number, v: number): number {
  return f(v);
}
function twice(f: (x: number) => number): (x: number) => number {
  return (x) => f(f(x));
}
function top(x: number): number {
  return x + 1;
}
function adder(k: number): (x: number) => number {
  return (x) => x + k;
}
function sumWith(xs: number[], f: (x: number) => number): number {
  let total = 0;
  for (const x of xs) total += f(x);
  return total;
}
function labelled(prefix: string): (s: string) => string {
  const sep = ": ";
  return (s) => prefix + sep + s;
}
const c = makeCounter(10);
const d = makeCounter(100);
console.log(c(), c(), d(), c());
const k = 3;
console.log(apply((x) => x * k, 5), apply(top, 1), twice(top)(5), twice(adder(10))(1));
console.log(sumWith([1, 2, 3], (x) => x * x), sumWith([1, 2, 3], adder(1)));
const f1 = top;
const f2 = top;
console.log(f1 === f2, adder(1) === adder(1), labelled("log")("hello"));
function outer(n: number): number {
  function square(x: number): number {
    return x * x;
  }
  let acc = 0;
  const add = (v: number): void => {
    acc += v;
  };
  for (let i = 0; i < n; i++) add(square(i));
  return acc;
}
console.log(outer(4));
let hits = 0;
const bump = (): number => ++hits;
bump();
bump();
console.log(hits);
